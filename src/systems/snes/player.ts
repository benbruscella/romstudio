import type { BrowserControls } from '../../runtime/controls.js';
import { Wdc65816Gap, type Wdc65816Machine } from '../../runtime/wdc65816.js';
import type { SnesMapping } from '../../media/snes.js';
import { SnesSystem, type SnesLaunch } from './system.js';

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
    return `LoROM bank $${bank.toString(16).toUpperCase().padStart(2, '0')} · ROM offset $${romOff.toString(16).toUpperCase().padStart(5, '0')}`;
  }

  enableAudio(sampleRate: number): void {
    this.system.bus.apu.enableAudio(sampleRate);
  }

  takeAudio(): Float32Array {
    return this.system.bus.apu.takeAudio();
  }
}
