import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pcm16Wave } from '../analysis/audio-file.js';
import { nesProgramInstructions, type Mmc3CodeWindows } from '../analysis/nes-code.js';
import type { NesAnalysisJob, NesAnalysisResult, NesRoute } from '../analysis/nes-worker.js';
import { analyseInProcess } from '../analysis/process.js';
import {
  reviewedSymbols,
  structuredStudy,
  type StructuredStudy,
} from '../analysis/structured-study.js';
import { Diagnostic, sha256 } from '../core.js';
import { gameBuildDirectory, repositoryRoot } from '../paths.js';
import type { StartupOptions } from '../startup.js';
import { nesBrowserPackage } from '../systems/nes.js';
import { loadNesCartridge } from '../systems/nes/recipe.js';
import { NesSystemBus } from '../systems/nes/system.js';
import { decode, listing } from '../transpiler/mos6502.js';
import type { EntrySample } from '../transpiler/mos6502-structure-check.js';
import {
  emitRecoveredProgram,
  recoverStaticBranches,
  writeStaticProgram,
} from '../transpiler/program.js';
import { packageWeb } from './web-package.js';

/** Rebuild 64 KiB memory images for captured entry states: internal RAM and its
 * mirrors at $0000–$1FFF, the cartridge's mapped $6000–$FFFF. Device registers
 * read as zero, the same for both forms under comparison. */
function nesEntrySamples(result: NesAnalysisResult): EntrySample[] {
  const windows = result.entries?.windows ?? {};
  return (result.entries?.samples ?? []).map((sample) => {
    const memory = new Uint8Array(65536);
    const ram = Buffer.from(sample.ram, 'base64');
    for (let address = 0; address < 0x2000; address++) {
      memory[address] = ram[address & 0x7ff]!;
    }
    memory.set(Buffer.from(windows[sample.cartridge]!, 'base64'), 0x6000);
    return { entry: sample.address, cpu: sample.cpu, memory };
  });
}

export interface NesGameStudy {
  id: string;
  title: string;
  routes: readonly NesRoute[];
  /** Build checked structured routines for Learn (issue #10). */
  structured?: boolean;
  /** Optional MMC3 window-to-bank coverage envelope (reduces lifting pure data banks). */
  mmc3Windows?: Mmc3CodeWindows;
}

export type NesBuildOptions = StartupOptions & {
  onProgress?: (message: string) => void;
  /** Run the original/static comparisons (exported-program replay of every route
   * with fingerprint and per-frame PCM checks). Default true, as `verify-game`
   * and tests need. `false` packages the same files from original recovery alone
   * and records the reference replay as 'not-run'. */
  verify?: boolean;
};

/** Common NES recovery and packaging. Per-game choices and input routes are
 * data supplied by the study; cartridge/PPU/timing behavior stays in the system. */
export async function buildNesGame(study: NesGameStudy, options: NesBuildOptions = {}) {
  const verify = options.verify ?? true;
  const { recipe, recipeBytes, media, timing, launch } = await loadNesCartridge(
    join(repositoryRoot, `src/games/nes/${study.id}/recipe.json`),
    options,
  );
  const directory = resolve(options.outputDirectory ?? gameBuildDirectory(`nes/${study.id}`));
  await mkdir(join(directory, 'analysis'), { recursive: true });
  const worker = new URL('../analysis/nes-worker.js', import.meta.url),
    traces: { route: NesRoute; result: NesAnalysisResult }[] = [];
  for (const route of study.routes) {
    options.onProgress?.(`Recovering ${study.title}: ${route.id}`);
    const result = await analyseInProcess<NesAnalysisJob, NesAnalysisResult>(worker, {
      launch,
      route,
      captureAudio: route.id === 'example',
      ...(study.structured ? { captureEntries: true } : {}),
    });
    if (result.pcm) {
      await writeFile(
        join(directory, `analysis/${route.id}.wav`),
        pcm16Wave(result.pcm, result.audio.sampleRate),
      );
    }
    await writeFile(
      join(directory, `analysis/${route.id}.json`),
      JSON.stringify({ ...result, pixels: undefined, pcm: undefined, entries: undefined }),
    );
    delete result.pcm;
    traces.push({ route, result });
  }
  const bus = new NesSystemBus(launch),
    memory = bus.memoryImage();
  const seeds = [0xfffa, 0xfffc, 0xfffe].map((at) => bus.peek(at) | (bus.peek(at + 1) << 8));
  const controlFlow = recoverStaticBranches(
    memory,
    [
      ...seeds,
      ...traces.flatMap((trace) => trace.result.trace!.variants.map((variant) => variant.address)),
    ],
    { start: 0x8000, end: 0x10000 },
  );
  const program = emitRecoveredProgram(
    traces.map((trace) => trace.result.trace!),
    {},
    [...controlFlow.instructions, ...nesProgramInstructions(launch, study.mmc3Windows)],
  );
  const scratch = new Uint8Array(65536),
    instructions = traces[0]!.result.trace!.variants.map((variant) => {
      variant.bytes.forEach((byte, offset) => {
        scratch[(variant.address + offset) & 65535] = byte;
      });
      return decode(scratch, variant.address);
    });
  await writeFile(join(directory, 'analysis/original.asm'), listing(instructions));
  const checks: { name: string; passed: boolean }[] = [];
  let structured: StructuredStudy | undefined;
  if (study.structured) {
    options.onProgress?.(`Structuring ${study.title} routines`);
    structured = await structuredStudy({
      traces: traces.map((trace) => trace.result.trace!),
      staticInstructions: controlFlow.instructions,
      vectors: { nmi: seeds[0]!, reset: seeds[1]!, irq: seeds[2]! },
      samples: traces.flatMap((trace) => nesEntrySamples(trace.result)),
      symbols: await reviewedSymbols(`nes/${study.id}`),
      scope: `Routines reachable from the reset, NMI and IRQ vectors and from the ${traces.length} recorded routes (${study.routes.map((route) => route.id).join(', ')}). Executed routines were compared with the address-function form from machine states captured at their entries on those routes.`,
    });
    await writeFile(join(directory, 'analysis/structured-study.json'), JSON.stringify(structured));
    checks.push({
      name: 'structured-routines',
      passed:
        structured.report.executedRoutines > 0 &&
        structured.report.checkedExecutedRoutines === structured.report.executedRoutines,
    });
  }
  // The exported-program replays only feed the checks below; package files never use them.
  if (verify) {
    const temporary = await mkdtemp(join(tmpdir(), 'rom-studio-nes-'));
    try {
      await writeFile(join(temporary, 'package.json'), JSON.stringify({ type: 'module' }));
      const path = join(temporary, 'program.js');
      await writeStaticProgram(program, temporary);
      for (const trace of traces) {
        options.onProgress?.(`Checking exported ${study.title}: ${trace.route.id}`);
        const replay = await analyseInProcess<NesAnalysisJob, NesAnalysisResult>(worker, {
          launch,
          route: trace.route,
          program: pathToFileURL(path).href,
          recording: trace.result.inputs,
        });
        await writeFile(
          join(directory, `analysis/${trace.route.id}-replay.json`),
          JSON.stringify({ ...replay, pixels: undefined }),
        );
        checks.push({
          name: trace.route.id + '-static-replay',
          passed: JSON.stringify(replay.fingerprint) === JSON.stringify(trace.result.fingerprint),
        });
        checks.push({
          name: trace.route.id + '-per-frame-pcm',
          passed: JSON.stringify(replay.audio) === JSON.stringify(trace.result.audio),
        });
      }
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }
  checks.push({
    name: 'original-input-and-nmi',
    passed: traces.every(
      (trace) => trace.result.observations.inputPolls > 0 && trace.result.observations.nmis > 0,
    ),
  });
  checks.push({
    name: 'static-code',
    passed: !/\b(?:eval|new Function)\s*\(/.test(program.javascript),
  });
  const example = traces.find((trace) => trace.route.id === 'example') ?? traces[0]!;
  checks.push({
    name: 'original-audio-not-silent',
    passed: example.result.audio.nonzeroSamples > 1000 && example.result.audio.peak > 0.001,
  });
  if (checks.some((check) => !check.passed)) {
    throw new Diagnostic('NES_PARITY', JSON.stringify(checks));
  }
  const chipLabel = timing.id === 'pal-2a07' ? '2a07' : '2a03';
  const manifest = await packageWeb({
    directory,
    titleId: study.id,
    system: nesBrowserPackage,
    checkpoint: launch,
    inputs: example.result.inputs,
    pixels: example.result.pixels,
    program,
    titleModules: [`games/nes/${study.id}/web/title.js`, 'systems/nes/title.js'],
    ...(structured ? { structuredRoutines: structured } : {}),
    learning: ['README.md', 'docs/STARTUP.md', 'docs/AUDIO.md'].map((name) => ({
      source: join(repositoryRoot, `src/games/nes/${study.id}`, name),
      relative: 'learn/' + name,
    })),
    manifest: {
      title: study.title,
      buildId: sha256(recipeBytes),
      build: { status: 'release-ready', artifact: 'static-nes-browser-study', playable: true },
      verification: {
        referenceReplay: verify ? 'passed' : 'not-run',
        hardwareParity: 'unverified',
        checks,
        observations: traces.map((trace) => ({ id: trace.route.id, ...trace.result.observations })),
      },
      backend: {
        kind: 'static-source-address-functions',
        shapes: program.shapes.length,
        dynamicCompilerInBrowser: false,
      },
      launch: {
        checkpoint: 'original-reset-vector',
        timing: launch.timing,
        fixture: { ramFill: launch.ramFill },
        mapper: recipe.mapper,
      },
      example: { controlFrames: example.result.observations.inputPolls, completion: false },
      media: media.identity,
      audio: {
        source: `original-${chipLabel}-register-writes`,
        model: `${timing.region} pulse/triangle/noise/DMC with nonlinear mixing and approximate analogue filters`,
        sampleRate: example.result.audio.sampleRate,
        channels: 1,
        samples: example.result.audio.samples,
        nonzeroSamples: example.result.audio.nonzeroSamples,
        sha256: example.result.audio.sha256,
        perVideoFrameReplay: verify ? 'passed' : 'not-run',
        observations: traces.map(({ route, result }) => ({
          id: route.id,
          frames: result.audio.frames.length,
          peak: result.audio.peak,
          rms: result.audio.rms,
          nonzeroSamples: result.audio.nonzeroSamples,
          dmcReads: result.audio.dmcReads,
          registerWriters: result.audio.registerWriters,
        })),
      },
      limitations: [
        'Bounded startup and gameplay routes; later levels and complete progression are unverified.',
        'Analogue audio response, exact DMA overlap/interrupt races, precise PPU fetch phases, reset warm-up and independent hardware parity remain unverified.',
        `RAM power-on fill is an explicit fixture; board identity and ${timing.region} timing come from the recipe.`,
      ],
    },
  });
  return { outputDirectory: directory, manifest };
}
