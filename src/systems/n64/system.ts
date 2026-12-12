import { Vr4300Machine, Vr4300Exception } from '../../runtime/vr4300.js';
import { N64Memory } from './memory.js';
import type { N64Hardware } from './hardware.js';
import { RspMachine, type RspProgram } from '../../runtime/rsp.js';

/** Play-tier compiled CPU block: (machine, register words, RDRAM) → retired
 * instructions, or 0 when it did not run. See transpiler/vr4300-blocks.ts. */
/** A play-tier RSP task interpreted when it starts; complete() delivers its
 * output once `ticks` CPU ticks of modelled microcode time have passed. */
export interface HighLevelTask {
  readonly ticks: number;
  complete(): void;
}

export type Vr4300Block = (
  cpu: Vr4300Machine,
  words: Int32Array,
  ram: DataView,
  ramWords: Int32Array,
) => number;

/** Two-level 4 KiB page table of compiled KSEG0/KSEG1 RDRAM blocks, avoiding
 * Map hashing in the hot block dispatch loop. */
type BlockPageTable = ((Vr4300Block | undefined)[] | undefined)[];

function buildBlockTable(
  blocks: ReadonlyMap<number, Vr4300Block>,
  ramBytes: number,
): BlockPageTable {
  const table: BlockPageTable = new Array(ramBytes >>> 12);
  for (const [address, block] of blocks) {
    if (address < 0x80000000 || address >= 0xc0000000 || (address & 3) !== 0) {
      continue;
    }
    const physical = address & 0x1fffffff;
    if (physical >= ramBytes) {
      continue;
    }
    const pageIndex = physical >>> 12;
    let page = table[pageIndex];
    if (!page) {
      page = new Array<Vr4300Block | undefined>(1024);
      table[pageIndex] = page;
    }
    page[(physical >>> 2) & 1023] = block;
  }
  return table;
}

/** Functional N64 bring-up machine. One executed instruction advances one
 * clock tick. This deliberately does not claim cache/pipeline or DMA timing. */
export class N64System {
  readonly memory: N64Memory;
  readonly cpu: Vr4300Machine;
  readonly rsp: RspMachine;
  private readonly idleWords: DataView;
  private readonly ramInt32: Int32Array;
  private blockTableSource: ReadonlyMap<number, Vr4300Block> | undefined;
  private blockTable: BlockPageTable | undefined;
  private signalStep: ((machine: RspMachine) => void) | undefined;
  private signalLinear: RspProgram['prepareLinear'];
  private signalLocal: RspProgram['runLocal'];
  private taskHandler: ((dmem: DataView) => boolean | HighLevelTask) | undefined;
  /** A high-level task still inside its modelled RSP time. */
  private highLevelTask: HighLevelTask | undefined;
  private highLevelRemaining = 0;
  /** A high-level task that yielded, awaiting its OS_TASK_YIELDED restart. */
  private yieldedTask: HighLevelTask | undefined;
  private yieldedRemaining = 0;
  /** A yielded high-level task already delivered (by a snapshot): its
   * restart completes at once. Architectural for play-tier checkpoints. */
  private yieldedDelivered = false;
  private signalPhase = 0;
  private pendingSignalInstruction = false;
  private deviceTicks = 0;
  private deviceDeadline = 0;
  ticks = 0;
  interruptEntries = 0;
  synchronousExceptions = 0;
  /** Play tier: CPU clock ticks charged per instruction retired in a compiled
   * block. The default retires one instruction per tick, the VR4300's peak;
   * real code also pays cache misses, RDRAM latency and interlocks, and
   * common emulator timing charges two to four ticks (one or two Count
   * units). At the peak rate a frame can finish inside one VI interval, and
   * software that divides by the VIs elapsed between frames sees zero.
   * The reference tier's ordinary step keeps one tick per instruction. */
  blockTicksPerInstruction = 1;
  /** Host performance observations, excluded from architectural checkpoints. */
  readonly executionStats = {
    rspSpans: 0,
    rspSpanInstructions: 0,
    rspRuns: 0,
    rspRunInstructions: 0,
    deviceBatches: 0,
    highLevelTasks: 0,
    fallbackTasks: 0,
    blocks: 0,
    blockInstructions: 0,
  };

  constructor(
    cartridge: Uint8Array,
    entry: number,
    hardware: N64Hardware,
    private readonly batchDevices = false,
  ) {
    this.memory = new N64Memory(cartridge, hardware);
    if (batchDevices) {
      this.memory.beforeDeviceAccess = () => this.flushDevices();
    }
    this.idleWords = new DataView(
      this.memory.ram.bytes.buffer,
      this.memory.ram.bytes.byteOffset,
      this.memory.ram.bytes.byteLength,
    );
    this.ramInt32 = new Int32Array(
      this.memory.ram.bytes.buffer,
      this.memory.ram.bytes.byteOffset,
      this.memory.ram.bytes.byteLength >>> 2,
    );
    this.cpu = new Vr4300Machine(this.memory, entry, true);
    this.cpu.guestExceptions = true;
    const signal = this.memory.signal;
    this.rsp = new RspMachine({
      data: new DataView(signal.memory.buffer, signal.memory.byteOffset, 4096),
      instruction: (address) => signal.view.getUint32(0x1000 + (address & 0xffc), false),
      readByte: (address) => signal.memory[address & 0xfff]!,
      writeByte: (address, value) => {
        signal.memory[address & 0xfff] = value;
      },
      readControl: (index) => {
        if (batchDevices) {
          this.flushDevices();
        }
        return index < 8
          ? signal.read(index * 4)
          : this.memory.read32(0x04100000 + (index - 8) * 4);
      },
      writeControl: (index, value) => {
        if (batchDevices) {
          this.flushDevices();
        }
        if (index < 8) {
          signal.write(index * 4, value);
        } else {
          this.memory.write32(0x04100000 + (index - 8) * 4, value);
        }
      },
      break: () => {
        if (batchDevices) {
          this.flushDevices();
        }
        signal.break();
      },
    });
  }

  enableRsp(
    step: (machine: RspMachine) => void,
    linear?: RspProgram['prepareLinear'],
    local?: RspProgram['runLocal'],
  ): void {
    this.signalStep = step;
    this.signalLinear = linear;
    this.signalLocal = local;
    this.memory.signal.onStart = () => {
      const signal = this.memory.signal;
      const restart = (signal.view.getUint32(0xfc4, false) & 1) !== 0;
      if (this.yieldedDelivered) {
        this.yieldedDelivered = false;
        if (restart) {
          this.finishHighLevelTask();
          return;
        }
      }
      if (this.yieldedTask && restart) {
        // The restarted yielded task continues its remaining modelled time.
        this.highLevelTask = this.yieldedTask;
        this.highLevelRemaining = this.yieldedRemaining;
        this.yieldedTask = undefined;
        return;
      }
      if (this.yieldedTask && signal.view.getUint32(0xfc0, false) === 1) {
        // A fresh graphics task replaced the yielded one (other tasks, such
        // as audio, run between a yield and its restart): deliver its output.
        const yielded = this.yieldedTask;
        this.yieldedTask = undefined;
        yielded.complete();
      }
      const task = this.taskHandler?.(signal.view);
      if (typeof task === 'object' && task.ticks > 0) {
        // The RSP stays busy (not halted) for the microcode's modelled time.
        this.highLevelTask = task;
        this.highLevelRemaining = task.ticks;
        return;
      }
      if (task) {
        if (typeof task === 'object') {
          task.complete();
        }
        this.finishHighLevelTask();
        return;
      }
      if (this.taskHandler) {
        this.executionStats.fallbackTasks++;
      }
      this.rsp.enter(signal.pc);
    };
  }

  /** Play tier only: a high-level implementation may complete a whole RSP
   * task when it starts (true), or after the microcode's modelled time (a
   * HighLevelTask). Returning false runs the original microcode. */
  enableTaskHandler(handler: ((dmem: DataView) => boolean | HighLevelTask) | undefined): void {
    this.taskHandler = handler;
  }

  /** The microcode would finish by setting SIG2 (task done) and executing
   * BREAK, which halts the RSP and raises the SP interrupt if enabled. */
  private finishHighLevelTask(): void {
    const signal = this.memory.signal;
    signal.status |= 0x200;
    signal.break();
    this.executionStats.highLevelTasks++;
  }

  /** The CPU asked the RSP to yield (SIG0): the microcode would save its
   * state, set SIG1 (yielded) and BREAK. Its output waits for the restart. */
  private yieldHighLevelTask(): void {
    if (this.batchDevices) {
      this.flushDevices();
    }
    this.yieldedTask = this.highLevelTask;
    this.yieldedRemaining = this.highLevelRemaining;
    this.highLevelTask = undefined;
    this.highLevelRemaining = 0;
    this.memory.signal.status |= 0x100;
    this.memory.signal.break();
  }

  /** Commit a pending high-level task when its time has passed or a
   * snapshot settles it. */
  private settleHighLevelTask(): void {
    if (this.yieldedTask) {
      const yielded = this.yieldedTask;
      this.yieldedTask = undefined;
      this.yieldedDelivered = true;
      yielded.complete();
    }
    const task = this.highLevelTask;
    if (!task) {
      return;
    }
    this.highLevelTask = undefined;
    this.highLevelRemaining = 0;
    if (this.batchDevices) {
      this.flushDevices();
    }
    task.complete();
    this.finishHighLevelTask();
  }

  step(operation: (cpu: Vr4300Machine) => void): void {
    if (this.pendingSignalInstruction) {
      this.advanceClock();
      return;
    }
    if (this.cpu.checkInterrupts(this.memory.interrupts.asserted)) {
      this.interruptEntries++;
    }
    try {
      operation(this.cpu);
    } catch (error) {
      if (!(error instanceof Vr4300Exception)) {
        throw error;
      }
      this.synchronousExceptions++;
    }
    this.advanceClock();
  }

  private blocksTableFor(blocks: ReadonlyMap<number, Vr4300Block>): BlockPageTable {
    if (this.blockTableSource !== blocks) {
      this.blockTableSource = blocks;
      this.blockTable = buildBlockTable(blocks, this.memory.ram.bytes.length);
    }
    return this.blockTable!;
  }

  /** Play tier: run one compiled CPU block, then account its time. Devices
   * see the elapsed time at the block's end or at their next MMIO access, and
   * a running RSP catches up afterwards at its 2:3 clock ratio. The processors
   * interact only through DMA, SP registers, the semaphore and interrupts,
   * which libultra synchronizes; Play accepts this coarser interleaving, while
   * the reference tier keeps exact per-tick lockstep. Interrupts are taken at
   * block boundaries. Returns false when the ordinary step must run instead. */
  runBlock(blocks: ReadonlyMap<number, Vr4300Block>, words: Int32Array, ram: DataView): boolean {
    const cpu = this.cpu,
      interrupts = this.memory.interrupts,
      controlRegs = cpu.control.registers;
    if (this.pendingSignalInstruction || !cpu.canEnterBlock()) {
      return false;
    }
    let entered = 0;
    const asserted = interrupts.asserted,
      cause = asserted ? controlRegs[13]! | 0x400 : controlRegs[13]! & ~0x400;
    controlRegs[13] = cause;
    const st = controlRegs[12]!;
    if ((st & 7) === 1 && (cause & st & 0xff00) !== 0 && cpu.checkInterrupts(asserted)) {
      // The handler's first block retires in the same tick as the entry.
      this.interruptEntries++;
      entered = 1;
    }
    const table = this.blocksTableFor(blocks),
      pc = cpu.pc,
      ramBytes = this.memory.ram.bytes.length;
    let block: Vr4300Block | undefined;
    if (pc >= 0x80000000 && pc < 0xc0000000 && (pc & 3) === 0) {
      const phys = pc & 0x1fffffff;
      if (phys < ramBytes) {
        block = table[phys >>> 12]?.[(phys >>> 2) & 1023];
      }
    } else {
      block = blocks.get(pc);
    }
    let ticks = 0;
    if (block) {
      try {
        ticks = block(cpu, words, ram, this.ramInt32);
      } catch (error) {
        if (!(error instanceof Vr4300Exception)) {
          throw error;
        }
        this.synchronousExceptions++;
        ticks = cpu.blockTicks;
      }
    }
    if (!ticks) {
      if (!entered) {
        return false;
      }
      // The exception vector has no block: count the entry tick only.
      ticks = 1;
    } else {
      this.executionStats.blocks++;
      this.executionStats.blockInstructions += ticks;
      if (this.blockTicksPerInstruction !== 1) {
        ticks = Math.max(1, Math.round(ticks * this.blockTicksPerInstruction));
      }
    }
    this.ticks += ticks;
    this.advanceDevices(ticks);
    this.catchUpSignal(ticks);
    return true;
  }

  /** Catch the RSP up by `ticks` CPU ticks at its 2:3 clock ratio, batching
   * pure register/DMEM/branch instructions through `signalLocal` when active. */
  private catchUpSignal(ticks: number): void {
    let phase = this.signalPhase + 2 * ticks;
    const signal = this.memory.signal;
    if ((signal.status & 1) !== 0 || !this.signalStep || this.highLevelTask) {
      this.signalPhase = phase % 3;
      return;
    }
    while (phase >= 3) {
      if ((signal.status & 1) !== 0 || this.highLevelTask) {
        phase %= 3;
        break;
      }
      if (this.signalLocal) {
        const steps = (phase / 3) | 0;
        if (steps >= 2) {
          const ran = this.signalLocal(this.rsp, steps, false, false);
          if (ran > 0) {
            phase -= ran * 3;
            signal.pc = this.rsp.pc;
            this.executionStats.rspRuns++;
            this.executionStats.rspRunInstructions += ran;
            continue;
          }
        }
      }
      phase -= 3;
      this.pendingSignalInstruction = true;
      this.signalPhase = phase;
      this.completeSignalInstruction();
    }
    this.signalPhase = phase;
  }

  /** Play tier: run consecutive compiled blocks without returning to the
   * caller between them. Each block still takes interrupts, advances devices
   * and catches the RSP up at its boundary exactly as `runBlock` does; the
   * chain stops at a guarded idle loop (for `advanceIdle`), at a FullSync
   * (the caller's frame boundary), after `maxTicks`, or where no block runs.
   * Returns false when no block ran. */
  runBlocks(
    blocks: ReadonlyMap<number, Vr4300Block>,
    words: Int32Array,
    ram: DataView,
    idle: ReadonlySet<number> | undefined,
    maxTicks: number,
  ): boolean {
    const cpu = this.cpu,
      control = cpu.control,
      controlRegs = control.registers,
      interrupts = this.memory.interrupts,
      signal = this.memory.signal,
      display = this.memory.display,
      ramBytes = this.memory.ram.bytes.length,
      ramInt32 = this.ramInt32,
      table = this.blocksTableFor(blocks),
      scale = this.blockTicksPerInstruction,
      batch = this.batchDevices,
      stats = this.executionStats,
      start = this.ticks,
      sync = display.fullSyncs;
    let ranAny = false;
    while (!this.pendingSignalInstruction) {
      if (ranAny) {
        if (this.ticks - start >= maxTicks || display.fullSyncs !== sync || idle?.has(cpu.pc)) {
          break;
        }
      } else if (!cpu.canEnterBlock()) {
        break;
      }
      const st0 = controlRegs[12]!;
      if ((st0 & 6) === 0 && (st0 & 0x18) !== 0) {
        break;
      }
      let entered = 0;
      const asserted = interrupts.asserted,
        cause = asserted ? controlRegs[13]! | 0x400 : controlRegs[13]! & ~0x400;
      controlRegs[13] = cause;
      if ((st0 & 7) === 1 && (cause & st0 & 0xff00) !== 0 && cpu.checkInterrupts(asserted)) {
        this.interruptEntries++;
        entered = 1;
      }
      const pc = cpu.pc;
      let block: Vr4300Block | undefined;
      if (pc >= 0x80000000 && pc < 0xc0000000 && (pc & 3) === 0) {
        const phys = pc & 0x1fffffff;
        if (phys < ramBytes) {
          block = table[phys >>> 12]?.[(phys >>> 2) & 1023];
        }
      } else {
        block = blocks.get(pc);
      }
      let ticks = 0;
      if (block) {
        try {
          ticks = block(cpu, words, ram, ramInt32);
        } catch (error) {
          if (!(error instanceof Vr4300Exception)) {
            throw error;
          }
          this.synchronousExceptions++;
          ticks = cpu.blockTicks;
        }
      }
      if (!ticks) {
        if (!entered) {
          break;
        }
        ticks = 1;
      } else {
        stats.blocks++;
        stats.blockInstructions += ticks;
        if (scale !== 1) {
          ticks = Math.max(1, Math.round(ticks * scale));
        }
      }
      this.ticks += ticks;
      if (batch && this.deviceDeadline > ticks && !this.highLevelTask) {
        control.advance(ticks);
        this.deviceTicks += ticks;
        this.deviceDeadline -= ticks;
      } else {
        this.advanceDevices(ticks);
      }
      if ((signal.status & 1) !== 0 || !this.signalStep || this.highLevelTask) {
        this.signalPhase = (this.signalPhase + 2 * ticks) % 3;
      } else {
        this.catchUpSignal(ticks);
      }
      ranAny = true;
    }
    return ranAny;
  }

  /** Coalesce the guarded CPU wait loop only until the next observable
   * clock event. RSP instructions still execute at their original tick;
   * pending interrupts and DMA/PCM/VI events cannot be crossed. */
  advanceIdle(maxTicks = 1000000): number {
    if (this.pendingSignalInstruction || !Number.isSafeInteger(maxTicks) || maxTicks < 1) {
      return 0;
    }
    // Reject ordinary instructions using side-effect-free RDRAM inspection.
    // This is only a candidate filter: the CPU still checks permissions,
    // both instruction words and branch-delay state before any coalescing.
    // Faulting fetches belong to ordinary step(), which delivers the guest
    // exception; this speculative query must not perform a virtual bus read.
    const pc = this.cpu.pc;
    if (pc < 0x80000000 || pc >= 0xc0000000 || pc & 3) {
      return 0;
    }
    const base = (this.cpu.inBranchDelaySlot ? pc - 4 : pc) >>> 0,
      physical = base & 0x1fffffff;
    if (physical + 8 > this.idleWords.byteLength) {
      return 0;
    }

    const branchWord = this.idleWords.getUint32(physical, false);
    if (branchWord !== 0x1000ffff) {
      return 0;
    }
    const slotWord = this.idleWords.getUint32(physical + 4, false);
    if (slotWord !== 0) {
      return 0;
    }
    const status = this.cpu.control.read(12),
      cause = this.cpu.control.read(13);
    if (
      status & 1 &&
      !(status & 6) &&
      (cause & status & 0xff00 || (this.memory.interrupts.asserted && status & 0x400))
    ) {
      return 0;
    }
    if (!this.cpu.canAdvanceIdleLoop(branchWord, slotWord)) {
      return 0;
    }
    if (this.batchDevices) {
      this.flushDevices();
    }
    const active =
      (this.memory.signal.status & 1) === 0 && !!this.signalStep && !this.highLevelTask;
    const event = Math.min(
      this.highLevelTask ? Math.max(1, this.highLevelRemaining) : Infinity,
      this.cpu.control.ticksUntilCompare(),
      this.memory.peripheral.ticksUntilEvent(),
      this.memory.serial.ticksUntilEvent(),
      this.memory.signal.ticksUntilEvent(),
      this.memory.audio.ticksUntilEvent(),
      this.memory.video.ticksUntilInterrupt(),
    );
    // Local RSP operations cannot touch RDRAM, devices or the CPU's wait
    // words. Execute them within a strict event budget, then commit the same
    // elapsed CPU/device time. Branches may choose their original next word;
    // writes, semaphore reads, BREAK and faulting instructions stop the run.
    // Status/DMA/DPC reads stay constant strictly before this event deadline.
    // No CPU/device observation can distinguish this order inside the budget.
    if (active && this.signalLocal) {
      const available = Math.min(maxTicks, 384, event - 1),
        limit = Math.floor((available * 2 + this.signalPhase) / 3);
      if (limit >= 4) {
        const before = this.rsp.instructions,
          count = this.signalLocal(this.rsp, limit, true, true);
        if (
          !Number.isSafeInteger(count) ||
          count < 0 ||
          count > limit ||
          this.rsp.instructions - before !== count
        ) {
          throw new Error('The static RSP run exceeded its instruction/event budget.');
        }
        if (count) {
          const elapsed = Math.ceil((count * 3 - this.signalPhase) / 2);
          if (!this.cpu.advanceIdleLoop(elapsed, branchWord, slotWord)) {
            throw new Error('Local RSP work invalidated the checked CPU wait loop.');
          }
          this.cpu.checkInterrupts(this.memory.interrupts.asserted);
          this.advanceDevices(elapsed);
          this.signalPhase += elapsed * 2 - count * 3;
          this.memory.signal.pc = this.rsp.pc;
          this.ticks += elapsed;
          this.executionStats.rspRuns++;
          this.executionStats.rspRunInstructions += count;
          return elapsed;
        }
      }
    }
    // Only register/private-DMEM work is grouped. No device/control access,
    // branch or BREAK may be inside the span. Stop strictly before
    // the next device event, and require the CPU's wait loop to live in RDRAM
    // so RSP data memory cannot change its instructions.
    if (active && this.signalLinear && (this.cpu.pc & 0x1fffffff) < this.memory.ram.bytes.length) {
      const available = Math.min(maxTicks, 96, event - 1);
      const limit = Math.floor((available * 2 + this.signalPhase) / 3);
      if (limit >= 4) {
        const block = this.signalLinear(this.rsp, limit);
        if (block) {
          if (
            !Number.isSafeInteger(block.instructions) ||
            block.instructions < 4 ||
            block.instructions > limit
          ) {
            throw new Error('The static RSP span exceeds its device-event budget.');
          }
          const elapsed = Math.ceil((block.instructions * 3 - this.signalPhase) / 2);
          if (!this.cpu.advanceIdleLoop(elapsed, branchWord, slotWord)) {
            return 0;
          }
          this.cpu.checkInterrupts(this.memory.interrupts.asserted);
          this.advanceDevices(elapsed);
          block.execute();
          this.executionStats.rspSpans++;
          this.executionStats.rspSpanInstructions += block.instructions;
          this.signalPhase += elapsed * 2 - block.instructions * 3;
          this.memory.signal.pc = this.rsp.pc;
          this.ticks += elapsed;
          return elapsed;
        }
      }
    }
    const ticks = Math.max(
      1,
      Math.min(maxTicks, 1000000, event, active ? Math.ceil((3 - this.signalPhase) / 2) : Infinity),
    );
    if (!this.cpu.advanceIdleLoop(ticks, branchWord, slotWord)) {
      return 0;
    }
    // Ordinary step refreshes the external Cause bit before retiring each
    // instruction. No interrupt is accepted on this checked fast path.
    this.cpu.checkInterrupts(this.memory.interrupts.asserted);
    this.advanceDevices(ticks);
    this.signalPhase += 2 * ticks;
    if (active && this.signalPhase >= 3) {
      this.signalPhase -= 3;
      this.ticks += ticks - 1;
      this.pendingSignalInstruction = true;
      this.completeSignalInstruction();
      this.ticks++;
    } else {
      this.signalPhase %= 3;
      this.ticks += ticks;
    }
    return ticks;
  }

  /** Advance one functional CPU-clock tick. Also used by explicitly paused-CPU
   * device fixtures; it does not retire a CPU instruction by itself. */
  advanceClock(): void {
    if (this.pendingSignalInstruction) {
      this.completeSignalInstruction();
      this.ticks++;
      return;
    }
    this.advanceDevices(1);
    this.signalPhase += 2;
    if (this.signalPhase >= 3) {
      this.signalPhase -= 3;
      if ((this.memory.signal.status & 1) === 0 && this.signalStep && !this.highLevelTask) {
        // A debugger stop or backend gap can interrupt the RSP after the
        // CPU and devices advanced. Retain that exact continuation so resume
        // never executes the CPU twice or skips the pending RSP instruction.
        this.pendingSignalInstruction = true;
        this.completeSignalInstruction();
      }
    }
    this.ticks++;
  }

  /** Keep Count current on every instruction. The other devices advance as
   * a group only up to their earliest event. MMIO and debugger snapshots flush
   * the elapsed time before observing or changing device state. RSP execution
   * still occurs at the original 2:3 clock phase on every ordinary tick. */
  private advanceDevices(ticks: number): void {
    this.advanceDeviceClocks(ticks);
    if (this.highLevelTask) {
      this.highLevelRemaining -= ticks;
      if (this.highLevelRemaining <= 0) {
        this.settleHighLevelTask();
      } else if ((this.memory.signal.status & 0x80) !== 0) {
        this.yieldHighLevelTask();
      }
    }
  }

  private advanceDeviceClocks(ticks: number): void {
    this.cpu.control.advance(ticks);
    if (!this.batchDevices) {
      this.advanceDeviceGroup(ticks);
      return;
    }
    if (this.deviceDeadline <= 0) {
      this.deviceDeadline = Math.min(
        this.memory.peripheral.ticksUntilEvent(),
        this.memory.serial.ticksUntilEvent(),
        this.memory.video.ticksUntilInterrupt(),
        this.memory.audio.ticksUntilEvent(),
        this.memory.signal.ticksUntilEvent(),
      );
    }
    this.deviceTicks += ticks;
    this.deviceDeadline -= ticks;
    if (this.deviceDeadline <= 0) {
      this.flushDevices();
    }
  }

  private flushDevices(): void {
    const ticks = this.deviceTicks;
    // A caller may change registers immediately after this flush.
    this.deviceTicks = 0;
    this.deviceDeadline = 0;
    if (ticks) {
      this.advanceDeviceGroup(ticks);
    }
  }

  private advanceDeviceGroup(ticks: number): void {
    this.memory.peripheral.advance(ticks);
    this.memory.serial.advance(ticks);
    this.memory.video.advance(ticks);
    this.memory.audio.advance(ticks);
    this.memory.signal.advance(ticks);
    this.executionStats.deviceBatches++;
  }

  private completeSignalInstruction(): void {
    if (!this.signalStep) {
      throw new Error('Install the RSP program before resuming its pending instruction.');
    }
    this.signalStep(this.rsp);
    this.memory.signal.pc = this.rsp.pc;
    this.pendingSignalInstruction = false;
  }

  snapshot() {
    this.settleHighLevelTask();
    if (this.batchDevices) {
      this.flushDevices();
    }
    return {
      cpu: this.cpu.snapshot(),
      devices: this.memory.snapshot(),
      ticks: this.ticks,
      interruptEntries: this.interruptEntries,
      synchronousExceptions: this.synchronousExceptions,
      rsp: this.rsp.snapshot(),
      signalPhase: this.signalPhase,
      pendingSignalInstruction: this.pendingSignalInstruction,
      yieldedDelivered: this.yieldedDelivered,
    };
  }
  /** Restore architectural/device state after installing matching cartridge,
   * EEPROM, RDRAM and SP bytes. Execution callbacks remain caller-owned. */
  restore(state: ReturnType<N64System['snapshot']>): void {
    this.yieldedTask = undefined;
    this.highLevelTask = undefined;
    this.highLevelRemaining = 0;
    this.deviceTicks = 0;
    this.deviceDeadline = 0;
    this.cpu.restore(state.cpu);
    this.rsp.restore(state.rsp);
    this.memory.restore(state.devices);
    this.ticks = state.ticks;
    this.interruptEntries = state.interruptEntries;
    this.synchronousExceptions = state.synchronousExceptions;
    this.signalPhase = state.signalPhase;
    this.pendingSignalInstruction = state.pendingSignalInstruction;
    this.yieldedDelivered = state.yieldedDelivered ?? false;
  }
}
