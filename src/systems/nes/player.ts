import { Diagnostic } from '../../contracts.js';
import { Machine } from '../../runtime/mos6502.js';
import { FrameClock, type RecoveryGap } from '../../runtime/frame.js';
import type { DeskPixelInfo } from '../../web/desk/types.js';
import { NesSystemBus, type NesLaunch } from './system.js';
import { NesAudio } from './apu-audio.js';

export interface NesControls {
  buttons: number;
}
export interface RecordedNesControls extends NesControls {
  frame: number;
}
/** NES input is sampled at the original $4016 strobe. Rendering and NMI timing
 * belong to the machine, while the same frame clock also paces C64 execution. */
export class NesPlayer {
  readonly bus: NesSystemBus;
  readonly machine: Machine;
  readonly display;
  readonly inputs: RecordedNesControls[] = [];
  controlFrames = 0;
  outcome: undefined;
  gap: RecoveryGap | undefined;
  private lastInput = -1;
  readonly clock: FrameClock;
  private audio: NesAudio | undefined;
  constructor(
    launch: NesLaunch,
    readonly step: (machine: Machine) => void,
    input: (frame: number, player: NesPlayer) => NesControls,
    captureDisplay = true,
  ) {
    this.bus = new NesSystemBus(launch, captureDisplay);
    this.machine = new Machine(this.bus);
    this.display = this.bus.ppu;
    this.machine.pc = this.bus.peek(0xfffc) | (this.bus.peek(0xfffd) << 8);
    this.machine.cycles = 7;
    this.bus.advanceTo(7);
    this.clock = new FrameClock(7);
    this.bus.onControllerLatch = () => {
      const next = input(++this.controlFrames, this).buttons;
      if (!Number.isInteger(next) || next < 0 || next > 255) {
        throw new Diagnostic('NES_INPUT', 'Controller state must be an eight-bit value.');
      }
      this.bus.pad1 = next;
      if (next !== this.lastInput) {
        this.inputs.push({ frame: this.controlFrames, buttons: next });
      }
      this.lastInput = next;
    };
  }
  boundary(): boolean {
    return this.bus.boundary(this.machine);
  }
  advanceFrame(): void {
    this.runFrame();
  }
  /** ROM Desk: continue the current frame, pausing before the boundary
   * service or instruction for which `stop` returns true. */
  runFrame(stop?: (machine: Machine) => boolean): boolean {
    return this.clock.advance(this, this.bus.timing.frameCycles, undefined, stop);
  }
  /** Side-effect-free CPU read; device registers are not read. */
  peek(address: number): number | undefined {
    try {
      return this.bus.peek(address & 0xffff);
    } catch {
      return undefined;
    }
  }
  /** Address-space identity of `address`: RAM, or the PRG bank mapped there. */
  identity(address: number): string {
    if (address < 0x2000) {
      return 'internal RAM';
    }
    if (address < 0x8000) {
      return address >= 0x6000 ? 'cartridge RAM' : 'device registers';
    }
    const offset = this.bus.cartridge.prgOffset(address);
    const bankSize = this.bus.cartridge.data.mapper === 4 ? 8192 : 16384;
    const hex = offset.toString(16).padStart(5, '0').toUpperCase();
    return `PRG bank ${Math.floor(offset / bankSize)} · ROM offset $${hex}`;
  }
  enableAudio(sampleRate: number): void {
    if (this.audio?.sampleRate === sampleRate) {
      return;
    }
    this.audio = new NesAudio(this.bus.apu, sampleRate);
    this.bus.apu.onClock = this.audio.tick;
  }
  takeAudio(): Float32Array {
    return this.audio?.take() ?? new Float32Array();
  }
  /** In-memory rewind snapshot for ROM Desk. */
  snapshot() {
    return {
      bus: this.bus.snapshot(),
      cpu: this.machine.snapshot(),
      clock: this.clock.snapshot(),
      pixels: this.display.pixels.slice(),
      controlFrames: this.controlFrames,
      lastInput: this.lastInput,
      gap: this.gap ? { ...this.gap } : undefined,
    };
  }
  restore(state: ReturnType<NesPlayer['snapshot']>): void {
    this.bus.restore(state.bus);
    Object.assign(this.machine, state.cpu);
    this.clock.restore(state.clock);
    this.display.pixels.set(state.pixels);
    this.controlFrames = state.controlFrames;
    this.lastInput = state.lastInput;
    this.gap = state.gap ? { ...state.gap } : undefined;
  }
  /** Click-a-Pixel Archaeology for NES PPU (256×240). */
  inspectPixel(x: number, y: number): DeskPixelInfo | undefined {
    const width = 256;
    const height = 240;
    if (x < 0 || y < 0 || x >= width || y >= height) {
      return undefined;
    }
    const ppu = this.display;
    const idx = (y * width + x) * 4;
    const r = ppu.pixels[idx] ?? 0;
    const g = ppu.pixels[idx + 1] ?? 0;
    const b = ppu.pixels[idx + 2] ?? 0;
    const a = ppu.pixels[idx + 3] ?? 255;
    const hex2 = (v: number) => (v & 0xff).toString(16).toUpperCase().padStart(2, '0');
    const hex4 = (v: number) => (v & 0xffff).toString(16).toUpperCase().padStart(4, '0');
    const hexColor = `#${hex2(r)}${hex2(g)}${hex2(b)}`;
    const scrollX = ((ppu.t & 0x1f) << 3) | (ppu.fineX & 7) | (ppu.t & 0x400 ? 256 : 0);
    const scrollY =
      (((ppu.t >>> 5) & 0x1f) << 3) | ((ppu.t >>> 12) & 7) | (ppu.t & 0x800 ? 240 : 0);
    const sx = (x + scrollX) % 512;
    const sy = (y + scrollY) % 480;
    const nt = (sy >= 240 ? 2 : 0) | (sx >= 256 ? 1 : 0);
    const tx = (sx & 255) >>> 3;
    const ty = (sy % 240) >>> 3;
    const ntAddr = 0x2000 + nt * 0x400 + ty * 32 + tx;
    const ntOff = this.bus.cartridge.ntBase[nt]! + ty * 32 + tx;
    const tileId = ppu.nametables[ntOff] ?? 0;
    const attrAddr = 0x2000 + nt * 0x400 + 0x3c0 + ((ty >>> 2) << 3) + (tx >>> 2);
    const attrByte =
      ppu.nametables[this.bus.cartridge.ntBase[nt]! + 0x3c0 + ((ty >>> 2) << 3) + (tx >>> 2)] ?? 0;
    const attrShift = ((ty & 2) << 1) | (tx & 2);
    const bgPal = (attrByte >>> attrShift) & 3;
    const bgTable = ppu.ctrl & 16 ? '$1000' : '$0000';
    const sprHeight = ppu.ctrl & 32 ? 16 : 8;
    const hits: string[] = [];
    for (let sp = 0; sp < 64 && hits.length < 4; sp++) {
      const base = sp * 4;
      const top = ppu.oam[base]! + 1;
      const left = ppu.oam[base + 3]!;
      if (x >= left && x < left + 8 && y >= top && y < top + sprHeight) {
        const spTile = ppu.oam[base + 1]!;
        const spPal = ppu.oam[base + 2]! & 3;
        hits.push(`#${sp} (tile $${hex2(spTile)}, pal ${spPal})`);
      }
    }
    return {
      x,
      y,
      width,
      height,
      rgba: [r, g, b, a],
      hex: hexColor,
      summary: `NES PPU · NT $${hex4(ntAddr)} tile $${hex2(tileId)} (pal ${bgPal})`,
      details: [
        { name: 'Coordinates', value: `(${x}, ${y}) · scroll (${sx}, ${sy})` },
        { name: 'RGB', value: `${hexColor} (${r}, ${g}, ${b})` },
        {
          name: 'PPUCTRL / MASK',
          value: `$${hex2(ppu.ctrl)} / $${hex2(ppu.mask)} · BG ${bgTable}`,
        },
        {
          name: 'Nametable tile',
          value: `$${hex4(ntAddr)} = $${hex2(tileId)} · attr $${hex4(attrAddr)} (pal ${bgPal})`,
        },
        { name: 'Backdrop color', value: `Palette $3F00 = $${hex2(ppu.palette[0] ?? 0)}` },
        { name: 'OAM sprites', value: hits.length ? hits.join(', ') : 'None' },
      ],
      memory: { space: 'cpu', address: 0x0200, label: 'Jump to OAM shadow RAM ($0200)' },
    };
  }
}
export function replayNesControls(recording: readonly RecordedNesControls[]) {
  let index = 0,
    buttons = 0;
  return (frame: number): NesControls => {
    while (index < recording.length && recording[index]!.frame <= frame) {
      buttons = recording[index++]!.buttons;
    }
    return { buttons };
  };
}
