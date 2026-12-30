import type { SourceObservation } from '../contracts.js';
import type { SnesMapping } from '../media/snes.js';
import type { Wdc65816Machine } from '../runtime/wdc65816.js';
import {
  decodeWdc65816,
  executeWdc65816,
  liftWdc65816Pages,
  type Wdc65816Instruction,
} from './wdc65816.js';

/** Build-time recovery for WDC 65C816 (Super NES). Keeps observed execution
 * strictly separate from the conservative static ROM coverage envelope, and
 * emits guarded static JavaScript/TypeScript page modules. */
export class SnesRecovery {
  private readonly instructions = new Map<string, Wdc65816Instruction>();
  private readonly observed = new Map<string, SourceObservation>();

  readonly stepCpu = (machine: Wdc65816Machine): void => {
    if (machine.stopped || machine.waiting) {
      machine.cycles += 2;
      return;
    }
    const addr = machine.pc24;
    const m8 = machine.m8;
    const x8 = machine.x8;
    const mx = (m8 ? 2 : 0) | (x8 ? 1 : 0);
    const opcode = machine.read(addr);
    const key = `${addr}:${opcode}`;
    let obs = this.observed.get(key);
    if (!obs) {
      const decoded = decodeWdc65816((a) => machine.read(a), addr, m8, x8);
      this.instructions.set(key, decoded);
      const pageHex = (((addr >>> 12) << 12) >>> 0).toString(16).padStart(6, '0');
      obs = {
        sourceFile: `pages/${pageHex}.ts`,
        address: addr,
        opcode,
        bytes: [...decoded.bytes],
        assembly: decoded.text,
        firstInstruction: machine.instructions,
        visits: 0,
        provenance: { space: `wdc65816-mx${mx}` },
      };
      this.observed.set(key, obs);
    }
    obs.visits++;
    executeWdc65816(machine);
  };

  /** Conservative static control-flow sweep from observed addresses and
   * hardware vectors, tracking M/X width flags across branches, REP/SEP,
   * JSR/JSL, and JMP/JML so unvisited gameplay paths are statically lowered
   * without marking them as observed execution. */
  includeStaticReachable(
    readByte: (address: number) => number,
    extraSeeds: readonly { address: number; m8: boolean; x8: boolean }[] = [],
    mapping: SnesMapping = 'lorom',
  ): void {
    const queue: { address: number; m8: boolean; x8: boolean }[] = [];
    const visited = new Set<string>();
    const isRomAddress = (bank: number, off: number): boolean => {
      if (bank === 0x7e || bank === 0x7f) {
        return false;
      }
      if (mapping === 'hirom') {
        const low = bank & 0x7f;
        return low >= 0x40 || off >= 0x8000;
      }
      return off >= 0x8000;
    };
    const enqueue = (address: number, m8: boolean, x8: boolean) => {
      const a = address & 0xffffff;
      const bank = a >>> 16;
      const off = a & 0xffff;
      if (!isRomAddress(bank, off)) {
        return;
      }
      const mx = (m8 ? 2 : 0) | (x8 ? 1 : 0);
      const vKey = `${a}:${mx}`;
      if (visited.has(vKey)) {
        return;
      }
      visited.add(vKey);
      queue.push({ address: a, m8, x8 });
    };

    for (const inst of this.instructions.values()) {
      enqueue(inst.address, (inst.flagsMX & 2) !== 0, (inst.flagsMX & 1) !== 0);
    }
    for (const seed of extraSeeds) {
      enqueue(seed.address, seed.m8, seed.x8);
    }

    while (queue.length > 0) {
      const item = queue.pop()!;
      const inst = decodeWdc65816(readByte, item.address, item.m8, item.x8);
      const key = `${inst.address}:${inst.opcode}`;
      if (!this.instructions.has(key)) {
        this.instructions.set(key, inst);
      }

      const bank = inst.address & 0xff0000;
      const pc = inst.address & 0xffff;
      const nextPc = (pc + inst.bytes.length) & 0xffff;
      const nextAddr = bank | nextPc;
      let nextM = item.m8;
      let nextX = item.x8;

      if (inst.mnemonic === 'REP') {
        const imm = inst.bytes[1]!;
        if (imm & 0x20) {
          nextM = false;
        }
        if (imm & 0x10) {
          nextX = false;
        }
      } else if (inst.mnemonic === 'SEP') {
        const imm = inst.bytes[1]!;
        if (imm & 0x20) {
          nextM = true;
        }
        if (imm & 0x10) {
          nextX = true;
        }
      } else if (inst.mnemonic === 'PLP') {
        // PLP can restore any M/X combination; explore both M and X variants conservatively.
        enqueue(nextAddr, true, true);
        enqueue(nextAddr, false, true);
        enqueue(nextAddr, true, false);
        enqueue(nextAddr, false, false);
        continue;
      }

      if (inst.mode === 'rel8') {
        const target = bank | ((nextPc + ((inst.bytes[1]! << 24) >> 24)) & 0xffff);
        enqueue(target, nextM, nextX);
        if (inst.mnemonic !== 'BRA') {
          enqueue(nextAddr, nextM, nextX);
        }
      } else if (inst.mode === 'rel16') {
        const w16 = inst.bytes[1]! | (inst.bytes[2]! << 8);
        const target = bank | ((nextPc + ((w16 << 16) >> 16)) & 0xffff);
        enqueue(target, nextM, nextX);
        if (inst.mnemonic !== 'BRL') {
          enqueue(nextAddr, nextM, nextX);
        }
      } else if (inst.mnemonic === 'JMP') {
        if (inst.mode === 'abs') {
          enqueue(bank | inst.bytes[1]! | (inst.bytes[2]! << 8), nextM, nextX);
        }
      } else if (inst.mnemonic === 'JML') {
        if (inst.mode === 'long') {
          enqueue(inst.bytes[1]! | (inst.bytes[2]! << 8) | (inst.bytes[3]! << 16), nextM, nextX);
        }
      } else if (inst.mnemonic === 'JSR') {
        if (inst.mode === 'abs') {
          enqueue(bank | inst.bytes[1]! | (inst.bytes[2]! << 8), nextM, nextX);
        }
        // Callee may return in same or altered M/X; enqueue same M/X and common 8-bit fallback.
        enqueue(nextAddr, nextM, nextX);
      } else if (inst.mnemonic === 'JSL') {
        enqueue(inst.bytes[1]! | (inst.bytes[2]! << 8) | (inst.bytes[3]! << 16), nextM, nextX);
        enqueue(nextAddr, nextM, nextX);
      } else if (
        inst.mnemonic === 'RTS' ||
        inst.mnemonic === 'RTL' ||
        inst.mnemonic === 'RTI' ||
        inst.mnemonic === 'STP' ||
        inst.mnemonic === 'BRK'
      ) {
        // Control leaves linear path.
      } else {
        enqueue(nextAddr, nextM, nextX);
      }
    }
  }

  /** Conservative coverage envelope: statically lowers every byte offset in the
   * declared ROM code banks so indirect jump tables (e.g. game modes and entity
   * AI tables) never hit uncompiled instructions. For LoROM and HiROM mirror
   * banks ($00-$3F, $80-$BF) this covers $8000-$FFFF; for HiROM full banks
   * ($40-$7D, $C0-$FF) it covers $0000-$FFFF. Unvisited offsets remain separate
   * from observed execution in Learn. */
  includeCodeBanks(
    readByte: (address: number) => number,
    banks: readonly number[],
    mapping: SnesMapping = 'lorom',
  ): void {
    for (const rawBank of banks) {
      const bank = rawBank & 0xff;
      if (bank === 0x7e || bank === 0x7f) {
        continue;
      }
      const startOff = mapping === 'hirom' && (bank & 0x7f) >= 0x40 ? 0x0000 : 0x8000;
      const base = bank << 16;
      for (let off = startOff; off <= 0xffff; off++) {
        const addr = base | off;
        const opcode = readByte(addr) & 0xff;
        const key = `${addr}:${opcode}`;
        if (!this.instructions.has(key)) {
          this.instructions.set(key, decodeWdc65816(readByte, addr, true, true));
        }
      }
    }
  }

  includeLoRomCodeBanks(readByte: (address: number) => number, banks: readonly number[]): void {
    this.includeCodeBanks(readByte, banks, 'lorom');
  }

  observedList(): SourceObservation[] {
    return [...this.observed.values()].sort((a, b) => a.address - b.address || a.opcode - b.opcode);
  }

  instructionList(): Wdc65816Instruction[] {
    return [...this.instructions.values()].sort(
      (a, b) => a.address - b.address || a.flagsMX - b.flagsMX || a.opcode - b.opcode,
    );
  }

  liftPages() {
    return liftWdc65816Pages(this.instructionList());
  }
}
