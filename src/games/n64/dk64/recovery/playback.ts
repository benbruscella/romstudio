import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { assertSourceSnapshot, sourceSnapshot } from '../../../../analysis/source-snapshot.js';
import {
  hasN64Capture,
  loadN64Capture,
  observeN64Pcm,
  persistN64Playback,
  readCachedN64Playback,
  runN64UntilSync,
  verifyN64ReferenceReplay,
  type N64PlaybackRecord,
} from '../../../../build/n64-package.js';
import { sha256 } from '../../../../core.js';
import { gameCaptureDirectory } from '../../../../paths.js';
import { encodePng } from '../../../../png.js';
import type { StartupOptions } from '../../../../startup.js';
import { compactN64Checkpoint } from '../../../../systems/n64/checkpoint.js';
import { renderN64ColorImage } from '../../../../systems/n64/render.js';
import { runN64Ipl3 } from '../../../../systems/n64/startup.js';
import type { N64System } from '../../../../systems/n64/system.js';
import { N64Recovery } from '../../../../transpiler/n64-recovery.js';
import { loadDk64Cartridge } from './cartridge.js';

export type PlaybackRecord = N64PlaybackRecord;

export interface Dk64PlaybackOptions extends StartupOptions {
  onProgress?: (message: string) => void;
  /** Build: capture the original run for packaging but skip the static
   * replay comparison, which belongs to verification (`verify-game`). */
  skipReplay?: boolean;
}

const TITLE_FULL_SYNCS = 570;
const OPENING_FULL_SYNCS = 680;

/** Press Start once during the DK Rap to enter the DK TV title screen. */
function dk64BootToTitleControls(system: N64System): void {
  const pad = system.memory.serial;
  pad.onControllerRead = () => {
    pad.buttons = pad.stickX = pad.stickY = 0;
    const fields = system.memory.video.fields;
    if (fields >= 1060 && fields <= 1066) {
      pad.buttons = 0x1000;
    }
  };
}

/** Press Start from the title screen to enter the Adventure main menu. */
export function dk64OpeningControls(system: N64System): void {
  const pad = system.memory.serial;
  pad.onControllerRead = () => {
    pad.buttons = pad.stickX = pad.stickY = 0;
    const sync = system.memory.display.fullSyncs;
    if (sync >= TITLE_FULL_SYNCS + 10 && sync <= TITLE_FULL_SYNCS + 16) {
      pad.buttons = 0x1000;
    }
  };
}

/** Pinned USA revision-0 code layout: OS/boot, active overlay slot and the
 * inflated main engine. Unvisited words are a coverage envelope, kept
 * separate from observed assembly in Learn. */
function includeCpuEnvelope(recovery: N64Recovery, system: N64System, includeMenuSlot: boolean) {
  const ram = system.memory.ram.bytes;
  for (const [start, end] of [
    [0x80000000, 0x8000d000],
    [0x80024000, includeMenuSlot ? 0x80034000 : 0x8002a000],
    [0x805fb300, 0x80742000],
  ] as const) {
    recovery.includeCpuMemory(ram, start, end);
  }
}

export async function prepareDk64Playback(options: Dk64PlaybackOptions = {}) {
  const directory = join(gameCaptureDirectory('n64/dk64'), 'playback');
  await mkdir(directory, { recursive: true });
  const media = await loadDk64Cartridge(options);
  const origin = { kind: 'current-original-ipl3', cic: media.facts.cic };
  const modelSources = await sourceSnapshot([
    'src/games/n64/dk64/recovery/playback.ts',
    'src/games/n64/dk64/recovery/build.ts',
    'src/systems/n64/web/worker.ts',
    'src/systems/n64/web/app.ts',
  ]);
  const fingerprint = sha256(JSON.stringify([media.identity, origin, modelSources]));
  const cache = join(directory, fingerprint);
  const cached = await readCachedN64Playback(cache, fingerprint, modelSources, media, {
    ...(options.skipReplay ? { skipReplay: true } : {}),
    recordCode: 'DK64_PLAYBACK_RECORD',
    hashCode: 'DK64_PLAYBACK_HASH',
  });
  if (cached) {
    return cached;
  }
  const recovery = new N64Recovery();
  options.onProgress?.(
    'Booting DK64 through its own CIC-6105 IPL3 and capturing the title screen…',
  );
  const native = runN64Ipl3(media.rom, media.facts, {
    cpuStep: recovery.stepCpu,
    rspStep: recovery.stepRsp,
    bootImem: media.bootImem,
  });
  recovery.includeRspMemory(native.memory.signal.memory.subarray(4096));
  dk64BootToTitleControls(native);
  runN64UntilSync(native, recovery.stepCpu, TITLE_FULL_SYNCS, {
    diagnosticCode: 'DK64_PLAYBACK_BUDGET',
    ...(options.onProgress ? { progress: options.onProgress } : {}),
    recovery,
    idleAddresses: recovery.idleAddresses,
    clearTrace: true,
  });
  includeCpuEnvelope(recovery, native, false);
  const title = compactN64Checkpoint(native),
    ram = native.memory.ram.bytes.slice(),
    signal = native.memory.signal.memory.slice();
  const titlePixels = renderN64ColorImage(ram, native.memory.display.colorImage, 240);
  const originalPcm = observeN64Pcm(native);
  dk64OpeningControls(native);
  options.onProgress?.('Pressing Start on the title screen to enter the Adventure menu…');
  runN64UntilSync(native, recovery.stepCpu, OPENING_FULL_SYNCS, {
    diagnosticCode: 'DK64_PLAYBACK_BUDGET',
    ...(options.onProgress ? { progress: options.onProgress } : {}),
    recovery,
    idleAddresses: recovery.idleAddresses,
    clearTrace: true,
  });
  // Capture the Adventure menu overlay at $80024000..$80034000 as well.
  includeCpuEnvelope(recovery, native, native.memory.display.colorImage.address >= 0x34000);
  const programs = recovery.emit();
  options.onProgress?.(
    `Replaying title-to-menu using ${programs.cpu.instructions.length} static CPU and ${programs.rsp.instructions.length} RSP instruction variants…`,
  );
  const expectedPcm = originalPcm();
  let actualPcm: typeof expectedPcm | undefined;
  let checks: { name: string; passed: boolean }[] = [];
  if (options.skipReplay) {
    options.onProgress?.(
      'Saved the original capture; the static replay comparison runs in verification, not build.',
    );
  } else {
    ({ actualPcm, checks } = await verifyN64ReferenceReplay({
      rom: media.rom,
      hardware: media.hardware,
      title,
      ram,
      signal,
      programs,
      native,
      expectedPcm,
      endSync: OPENING_FULL_SYNCS,
      diagnosticCode: 'DK64_PLAYBACK_PARITY',
      installControls: dk64OpeningControls,
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
      clearTrace: true,
    }));
  }
  await assertSourceSnapshot(modelSources);
  const files: Record<string, Uint8Array> = {};
  const put = (name: string, bytes: Uint8Array | string) => {
    files[name] = typeof bytes === 'string' ? Buffer.from(bytes) : bytes;
  };
  put('title.json', JSON.stringify(title));
  put('rdram.bin', ram);
  put('signal.bin', signal);
  put('end.json', JSON.stringify(compactN64Checkpoint(native)));
  put('end-rdram.bin', native.memory.ram.bytes);
  put('end-signal.bin', native.memory.signal.memory);
  put(
    'pcm.json',
    JSON.stringify({
      encoding: 'float64le-left-right-source-rate',
      original: expectedPcm,
      static: actualPcm ?? null,
    }),
  );
  put('title.png', encodePng(native.memory.display.colorImage.width, 240, titlePixels));
  put('cpu.json', JSON.stringify(programs.cpu.instructions));
  put('rsp.json', JSON.stringify(programs.rsp.instructions));
  put('cpu-observed.json', JSON.stringify(recovery.observations('cpu')));
  put('rsp-observed.json', JSON.stringify(recovery.observations('rsp')));
  put(
    'opening.png',
    encodePng(
      native.memory.display.colorImage.width,
      240,
      renderN64ColorImage(native.memory.ram.bytes, native.memory.display.colorImage, 240),
    ),
  );
  const record: PlaybackRecord = {
    fingerprint,
    sourceSnapshot: modelSources,
    origin,
    mediaSha256: media.identity.canonicalSha256,
    verification: {
      referenceReplay: options.skipReplay ? 'not-run' : 'passed',
      hardwareParity: 'unverified',
      gameplay: 'unverified',
      pixelPrecision: 'functional-approximation',
      checks,
    },
    title: { ticks: title.ticks, fullSyncs: TITLE_FULL_SYNCS },
    end: { ticks: native.ticks, fullSyncs: OPENING_FULL_SYNCS },
    files: Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, sha256(bytes)])),
  };
  return persistN64Playback(cache, record, files, media);
}

export function hasDk64Capture(): Promise<boolean> {
  return hasN64Capture('n64/dk64');
}

export async function loadDk64Capture(options: StartupOptions = {}) {
  return loadN64Capture('n64/dk64', await loadDk64Cartridge(options), 'DK64_CAPTURE');
}
