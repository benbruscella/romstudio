import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Diagnostic } from '../core.js';
import type { RspProgram } from '../runtime/rsp.js';
import type { Vr4300Program } from '../runtime/vr4300.js';
import type { N64Launch } from '../systems/n64/checkpoint.js';
import { N64Display } from '../systems/n64/display.js';
import type { N64RouteEvent } from '../systems/n64/input.js';
import { N64Player } from '../systems/n64/player.js';
import { replayRdpFrame } from '../systems/n64/rdp-stream.js';
import { renderN64ColorImage } from '../systems/n64/render.js';
import type { Vr4300Block } from '../systems/n64/system.js';

export interface N64Package {
  launch: N64Launch;
  rom: Uint8Array;
  ram: Uint8Array;
  signal: Uint8Array;
  cpu: Vr4300Program;
  rsp: RspProgram;
  blocks: ReadonlyMap<number, Vr4300Block> | undefined;
}

export type N64Tier = 'play' | 'reference';

/** Declared picture tolerance, play tier against reference tier. Fast3D's
 * vertex rounding differs from the microcode's fixed point at sub-pixel
 * level, so edges and texture sample positions move by a fraction of a pixel.
 * A frame is within tolerance when at most 0.5% of its pixels differ by more
 * than 32 of 255 in any channel and the mean channel error is at most 2. */
export const n64PictureTolerance = { channel: 32, fraction: 0.005, meanError: 2 } as const;

export interface N64PictureComparison {
  frame: number;
  differingPixels: number;
  meanError: number;
  within: boolean;
}

export interface N64TierComparison<TState> {
  polls: number;
  /** Polls at which play-tier and reference-tier game state were compared. */
  statesCompared: number;
  firstMismatch?: {
    poll: number;
    play: TState;
    reference: TState;
  };
  pictures: N64PictureComparison[];
  /** All compared pictures are within `n64PictureTolerance`. */
  picturesWithin: boolean;
  seconds: { play: number; reference: number };
}

/** Load any built N64 game package for Node route replay or tier comparison. */
export async function loadN64Package(directory: string): Promise<N64Package> {
  const launch = JSON.parse(
    await readFile(join(directory, 'checkpoint.json'), 'utf8'),
  ) as N64Launch;
  const bytes = async (path: string) => new Uint8Array(await readFile(join(directory, path)));
  const module = <T>(path: string) =>
    import(pathToFileURL(join(directory, path)).href) as Promise<T>;
  return {
    launch,
    rom: await bytes(launch.assets.cartridge),
    ram: await bytes(launch.assets.rdram),
    signal: await bytes(launch.assets.signal),
    cpu: await module<Vr4300Program>('game-code/program.js'),
    rsp: await module<RspProgram>('game-code/rsp-play/program.js'),
    blocks: await module<{ blocks: ReadonlyMap<number, Vr4300Block> }>('game-code/play-blocks.js')
      .then((m) => m.blocks)
      .catch(() => undefined),
  };
}

/** Create an N64 player in either tier. The play tier draws through the same
 * serialized RDP stream as the browser's RDP worker, replayed synchronously. */
export function createN64TierPlayer(pkg: N64Package, tier: N64Tier) {
  const player = new N64Player(
    pkg.launch,
    pkg.rom,
    pkg.ram,
    pkg.signal,
    pkg.cpu.step,
    pkg.rsp.step,
    pkg.rsp.prepareLinear,
    pkg.cpu.idleAddresses,
    pkg.rsp.runLocal,
  );
  let picture = () => player.pixels();
  if (tier === 'play') {
    const mirror = player.system.memory.ram.bytes.slice();
    const display = new N64Display(
      mirror,
      () => 0,
      () => {},
    );
    display.restore(player.system.memory.display.snapshot());
    if (pkg.blocks) {
      player.enableBlocks(pkg.blocks);
    }
    player.enablePlayTier((frame) => {
      replayRdpFrame(frame, display, mirror);
      display.commands.length = 0;
      display.fills.length = 0;
      display.triangles.length = 0;
      display.texture.loads.length = 0;
    });
    picture = () => renderN64ColorImage(mirror, display.colorImage, pkg.launch.height);
  }
  return { player, picture };
}

/** Run one tier over a route, calling `visit` at every poll (before the game
 * reads the controller) and `frame` after every completed graphics task. */
export async function runN64TierRoute(
  pkg: N64Package,
  tier: N64Tier,
  route: readonly N64RouteEvent[],
  polls: number,
  visit: (poll: number, ram: Uint8Array) => boolean,
  frame: (index: number, picture: () => Uint8Array) => void,
  options: { diagnosticCode?: string; onProgress?: (message: string) => void } = {},
): Promise<number> {
  const { player, picture } = createN64TierPlayer(pkg, tier);
  player.controls.setRoute(route);
  const ram = player.system.memory.ram.bytes,
    serial = player.system.memory.serial,
    read = serial.onControllerRead;
  let stop = false;
  serial.onControllerRead = () => {
    if (!visit(player.controls.polls + 1, ram)) {
      stop = true;
    }
    read?.();
  };
  const started = Date.now();
  let frames = 0,
    nextProgress = Date.now() + 10000;
  while (!stop && player.controls.polls < polls && !player.gap) {
    if (player.advance(50).frame) {
      frame(++frames, picture);
    }
    if (Date.now() >= nextProgress) {
      options.onProgress?.(`${tier} tier: poll ${player.controls.polls}/${polls}`);
      nextProgress = Date.now() + 10000;
    }
  }
  if (player.gap) {
    throw new Diagnostic(
      options.diagnosticCode ?? 'N64_ROUTE_GAP',
      `${tier} tier reached a recovery gap: ${player.gap.detail}`,
    );
  }
  return (Date.now() - started) / 1000;
}

/** Compare two RGBA frames against `n64PictureTolerance`. */
export function compareN64Picture(
  frame: number,
  expected: Uint8Array,
  actual: Uint8Array,
): N64PictureComparison {
  let differing = 0,
    error = 0;
  for (let i = 0; i < actual.length; i += 4) {
    let worst = 0;
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(actual[i + c]! - expected[i + c]!);
      error += d;
      worst = Math.max(worst, d);
    }
    if (worst > n64PictureTolerance.channel) {
      differing++;
    }
  }
  const pixels = actual.length / 4,
    meanError = Math.round((error / (pixels * 3)) * 100) / 100;
  return {
    frame,
    differingPixels: differing,
    meanError,
    within:
      differing <= pixels * n64PictureTolerance.fraction &&
      meanError <= n64PictureTolerance.meanError,
  };
}

/** Replay a route in both play and reference tiers, comparing a game-supplied
 * state digest at every poll and pictures at every `pictureEvery`th frame. */
export async function compareN64Tiers<TState>(
  pkg: N64Package,
  route: readonly N64RouteEvent[],
  polls: number,
  state: {
    digest: (ram: Uint8Array) => string;
    inspect: (ram: DataView) => TState;
  },
  options: {
    pictureEvery?: number;
    diagnosticCode?: string;
    onProgress?: (message: string) => void;
  } = {},
): Promise<N64TierComparison<TState>> {
  const every = options.pictureEvery ?? 100;
  const digests: string[] = [];
  const snapshots: TState[] = [];
  const playPictures = new Map<number, Uint8Array>();
  const runOptions = {
    ...(options.diagnosticCode ? { diagnosticCode: options.diagnosticCode } : {}),
    ...(options.onProgress ? { onProgress: options.onProgress } : {}),
  };
  const play = await runN64TierRoute(
    pkg,
    'play',
    route,
    polls,
    (poll, ram) => {
      digests[poll] = state.digest(ram);
      snapshots[poll] = state.inspect(new DataView(ram.buffer, ram.byteOffset));
      return true;
    },
    (index, picture) => {
      if (index % every === 0) {
        playPictures.set(index, picture());
      }
    },
    runOptions,
  );
  let compared = 0;
  let firstMismatch: N64TierComparison<TState>['firstMismatch'];
  const pictures: N64PictureComparison[] = [];
  const reference = await runN64TierRoute(
    pkg,
    'reference',
    route,
    polls,
    (poll, ram) => {
      if (digests[poll] === undefined) {
        return true;
      }
      compared++;
      if (state.digest(ram) !== digests[poll]) {
        firstMismatch = {
          poll,
          play: snapshots[poll]!,
          reference: state.inspect(new DataView(ram.buffer, ram.byteOffset)),
        };
        return false;
      }
      return true;
    },
    (index, picture) => {
      const expected = playPictures.get(index);
      if (!expected) {
        return;
      }
      pictures.push(compareN64Picture(index, expected, picture()));
    },
    runOptions,
  );
  return {
    polls,
    statesCompared: compared,
    ...(firstMismatch ? { firstMismatch } : {}),
    pictures,
    picturesWithin: pictures.every((picture) => picture.within),
    seconds: { play, reference },
  };
}
