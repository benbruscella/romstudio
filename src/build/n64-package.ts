import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertSourceSnapshot,
  sourceSnapshot,
  type SourceSnapshot,
} from '../analysis/source-snapshot.js';
import { Diagnostic, sha256 } from '../core.js';
import type { GameKey } from '../game-id.js';
import { gameBuildDirectory, gameCaptureDirectory, repositoryRoot } from '../paths.js';
import { encodePng } from '../png.js';
import type { RspMachine, RspProgram } from '../runtime/rsp.js';
import type { Vr4300Machine, Vr4300Program } from '../runtime/vr4300.js';
import type { StartupOptions } from '../startup.js';
import {
  clearN64Trace,
  compactN64Checkpoint,
  type N64Checkpoint,
  type N64Launch,
} from '../systems/n64/checkpoint.js';
import type { LoadedN64Cartridge } from '../systems/n64/cartridge.js';
import type { N64Hardware } from '../systems/n64/hardware.js';
import { renderN64ColorImage } from '../systems/n64/render.js';
import { N64System } from '../systems/n64/system.js';
import { N64Recovery } from '../transpiler/n64-recovery.js';
import { importStaticProgram } from '../transpiler/program.js';
import { liftRsp, type RspInstruction } from '../transpiler/rsp.js';
import { programFiles } from '../transpiler/static.js';
import { emitVr4300Blocks } from '../transpiler/vr4300-blocks.js';
import { liftVr4300Pages, type Vr4300Instruction } from '../transpiler/vr4300.js';
import { verifyWebImports } from './web-imports.js';
import { deskModules, deskSymbols } from './web-package.js';

export interface N64PlaybackRecord {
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

export interface N64PreparedPlayback {
  directory: string;
  record: N64PlaybackRecord;
  files: Record<string, Uint8Array>;
  media: LoadedN64Cartridge;
}

export interface N64PlaybackOptions extends StartupOptions {
  onProgress?: (message: string) => void;
  /** Explicit analysis fixture, never a relabelled current-source cache. The
   * new run records its earlier origin and checks current execution afresh. */
  titleFixtureFingerprint?: string;
  /** Replay current static code against an explicitly checked earlier original
   * endpoint/PCM stream. This does not rerun original recovery under new source. */
  replayFixtureFingerprint?: string;
  /** Build: capture the original run for packaging but skip the static
   * replay comparison, which belongs to verification (`verify-game`). */
  skipReplay?: boolean;
}

export interface N64PlaybackSpec {
  gameKey: GameKey;
  codePrefix: string;
  titleFullSyncs: number;
  openingFullSyncs: number;
  budgetTicks?: number;
  minControllerReads?: number;
  clearTrace?: boolean;
  sourceFiles: readonly string[];
  loadCartridge: (options: StartupOptions) => Promise<LoadedN64Cartridge>;
  hardware?: (media: LoadedN64Cartridge) => N64Hardware;
  defaultOrigin: (media: LoadedN64Cartridge) => Record<string, unknown>;
  bootToStart: (
    media: LoadedN64Cartridge,
    recovery: N64Recovery,
    options: N64PlaybackOptions,
  ) => Promise<N64System>;
  titleControls?: (system: N64System) => void;
  onTitleSync?: (system: N64System, recovery: N64Recovery) => void;
  openingControls: (system: N64System) => void;
  openingProgress: string;
  onOpeningSync?: (system: N64System, recovery: N64Recovery) => void;
  replayProgress: (cpuCount: number, rspCount: number) => string;
  pngWidth?: (system: N64System) => number;
}

const packagedCaptureFiles = [
  'title.json',
  'rdram.bin',
  'signal.bin',
  'title.png',
  'cpu.json',
  'rsp.json',
  'cpu-observed.json',
  'rsp-observed.json',
];

/** Shared browser runtime, system hardware, play-tier and ROM Desk modules
 * shipped in every N64 static package. Cartridge packages append only their
 * own `games/n64/<id>/web/title` module. */
export const n64WebModules: readonly string[] = [
  'contracts',
  'web/audio',
  'web/gamepad',
  'web/keyboard',
  'web/saves',
  ...[
    'vr4300',
    'vr4300-control',
    'vr4300-fpu',
    'binary-float',
    'register-words',
    'vr4300-memory',
    'rsp',
    'rsp-vector',
    'rsp-reciprocal',
  ].map((name) => 'runtime/' + name),
  ...[
    'system',
    'memory',
    'interrupts',
    'video',
    'peripheral',
    'serial',
    'audio',
    'signal',
    'display',
    'texture',
    'rdp-triangle',
    'rdp-pixels',
    'rdp-combiner',
    'rdp-span-pixels',
    'render',
    'input',
    'checkpoint',
    'hardware',
    'player',
    'fast3d',
    'aspmain',
    'n-aspmain',
    'rdp-stream',
    'gpu-stream',
    'gpu-rdp-state',
  ].map((name) => 'systems/n64/' + name),
  ...['app', 'worker', 'rdp-worker', 'gpu-rdp', 'protocol', 'desk'].map(
    (name) => 'systems/n64/web/' + name,
  ),
  // ROM Desk (docs/DESK.md); its C64/NES-only adapter is not needed here.
  ...deskModules.filter((name) => name !== 'web/desk/mos6502.js').map((name) => name.slice(0, -3)),
];

/** Passive build-time PCM observer: hashes exact stereo values and source
 * rates independently of browser resampling or scheduling. */
export function observeN64Pcm(system: N64System) {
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

/** Run an N64 system until `sync` FullSyncs, collecting newly loaded RSP IMEM
 * images into `recovery` when recovering. */
export function runN64UntilSync(
  system: N64System,
  step: (cpu: Vr4300Machine) => void,
  sync: number,
  options: {
    budgetTicks?: number;
    diagnosticCode?: string;
    progress?: (message: string) => void;
    recovery?: N64Recovery;
    idleAddresses?: ReadonlySet<number>;
    clearTrace?: boolean;
  } = {},
): void {
  const budget = options.budgetTicks ?? 3_500_000_000,
    recovery = options.recovery,
    idleAddresses = options.idleAddresses,
    seenImem = new Set<string>();
  let nextProgress = Date.now() + 10000,
    transfer = system.memory.signal.transfers.length;
  while (system.memory.display.fullSyncs < sync && system.ticks < budget) {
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
      options.progress?.(
        `${system.memory.display.fullSyncs}/${sync} completed graphics tasks; ${system.ticks.toLocaleString()} functional ticks.`,
      );
      nextProgress = Date.now() + 10000;
      if (options.clearTrace) {
        clearN64Trace(system);
        transfer = system.memory.signal.transfers.length;
      }
    }
  }
  if (options.clearTrace) {
    clearN64Trace(system);
  }
  if (system.memory.display.fullSyncs !== sync) {
    throw new Diagnostic(
      options.diagnosticCode ?? 'N64_PLAYBACK_BUDGET',
      'Original opening route exceeded its functional tick budget.',
    );
  }
}

/** Verify static CPU/RSP replay on the reference tier against an original
 * endpoint and PCM stream across the five standard N64 parity checks. */
export async function verifyN64ReferenceReplay(options: {
  rom: Uint8Array;
  hardware: N64Hardware;
  title: N64Checkpoint;
  ram: Uint8Array;
  signal: Uint8Array;
  programs: ReturnType<N64Recovery['emit']>;
  native: N64System;
  expectedPcm: { samples: number; sha256: string };
  endSync: number;
  minControllerReads?: number;
  budgetTicks?: number;
  diagnosticCode: string;
  installControls: (system: N64System) => void;
  onProgress?: (message: string) => void;
  clearTrace?: boolean;
}) {
  const cpu = (await importStaticProgram<Vr4300Machine>(options.programs.cpu)) as Vr4300Program,
    rsp = (await importStaticProgram<RspMachine>(options.programs.rsp)) as RspProgram;
  const replay = new N64System(options.rom, 0, options.hardware, true);
  replay.memory.ram.bytes.set(options.ram);
  replay.memory.signal.memory.set(options.signal);
  replay.enableRsp(rsp.step, rsp.prepareLinear, rsp.runLocal);
  replay.restore(options.title);
  const staticPcm = observeN64Pcm(replay);
  options.installControls(replay);
  runN64UntilSync(replay, cpu.step, options.endSync, {
    ...(options.budgetTicks !== undefined ? { budgetTicks: options.budgetTicks } : {}),
    diagnosticCode: options.diagnosticCode,
    ...(options.onProgress ? { progress: options.onProgress } : {}),
    ...(cpu.idleAddresses ? { idleAddresses: cpu.idleAddresses } : {}),
    ...(options.clearTrace !== undefined ? { clearTrace: options.clearTrace } : {}),
  });
  const actualPcm = staticPcm();
  const minReads = options.minControllerReads ?? 50;
  const checks = [
    {
      name: 'original-vs-static-processors-devices-and-clock',
      passed:
        JSON.stringify(compactN64Checkpoint(options.native)) ===
        JSON.stringify(compactN64Checkpoint(replay)),
    },
    {
      name: 'original-vs-static-rdram',
      passed: sha256(options.native.memory.ram.bytes) === sha256(replay.memory.ram.bytes),
    },
    {
      name: 'original-vs-static-sp-memory',
      passed: sha256(options.native.memory.signal.memory) === sha256(replay.memory.signal.memory),
    },
    {
      name: 'original-controller-traffic',
      passed:
        options.native.memory.serial.controllerReads >
        options.title.devices.serial.controllerReads + minReads,
    },
    {
      name: 'original-vs-static-stereo-pcm',
      passed:
        options.expectedPcm.samples > 0 &&
        JSON.stringify(options.expectedPcm) === JSON.stringify(actualPcm),
    },
  ];
  if (checks.some((check) => !check.passed)) {
    throw new Diagnostic(options.diagnosticCode, JSON.stringify(checks));
  }
  return { actualPcm, checks };
}

/** Read a content-addressed playback capture when its hashes and source
 * snapshot match. Returns undefined when no capture exists yet. */
export async function readCachedN64Playback(
  cache: string,
  fingerprint: string,
  modelSources: SourceSnapshot,
  media: LoadedN64Cartridge,
  options: { skipReplay?: boolean; recordCode: string; hashCode: string },
): Promise<N64PreparedPlayback | undefined> {
  try {
    const record = JSON.parse(
      await readFile(join(cache, 'record.json'), 'utf8'),
    ) as N64PlaybackRecord;
    if (record.verification.referenceReplay === 'not-run' && !options.skipReplay) {
      return undefined;
    }
    if (
      record.fingerprint !== fingerprint ||
      (record.verification.referenceReplay !== 'passed' &&
        record.verification.referenceReplay !== 'not-run') ||
      record.verification.checks.some((check) => !check.passed) ||
      JSON.stringify(record.sourceSnapshot) !== JSON.stringify(modelSources)
    ) {
      throw new Diagnostic(
        options.recordCode,
        'Cached verification does not match this model snapshot.',
      );
    }
    const files = Object.fromEntries(
      await Promise.all(
        Object.entries(record.files).map(async ([name, hash]) => {
          if (!/^[a-z][a-z0-9.-]*$/.test(name)) {
            throw new Diagnostic(options.hashCode, 'Invalid cached file name.');
          }
          const bytes = await readFile(join(cache, name));
          if (sha256(bytes) !== hash) {
            throw new Diagnostic(options.hashCode, `Changed cached input ${name}.`);
          }
          return [name, bytes];
        }),
      ),
    );
    return { directory: cache, record, files, media };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

export async function persistN64Playback(
  directory: string,
  record: N64PlaybackRecord,
  files: Record<string, Uint8Array>,
  media: LoadedN64Cartridge,
): Promise<N64PreparedPlayback> {
  await mkdir(directory, { recursive: true });
  await Promise.all(
    Object.entries(files).map(([name, bytes]) => writeFile(join(directory, name), bytes)),
  );
  await writeFile(join(directory, 'record.json'), JSON.stringify(record, null, 2) + '\n');
  return { directory, record, files, media };
}

/** Cheap check for build planning: is any saved playback capture present? */
export async function hasN64Capture(gameKey: GameKey): Promise<boolean> {
  const directory = join(gameCaptureDirectory(gameKey), 'playback');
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
export async function loadN64Capture(
  gameKey: GameKey,
  media: LoadedN64Cartridge,
  diagnosticCode: string,
): Promise<N64PreparedPlayback & { current: boolean }> {
  const directory = join(gameCaptureDirectory(gameKey), 'playback');
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return [] as string[];
    }
    throw error;
  });
  const candidates: { root: string; record: N64PlaybackRecord; current: boolean; time: number }[] =
    [];
  for (const name of names.filter((name) => /^[a-f0-9]{64}$/.test(name))) {
    const root = join(directory, name);
    let record: N64PlaybackRecord;
    try {
      record = JSON.parse(await readFile(join(root, 'record.json'), 'utf8')) as N64PlaybackRecord;
    } catch {
      continue;
    }
    const replay = record.verification.referenceReplay;
    if (
      (replay !== 'passed' && replay !== 'not-run') ||
      record.verification.checks.some((check) => !check.passed) ||
      (record.mediaSha256 && record.mediaSha256 !== media.identity.canonicalSha256) ||
      packagedCaptureFiles.some((file) => !record.files[file])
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
  const passed = (record: N64PlaybackRecord) => record.verification.referenceReplay === 'passed';
  candidates.sort(
    (a, b) =>
      Number(b.current) - Number(a.current) ||
      Number(passed(b.record)) - Number(passed(a.record)) ||
      b.time - a.time,
  );
  const chosen = candidates[0];
  if (!chosen) {
    throw new Diagnostic(
      diagnosticCode,
      `No recovery capture for this cartridge yet. Run npm run cli -- verify-game ${gameKey} once.`,
    );
  }
  const files: Record<string, Uint8Array> = {};
  for (const [name, hash] of Object.entries(chosen.record.files)) {
    if (!/^[a-z][a-z0-9.-]*$/.test(name)) {
      throw new Diagnostic(diagnosticCode, 'Invalid captured file name.');
    }
    const bytes = await readFile(join(chosen.root, name));
    if (sha256(bytes) !== hash) {
      throw new Diagnostic(diagnosticCode, `Changed captured file ${name}.`);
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

/** Shared N64 recovery, reference-replay verification and capture caching.
 * Cartridge modules supply only boot/control hooks, sync boundaries and
 * coverage envelopes. */
export async function prepareN64Playback(
  spec: N64PlaybackSpec,
  options: N64PlaybackOptions = {},
): Promise<N64PreparedPlayback> {
  const prefix = spec.codePrefix;
  if (options.titleFixtureFingerprint && options.replayFixtureFingerprint) {
    throw new Diagnostic(
      `${prefix}_FIXTURE_MODE`,
      'Select a title fixture or an original replay reference, not both.',
    );
  }
  const directory = join(gameCaptureDirectory(spec.gameKey), 'playback');
  await mkdir(directory, { recursive: true });
  const media = await spec.loadCartridge(options);
  const hardware = spec.hardware ? spec.hardware(media) : media.hardware;
  let fixture: { record: N64PlaybackRecord; files: Record<string, Uint8Array> } | undefined;
  if (options.titleFixtureFingerprint || options.replayFixtureFingerprint) {
    const id = (options.titleFixtureFingerprint ?? options.replayFixtureFingerprint)!;
    if (!/^[a-f0-9]{64}$/.test(id)) {
      throw new Diagnostic(
        `${prefix}_TITLE_FIXTURE`,
        'Expected a captured-title source fingerprint.',
      );
    }
    const root = join(directory, id);
    const record = JSON.parse(
      await readFile(join(root, 'record.json'), 'utf8'),
    ) as N64PlaybackRecord;
    if (
      record.fingerprint !== id ||
      record.verification.referenceReplay !== 'passed' ||
      record.verification.checks.some((check) => !check.passed)
    ) {
      throw new Diagnostic(
        `${prefix}_TITLE_FIXTURE`,
        'The earlier capture has no successful recorded replay.',
      );
    }
    const files: Record<string, Uint8Array> = {};
    for (const [name, hash] of Object.entries(record.files)) {
      if (!/^[a-z][a-z0-9.-]*$/.test(name)) {
        throw new Diagnostic(`${prefix}_TITLE_FIXTURE`, 'Invalid captured file name.');
      }
      const bytes = await readFile(join(root, name));
      if (sha256(bytes) !== hash) {
        throw new Diagnostic(`${prefix}_TITLE_FIXTURE`, `Changed earlier capture: ${name}.`);
      }
      files[name] = bytes;
    }
    if (record.mediaSha256 && record.mediaSha256 !== media.identity.canonicalSha256) {
      throw new Diagnostic(
        `${prefix}_TITLE_FIXTURE`,
        'The captured cartridge differs from this recipe.',
      );
    }
    if (
      !files['title.json'] ||
      files['rdram.bin']?.length !== hardware.ramBytes ||
      files['signal.bin']?.length !== 8192
    ) {
      throw new Diagnostic(
        `${prefix}_TITLE_FIXTURE`,
        'The captured title memories are incomplete.',
      );
    }
    fixture = { record, files };
  }
  const origin = fixture
    ? {
        kind: options.replayFixtureFingerprint
          ? 'earlier-verified-original-endpoint'
          : 'earlier-captured-title-fixture',
        sourceFingerprint: fixture.record.fingerprint,
        files: Object.fromEntries(
          (options.replayFixtureFingerprint
            ? Object.keys(fixture.record.files)
            : ['title.json', 'rdram.bin', 'signal.bin']
          ).map((name) => [name, fixture!.record.files[name]]),
        ),
        earlierStartup: 'not reverified under the current model',
      }
    : spec.defaultOrigin(media);
  const modelSources = await sourceSnapshot([
    ...spec.sourceFiles,
    'src/systems/n64/web/worker.ts',
    'src/systems/n64/web/app.ts',
  ]);
  const fingerprint = sha256(JSON.stringify([media.identity, origin, modelSources]));
  // Capture cache is content-addressed to the exact media, fixture and modeled
  // machine semantics. No manual dist/work scratch file is an input.
  const cache = join(directory, fingerprint);
  const cached = await readCachedN64Playback(cache, fingerprint, modelSources, media, {
    ...(options.skipReplay ? { skipReplay: true } : {}),
    recordCode: `${prefix}_PLAYBACK_RECORD`,
    hashCode: `${prefix}_PLAYBACK_HASH`,
  });
  if (cached) {
    return cached;
  }
  const runOptions = {
    ...(spec.budgetTicks !== undefined ? { budgetTicks: spec.budgetTicks } : {}),
    diagnosticCode: `${prefix}_PLAYBACK_BUDGET`,
    ...(options.onProgress ? { progress: options.onProgress } : {}),
    ...(spec.clearTrace !== undefined ? { clearTrace: spec.clearTrace } : {}),
  };
  if (options.replayFixtureFingerprint && fixture) {
    const files = fixture.files;
    if (
      !fixture.record.verification.checks.some(
        (c) => c.name === 'original-vs-static-stereo-pcm' && c.passed,
      ) ||
      !files['end.json'] ||
      files['end-rdram.bin']?.length !== hardware.ramBytes ||
      files['end-signal.bin']?.length !== 8192 ||
      !files['pcm.json']
    ) {
      throw new Diagnostic(
        `${prefix}_REPLAY_REFERENCE`,
        'The reference needs a checked original endpoint and stereo PCM stream. Run original/static recovery first.',
      );
    }
    const title = JSON.parse(Buffer.from(files['title.json']!).toString()) as N64Checkpoint,
      expected = JSON.parse(Buffer.from(files['end.json']).toString()) as N64Checkpoint,
      pcm = JSON.parse(Buffer.from(files['pcm.json']).toString()) as {
        encoding: string;
        original: { samples: number; sha256: string };
      };
    if (
      title.devices.display.fullSyncs !== spec.titleFullSyncs ||
      expected.devices.display.fullSyncs !== spec.openingFullSyncs ||
      pcm.encoding !== 'float64le-left-right-source-rate' ||
      !Number.isSafeInteger(pcm.original.samples) ||
      pcm.original.samples < 1 ||
      !/^[a-f0-9]{64}$/.test(pcm.original.sha256)
    ) {
      throw new Diagnostic(
        `${prefix}_REPLAY_REFERENCE`,
        'The original reference boundary or PCM encoding is invalid.',
      );
    }
    options.onProgress?.(
      'Comparing current static execution with the explicitly selected earlier original endpoint and PCM stream…',
    );
    const cpu = (await importStaticProgram<Vr4300Machine>(
        liftVr4300Pages(
          JSON.parse(Buffer.from(files['cpu.json']!).toString()) as Vr4300Instruction[],
        ),
      )) as Vr4300Program,
      rsp = (await importStaticProgram<RspMachine>(
        liftRsp(JSON.parse(Buffer.from(files['rsp.json']!).toString()) as RspInstruction[]),
      )) as RspProgram,
      replay = new N64System(media.rom, 0, hardware, true);
    replay.memory.ram.bytes.set(files['rdram.bin']!);
    replay.memory.signal.memory.set(files['signal.bin']!);
    replay.enableRsp(rsp.step, rsp.prepareLinear, rsp.runLocal);
    replay.restore(title);
    spec.openingControls(replay);
    const finishPcm = observeN64Pcm(replay);
    runN64UntilSync(replay, cpu.step, spec.openingFullSyncs, {
      ...runOptions,
      ...(cpu.idleAddresses ? { idleAddresses: cpu.idleAddresses } : {}),
    });
    const actualPcm = finishPcm();
    const minReads = spec.minControllerReads ?? 50;
    const checks = [
      {
        name: 'captured-original-vs-static-processors-devices-and-clock',
        passed: JSON.stringify(compactN64Checkpoint(replay)) === JSON.stringify(expected),
      },
      {
        name: 'captured-original-vs-static-rdram',
        passed: sha256(replay.memory.ram.bytes) === fixture.record.files['end-rdram.bin'],
      },
      {
        name: 'captured-original-vs-static-sp-memory',
        passed: sha256(replay.memory.signal.memory) === fixture.record.files['end-signal.bin'],
      },
      {
        name: 'captured-original-controller-traffic',
        passed:
          replay.memory.serial.controllerReads > title.devices.serial.controllerReads + minReads,
      },
      {
        name: 'captured-original-vs-static-stereo-pcm',
        passed:
          actualPcm.samples === pcm.original.samples && actualPcm.sha256 === pcm.original.sha256,
      },
    ];
    if (checks.some((c) => !c.passed)) {
      throw new Diagnostic(`${prefix}_REFERENCE_PARITY`, JSON.stringify(checks));
    }
    await assertSourceSnapshot(modelSources);
    const record: N64PlaybackRecord = {
      fingerprint,
      sourceSnapshot: modelSources,
      origin,
      mediaSha256: media.identity.canonicalSha256,
      verification: {
        referenceReplay: 'passed',
        hardwareParity: 'unverified',
        gameplay: 'unverified',
        pixelPrecision: 'functional-approximation',
        checks,
      },
      title: fixture.record.title,
      end: fixture.record.end,
      files: fixture.record.files,
    };
    return persistN64Playback(cache, record, files, media);
  }
  const recovery = new N64Recovery();
  let native: N64System;
  if (fixture) {
    options.onProgress?.(
      'Restoring the explicitly selected earlier title fixture; checking current original/static execution from that state…',
    );
    native = new N64System(media.rom, 0, hardware);
    native.memory.ram.bytes.set(fixture.files['rdram.bin']!);
    native.memory.signal.memory.set(fixture.files['signal.bin']!);
    native.restore(
      JSON.parse(Buffer.from(fixture.files['title.json']!).toString()) as N64Checkpoint,
    );
    if (native.memory.display.fullSyncs !== spec.titleFullSyncs) {
      throw new Diagnostic(
        `${prefix}_TITLE_FIXTURE`,
        `Expected the original title at FullSync ${spec.titleFullSyncs}.`,
      );
    }
  } else {
    native = await spec.bootToStart(media, recovery, options);
  }
  native.memory.display.beforeDraw = undefined;
  native.enableRsp(recovery.stepRsp);
  recovery.includeRspMemory(native.memory.signal.memory.subarray(4096));
  if (!fixture) {
    spec.titleControls?.(native);
  }
  runN64UntilSync(native, recovery.stepCpu, spec.titleFullSyncs, {
    ...runOptions,
    recovery,
    idleAddresses: recovery.idleAddresses,
  });
  spec.onTitleSync?.(native, recovery);
  const title = compactN64Checkpoint(native),
    ram = native.memory.ram.bytes.slice(),
    signal = native.memory.signal.memory.slice();
  const titlePixels = renderN64ColorImage(ram, native.memory.display.colorImage, 240);
  const titleWidth = spec.pngWidth ? spec.pngWidth(native) : native.memory.display.colorImage.width;
  const originalPcm = observeN64Pcm(native);
  spec.openingControls(native);
  options.onProgress?.(spec.openingProgress);
  runN64UntilSync(native, recovery.stepCpu, spec.openingFullSyncs, {
    ...runOptions,
    recovery,
    idleAddresses: recovery.idleAddresses,
  });
  spec.onOpeningSync?.(native, recovery);
  const programs = recovery.emit();
  options.onProgress?.(
    spec.replayProgress(programs.cpu.instructions.length, programs.rsp.instructions.length),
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
      hardware,
      title,
      ram,
      signal,
      programs,
      native,
      expectedPcm,
      endSync: spec.openingFullSyncs,
      ...(spec.minControllerReads !== undefined
        ? { minControllerReads: spec.minControllerReads }
        : {}),
      ...(spec.budgetTicks !== undefined ? { budgetTicks: spec.budgetTicks } : {}),
      diagnosticCode: `${prefix}_PLAYBACK_PARITY`,
      installControls: spec.openingControls,
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
      ...(spec.clearTrace !== undefined ? { clearTrace: spec.clearTrace } : {}),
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
  // Keep a checked original endpoint for later performance/debug fixtures.
  // The browser still starts at the original title unless explicitly testing
  // a different declared capture; these files remain analysis inputs.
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
  put('title.png', encodePng(titleWidth, 240, titlePixels));
  put('cpu.json', JSON.stringify(programs.cpu.instructions));
  put('rsp.json', JSON.stringify(programs.rsp.instructions));
  put('cpu-observed.json', JSON.stringify(recovery.observations('cpu')));
  put('rsp-observed.json', JSON.stringify(recovery.observations('rsp')));
  const openingWidth = spec.pngWidth
    ? spec.pngWidth(native)
    : native.memory.display.colorImage.width;
  put(
    'opening.png',
    encodePng(
      openingWidth,
      240,
      renderN64ColorImage(native.memory.ram.bytes, native.memory.display.colorImage, 240),
    ),
  );
  const record: N64PlaybackRecord = {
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
    title: { ticks: title.ticks, fullSyncs: spec.titleFullSyncs },
    end: { ticks: native.ticks, fullSyncs: spec.openingFullSyncs },
    files: Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, sha256(bytes)])),
  };
  return persistN64Playback(cache, record, files, media);
}

/** Build: package the saved recovery capture with the current code, running
 * a one-time capture (without replay comparison) when dist/ is clean. */
export async function packageN64Web<TResult>(
  spec: {
    gameKey: GameKey;
    label: string;
    captureCode: string;
    beforePackage?: (options: N64PlaybackOptions) => Promise<void>;
    loadCapture: (options: StartupOptions) => Promise<N64PreparedPlayback & { current: boolean }>;
    prepare: (options: N64PlaybackOptions) => Promise<N64PreparedPlayback>;
    packagePlayback: (
      prepared: N64PreparedPlayback,
      options: StartupOptions & { verified?: boolean },
    ) => Promise<TResult>;
  },
  options: N64PlaybackOptions = {},
): Promise<TResult> {
  await spec.beforePackage?.(options);
  let capture: N64PreparedPlayback & { current: boolean };
  try {
    capture = await spec.loadCapture(options);
  } catch (error) {
    if (!(error instanceof Diagnostic) || error.code !== spec.captureCode) {
      throw error;
    }
    options.onProgress?.(
      `No ${spec.label} capture yet; running the original recovery once (no comparison)…`,
    );
    await spec.prepare({ ...options, skipReplay: true });
    capture = await spec.loadCapture(options);
  }
  options.onProgress?.(
    capture.current
      ? `Packaging ${spec.label} from the capture verified for the current sources…`
      : `Packaging ${spec.label} from capture ${capture.record.fingerprint.slice(0, 8)}…; verification is stale until npm run cli -- verify-game ${spec.gameKey}.`,
  );
  return spec.packagePlayback(capture, { ...options, verified: capture.current });
}

/** Shared static N64 web packager. Emits recovered CPU/RSP instruction pages,
 * play-tier compiled blocks, chunked observations, shared runtime/system/Desk
 * modules, and a verified package manifest. */
export async function packageN64Playback(
  prepared: N64PreparedPlayback,
  config: {
    gameKey: GameKey;
    titleId: string;
    hardware?: N64Hardware;
    blockTicksPerInstruction?: number;
    width?: number;
    height?: number;
    observedScope: string;
    recoveryScope: string;
    consoleReset: string;
    defaultOrigin: Record<string, unknown>;
    snapshotCode: string;
    learnDocs: readonly (readonly [string, string])[];
    extraFiles?: (
      put: (name: string, bytes: Uint8Array | string) => Promise<void>,
    ) => Promise<void>;
  },
  options: StartupOptions & { verified?: boolean } = {},
) {
  const verified = options.verified ?? true;
  if (verified) {
    if (!prepared.record.sourceSnapshot) {
      throw new Diagnostic(
        config.snapshotCode,
        'Use an earlier capture as a declared fixture and reverify the current model before packaging.',
      );
    }
    await assertSourceSnapshot(prepared.record.sourceSnapshot);
  }
  const directory = resolve(options.outputDirectory ?? gameBuildDirectory(config.gameKey));
  const compiled = fileURLToPath(new URL('../', import.meta.url));
  const files: Record<string, string> = {},
    sources = new Map<string, string>();
  const put = async (name: string, bytes: Uint8Array | string) => {
    await mkdir(dirname(join(directory, name)), { recursive: true });
    await writeFile(join(directory, name), bytes);
    files[name] = sha256(bytes);
    if (name.endsWith('.js')) {
      sources.set(name, typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString());
    }
  };
  const asset = async (bytes: Uint8Array, extension = 'bin') => {
    const name = `assets/${sha256(bytes)}.${extension}`;
    await put(name, bytes);
    return name;
  };
  const launch: N64Launch = {
    schemaVersion: 1,
    state: JSON.parse(Buffer.from(prepared.files['title.json']!).toString()) as N64Checkpoint,
    assets: {
      cartridge: await asset(prepared.media.rom),
      rdram: await asset(prepared.files['rdram.bin']!),
      signal: await asset(prepared.files['signal.bin']!),
    },
    cartridgeSha256: prepared.media.identity.canonicalSha256,
    hardware: config.hardware ?? prepared.media.hardware,
    ...(config.blockTicksPerInstruction !== undefined
      ? { blockTicksPerInstruction: config.blockTicksPerInstruction }
      : {}),
    width: config.width ?? 320,
    height: config.height ?? 240,
  };
  await put('checkpoint.json', JSON.stringify(launch));
  await put('reference-final.png', prepared.files['title.png']!);
  await put('package.json', JSON.stringify({ type: 'module' }));
  const cpuInstructions = JSON.parse(
    Buffer.from(prepared.files['cpu.json']!).toString(),
  ) as Vr4300Instruction[];
  const cpu = liftVr4300Pages(cpuInstructions);
  for (const [name, source] of Object.entries(emitVr4300Blocks(cpuInstructions).files)) {
    await put('game-code/' + name, source);
  }
  const rsp = liftRsp(
    JSON.parse(Buffer.from(prepared.files['rsp.json']!).toString()) as RspInstruction[],
  );
  for (const [folder, program] of [
    ['game-code/', cpu],
    ['game-code/rsp-play/', rsp],
  ] as const) {
    for (const [name, source] of Object.entries(programFiles(program, true))) {
      await put(
        folder + name,
        folder === 'game-code/rsp-play/' && name.endsWith('.ts')
          ? source.replace("'../runtime/rsp.js'", "'../../runtime/rsp.js'")
          : source,
      );
    }
  }
  for (const [processor, folder] of [
    ['cpu', 'game-code/'],
    ['rsp', 'game-code/rsp-play/'],
  ] as const) {
    const observations = JSON.parse(
      Buffer.from(prepared.files[processor + '-observed.json']!).toString(),
    ) as unknown[];
    const parts: string[] = [];
    if (observations.length > 1000) {
      for (let offset = 0; offset < observations.length; offset += 1000) {
        const name = `observations/${(offset / 1000).toString(16).padStart(4, '0')}.json`;
        await put(folder + name, JSON.stringify(observations.slice(offset, offset + 1000)));
        parts.push(name);
      }
    }
    await put(
      folder + 'observed-source.json',
      JSON.stringify({
        schemaVersion: 1,
        architecture: processor === 'cpu' ? 'mips3-vr4300' : 'n64-rsp',
        scope: config.observedScope,
        observationCount: observations.length,
        mappings: parts.length ? [] : observations,
        ...(parts.length ? { parts } : {}),
      }),
    );
  }
  if (config.extraFiles) {
    await config.extraFiles(put);
  }
  const modules = [...n64WebModules, `games/${config.gameKey}/web/title`];
  for (const name of modules) {
    await put(name + '.js', await readFile(join(compiled, name + '.js')));
    if (name.startsWith('runtime/')) {
      await put(name + '.d.ts', await readFile(join(compiled, name + '.d.ts')));
    }
  }
  await put(
    'index.html',
    (await readFile(join(repositoryRoot, 'src/web/index.html'), 'utf8')).replace(
      './web/app.js',
      './systems/n64/web/app.js',
    ),
  );
  await put('style.css', await readFile(join(repositoryRoot, 'src/web/style.css')));
  const symbols = await deskSymbols(config.gameKey);
  if (symbols) {
    await put('desk/symbols.json', symbols);
  }
  for (const [name, source] of config.learnDocs) {
    await put(
      'learn/' + name,
      await readFile(join(repositoryRoot, 'src/games', config.gameKey, source)),
    );
  }
  verifyWebImports(sources);
  if (verified) {
    await assertSourceSnapshot(prepared.record.sourceSnapshot!);
  }
  const manifest = {
    schemaVersion: 2,
    titleId: config.titleId,
    gameKey: config.gameKey,
    system: 'n64',
    build: { status: 'release-ready', playable: true, artifact: 'static-n64-worker-study' },
    backend: {
      cpu: 'mips3-vr4300',
      signalProcessor: 'n64-rsp',
      execution: 'static-original-instruction-functions',
      scheduling: 'dedicated-browser-worker',
    },
    verification: verified
      ? prepared.record.verification
      : {
          ...prepared.record.verification,
          referenceReplay: 'stale',
          currentSource: `Packaged with current code from capture ${prepared.record.fingerprint}; not verified for these sources.`,
        },
    recovery: {
      sourceFingerprint: prepared.record.fingerprint,
      modelSourceFiles: Object.keys(prepared.record.sourceSnapshot?.files ?? {}).length,
      modelSourceFingerprint: sha256(JSON.stringify(prepared.record.sourceSnapshot ?? null)),
      origin: prepared.record.origin ?? config.defaultOrigin,
      checkedFullSyncs: [prepared.record.title.fullSyncs, prepared.record.end.fullSyncs],
      scope: config.recoveryScope,
    },
    launch: {
      origin: 'original captured title',
      consoleReset: config.consoleReset,
      ticks: prepared.record.title.ticks,
    },
    shell: {
      kind: 'n64-worker-shell',
      runtime: 'vr4300-rsp-static',
      titleModule: `../games/${config.gameKey}/web/title.js`,
      inputFormat: 'n64-controller',
    },
    media: prepared.media.identity,
    example: { controlFrames: 0, completion: false },
    exportId: sha256(JSON.stringify(files)),
    files,
  };
  await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { outputDirectory: directory, manifest };
}
