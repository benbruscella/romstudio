import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { C64AnalysisJob, C64AnalysisResult } from '../analysis/c64-worker.js';
import { analyseInProcess } from '../analysis/process.js';
import { Diagnostic } from '../core.js';
import { gameBuildDirectory, repositoryRoot } from '../paths.js';
import type { StartupOptions } from '../startup.js';
import type { C64TimingId } from '../systems/c64/hardware.js';
import type { RecordedControls } from '../systems/c64/input.js';
import { c64BrowserPackage } from '../systems/c64/package.js';
import { decodeBase64, type C64Checkpoint } from '../systems/c64/snapshot.js';
import type { Instruction } from '../transpiler/mos6502.js';
import {
  emitRecoveredProgram,
  knownMemoryInstructions,
  recoverStaticBranches,
  writeStaticProgram,
} from '../transpiler/program.js';
import type { RecoveryResult } from '../transpiler/recover.js';
import { packageWeb } from './web-package.js';

export interface C64Route {
  readonly id: string;
  readonly frames: number;
  readonly inputs: RecordedControls[];
  readonly maxInstructions?: number;
}

export interface C64BootOutput {
  checkpoint: C64Checkpoint;
  buildId: string;
  mediaSha256: string;
  trace?: RecoveryResult;
}

export interface C64GameStudy {
  readonly id: string;
  readonly title: string;
  readonly timing?: C64TimingId;
  readonly joystickPort?: 1 | 2;
  readonly controlAddress?: number;
  readonly logicAddress?: number;
  readonly undocumentedOpcodes?: number[];
  readonly staticRange?: { start: number; end: number };
  readonly knownRange?: { start: number; end: number };
  readonly buildStatus?: 'release-ready' | 'partial-title';
  readonly artifact?: string;
  readonly launchCheckpointLabel: string;
  readonly bootProgress?: string;
  readonly titleModules?: string[];
  readonly learning?: { source: string; relative: string }[];
  readonly limitations: string[];
  readonly routes: readonly C64Route[];
  boot(options: C64BuildOptions & { outputDirectory: string }): Promise<C64BootOutput>;
}

export type C64BuildOptions = StartupOptions & {
  onProgress?: (message: string) => void;
  /** Replay the exported static program against original-instruction traces
   * and assert parity (default true). `npm run build` passes false: packages
   * are identical, only the manifest's verification section reports 'not-run'. */
  verify?: boolean;
};

/** Common C64 recovery, original-vs-static verification, and web packaging.
 * Per-game boot, routes and prose stay in `src/games/c64/<game>/`. */
export async function buildC64Game(study: C64GameStudy, options: C64BuildOptions = {}) {
  const verify = options.verify ?? true;
  const directory = resolve(options.outputDirectory ?? gameBuildDirectory(`c64/${study.id}`));
  options.onProgress?.(study.bootProgress ?? `Booting ${study.title}`);
  const boot = await study.boot({
    ...options,
    outputDirectory: join(directory, 'analysis/boot'),
  });
  const worker = new URL('../analysis/c64-worker.js', import.meta.url);
  await mkdir(join(directory, 'analysis/routes'), { recursive: true });
  const traces: { route: C64Route; evidence: C64AnalysisResult }[] = [];
  for (const route of study.routes) {
    options.onProgress?.(`Recovering ${study.title}: ${route.id}`);
    const evidence = await analyseInProcess<C64AnalysisJob, C64AnalysisResult>(worker, {
      checkpoint: boot.checkpoint,
      ...(study.controlAddress !== undefined ? { controlAddress: study.controlAddress } : {}),
      ...(study.logicAddress !== undefined ? { logicAddress: study.logicAddress } : {}),
      joystickPort: study.joystickPort ?? 2,
      frames: route.frames,
      inputs: route.inputs,
      ...(route.maxInstructions !== undefined ? { maxInstructions: route.maxInstructions } : {}),
      ...(study.undocumentedOpcodes?.length
        ? { undocumentedOpcodes: study.undocumentedOpcodes }
        : {}),
      captureDisplay: true,
      captureAudio: true,
    });
    await writeFile(
      join(directory, 'analysis/routes', `${route.id}.json`),
      JSON.stringify({ ...evidence, pixels: undefined }),
    );
    traces.push({ route, evidence });
  }

  const decodeOptions = study.undocumentedOpcodes?.length
    ? { undocumentedOpcodes: study.undocumentedOpcodes }
    : {};
  const staticRange = study.staticRange ?? { start: 0x0800, end: 0x10000 };
  const knownRange = study.knownRange ?? { start: 0x0200, end: 0x10000 };
  const flow = recoverStaticBranches(
    boot.checkpoint,
    traces.flatMap((trace) => trace.evidence.trace!.variants.map((variant) => variant.address)),
    staticRange,
    decodeOptions,
  );
  // Cover mapped cartridge, BASIC and KERNAL ROMs when present in the checkpoint.
  const romEnvelope: Instruction[] = [];
  const addRomRange = (base: number, encoded?: string) => {
    if (!encoded) {
      return;
    }
    const rom = decodeBase64(encoded);
    const ram = new Uint8Array(65536);
    const known = new Uint8Array(65536);
    ram.set(rom, base);
    known.fill(1, base, base + rom.length);
    romEnvelope.push(
      ...knownMemoryInstructions(
        { ram, known },
        { start: base, end: base + rom.length },
        decodeOptions,
      ),
    );
  };
  addRomRange(0x8000, boot.checkpoint.cartridge?.romL);
  addRomRange(
    boot.checkpoint.cartridge?.exrom && !boot.checkpoint.cartridge?.game ? 0xe000 : 0xa000,
    boot.checkpoint.cartridge?.romH,
  );
  addRomRange(0xa000, boot.checkpoint.basicRom);
  addRomRange(0xe000, boot.checkpoint.kernalRom);
  const program = emitRecoveredProgram(
    [...(boot.trace ? [boot.trace] : []), ...traces.map((trace) => trace.evidence.trace!)],
    decodeOptions,
    [
      ...flow.instructions,
      ...knownMemoryInstructions(boot.checkpoint, knownRange, decodeOptions),
      ...romEnvelope,
    ],
  );
  const checks: { name: string; passed: boolean }[] = [];
  if (verify) {
    const temporary = await mkdtemp(join(tmpdir(), `rom-studio-c64-${study.id}-`));
    try {
      await writeFile(join(temporary, 'package.json'), JSON.stringify({ type: 'module' }));
      const path = join(temporary, 'program.js');
      await writeStaticProgram(program, temporary);
      for (const trace of traces) {
        options.onProgress?.(`Checking exported ${study.title}: ${trace.route.id}`);
        const replay = await analyseInProcess<C64AnalysisJob, C64AnalysisResult>(worker, {
          checkpoint: boot.checkpoint,
          ...(study.controlAddress !== undefined ? { controlAddress: study.controlAddress } : {}),
          ...(study.logicAddress !== undefined ? { logicAddress: study.logicAddress } : {}),
          joystickPort: study.joystickPort ?? 2,
          frames: trace.route.frames,
          inputs: trace.evidence.inputs,
          ...(trace.route.maxInstructions !== undefined
            ? { maxInstructions: trace.route.maxInstructions }
            : {}),
          captureDisplay: true,
          captureAudio: true,
          program: pathToFileURL(path).href,
        });
        checks.push({
          name: `${trace.route.id}-static-replay`,
          passed:
            JSON.stringify(replay.fingerprint) === JSON.stringify(trace.evidence.fingerprint) &&
            replay.audioHash === trace.evidence.audioHash,
        });
      }
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }
  checks.push({
    name: 'static-code',
    passed: !/\b(?:eval|new Function)\s*\(/.test(program.javascript),
  });
  if (checks.some((check) => !check.passed)) {
    throw new Diagnostic('C64_PARITY', JSON.stringify(checks));
  }

  const example = traces.find((trace) => trace.route.id === 'example') ?? traces[0]!;
  const learning = study.learning ?? [
    {
      source: join(repositoryRoot, `src/games/c64/${study.id}/README.md`),
      relative: 'learn/README.md',
    },
  ];
  const manifest = await packageWeb({
    directory,
    titleId: study.id,
    system: c64BrowserPackage,
    checkpoint: boot.checkpoint,
    program,
    inputs: example.evidence.inputs,
    pixels: example.evidence.pixels!,
    titleModules: study.titleModules ?? [`games/c64/${study.id}/web/title.js`],
    learning,
    manifest: {
      title: study.title,
      buildId: boot.buildId,
      build: {
        status: study.buildStatus ?? 'release-ready',
        artifact: study.artifact ?? 'static-c64-browser-study',
        playable: true,
      },
      verification: {
        referenceReplay: verify ? 'passed' : 'not-run',
        hardwareParity: 'unverified',
        checks,
      },
      backend: {
        kind: 'static-source-address-functions',
        shapes: program.shapes.length,
        dynamicCompilerInBrowser: false,
      },
      launch: {
        checkpoint: study.launchCheckpointLabel,
        timing: study.timing ?? 'pal-6569',
        originalBootReplayedDuringBuild: true,
      },
      example: { controlFrames: example.route.frames, completion: false },
      audio: {
        kind: 'approximate-sid',
        samples: example.evidence.audioSamples ?? 0,
        sampleReplay: verify ? 'passed' : 'not-run',
      },
      media: { sha256: boot.mediaSha256 },
      limitations: study.limitations,
    },
  });
  return { outputDirectory: directory, manifest };
}
