import { serveAnalysis } from './process.js';
import { NesPlayer, replayNesControls, type RecordedNesControls } from '../systems/nes/player.js';
import type { NesLaunch } from '../systems/nes/system.js';
import { recover, type RecoveryResult } from '../transpiler/recover.js';
import type { Machine } from '../runtime/mos6502.js';
import type { Instruction } from '../transpiler/mos6502.js';
import { Diagnostic, sha256 } from '../core.js';
import { createHash } from 'node:crypto';

export interface NesRoute {
  id: string;
  frames: number;
  inputs: { frame: number; buttons: number }[];
}
export interface NesAnalysisJob {
  launch: NesLaunch;
  route: NesRoute;
  program?: string;
  recording?: RecordedNesControls[];
  captureAudio?: boolean;
  /** Record machine states at call and system-boundary entries for structured-routine checks. */
  captureEntries?: boolean;
}
/** CPU and memory at a routine entry. `ram` is $0000–$07FF; `cartridge` names an
 * image of $6000–$FFFF in `windows`, shared by samples with identical mappings. */
export interface NesEntrySample {
  address: number;
  visit: number;
  cpu: ReturnType<Machine['snapshot']>;
  ram: string;
  cartridge: string;
}
export interface NesAnalysisResult {
  trace?: RecoveryResult;
  entries?: { samples: NesEntrySample[]; windows: Record<string, string> };
  inputs: RecordedNesControls[];
  pixels: Uint8Array;
  pcm?: Float32Array;
  audio: {
    sampleRate: number;
    samples: number;
    nonzeroSamples: number;
    peak: number;
    rms: number;
    sha256: string;
    frames: { frame: number; samples: number; sha256: string }[];
    registerWriters: { pc: number; address: number; writes: number; firstCycle: number }[];
    dmcReads: number;
  };
  fingerprint: { cpu: string; devices: string; pixels: string; inputs: string; audio: string };
  observations: {
    videoFrames: number;
    inputPolls: number;
    nmis: number;
    cpu: ReturnType<Machine['snapshot']>;
  };
}
serveAnalysis<NesAnalysisJob, NesAnalysisResult>(async (job) => {
  const step = job.program
    ? ((await import(job.program)) as { step: (machine: Machine) => void }).step
    : () => {};
  const replay = job.recording ? replayNesControls(job.recording) : undefined;
  let index = 0,
    buttons = 0;
  const player = new NesPlayer(job.launch, step, (frame) => {
    if (replay) {
      return replay(frame);
    }
    while (
      index < job.route.inputs.length &&
      job.route.inputs[index]!.frame <= player.display.frames
    ) {
      buttons = job.route.inputs[index++]!.buttons;
    }
    return { buttons };
  });
  const sampleRate = 48000;
  player.enableAudio(sampleRate);
  const audioHash = createHash('sha256');
  const audioFrames: NesAnalysisResult['audio']['frames'] = [];
  const writers = new Map<string, NesAnalysisResult['audio']['registerWriters'][number]>();
  const pcm: Float32Array[] = [];
  let lastVideoFrame = 0,
    samples = 0,
    nonzeroSamples = 0,
    peak = 0,
    sumSquares = 0;
  player.bus.apu.onWrite = (address, _value, cycle) => {
    const pc = player.machine.pc,
      key = `${pc}:${address}`;
    const previous = writers.get(key);
    if (previous) {
      previous.writes++;
    } else {
      writers.set(key, { pc, address, writes: 1, firstCycle: cycle });
    }
  };
  // Drain at identical original-machine video boundaries in both executions.
  // Keep per-frame PCM fingerprints so an early mismatch cannot hide behind
  // an equal final register snapshot. Host sampling does not drive the APU.
  const observeAudio = () => {
    if (player.display.frames === lastVideoFrame) {
      return;
    }
    lastVideoFrame = player.display.frames;
    const values = player.takeAudio(),
      bytes = Buffer.alloc(values.length * 4);
    for (let index = 0; index < values.length; index++) {
      const value = values[index]!;
      bytes.writeFloatLE(value, index * 4);
      nonzeroSamples += Number(Math.abs(value) > 0.000001);
      peak = Math.max(peak, Math.abs(value));
      sumSquares += value * value;
    }
    samples += values.length;
    audioHash.update(bytes);
    audioFrames.push({ frame: lastVideoFrame, samples: values.length, sha256: sha256(bytes) });
    if (job.captureAudio) {
      pcm.push(values);
    }
  };
  const boundary = () => {
    const handled = player.boundary();
    observeAudio();
    return handled;
  };
  let trace: RecoveryResult | undefined;
  // Entry samples: the n-th entry to each address, for n in SAMPLE_VISITS.
  const SAMPLE_VISITS = new Set([1, 2, 3, 5, 10, 30, 100, 300, 1000, 3000, 10000]);
  const entrySamples: NesEntrySample[] = [],
    windows: Record<string, string> = {},
    entryVisits = new Map<number, number>();
  let previous: Instruction | undefined,
    afterBoundary = true;
  const sampleEntry = (instruction: Instruction) => {
    // Candidate entries: after a system boundary, a call, any jump (tail calls and
    // indirect dispatch) or an RTS that did not land just after a JSR (a jump
    // through a pushed address). Samples at addresses that turn out not to be
    // routine entries are ignored by the study.
    const entered =
      afterBoundary ||
      previous?.mnemonic === 'JSR' ||
      previous?.mnemonic === 'JMP' ||
      (previous?.mnemonic === 'RTS' &&
        player.bus.peek((instruction.address - 3) & 0xffff) !== 0x20);
    previous = instruction;
    afterBoundary = false;
    if (!entered) {
      return;
    }
    const visit = (entryVisits.get(instruction.address) ?? 0) + 1;
    entryVisits.set(instruction.address, visit);
    if (!SAMPLE_VISITS.has(visit)) {
      return;
    }
    const image = player.bus.memoryImage().ram;
    const cartridge = Buffer.from(image.subarray(0x6000));
    const key = sha256(cartridge);
    windows[key] ??= cartridge.toString('base64');
    entrySamples.push({
      address: instruction.address,
      visit,
      cpu: player.machine.snapshot(),
      ram: Buffer.from(image.subarray(0, 0x800)).toString('base64'),
      cartridge: key,
    });
  };
  if (job.program) {
    let operations = 0;
    while (player.display.frames < job.route.frames) {
      // Recovery's stopWhen observes immediately after the preceding opcode,
      // before servicing DMA/interrupts. Match that boundary in static replay
      // as well, or identical PCM can be grouped into different video frames.
      observeAudio();
      if (++operations > 50000000) {
        throw new Diagnostic(
          'NES_REPLAY_BUDGET',
          'Static replay exceeded its instruction/service bound.',
        );
      }
      if (!boundary()) {
        step(player.machine);
      }
    }
  } else {
    trace = recover(player.machine, {
      stopAt: 0xffff,
      stopWhen: () => {
        observeAudio();
        return player.display.frames >= job.route.frames;
      },
      maxInstructions: 50000000,
      maxVariants: 50000,
      maxBoundaryOperations: 500000,
      onBoundary: () => {
        const handled = boundary();
        afterBoundary ||= handled;
        return handled;
      },
      ...(job.captureEntries ? { onFetch: sampleEntry } : {}),
    });
    if (trace.stop !== 'checkpoint') {
      throw new Diagnostic(
        'NES_COVERAGE',
        JSON.stringify({
          route: job.route.id,
          stop: trace.stop,
          gap: trace.gap,
          recent: trace.recent,
        }),
      );
    }
  }
  observeAudio();
  const audio: NesAnalysisResult['audio'] = {
    sampleRate,
    samples,
    nonzeroSamples,
    peak,
    rms: samples ? Math.sqrt(sumSquares / samples) : 0,
    sha256: audioHash.digest('hex'),
    frames: audioFrames,
    registerWriters: [...writers.values()],
    dmcReads: player.bus.apu.dmc.reads,
  };
  const captured = job.captureAudio ? new Float32Array(samples) : undefined;
  let offset = 0;
  if (captured) {
    for (const chunk of pcm) {
      captured.set(chunk, offset);
      offset += chunk.length;
    }
  }
  return {
    ...(trace ? { trace } : {}),
    ...(job.captureEntries ? { entries: { samples: entrySamples, windows } } : {}),
    inputs: player.inputs,
    pixels: player.display.pixels,
    ...(captured ? { pcm: captured } : {}),
    audio,
    fingerprint: {
      cpu: sha256(JSON.stringify(player.machine.snapshot())),
      devices: sha256(JSON.stringify(player.bus.snapshot())),
      pixels: sha256(player.display.pixels),
      inputs: sha256(JSON.stringify(player.inputs)),
      audio: sha256(JSON.stringify(audio)),
    },
    observations: {
      videoFrames: player.display.frames,
      inputPolls: player.controlFrames,
      nmis: player.bus.nmiEntries,
      cpu: player.machine.snapshot(),
    },
  };
});
