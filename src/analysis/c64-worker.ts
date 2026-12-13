import { serveAnalysis } from './process.js';
import { fingerprintPlayer, replayToControls } from './c64.js';
import { Diagnostic, sha256 } from '../core.js';
import type { Machine } from '../runtime/mos6502.js';
import {
  applyC64Controls,
  replayC64Controls,
  type C64Controls,
  type RecordedControls,
} from '../systems/c64/input.js';
import { C64Player } from '../systems/c64/player.js';
import type { C64Checkpoint } from '../systems/c64/snapshot.js';
import { recover, type RecoveryResult } from '../transpiler/recover.js';

export interface C64AnalysisJob {
  checkpoint: C64Checkpoint;
  controlAddress?: number;
  logicAddress?: number;
  joystickPort?: 1 | 2;
  frames: number;
  inputs: RecordedControls[];
  undocumentedOpcodes?: number[];
  maxInstructions?: number;
  maxVariants?: number;
  maxBoundaryOperations?: number;
  captureDisplay?: boolean;
  captureAudio?: boolean;
  program?: string;
}

export interface C64AnalysisResult {
  trace?: RecoveryResult;
  fingerprint: ReturnType<typeof fingerprintPlayer>;
  inputs: RecordedControls[];
  controlFrames: number;
  logicTicks: number;
  pixels?: Uint8Array;
  audioHash?: string;
  audioSamples?: number;
  audioNonZero?: boolean;
}

/** Shared C64 route recovery and exported-program replay worker. */
serveAnalysis<C64AnalysisJob, C64AnalysisResult>(async (job) => {
  const step = job.program
    ? ((await import(job.program)) as { step(machine: Machine): void }).step
    : () => {};
  const port = job.joystickPort ?? 2;
  const captureDisplay = job.captureDisplay ?? true;
  const player = new C64Player<C64Controls>(
    job.checkpoint,
    step,
    replayC64Controls(job.inputs),
    {
      ...(job.controlAddress !== undefined ? { controlAddress: job.controlAddress } : {}),
      ...(job.logicAddress !== undefined ? { logicAddress: job.logicAddress } : {}),
      applyInput: (bus, controls) => applyC64Controls(bus, controls, port),
    },
    captureDisplay,
  );
  const captureAudio = job.captureAudio ?? true;
  if (captureAudio) {
    player.enableAudio(44100);
  }
  const maxInstructions = job.maxInstructions ?? 20_000_000;
  let trace: RecoveryResult | undefined;
  if (job.program) {
    replayToControls(player, job.frames, Math.max(maxInstructions + 2_000_000, 22_000_000));
  } else {
    trace = recover(player.machine, {
      stopAt: 0xffff,
      stopWhen: () => player.controlFrames >= job.frames,
      maxInstructions,
      maxVariants: job.maxVariants ?? 60_000,
      maxBoundaryOperations: job.maxBoundaryOperations ?? 200_000,
      ...(job.undocumentedOpcodes?.length ? { undocumentedOpcodes: job.undocumentedOpcodes } : {}),
      onFetch: (instruction) => player.bus.observe(instruction),
      onBoundary: () => player.boundary(),
    });
    if (trace.stop !== 'checkpoint') {
      throw new Diagnostic(
        'C64_COVERAGE',
        JSON.stringify({ stop: trace.stop, gap: trace.gap, recent: trace.recent }),
      );
    }
  }
  let audio: { audioHash: string; audioSamples: number; audioNonZero: boolean } | undefined;
  if (captureAudio) {
    const samples = player.takeAudio();
    audio = {
      audioHash: sha256(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)),
      audioSamples: samples.length,
      audioNonZero: samples.some((sample) => Math.abs(sample) > 0.001),
    };
  }
  return {
    ...(trace ? { trace } : {}),
    fingerprint: fingerprintPlayer(player),
    inputs: player.inputs,
    controlFrames: player.controlFrames,
    logicTicks: player.logicTicks,
    ...(captureDisplay ? { pixels: player.display.pixels } : {}),
    ...(audio ?? {}),
  };
});
