import type { BrowserControls } from '../../runtime/controls.js';
import { Wdc65816Gap, type Wdc65816Machine } from '../../runtime/wdc65816.js';
import type { DeskPixelInfo } from '../../web/desk/types.js';
import type { SnesMapping } from '../../media/snes.js';
import { SnesSystem, type SnesLaunch, type SnesSystemSnapshot } from './system.js';

export interface SnesControls {
  buttons: number;
}

export interface RecordedSnesControls extends SnesControls {
  frame: number;
}

export interface SnesPackageLaunch {
  readonly mapping: SnesMapping;
  readonly pal: boolean;
  readonly sramBytes: number;
  readonly romBase64: string;
}

function decodeBase64(encoded: string): Uint8Array {
  const binary = atob(encoded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/** Standard SNES 16-bit controller bit layout ($4218/$4219):
 * bit 15=B, 14=Y, 13=Select, 12=Start, 11=Up, 10=Down, 9=Left, 8=Right,
 * bit 7=A, 6=X, 5=L, 4=R. */
export function snesButtonsFromControls(controls: BrowserControls): number {
  let buttons = 0;
  for (const code of controls.pressed) {
    switch (code) {
      case 'Space':
      case 'KeyZ':
        buttons |= 0x8000; // B (jump)
        break;
      case 'KeyA':
      case 'ShiftLeft':
        buttons |= 0x4000; // Y (run / fire)
        break;
      case 'ShiftRight':
      case 'Tab':
        buttons |= 0x2000; // Select
        break;
      case 'Enter':
        buttons |= 0x1000; // Start
        break;
      case 'ArrowUp':
        buttons |= 0x0800;
        break;
      case 'ArrowDown':
        buttons |= 0x0400;
        break;
      case 'ArrowLeft':
        buttons |= 0x0200;
        break;
      case 'ArrowRight':
        buttons |= 0x0100;
        break;
      case 'KeyX':
        buttons |= 0x0080; // A (spin jump)
        break;
      case 'KeyS':
        buttons |= 0x0040; // X (run)
        break;
      case 'KeyQ':
        buttons |= 0x0020; // L
        break;
      case 'KeyW':
        buttons |= 0x0010; // R
        break;
    }
  }
  return buttons;
}

export function replaySnesControls(recording: readonly RecordedSnesControls[]) {
  let index = 0;
  let buttons = 0;
  return (frame: number): SnesControls => {
    while (index < recording.length && recording[index]!.frame <= frame) {
      buttons = recording[index++]!.buttons;
    }
    return { buttons };
  };
}

export class SnesPlayer {
  readonly system: SnesSystem;
  readonly display: {
    readonly pixels: Uint8Array;
    readonly width: number;
    readonly height: number;
  };
  readonly inputs: RecordedSnesControls[] = [];
  controlFrames = 0;
  gap: { kind: string; address: number; pc: number; detail: string } | undefined;
  private lastInput = -1;

  constructor(
    launch: SnesLaunch | SnesPackageLaunch,
    readonly step: (cpu: Wdc65816Machine) => void,
    input: (frame: number, player: SnesPlayer) => SnesControls,
  ) {
    const resolved: SnesLaunch =
      'rom' in launch
        ? launch
        : {
            mapping: launch.mapping,
            pal: launch.pal,
            sramBytes: launch.sramBytes,
            rom: decodeBase64(launch.romBase64),
          };
    this.system = new SnesSystem(resolved);
    this.display = {
      pixels: this.system.bus.ppu.rgba,
      width: this.system.bus.ppu.width,
      height: this.system.bus.ppu.height,
    };
    this.system.onControllerSample = () => {
      const next = input(++this.controlFrames, this).buttons & 0xfff0;
      if (next !== this.lastInput) {
        this.inputs.push({ frame: this.controlFrames, buttons: next });
      }
      this.lastInput = next;
      return next;
    };
  }

  get frames(): number {
    return this.system.frameCount;
  }

  private recordGap(error: unknown): void {
    if (error instanceof Wdc65816Gap) {
      this.gap = {
        kind: error.kind,
        address: error.address,
        pc: this.system.cpu.pc24,
        detail: error.detail,
      };
    } else {
      throw error;
    }
  }

  advanceFrame(): void {
    this.runFrame();
  }

  runFrame(stop?: (cpu: Wdc65816Machine) => boolean): boolean {
    if (this.gap) {
      return false;
    }
    try {
      return this.system.stepFrame(this.step, stop);
    } catch (error) {
      this.recordGap(error);
      return false;
    }
  }

  stepOne(): void {
    if (this.gap) {
      return;
    }
    try {
      this.system.stepInstruction(this.step);
    } catch (error) {
      this.recordGap(error);
    }
  }

  peek(address: number): number | undefined {
    try {
      return this.system.bus.peek(address & 0xffffff);
    } catch {
      return undefined;
    }
  }

  identity(address: number): string {
    const bank = (address >>> 16) & 0xff;
    const off = address & 0xffff;
    if (bank === 0x7e || bank === 0x7f || ((bank & 0x7f) < 0x40 && off < 0x2000)) {
      return 'WRAM';
    }
    if ((bank & 0x7f) < 0x40 && off >= 0x2000 && off < 0x6000) {
      return 'PPU/APU/DMA registers';
    }
    const romOff = this.system.bus.romOffset(bank, off);
    const label = this.system.bus.mapping === 'hirom' ? 'HiROM' : 'LoROM';
    return `${label} bank $${bank.toString(16).toUpperCase().padStart(2, '0')} · ROM offset $${romOff.toString(16).toUpperCase().padStart(5, '0')}`;
  }

  enableAudio(sampleRate: number): void {
    this.system.bus.apu.enableAudio(sampleRate);
  }

  takeAudio(): Float32Array {
    return this.system.bus.apu.takeAudio();
  }

  snapshot(): {
    system: SnesSystemSnapshot;
    pixels: Uint8Array;
    controlFrames: number;
    gap: SnesPlayer['gap'];
  } {
    return {
      system: this.system.snapshot(),
      pixels: this.system.bus.ppu.rgba.slice(),
      controlFrames: this.controlFrames,
      gap: this.gap ? { ...this.gap } : undefined,
    };
  }

  restore(state: ReturnType<SnesPlayer['snapshot']>): void {
    this.system.restore(state.system);
    this.system.bus.ppu.rgba.set(state.pixels);
    this.controlFrames = state.controlFrames;
    this.gap = state.gap ? { ...state.gap } : undefined;
  }

  /** Click-a-Pixel Archaeology for SNES S-PPU (256×224). */
  inspectPixel(x: number, y: number): DeskPixelInfo | undefined {
    const ppu = this.system.bus.ppu;
    if (x < 0 || y < 0 || x >= ppu.width || y >= ppu.height) {
      return undefined;
    }
    const idx = (y * ppu.width + x) * 4;
    const r = ppu.rgba[idx] ?? 0;
    const g = ppu.rgba[idx + 1] ?? 0;
    const b = ppu.rgba[idx + 2] ?? 0;
    const a = ppu.rgba[idx + 3] ?? 255;
    const hex2 = (v: number) => (v & 0xff).toString(16).toUpperCase().padStart(2, '0');
    const hex4 = (v: number) => (v & 0xffff).toString(16).toUpperCase().padStart(4, '0');
    const hexColor = `#${hex2(r)}${hex2(g)}${hex2(b)}`;
    const mode = ppu.bgMode & 7;
    const brightness = ppu.inidisp & 0x80 ? 'Force blank' : `${ppu.inidisp & 0x0f}/15`;
    const layerNames = ['BG1', 'BG2', 'BG3', 'BG4', 'OBJ'];
    const mainLayers = layerNames.filter((_, bit) => (ppu.tm & (1 << bit)) !== 0);
    const subLayers = layerNames.filter((_, bit) => (ppu.ts & (1 << bit)) !== 0);

    // BG1 tilemap lookup (works for Modes 0-6; Mode 7 uses affine matrix).
    const sc = ppu.bgSc[0]!;
    const bg1MapWords = (sc & 0xfc) << 8;
    const tile16 = (ppu.bgMode & 0x10) !== 0;
    const sx = (x + ppu.bgHofs[0]!) & 0x3ff;
    const sy = (y + ppu.bgVofs[0]!) & 0x3ff;
    const tx = sx >>> (tile16 ? 4 : 3);
    const ty = sy >>> (tile16 ? 4 : 3);
    let screenOffset = 0;
    if (sc & 1 && tx & 32) {
      screenOffset += 0x400;
    }
    if (sc & 2 && ty & 32) {
      screenOffset += sc & 1 ? 0x800 : 0x400;
    }
    const mapWordAddr = (bg1MapWords + screenOffset + ((ty & 31) << 5) + (tx & 31)) & 0x7fff;
    const mapByteAddr = mapWordAddr << 1;
    const entry = ppu.vram[mapByteAddr]! | (ppu.vram[mapByteAddr + 1]! << 8);
    const tileNum = entry & 0x3ff;
    const palNum = (entry >>> 10) & 7;
    const prio = (entry & 0x2000) !== 0 ? 1 : 0;

    // OAM sprite overlap check (128 sprites).
    const sizeTable: readonly (readonly [number, number, number, number])[] = [
      [8, 8, 16, 16],
      [8, 8, 32, 32],
      [8, 8, 64, 64],
      [16, 16, 32, 32],
      [16, 16, 64, 64],
      [32, 32, 64, 64],
      [16, 32, 32, 64],
      [16, 32, 32, 32],
    ];
    const sz = sizeTable[(ppu.obsel >>> 5) & 7]!;
    const hits: string[] = [];
    for (let sp = 0; sp < 128 && hits.length < 4; sp++) {
      const base = sp * 4;
      const hi = ppu.oam[512 + (sp >>> 2)]!;
      const shift = (sp & 3) * 2;
      const xHi = (hi >>> shift) & 1;
      const large = ((hi >>> (shift + 1)) & 1) !== 0;
      let ox = ppu.oam[base]! | (xHi << 8);
      if (ox >= 256) {
        ox -= 512;
      }
      const oy = (ppu.oam[base + 1]! + 1) & 0xff;
      const sw = large ? sz[2]! : sz[0]!;
      const sh = large ? sz[3]! : sz[1]!;
      if (x >= ox && x < ox + sw && y >= oy && y < oy + sh) {
        const spTile = ppu.oam[base + 2]! | ((ppu.oam[base + 3]! & 1) << 8);
        const spPal = (ppu.oam[base + 3]! >>> 1) & 7;
        hits.push(`#${sp} (tile $${hex4(spTile)}, pal ${spPal})`);
      }
    }

    return {
      x,
      y,
      width: ppu.width,
      height: ppu.height,
      rgba: [r, g, b, a],
      hex: hexColor,
      summary: `S-PPU Mode ${mode} · BG1 tile $${hex4(tileNum)} (pal ${palNum}) · VRAM $${hex4(mapByteAddr)}`,
      details: [
        { name: 'Coordinates', value: `(${x}, ${y}) · scroll (${sx}, ${sy})` },
        { name: 'RGB', value: `${hexColor} (${r}, ${g}, ${b})` },
        { name: 'S-PPU Mode', value: `Mode ${mode} · Brightness ${brightness}` },
        {
          name: 'Main / Sub layers',
          value: `${mainLayers.join('+') || 'None'} / ${subLayers.join('+') || 'None'}`,
        },
        {
          name: 'BG1 tilemap',
          value: `VRAM $${hex4(mapByteAddr)} = $${hex4(entry)} (tile $${hex4(tileNum)}, pal ${palNum}, prio ${prio})`,
        },
        { name: 'Sprites at pixel', value: hits.length ? hits.join(', ') : 'None' },
      ],
      memory: { space: 'vram', address: mapByteAddr, label: `Jump to VRAM $${hex4(mapByteAddr)}` },
    };
  }
}
