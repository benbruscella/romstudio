import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { Diagnostic, sha256 } from '../../../../core.js';
import { gameCaptureDirectory } from '../../../../paths.js';
import {
  sourceSnapshot,
  assertSourceSnapshot,
  type SourceSnapshot,
} from '../../../../analysis/source-snapshot.js';
import { N64System } from '../../../../systems/n64/system.js';
import { runN64Ipl3 } from '../../../../systems/n64/startup.js';
import { clearN64Trace, compactN64Checkpoint } from '../../../../systems/n64/checkpoint.js';
import { renderN64ColorImage } from '../../../../systems/n64/render.js';
import { N64Recovery } from '../../../../transpiler/n64-recovery.js';
import type { Vr4300Machine, Vr4300Program } from '../../../../runtime/vr4300.js';
import type { RspMachine, RspProgram } from '../../../../runtime/rsp.js';
import { importStaticProgram } from '../../../../transpiler/program.js';
import { encodePng } from '../../../../png.js';
import { loadDk64Cartridge } from './cartridge.js';
import type { StartupOptions } from '../../../../startup.js';

export interface Dk64PlaybackOptions extends StartupOptions {
  onProgress?: (message: string) => void;
  /** Build: capture the original run for packaging but skip the static
   * replay comparison, which belongs to verification (`verify-game`). */
  skipReplay?: boolean;
}

const TITLE_FULL_SYNCS = 570;
const OPENING_FULL_SYNCS = 680;

/** Passive build-time observer. Hash exact stereo values and source rates,
 * independently of browser resampling or output scheduling. */
function observePcm(system: N64System) {
  const hash = createHash('sha256'),
    sample = Buffer.alloc(24);
  let samples = 0;
  system.memory.audio.output = (left, right, rate) => {
    sample.writeDoubleLE(left, 0);
    sample.writeDoubleLE(right, 8);
    sample.writeDoubleLE(rate, 16);
    hash.update(sample);
    samples++;
  };
  return () => ({ samples, sha256: hash.digest('hex') });
}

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

function run(
  system: N64System,
  step: (cpu: Vr4300Machine) => void,
  sync: number,
  progress?: (message: string) => void,
  recovery?: N64Recovery,
  idleAddresses?: ReadonlySet<number>,
): void {
  let nextProgress = Date.now() + 10000,
    transfer = system.memory.signal.transfers.length;
  const seenImem = new Set<string>();
  while (system.memory.display.fullSyncs < sync && system.ticks < 3_500_000_000) {
    if ((idleAddresses && !idleAddresses.has(system.cpu.pc)) || !system.advanceIdle()) {
      system.step(step);
    }
    const transfers = system.memory.signal.transfers;
    if (recovery && transfers.length !== transfer) {
      if (transfers.slice(transfer).some((t) => !t.write && t.memory >= 4096)) {
        const imem = system.memory.signal.memory.subarray(4096),
          hash = sha256(imem);
        if (!seenImem.has(hash)) {
          seenImem.add(hash);
          recovery.includeRspMemory(imem);
        }
      }
      transfer = transfers.length;
    }
    if (Date.now() >= nextProgress) {
      progress?.(
        `${system.memory.display.fullSyncs}/${sync} completed graphics tasks; ${system.ticks.toLocaleString()} functional ticks.`,
      );
      nextProgress = Date.now() + 10000;
      clearN64Trace(system);
      transfer = system.memory.signal.transfers.length;
    }
  }
  clearN64Trace(system);
  if (system.memory.display.fullSyncs !== sync) {
    throw new Diagnostic(
      'DK64_PLAYBACK_BUDGET',
      'Original opening route exceeded its functional tick budget.',
    );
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
  try {
    const record = JSON.parse(await readFile(join(cache, 'record.json'), 'utf8')) as PlaybackRecord;
    if (record.verification.referenceReplay === 'not-run' && !options.skipReplay) {
      throw Object.assign(new Error('Recovery-only capture.'), { code: 'ENOENT' });
    }
    if (
      record.fingerprint !== fingerprint ||
      (record.verification.referenceReplay !== 'passed' &&
        record.verification.referenceReplay !== 'not-run') ||
      record.verification.checks.some((check) => !check.passed) ||
      JSON.stringify(record.sourceSnapshot) !== JSON.stringify(modelSources)
    ) {
      throw new Diagnostic(
        'DK64_PLAYBACK_RECORD',
        'Cached verification does not match this model snapshot.',
      );
    }
    const files = Object.fromEntries(
      await Promise.all(
        Object.entries(record.files).map(async ([name, hash]) => {
          if (!/^[a-z][a-z0-9.-]*$/.test(name)) {
            throw new Diagnostic('DK64_PLAYBACK_HASH', 'Invalid cached file name.');
          }
          const bytes = await readFile(join(cache, name));
          if (sha256(bytes) !== hash) {
            throw new Diagnostic('DK64_PLAYBACK_HASH', `Changed cached input ${name}.`);
          }
          return [name, bytes];
        }),
      ),
    );
    return { directory: cache, record, files, media };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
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
  run(
    native,
    recovery.stepCpu,
    TITLE_FULL_SYNCS,
    options.onProgress,
    recovery,
    recovery.idleAddresses,
  );
  includeCpuEnvelope(recovery, native, false);
  const title = compactN64Checkpoint(native),
    ram = native.memory.ram.bytes.slice(),
    signal = native.memory.signal.memory.slice();
  const titlePixels = renderN64ColorImage(ram, native.memory.display.colorImage, 240);
  const originalPcm = observePcm(native);
  dk64OpeningControls(native);
  options.onProgress?.('Pressing Start on the title screen to enter the Adventure menu…');
  run(
    native,
    recovery.stepCpu,
    OPENING_FULL_SYNCS,
    options.onProgress,
    recovery,
    recovery.idleAddresses,
  );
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
    const cpu = (await importStaticProgram<Vr4300Machine>(programs.cpu)) as Vr4300Program,
      rsp = (await importStaticProgram<RspMachine>(programs.rsp)) as RspProgram;
    const replay = new N64System(media.rom, 0, media.hardware, true);
    replay.memory.ram.bytes.set(ram);
    replay.memory.signal.memory.set(signal);
    replay.enableRsp(rsp.step, rsp.prepareLinear, rsp.runLocal);
    replay.restore(title);
    const staticPcm = observePcm(replay);
    dk64OpeningControls(replay);
    run(replay, cpu.step, OPENING_FULL_SYNCS, options.onProgress, undefined, cpu.idleAddresses);
    actualPcm = staticPcm();
    checks = [
      {
        name: 'original-vs-static-processors-devices-and-clock',
        passed:
          JSON.stringify(compactN64Checkpoint(native)) ===
          JSON.stringify(compactN64Checkpoint(replay)),
      },
      {
        name: 'original-vs-static-rdram',
        passed: sha256(native.memory.ram.bytes) === sha256(replay.memory.ram.bytes),
      },
      {
        name: 'original-vs-static-sp-memory',
        passed: sha256(native.memory.signal.memory) === sha256(replay.memory.signal.memory),
      },
      {
        name: 'original-controller-traffic',
        passed: native.memory.serial.controllerReads > title.devices.serial.controllerReads + 50,
      },
      {
        name: 'original-vs-static-stereo-pcm',
        passed:
          expectedPcm.samples > 0 && JSON.stringify(expectedPcm) === JSON.stringify(actualPcm),
      },
    ];
    if (checks.some((check) => !check.passed)) {
      throw new Diagnostic('DK64_PLAYBACK_PARITY', JSON.stringify(checks));
    }
  }
  await assertSourceSnapshot(modelSources);
  await mkdir(cache, { recursive: true });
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
  return persistPlayback(cache, record, files, media);
}

const packagedFiles = [
  'title.json',
  'rdram.bin',
  'signal.bin',
  'title.png',
  'cpu.json',
  'rsp.json',
  'cpu-observed.json',
  'rsp-observed.json',
];

/** Cheap check for build planning: is any saved capture present? */
export async function hasDk64Capture(): Promise<boolean> {
  const directory = join(gameCaptureDirectory('n64/dk64'), 'playback');
  const names = await readdir(directory).catch(() => [] as string[]);
  for (const name of names.filter((name) => /^[a-f0-9]{64}$/.test(name))) {
    if (
      await stat(join(directory, name, 'record.json')).then(
        () => true,
        () => false,
      )
    ) {
      return true;
    }
  }
  return false;
}

/** Build input: the passing capture verified for the current sources, or
 * otherwise the newest passing capture for this cartridge. */
export async function loadDk64Capture(options: StartupOptions = {}) {
  const directory = join(gameCaptureDirectory('n64/dk64'), 'playback');
  const media = await loadDk64Cartridge(options);
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return [] as string[];
    }
    throw error;
  });
  const candidates: { root: string; record: PlaybackRecord; current: boolean; time: number }[] = [];
  for (const name of names.filter((name) => /^[a-f0-9]{64}$/.test(name))) {
    const root = join(directory, name);
    let record: PlaybackRecord;
    try {
      record = JSON.parse(await readFile(join(root, 'record.json'), 'utf8')) as PlaybackRecord;
    } catch {
      continue;
    }
    const replay = record.verification.referenceReplay;
    if (
      (replay !== 'passed' && replay !== 'not-run') ||
      record.verification.checks.some((check) => !check.passed) ||
      (record.mediaSha256 && record.mediaSha256 !== media.identity.canonicalSha256) ||
      packagedFiles.some((file) => !record.files[file])
    ) {
      continue;
    }
    let current = false;
    if (record.sourceSnapshot) {
      try {
        await assertSourceSnapshot(record.sourceSnapshot);
        current = true;
      } catch {
        current = false;
      }
    }
    candidates.push({ root, record, current, time: (await stat(root)).mtimeMs });
  }
  const passed = (record: PlaybackRecord) => record.verification.referenceReplay === 'passed';
  candidates.sort(
    (a, b) =>
      Number(b.current) - Number(a.current) ||
      Number(passed(b.record)) - Number(passed(a.record)) ||
      b.time - a.time,
  );
  const chosen = candidates[0];
  if (!chosen) {
    throw new Diagnostic(
      'DK64_CAPTURE',
      'No recovery capture for this cartridge yet. Run npm run cli -- verify-game n64/dk64 once.',
    );
  }
  const files: Record<string, Uint8Array> = {};
  for (const [name, hash] of Object.entries(chosen.record.files)) {
    if (!/^[a-z][a-z0-9.-]*$/.test(name)) {
      throw new Diagnostic('DK64_CAPTURE', 'Invalid captured file name.');
    }
    const bytes = await readFile(join(chosen.root, name));
    if (sha256(bytes) !== hash) {
      throw new Diagnostic('DK64_CAPTURE', `Changed captured file ${name}.`);
    }
    files[name] = bytes;
  }
  return {
    directory: chosen.root,
    record: chosen.record,
    files,
    media,
    current: chosen.current && passed(chosen.record),
  };
}

async function persistPlayback(
  directory: string,
  record: PlaybackRecord,
  files: Record<string, Uint8Array>,
  media: Awaited<ReturnType<typeof loadDk64Cartridge>>,
) {
  await mkdir(directory, { recursive: true });
  await Promise.all(
    Object.entries(files).map(([name, bytes]) => writeFile(join(directory, name), bytes)),
  );
  await writeFile(join(directory, 'record.json'), JSON.stringify(record, null, 2) + '\n');
  return { directory, record, files, media };
}

export interface PlaybackRecord {
  fingerprint: string;
  sourceSnapshot?: SourceSnapshot;
  origin?: Record<string, unknown>;
  mediaSha256?: string;
  verification: {
    referenceReplay: string;
    hardwareParity: string;
    gameplay: string;
    pixelPrecision: string;
    checks: { name: string; passed: boolean }[];
  };
  title: { ticks: number; fullSyncs: number };
  end: { ticks: number; fullSyncs: number };
  files: Record<string, string>;
}
