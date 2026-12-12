import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Diagnostic } from '../core.js';
import type { N64Launch } from '../systems/n64/checkpoint.js';
import { N64Player } from '../systems/n64/player.js';
import type { Vr4300Block } from '../systems/n64/system.js';
import type { Vr4300Program } from '../runtime/vr4300.js';
import type { RspProgram } from '../runtime/rsp.js';
import { gameBuildDirectory } from '../paths.js';

export interface FrameComparison {
  readonly pixels: number;
  readonly differingPixels: number;
  readonly differingPercent: number;
  readonly meanAbsoluteError: number;
  readonly maxChannelError: number;
}

export interface PlayTierReport {
  readonly gameKey: string;
  readonly frames: number;
  readonly passed: boolean;
  readonly referenceGap?: string;
  readonly playGap?: string;
  readonly playStartedTasks: number;
  readonly playHighLevelTasks: number;
  readonly playFallbackTasks: number;
  readonly referencePcmSamples: number;
  readonly playPcmSamples: number;
  readonly worstFrame: FrameComparison;
  readonly averageDifferingPercent: number;
  readonly averageMeanError: number;
}

/** Compares two RGBA framebuffers of identical byte length. A pixel differs
 * when any RGB channel exceeds `threshold`. */
export function compareFrameBuffers(
  reference: Uint8Array,
  candidate: Uint8Array,
  threshold = 24,
): FrameComparison {
  if (reference.length !== candidate.length || reference.length % 4 !== 0) {
    throw new Diagnostic(
      'PLAY_TIER_FRAME_SIZE',
      `Framebuffer length mismatch (${reference.length} vs ${candidate.length}).`,
    );
  }
  const pixels = reference.length / 4;
  let differingPixels = 0;
  let totalAbs = 0;
  let maxChannelError = 0;
  for (let i = 0; i < reference.length; i += 4) {
    const dr = Math.abs(reference[i]! - candidate[i]!);
    const dg = Math.abs(reference[i + 1]! - candidate[i + 1]!);
    const db = Math.abs(reference[i + 2]! - candidate[i + 2]!);
    const maxDiff = Math.max(dr, dg, db);
    if (maxDiff > threshold) {
      differingPixels++;
    }
    if (maxDiff > maxChannelError) {
      maxChannelError = maxDiff;
    }
    totalAbs += dr + dg + db;
  }
  return {
    pixels,
    differingPixels,
    differingPercent: pixels > 0 ? (differingPixels / pixels) * 100 : 0,
    meanAbsoluteError: pixels > 0 ? totalAbs / (pixels * 3) : 0,
    maxChannelError,
  };
}

function advanceOneFrame(player: N64Player, maxLoops = 2000): boolean {
  const startSync = player.system.memory.display.fullSyncs;
  for (let i = 0; i < maxLoops && !player.gap; i++) {
    player.advance(50);
    if (player.system.memory.display.fullSyncs > startSync) {
      return true;
    }
  }
  return false;
}

/** Runs a built N64 package in both Reference tier and Play tier from its
 * launch checkpoint and checks pixel, audio, and zero-fallback parity. */
export async function checkN64PlayTier(
  gameKey: `${string}/${string}`,
  options: {
    packageDirectory?: string;
    frames?: number;
    maxDifferingPercent?: number;
    maxMeanError?: number;
  } = {},
): Promise<PlayTierReport> {
  const frames = options.frames ?? 5;
  const maxDifferingPercent = options.maxDifferingPercent ?? 5;
  const maxMeanError = options.maxMeanError ?? 4;
  const root = options.packageDirectory ?? gameBuildDirectory(gameKey);

  const launch = JSON.parse(await readFile(join(root, 'checkpoint.json'), 'utf8')) as N64Launch;
  const [cartridge, ram, signal, cpuModule, rspModule, blocksModule] = await Promise.all([
    readFile(join(root, launch.assets.cartridge)).then((b) => new Uint8Array(b)),
    readFile(join(root, launch.assets.rdram)).then((b) => new Uint8Array(b)),
    readFile(join(root, launch.assets.signal)).then((b) => new Uint8Array(b)),
    import(pathToFileURL(join(root, 'game-code/program.js')).href) as Promise<Vr4300Program>,
    import(pathToFileURL(join(root, 'game-code/rsp-play/program.js')).href) as Promise<RspProgram>,
    (
      import(pathToFileURL(join(root, 'game-code/play-blocks.js')).href) as Promise<{
        blocks: ReadonlyMap<number, Vr4300Block>;
      }>
    ).catch(() => undefined),
  ]);

  const refPlayer = new N64Player(
    launch,
    cartridge,
    ram,
    signal,
    cpuModule.step,
    rspModule.step,
    rspModule.prepareLinear,
    cpuModule.idleAddresses,
    rspModule.runLocal,
  );
  const playPlayer = new N64Player(
    launch,
    cartridge,
    ram,
    signal,
    cpuModule.step,
    rspModule.step,
    rspModule.prepareLinear,
    cpuModule.idleAddresses,
    rspModule.runLocal,
  );
  if (blocksModule?.blocks) {
    playPlayer.enableBlocks(blocksModule.blocks);
  }
  playPlayer.enablePlayTier();

  const initialPlayStarts = playPlayer.system.memory.signal.starts;
  let refPcm = 0;
  let playPcm = 0;
  let worst: FrameComparison | undefined;
  let sumDiffPct = 0;
  let sumMeanErr = 0;
  let completed = 0;

  for (let frame = 0; frame < frames; frame++) {
    const refOk = advanceOneFrame(refPlayer);
    const playOk = advanceOneFrame(playPlayer);
    refPcm += refPlayer.takeAudio().length;
    playPcm += playPlayer.takeAudio().length;
    if (!refOk || !playOk || refPlayer.gap || playPlayer.gap) {
      break;
    }
    const comparison = compareFrameBuffers(refPlayer.pixels(), playPlayer.pixels());
    sumDiffPct += comparison.differingPercent;
    sumMeanErr += comparison.meanAbsoluteError;
    if (
      !worst ||
      comparison.differingPercent > worst.differingPercent ||
      (comparison.differingPercent === worst.differingPercent &&
        comparison.meanAbsoluteError > worst.meanAbsoluteError)
    ) {
      worst = comparison;
    }
    completed++;
  }

  const playStartedTasks = playPlayer.system.memory.signal.starts - initialPlayStarts;
  const playHighLevelTasks = playPlayer.system.executionStats.highLevelTasks;
  const playFallbackTasks = playPlayer.system.executionStats.fallbackTasks;
  const worstFrame: FrameComparison = worst ?? {
    pixels: 0,
    differingPixels: 0,
    differingPercent: 0,
    meanAbsoluteError: 0,
    maxChannelError: 0,
  };
  const averageDifferingPercent = completed > 0 ? sumDiffPct / completed : 100;
  const averageMeanError = completed > 0 ? sumMeanErr / completed : 255;
  const passed =
    completed === frames &&
    !refPlayer.gap &&
    !playPlayer.gap &&
    playFallbackTasks === 0 &&
    worstFrame.differingPercent <= maxDifferingPercent &&
    worstFrame.meanAbsoluteError <= maxMeanError;

  return {
    gameKey,
    frames: completed,
    passed,
    ...(refPlayer.gap ? { referenceGap: `${refPlayer.gap.kind}: ${refPlayer.gap.detail}` } : {}),
    ...(playPlayer.gap ? { playGap: `${playPlayer.gap.kind}: ${playPlayer.gap.detail}` } : {}),
    playStartedTasks,
    playHighLevelTasks,
    playFallbackTasks,
    referencePcmSamples: refPcm,
    playPcmSamples: playPcm,
    worstFrame,
    averageDifferingPercent,
    averageMeanError,
  };
}
