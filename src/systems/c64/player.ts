import { FrameClock, type RecoveryGap } from '../../runtime/frame.js';
import { type Machine } from '../../runtime/mos6502.js';
import type { DeskPixelInfo } from '../../web/desk/types.js';
import { C64_DISPLAY_HEIGHT, C64_DISPLAY_WIDTH, C64_PAL_FRAME_CYCLES } from './hardware.js';
import { captureC64, restoreC64, type C64Checkpoint } from './snapshot.js';
import { C64RasterDisplay } from './raster.js';
import type { C64SystemBus } from './system.js';
import { SidAudio } from './sid-audio.js';

export interface C64PlayerHooks<Input, Result> {
  /** Observed PC where controls are sampled. When omitted, controls are sampled
   * once per video frame boundary (after frame 0 starts and each completed frame). */
  controlAddress?: number;
  logicAddress?: number;
  applyInput(bus: C64SystemBus, input: Input): void;
  result?(machine: Machine): Result | undefined;
}
export type { RecoveryGap } from '../../runtime/frame.js';

/** Shared static execution, input recording, PAL frame pacing and raster capture.
 * Titles supply observed input/logic boundaries and interpret their own state.
 * The delivered runtime never decodes or compiles a missing instruction. */
export class C64Player<Input, Result = never> {
  readonly bus;
  readonly machine;
  readonly display;
  readonly inputs: (Input & { frame: number })[] = [];
  controlFrames = 0;
  logicTicks = 0;
  outcome: Result | undefined;
  gap: RecoveryGap | undefined;
  readonly clock: FrameClock;
  private current: string | undefined;
  private lastControlDisplayFrame = -1;
  private sound: SidAudio | undefined;
  constructor(
    checkpoint: C64Checkpoint,
    readonly step: (machine: Machine) => void,
    readonly input: (frame: number, player: C64Player<Input, Result>) => Input,
    readonly hooks: C64PlayerHooks<Input, Result>,
    readonly captureDisplay = true,
  ) {
    const { bus, machine } = restoreC64(checkpoint);
    this.bus = bus;
    this.machine = machine;
    this.display = new C64RasterDisplay(bus, captureDisplay);
    this.clock = new FrameClock(machine.cycles);
    bus.cpuCycle = (cycle, write) => {
      let current = cycle;
      bus.advanceTo(current);
      this.display.capture(bus);
      while (!write && this.display.cpuReadBlocked(bus)) {
        bus.advanceTo(++current);
        this.display.capture(bus);
      }
      return current - cycle;
    };
  }
  private sampleInput(): void {
    const next = this.input(++this.controlFrames, this),
      serialized = JSON.stringify(next);
    if (serialized !== this.current) {
      this.inputs.push({ frame: this.controlFrames, ...next });
    }
    this.current = serialized;
    this.hooks.applyInput(this.bus, next);
  }
  boundary(): boolean {
    const s = this.machine;
    if (s.pc === this.hooks.logicAddress) {
      this.logicTicks++;
    }
    if (this.hooks.controlAddress !== undefined) {
      if (s.pc === this.hooks.controlAddress) {
        this.sampleInput();
      }
    } else if (this.display.frames > this.lastControlDisplayFrame) {
      this.lastControlDisplayFrame = this.display.frames;
      this.sampleInput();
    }
    this.bus.advanceTo(s.cycles);
    this.display.capture(this.bus);
    const serviced = this.bus.boundary(s);
    return serviced;
  }
  enableAudio(sampleRate: number): void {
    if (this.sound) {
      return;
    }
    this.sound = new SidAudio(this.bus.sid, this.bus.clock, sampleRate);
    this.bus.sidWriteObserver = (register, value, cycle) =>
      this.sound!.write(register, value, cycle);
  }
  takeAudio(): Float32Array {
    if (!this.sound) {
      return new Float32Array();
    }
    this.sound.advanceTo(this.bus.clock);
    return this.sound.take();
  }
  advanceFrame(): void {
    this.runFrame();
  }
  /** ROM Desk: continue the current frame, pausing before the boundary
   * service or instruction for which `stop` returns true. */
  runFrame(stop?: (machine: Machine) => boolean): boolean {
    return this.clock.advance(
      this,
      C64_PAL_FRAME_CYCLES,
      () => this.hooks.result?.(this.machine),
      stop,
    );
  }
  /** Side-effect-free CPU read; device registers are not read. */
  peek(address: number): number | undefined {
    try {
      return this.bus.peek(address & 0xffff);
    } catch {
      return undefined;
    }
  }
  /** Address-space identity of `address` under the current processor port. */
  identity(address: number): string {
    const port = this.bus.bytes[1]!;
    const region =
      address >= 0xe000 && port & 2
        ? 'KERNAL ROM'
        : address >= 0xa000 && address < 0xc000 && (port & 3) === 3
          ? 'BASIC ROM'
          : address >= 0xd000 && address < 0xe000 && port & 3
            ? port & 4
              ? 'I/O'
              : 'character ROM'
            : 'RAM';
    const hex = port.toString(16).padStart(2, '0').toUpperCase();
    return `${region} · port $01=$${hex} · code epoch ${this.bus.epoch}`;
  }
  /** In-memory rewind snapshot for ROM Desk. */
  snapshot() {
    return {
      checkpoint: captureC64(this.bus, this.machine),
      display: this.display.snapshot(),
      clock: this.clock.snapshot(),
      controlFrames: this.controlFrames,
      lastControlDisplayFrame: this.lastControlDisplayFrame,
      logicTicks: this.logicTicks,
      outcome: this.outcome,
      gap: this.gap ? { ...this.gap } : undefined,
      epoch: this.bus.epoch,
    };
  }
  restore(state: ReturnType<C64Player<Input, Result>['snapshot']>): void {
    const cp = state.checkpoint;
    this.bus.bytes.set(cp.ram);
    this.bus.known.set(cp.known);
    Object.assign(this.machine, cp.cpu);
    Object.assign(this.bus.vic, {
      cycles: cp.vic.cycles,
      rasterCompare: cp.vic.rasterCompare,
      irqFlags: cp.vic.irqFlags,
      irqMask: cp.vic.irqMask,
      spriteCollision: cp.vic.spriteCollision ?? 0,
      backgroundCollision: cp.vic.backgroundCollision ?? 0,
    });
    this.bus.vic.registers.set(cp.vic.registers);
    for (const [cia, data] of [
      [this.bus.cia1, cp.cia1],
      [this.bus.cia2, cp.cia2],
    ] as const) {
      cia.registers.set(data.registers);
      Object.assign(cia.a, data.a);
      Object.assign(cia.b, data.b);
      cia.pending = data.pending;
      cia.mask = data.mask;
      cia.inputA = data.inputA;
      cia.inputB = data.inputB;
      cia.space = data.space;
      cia.pressedKeys.clear();
      for (const key of data.pressedKeys) {
        cia.pressedKeys.add(key);
      }
    }
    this.bus.colour.set(cp.colour);
    this.bus.sid.set(cp.sid);
    this.bus.clock = cp.clock;
    this.bus.sidBusValue = cp.sidBusValue;
    this.bus.sidWriteCount = cp.sidWriteCount;
    this.bus.irqEntries = cp.irqEntries;
    this.bus.defaultIrqCalls = cp.defaultIrqCalls;
    this.bus.nmiLine = Boolean(cp.nmiLine);
    if (cp.voice3) {
      Object.assign(this.bus.voice3, cp.voice3);
    } else {
      Object.assign(this.bus.voice3, {
        phase: 0,
        noise: 0x7fffff,
        envelope: 0,
        stage: 'attack',
        gate: false,
        cycle: 0,
      });
    }
    this.bus.epoch = state.epoch;
    this.display.restore(state.display);
    this.clock.restore(state.clock);
    this.controlFrames = state.controlFrames;
    this.lastControlDisplayFrame = state.lastControlDisplayFrame;
    this.logicTicks = state.logicTicks;
    this.outcome = state.outcome;
    this.gap = state.gap ? { ...state.gap } : undefined;
  }
  /** Click-a-Pixel Archaeology for C64 VIC-II (320×200 active area). */
  inspectPixel(x: number, y: number): DeskPixelInfo | undefined {
    const width = C64_DISPLAY_WIDTH;
    const height = C64_DISPLAY_HEIGHT;
    if (x < 0 || y < 0 || x >= width || y >= height) {
      return undefined;
    }
    const idx = (y * width + x) * 4;
    const r = this.display.pixels[idx] ?? 0;
    const g = this.display.pixels[idx + 1] ?? 0;
    const b = this.display.pixels[idx + 2] ?? 0;
    const a = this.display.pixels[idx + 3] ?? 255;
    const hex2 = (v: number) => (v & 0xff).toString(16).toUpperCase().padStart(2, '0');
    const hex4 = (v: number) => (v & 0xffff).toString(16).toUpperCase().padStart(4, '0');
    const reg = this.bus.vic.registers;
    const bank = (~this.bus.cia2.read(0) & 3) * 0x4000;
    const screenBase = bank + ((reg[0x18]! & 0xf0) << 6);
    const bitmapMode = (reg[0x11]! & 0x20) !== 0;
    const multicolor = (reg[0x16]! & 0x10) !== 0;
    const ecm = (reg[0x11]! & 0x40) !== 0;
    const mode = bitmapMode
      ? multicolor
        ? 'Multicolor bitmap'
        : 'Standard bitmap'
      : ecm
        ? 'Extended color text'
        : multicolor
          ? 'Multicolor text'
          : 'Standard text';
    const col = x >> 3;
    const row = y >> 3;
    const cell = row * 40 + col;
    const screenAddr = (screenBase + cell) & 0xffff;
    const screenByte = this.bus.bytes[screenAddr] ?? 0;
    const colourVal = (this.bus.colour[cell] ?? 0) & 0x0f;
    const dataAddr = bitmapMode
      ? (bank + ((reg[0x18]! & 0x08) << 10) + cell * 8 + (y & 7)) & 0xffff
      : (bank + ((reg[0x18]! & 0x0e) << 10) + screenByte * 8 + (y & 7)) & 0xffff;
    const enabled = reg[0x15]!;
    const msbX = reg[0x10]!;
    const expX = reg[0x1d]!;
    const expY = reg[0x17]!;
    const hits: string[] = [];
    for (let sp = 0; sp < 8; sp++) {
      if (!(enabled & (1 << sp))) {
        continue;
      }
      const sx = (reg[sp * 2]! | (msbX & (1 << sp) ? 256 : 0)) - 24;
      const sy = reg[sp * 2 + 1]! - 50;
      const sw = expX & (1 << sp) ? 48 : 24;
      const sh = expY & (1 << sp) ? 42 : 21;
      if (x >= sx && x < sx + sw && y >= sy && y < sy + sh) {
        const ptr = this.bus.bytes[(screenBase + 0x3f8 + sp) & 0xffff] ?? 0;
        hits.push(`#${sp} (ptr $${hex2(ptr)})`);
      }
    }
    const hexColor = `#${hex2(r)}${hex2(g)}${hex2(b)}`;
    return {
      x,
      y,
      width,
      height,
      rgba: [r, g, b, a],
      hex: hexColor,
      summary: `VIC-II ${mode} · cell (${col}, ${row}) · Screen $${hex4(screenAddr)}`,
      details: [
        { name: 'Coordinates', value: `(${x}, ${y}) · tile (${col}, ${row})` },
        { name: 'RGB', value: `${hexColor} (${r}, ${g}, ${b})` },
        {
          name: 'VIC-II mode',
          value: `${mode} ($D011=$${hex2(reg[0x11]!)}, $D016=$${hex2(reg[0x16]!)})`,
        },
        { name: 'VIC bank', value: `$${hex4(bank)} (screen $${hex4(screenBase)})` },
        { name: 'Screen RAM', value: `$${hex4(screenAddr)} = $${hex2(screenByte)}` },
        {
          name: 'Color RAM',
          value: `$${hex4(0xd800 + cell)} = $${colourVal.toString(16).toUpperCase()}`,
        },
        {
          name: bitmapMode ? 'Bitmap byte' : 'Glyph byte',
          value: `$${hex4(dataAddr)} = $${hex2(this.bus.bytes[dataAddr] ?? 0)}`,
        },
        { name: 'Sprites at pixel', value: hits.length ? hits.join(', ') : 'None' },
      ],
      memory: {
        space: 'cpu',
        address: screenAddr,
        label: `Jump to Screen RAM $${hex4(screenAddr)}`,
      },
    };
  }
}
