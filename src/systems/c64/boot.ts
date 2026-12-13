import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Diagnostic, sha256 } from '../../core.js';
import { readC64Cartridge } from '../../media/c64-cart.js';
import { readTapImage } from '../../media/tap.js';
import { AddressSpace } from '../../memory.js';
import { repositoryRoot } from '../../paths.js';
import { Machine } from '../../runtime/mos6502.js';
import type { StartupOptions } from '../../startup.js';
import { recover, type RecoveryResult } from '../../transpiler/recover.js';
import { readC64ConsoleRoms } from './console-media.js';
import { C64Datasette } from './datasette.js';
import { applyC64Controls, type C64Controls } from './input.js';
import { C64RasterDisplay } from './raster.js';
import { loadC64Recipe, type C64Recipe } from './recipe.js';
import { captureC64, type C64Checkpoint } from './snapshot.js';
import { C64SystemBus } from './system.js';

export interface C64BootResult {
  checkpoint: C64Checkpoint;
  buildId: string;
  mediaSha256: string;
  frames: number;
  sidWrites: number;
  pixels: Uint8Array;
  trace?: RecoveryResult;
}

export interface BootC64CartridgeOptions extends StartupOptions {
  recipePath: string;
  /** Number of PAL frames to run from cold reset before capturing checkpoint. */
  frames: number;
  joystickPort?: 1 | 2;
  /** Optional input schedule applied during boot (e.g. skipping a splash screen). */
  controlsAtFrame?: (frame: number) => C64Controls;
  undocumentedOpcodes?: number[];
}

/** Shared cold-boot for C64 8 KiB / 16 KiB cartridges (`.80` or `.crt`)
 * using the pinned local C64 console ROMs. */
export async function bootC64Cartridge(options: BootC64CartridgeOptions): Promise<C64BootResult> {
  const { recipe, recipeBytes, media } = await loadC64Recipe<C64Recipe>(
    options.recipePath,
    options,
  );
  const medium = recipe.media[0]!;
  const cart = readC64Cartridge(media.get(medium.name)!);
  const roms = await readC64ConsoleRoms(repositoryRoot);
  if (!roms.kernal || !roms.basic || !roms.chargen) {
    throw new Diagnostic(
      'C64_CONSOLE_ROM',
      'C64 cartridge cold boot requires local roms/c64/console/{chargen,basic,kernal}.rom.',
    );
  }
  const space = new AddressSpace();
  space.loaded.fill(1);
  const bus = new C64SystemBus(space, {
    ...roms,
    cartridge: {
      exrom: cart.exrom,
      game: cart.game,
      romL: cart.romL,
      ...(cart.romH ? { romH: cart.romH } : {}),
    },
    useRealKernal: true,
  });
  bus.bytes[0] = 0x2f;
  bus.bytes[1] = 0x37;
  const machine = new Machine(bus);
  machine.pc = bus.read(0xfffc) | (bus.read(0xfffd) << 8);
  machine.p = 0x24;
  machine.sp = 0xfd;

  const display = new C64RasterDisplay(bus);
  bus.cpuCycle = (cycle, write) => {
    let current = cycle;
    bus.advanceTo(current);
    display.capture(bus);
    while (!write && display.cpuReadBlocked(bus)) {
      bus.advanceTo(++current);
      display.capture(bus);
    }
    return current - cycle;
  };
  const port = options.joystickPort ?? recipe.joystickPort ?? 2;
  let lastTrace: RecoveryResult | undefined;
  for (let chunk = 0; chunk < 8 && display.frames < options.frames; chunk++) {
    lastTrace = recover(machine, {
      stopAt: 0xffff,
      stopWhen: () => display.frames >= options.frames,
      maxInstructions: 40_000_000,
      maxVariants: 80_000,
      maxBoundaryOperations: 1_000_000,
      ...(options.undocumentedOpcodes?.length
        ? { undocumentedOpcodes: options.undocumentedOpcodes }
        : {}),
      onFetch: (instruction) => bus.observe(instruction),
      onBoundary: () => {
        if (options.controlsAtFrame) {
          applyC64Controls(bus, options.controlsAtFrame(display.frames), port);
        }
        bus.advanceTo(machine.cycles);
        display.capture(bus);
        return bus.boundary(machine);
      },
    });
    if (lastTrace.stop === 'checkpoint') {
      break;
    }
    if (lastTrace.stop !== 'instruction-budget') {
      throw new Diagnostic(
        'C64_CART_BOOT',
        JSON.stringify({ id: recipe.id, stop: lastTrace.stop, gap: lastTrace.gap }),
      );
    }
  }
  if (display.frames < options.frames) {
    throw new Diagnostic(
      'C64_CART_BOOT',
      `Cartridge ${recipe.id} did not reach frame ${options.frames} (stopped at ${display.frames}).`,
    );
  }
  const checkpoint = captureC64(bus, machine);
  const buildId = sha256(recipeBytes);
  if (options.outputDirectory) {
    const dir = resolve(options.outputDirectory);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'checkpoint.json'), JSON.stringify(checkpoint));
  }
  return {
    checkpoint,
    buildId,
    mediaSha256: cart.sha256,
    frames: display.frames,
    sidWrites: bus.sidWriteCount,
    pixels: display.pixels,
    ...(lastTrace ? { trace: lastTrace } : {}),
  };
}

export interface BootC64TapOptions extends StartupOptions {
  recipePath: string;
  /** Optional starting pulse offset on multi-game compilation tapes. */
  startPulse?: number;
  /** Minimum pulses read from startPulse before considering motor-off complete. */
  minPulsesLoaded?: number;
  /** Idle motor-off cycles before treating tape loading as finished (default 3s). */
  motorOffCycles?: number;
  /** Frames to run after tape load completes to reach a stable title/game screen. */
  settleFrames?: number;
  /** Maximum 40M-instruction chunks to run during tape loading (default 10). */
  maxChunks?: number;
  undocumentedOpcodes?: number[];
}

function screenText(ram: Uint8Array): string {
  const lines: string[] = [];
  for (let row = 0; row < 25; row++) {
    let line = '';
    for (let col = 0; col < 40; col++) {
      const ch = ram[0x400 + row * 40 + col]!;
      if (ch >= 1 && ch <= 26) {
        line += String.fromCharCode(64 + ch);
      } else if (ch >= 32 && ch <= 63) {
        line += String.fromCharCode(ch);
      } else {
        line += ' ';
      }
    }
    if (line.trim()) {
      lines.push(line.trimEnd());
    }
  }
  return lines.join(' | ');
}

function injectKeyboardBuffer(ram: Uint8Array, text: string): void {
  for (let i = 0; i < text.length; i++) {
    ram[0x277 + i] = text.charCodeAt(i);
  }
  ram[0xc6] = text.length;
}

/** Shared cold-boot for C64 `.tap` cassettes using the real KERNAL tape loader
 * and the game's own native 6510 turbo loader against C64Datasette. */
export async function bootC64Tap(options: BootC64TapOptions): Promise<C64BootResult> {
  const { recipe, recipeBytes, media } = await loadC64Recipe<C64Recipe>(
    options.recipePath,
    options,
  );
  const medium = recipe.media.find((item) => item.boot) ?? recipe.media[0]!;
  const tap = readTapImage(media.get(medium.name)!);
  const roms = await readC64ConsoleRoms(repositoryRoot);
  if (!roms.kernal || !roms.basic || !roms.chargen) {
    throw new Diagnostic(
      'C64_CONSOLE_ROM',
      'C64 TAP boot requires local roms/c64/console/{chargen,basic,kernal}.rom.',
    );
  }
  const datasette = new C64Datasette(tap);
  const startPulse = options.startPulse ?? 0;
  if (startPulse > 0) {
    datasette.rewind(startPulse);
  }
  const space = new AddressSpace();
  space.loaded.fill(1);
  const bus = new C64SystemBus(space, {
    ...roms,
    datasette,
    useRealKernal: true,
  });
  bus.bytes[0] = 0x2f;
  bus.bytes[1] = 0x37;
  const machine = new Machine(bus);
  machine.pc = bus.read(0xfffc) | (bus.read(0xfffd) << 8);
  machine.p = 0x24;
  machine.sp = 0xfd;

  const minPulsesLoaded = options.minPulsesLoaded ?? 100_000;
  const motorOffCycles = options.motorOffCycles ?? 3_000_000;
  const settleFrames = options.settleFrames ?? 120;
  const maxChunks = options.maxChunks ?? 10;

  let injectedLoad = false;
  let pressedPlay = false;
  let injectedRun = false;
  let tapeFinished = false;
  let motorOffSince = -1;
  let display: C64RasterDisplay | undefined;
  let lastTrace: RecoveryResult | undefined;

  for (let chunk = 0; chunk < maxChunks; chunk++) {
    lastTrace = recover(machine, {
      stopAt: 0xffff,
      stopWhen: () => Boolean(display && display.frames >= settleFrames),
      maxInstructions: 40_000_000,
      maxVariants: 200_000,
      maxBoundaryOperations: 1_000_000,
      ...(options.undocumentedOpcodes?.length
        ? { undocumentedOpcodes: options.undocumentedOpcodes }
        : {}),
      onFetch: (instruction) => bus.observe(instruction),
      onBoundary: () => {
        const serviced = bus.boundary(machine);
        if (display) {
          display.capture(bus);
        }
        if (!injectedLoad && machine.pc === 0xe5cd && bus.bytes[0xc6] === 0) {
          if (screenText(bus.bytes).includes('READY.')) {
            injectKeyboardBuffer(bus.bytes, 'LOAD\r');
            injectedLoad = true;
          }
        } else if (injectedLoad && !pressedPlay && machine.cycles > 2_000_000) {
          if (screenText(bus.bytes).includes('PRESS PLAY')) {
            datasette.pressPlay();
            pressedPlay = true;
          }
        } else if (
          pressedPlay &&
          !injectedRun &&
          machine.pc === 0xe5cd &&
          bus.bytes[0xc6] === 0 &&
          datasette.pulsesDelivered > 1000
        ) {
          if (screenText(bus.bytes).split('READY.').length >= 3) {
            injectKeyboardBuffer(bus.bytes, 'RUN\r');
            injectedRun = true;
          }
        }
        if (pressedPlay && !tapeFinished) {
          if (datasette.endOfTape) {
            tapeFinished = true;
            display = new C64RasterDisplay(bus);
          } else if (datasette.position > startPulse + minPulsesLoaded && !datasette.motor) {
            if (motorOffSince < 0) {
              motorOffSince = machine.cycles;
            } else if (machine.cycles - motorOffSince > motorOffCycles) {
              tapeFinished = true;
              display = new C64RasterDisplay(bus);
            }
          } else {
            motorOffSince = -1;
          }
        }
        return serviced;
      },
    });
    if (lastTrace.stop === 'checkpoint') {
      break;
    }
    if (lastTrace.stop !== 'instruction-budget') {
      throw new Diagnostic(
        'C64_TAP_BOOT',
        JSON.stringify({
          id: recipe.id,
          stop: lastTrace.stop,
          gap: lastTrace.gap,
          tape: `${datasette.position}/${datasette.length}`,
        }),
      );
    }
  }
  if (!display || display.frames < settleFrames) {
    throw new Diagnostic(
      'C64_TAP_BOOT',
      `TAP boot for ${recipe.id} did not settle (tape ${datasette.position}/${datasette.length}, frames ${display?.frames ?? 0}).`,
    );
  }
  // Detach datasette before capturing post-load checkpoint so static browser execution is self-contained.
  bus.datasette = undefined;
  const checkpoint = captureC64(bus, machine);
  const buildId = sha256(recipeBytes);
  if (options.outputDirectory) {
    const dir = resolve(options.outputDirectory);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'checkpoint.json'), JSON.stringify(checkpoint));
  }
  return {
    checkpoint,
    buildId,
    mediaSha256: tap.sha256,
    frames: display.frames,
    sidWrites: bus.sidWriteCount,
    pixels: display.pixels,
  };
}
