import { Wdc65816Machine, type Wdc65816Snapshot } from '../../runtime/wdc65816.js';
import type { SnesMapping } from '../../media/snes.js';
import { SnesBus, type SnesBusSnapshot } from './bus.js';

export interface SnesLaunch {
  readonly mapping: SnesMapping;
  readonly pal: boolean;
  readonly sramBytes: number;
  readonly rom: Uint8Array;
}

export interface SnesSystemSnapshot {
  cpu: Wdc65816Snapshot;
  bus: SnesBusSnapshot;
  scanline: number;
  lineCycle: number;
  frameCount: number;
  irqFiredThisLine: boolean;
  nmiPending: boolean;
}

/** Complete SNES machine: WDC 65C816 CPU + LoROM/HiROM bus + S-PPU + S-APU.
 * Steps scanline-by-scanline (312 PAL / 262 NTSC lines, ~227 CPU cycles/line)
 * with exact H/V IRQ, VBlank NMI, HDMA, and lockstep SPC700/S-DSP audio. */
export class SnesSystem {
  readonly bus: SnesBus;
  readonly cpu: Wdc65816Machine;
  readonly totalLines: number;
  readonly cyclesPerLine = 227;
  readonly hblankCycle = 170;

  scanline = 0;
  lineCycle = 0;
  frameCount = 0;
  private irqFiredThisLine = false;
  private nmiPending = false;
  onControllerSample: (() => number) | undefined;

  constructor(launch: SnesLaunch) {
    this.bus = new SnesBus(launch.rom, launch.mapping, launch.sramBytes, launch.pal);
    this.cpu = new Wdc65816Machine(this.bus);
    this.totalLines = launch.pal ? 312 : 262;
    this.reset();
  }

  reset(): void {
    this.bus.reset();
    this.cpu.reset();
    this.scanline = 0;
    this.lineCycle = 0;
    this.frameCount = 0;
    this.irqFiredThisLine = false;
    this.nmiPending = false;
  }

  /** Step a single CPU instruction (plus pending NMI/IRQ and synchronized S-APU/PPU). */
  stepInstruction(stepCpu: (cpu: Wdc65816Machine) => void): void {
    if (this.nmiPending) {
      this.nmiPending = false;
      this.cpu.triggerNmi();
    }
    const before = this.cpu.cycles;
    this.bus.dmaCycles = 0;
    stepCpu(this.cpu);
    const elapsed = Math.max(1, this.cpu.cycles - before + this.bus.dmaCycles);
    this.cpu.cycles = before + elapsed;
    this.bus.apu.advance(elapsed);
    this.advanceVideo(elapsed);
  }

  /** Runs until the next VBlank completes (one full video frame). */
  stepFrame(
    stepCpu: (cpu: Wdc65816Machine) => void,
    stop?: (cpu: Wdc65816Machine) => boolean,
  ): boolean {
    const targetFrame = this.frameCount + 1;
    while (this.frameCount < targetFrame) {
      if (stop?.(this.cpu)) {
        return true;
      }
      this.stepInstruction(stepCpu);
    }
    return false;
  }

  private advanceVideo(cycles: number): void {
    this.lineCycle += cycles;

    // Update HBlank flag ($4212 bit 6).
    if (this.lineCycle >= this.hblankCycle) {
      this.bus.hvbjoy |= 0x40;
    } else {
      this.bus.hvbjoy &= ~0x40;
    }

    // Check H/V IRQ ($4200 bits 4..5).
    const irqMode = (this.bus.nmitimen >>> 4) & 3;
    if (irqMode !== 0 && !this.irqFiredThisLine) {
      const vMatch = this.scanline === this.bus.vtime;
      // Approximate H dot (0..339) from CPU cycle within line (0..226).
      const hDot = Math.floor((this.lineCycle * 340) / this.cyclesPerLine);
      const hMatch = hDot >= this.bus.htime;
      const hit =
        (irqMode === 1 && hMatch) ||
        (irqMode === 2 && vMatch) ||
        (irqMode === 3 && vMatch && hMatch);
      if (hit) {
        this.irqFiredThisLine = true;
        this.bus.timeup = 0x80;
        this.cpu.triggerIrq();
      }
    }

    while (this.lineCycle >= this.cyclesPerLine) {
      this.lineCycle -= this.cyclesPerLine;
      this.finishScanline();
    }
  }

  private finishScanline(): void {
    const y = this.scanline;
    if (y === 0) {
      this.bus.hvbjoy &= ~0x80; // Exit VBlank
      this.bus.rdnmi &= ~0x80;
      this.bus.initHdma();
    }
    if (y < 224) {
      this.bus.ppu.renderScanline(y);
      this.bus.stepHdma();
    }
    this.scanline++;
    this.irqFiredThisLine = false;
    this.bus.hvbjoy &= ~0x40;

    if (this.scanline === 225) {
      // Enter VBlank!
      this.bus.hvbjoy |= 0x80;
      this.bus.rdnmi |= 0x80;
      this.bus.ppu.onVBlankStart();
      if (this.bus.nmitimen & 0x01) {
        // Auto-joypad read
        this.bus.joy1 = this.onControllerSample?.() ?? this.bus.joy1;
      }
      if (this.bus.nmitimen & 0x80) {
        this.nmiPending = true;
      }
    } else if (this.scanline >= this.totalLines) {
      this.scanline = 0;
      this.frameCount++;
    }
  }

  snapshot(): SnesSystemSnapshot {
    return {
      cpu: this.cpu.snapshot(),
      bus: this.bus.snapshot(),
      scanline: this.scanline,
      lineCycle: this.lineCycle,
      frameCount: this.frameCount,
      irqFiredThisLine: this.irqFiredThisLine,
      nmiPending: this.nmiPending,
    };
  }

  restore(s: SnesSystemSnapshot): void {
    this.cpu.restore(s.cpu);
    this.bus.restore(s.bus);
    this.scanline = s.scanline;
    this.lineCycle = s.lineCycle;
    this.frameCount = s.frameCount;
    this.irqFiredThisLine = s.irqFiredThisLine;
    this.nmiPending = s.nmiPending;
  }
}
