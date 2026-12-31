import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { encodeAnimatedGif, scaleRgba, type GifFrame } from '../gif.js';
import { C64_DISPLAY_HEIGHT, C64_DISPLAY_WIDTH } from '../systems/c64/hardware.js';
import {
  applyC64Controls,
  replayC64Controls,
  type RecordedControls,
} from '../systems/c64/input.js';
import { C64Player } from '../systems/c64/player.js';
import type { C64Checkpoint } from '../systems/c64/snapshot.js';
import type { Machine } from '../runtime/mos6502.js';
import { NesPlayer, replayNesControls, type RecordedNesControls } from '../systems/nes/player.js';
import type { NesLaunch } from '../systems/nes/system.js';
import {
  SnesPlayer,
  replaySnesControls,
  type RecordedSnesControls,
  type SnesPackageLaunch,
} from '../systems/snes/player.js';
import type { Wdc65816Machine } from '../runtime/wdc65816.js';
import { N64Player } from '../systems/n64/player.js';
import type { N64Launch } from '../systems/n64/checkpoint.js';
import type { Vr4300Machine, Vr4300Program } from '../runtime/vr4300.js';
import type { RspMachine, RspProgram } from '../runtime/rsp.js';

function isMostlyBlank(pixels: Uint8Array): boolean {
  let nonBlack = 0;
  const total = pixels.length / 4;
  for (let i = 0; i < pixels.length; i += 16) {
    if ((pixels[i]! | pixels[i + 1]! | pixels[i + 2]!) > 12) {
      nonBlack++;
    }
  }
  return nonBlack * 4 < total * 0.03;
}

function framesDiffer(a: Uint8Array, b: Uint8Array): boolean {
  let diff = 0;
  for (let i = 0; i < a.length; i += 8) {
    if (
      Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!) >
      16
    ) {
      if (++diff > 5) {
        return true;
      }
    }
  }
  return false;
}

async function importProgram(packageDir: string): Promise<Record<string, unknown>> {
  return (await import(pathToFileURL(join(packageDir, 'game-code/program.js')).href)) as Record<
    string,
    unknown
  >;
}

async function readJson<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

async function captureC64Frames(packageDir: string): Promise<GifFrame[]> {
  const checkpoint = await readJson<C64Checkpoint>(join(packageDir, 'checkpoint.json'));
  if (!checkpoint) {
    return [];
  }
  const mod = await importProgram(packageDir);
  const step = Object.values(mod).find((v): v is (m: Machine) => void => typeof v === 'function');
  if (!step) {
    return [];
  }
  const example = await readJson<RecordedControls[]>(join(packageDir, 'example.json'));
  const hasInputs = Array.isArray(example) && example.length > 0;
  const replay = hasInputs ? replayC64Controls(example) : () => ({ joystick: 255, keys: [] });
  const lastInputFrame = hasInputs ? example[example.length - 1]!.frame : 120;
  const totalFrames = Math.max(140, Math.min(340, lastInputFrame + 80));
  const player = new C64Player(checkpoint, step, replay, {
    applyInput: (bus, c) => applyC64Controls(bus, c, 2),
  });
  const captured: GifFrame[] = [];
  const sampleCount = 12;
  const stride = Math.max(4, Math.floor(totalFrames / sampleCount));
  for (let f = 1; f <= totalFrames && !player.gap; f++) {
    player.advanceFrame();
    if (f % stride === 0 && !isMostlyBlank(player.display.pixels)) {
      const scaled = scaleRgba(
        player.display.pixels,
        C64_DISPLAY_WIDTH,
        C64_DISPLAY_HEIGHT,
        160,
        100,
        false,
      );
      if (!captured.length || framesDiffer(captured[captured.length - 1]!.pixels, scaled)) {
        captured.push({ width: 160, height: 100, pixels: scaled, delayCs: 14 });
      }
    }
  }
  return captured;
}

async function captureNesFrames(packageDir: string): Promise<GifFrame[]> {
  const launch = await readJson<NesLaunch>(join(packageDir, 'checkpoint.json'));
  if (!launch) {
    return [];
  }
  const mod = await importProgram(packageDir);
  const step = Object.values(mod).find((v): v is (m: Machine) => void => typeof v === 'function');
  if (!step) {
    return [];
  }
  const example = await readJson<RecordedNesControls[]>(join(packageDir, 'example.json'));
  const hasInputs = Array.isArray(example) && example.length > 0;
  const replay = hasInputs ? replayNesControls(example) : () => ({ buttons: 0 });
  const lastFrame = hasInputs ? example[example.length - 1]!.frame : 180;
  const totalFrames = Math.max(180, Math.min(420, lastFrame + 60));
  const player = new NesPlayer(launch, step, replay);
  const captured: GifFrame[] = [];
  const stride = Math.max(6, Math.floor(totalFrames / 14));
  for (let f = 1; f <= totalFrames && !player.gap; f++) {
    player.advanceFrame();
    if (f >= 20 && f % stride === 0 && !isMostlyBlank(player.display.pixels)) {
      const scaled = scaleRgba(player.display.pixels, 256, 240, 160, 150, false);
      if (!captured.length || framesDiffer(captured[captured.length - 1]!.pixels, scaled)) {
        captured.push({ width: 160, height: 150, pixels: scaled, delayCs: 14 });
      }
    }
  }
  return captured;
}

async function captureSnesFrames(packageDir: string): Promise<GifFrame[]> {
  const launch = await readJson<SnesPackageLaunch>(join(packageDir, 'checkpoint.json'));
  if (!launch) {
    return [];
  }
  const mod = await importProgram(packageDir);
  const step = Object.values(mod).find(
    (v): v is (m: Wdc65816Machine) => void => typeof v === 'function',
  );
  if (!step) {
    return [];
  }
  const example = await readJson<RecordedSnesControls[]>(join(packageDir, 'example.json'));
  const hasInputs = Array.isArray(example) && example.length > 0;
  const replay = hasInputs ? replaySnesControls(example) : () => ({ buttons: 0 });
  const lastFrame = hasInputs ? example[example.length - 1]!.frame : 200;
  const totalFrames = Math.max(200, Math.min(600, lastFrame + 40));
  const player = new SnesPlayer(launch, step, replay);
  const captured: GifFrame[] = [];
  const startCapture = Math.floor(totalFrames * 0.25);
  const stride = Math.max(8, Math.floor((totalFrames - startCapture) / 12));
  for (let f = 1; f <= totalFrames && !player.gap; f++) {
    player.advanceFrame();
    if (
      f >= startCapture &&
      (f - startCapture) % stride === 0 &&
      !isMostlyBlank(player.display.pixels)
    ) {
      const scaled = scaleRgba(player.display.pixels, 256, 224, 160, 140, false);
      if (!captured.length || framesDiffer(captured[captured.length - 1]!.pixels, scaled)) {
        captured.push({ width: 160, height: 140, pixels: scaled, delayCs: 15 });
      }
    }
  }
  return captured;
}

async function captureN64Frames(packageDir: string): Promise<GifFrame[]> {
  const launch = await readJson<N64Launch>(join(packageDir, 'checkpoint.json'));
  if (!launch?.assets) {
    return [];
  }
  const [rom, ram, sig, cpu, rsp] = await Promise.all([
    readFile(join(packageDir, launch.assets.cartridge)),
    readFile(join(packageDir, launch.assets.rdram)),
    readFile(join(packageDir, launch.assets.signal)),
    import(pathToFileURL(join(packageDir, 'game-code/program.js')).href) as Promise<Vr4300Program>,
    import(
      pathToFileURL(join(packageDir, 'game-code/rsp-play/program.js')).href
    ) as Promise<RspProgram>,
  ]);
  const player = new N64Player(
    launch,
    rom,
    ram,
    sig,
    cpu.step as (s: Vr4300Machine) => void,
    rsp.step as (s: RspMachine) => void,
    rsp.prepareLinear,
    cpu.idleAddresses,
    rsp.runLocal,
  );
  player.enablePlayTier();
  const captured: GifFrame[] = [];
  const targetSyncs = 28;
  let syncsSeen = 0;
  let steps = 0;
  while (syncsSeen < targetSyncs && steps < 900 && captured.length < 10 && !player.gap) {
    const res = player.advance(35);
    steps++;
    if (res.frame) {
      syncsSeen++;
      if (syncsSeen % 2 === 1) {
        const w = player.system.memory.display.colorImage.width || 320;
        const h = launch.height || 240;
        const raw = player.pixels();
        if (!isMostlyBlank(raw)) {
          const scaled = scaleRgba(raw, w, h, 160, 120, true);
          if (!captured.length || framesDiffer(captured[captured.length - 1]!.pixels, scaled)) {
            captured.push({ width: 160, height: 120, pixels: scaled, delayCs: 14 });
          }
        }
      }
    }
  }
  return captured;
}

export async function capturePreviewGif(
  system: string,
  packageDir: string,
): Promise<Uint8Array | undefined> {
  let frames: GifFrame[] = [];
  if (system === 'c64') {
    frames = await captureC64Frames(packageDir);
  } else if (system === 'nes') {
    frames = await captureNesFrames(packageDir);
  } else if (system === 'snes') {
    frames = await captureSnesFrames(packageDir);
  } else if (system === 'n64') {
    frames = await captureN64Frames(packageDir);
  }
  if (frames.length < 2) {
    return undefined;
  }
  return encodeAnimatedGif(frames);
}

const isMain = Boolean(
  process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]),
);
if (isMain) {
  const [, , system, packageDir, outputFile] = process.argv;
  if (system && packageDir && outputFile) {
    try {
      const gif = await capturePreviewGif(system, packageDir);
      await mkdir(dirname(outputFile), { recursive: true });
      const tmp = `${outputFile}.tmp`;
      await writeFile(tmp, gif ?? new Uint8Array(0));
      await rename(tmp, outputFile);
    } catch {
      // Best-effort preview capture; leave outputFile absent so the site still builds.
    }
  }
}
