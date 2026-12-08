import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Diagnostic } from '../../../../core.js';
import { N64Player } from '../../../../systems/n64/player.js';
import { N64Display } from '../../../../systems/n64/display.js';
import { replayRdpFrame } from '../../../../systems/n64/rdp-stream.js';
import { renderN64ColorImage } from '../../../../systems/n64/render.js';
import type { N64Launch } from '../../../../systems/n64/checkpoint.js';
import type { N64Input, N64RouteEvent } from '../../../../systems/n64/input.js';
import type { Vr4300Block } from '../../../../systems/n64/system.js';
import type { Vr4300Program } from '../../../../runtime/vr4300.js';
import type { RspProgram } from '../../../../runtime/rsp.js';
import { encodePng } from '../../../../png.js';

/**
 * Recorded play routes for SM64 (issue #11).
 *
 * A route is controller input keyed by SI poll. The game polls once per game
 * frame, so a route gives the game the same input at the same frames in every
 * run and in either execution tier. Routes are made by a steering driver that
 * reads Mario's position from guest RAM and chooses stick input toward
 * waypoints; the driver only ever writes controller input, never game state.
 * The comparison replays a route in the play tier and the reference tier and
 * checks game state at every poll and pictures at sampled frames.
 */

/** European release (NSMP): gMarioStates[0] and the object pool. */
const marioState = 0x309430,
  marioStateBytes = 0xc4,
  objectPool = 0x30b0b8,
  objectBytes = 0x260,
  objectCount = 240;

export type RoutePlanStep =
  | { wait: number }
  | { press: string; polls?: number; after?: number }
  | { hold: N64Input; polls: number }
  | {
      /** World X and Z to steer to. */
      goto: [number, number];
      r?: number;
      max?: number;
      /** Continue with the next step when `max` polls pass instead of failing. */
      soft?: boolean;
      pressed?: string[];
      mag?: number;
    };

export interface RoutePlan {
  /** Fixed input for the menus and opening, before steering starts. */
  prefix: N64RouteEvent[];
  steps: RoutePlanStep[];
}

export interface Sm64Package {
  launch: N64Launch;
  rom: Uint8Array;
  ram: Uint8Array;
  signal: Uint8Array;
  cpu: Vr4300Program;
  rsp: RspProgram;
  blocks: ReadonlyMap<number, Vr4300Block> | undefined;
}

export async function loadSm64Package(directory: string): Promise<Sm64Package> {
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

export type Sm64Tier = 'play' | 'reference';

/** A player in either tier. The play tier draws through the same serialized
 * RDP stream as the browser's RDP worker, here replayed synchronously. */
export function sm64Player(pkg: Sm64Package, tier: Sm64Tier) {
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

function mario(ram: DataView) {
  return {
    action: ram.getUint32(marioState + 0x0c),
    intendedMag: ram.getFloat32(marioState + 0x20),
    intendedYaw: ram.getInt16(marioState + 0x24),
    yaw: ram.getInt16(marioState + 0x2e),
    x: ram.getFloat32(marioState + 0x3c),
    y: ram.getFloat32(marioState + 0x40),
    z: ram.getFloat32(marioState + 0x44),
  };
}

/** Game-logic state compared between tiers: Mario and every object slot. */
function stateDigest(ram: Uint8Array): string {
  return createHash('sha256')
    .update(ram.subarray(marioState, marioState + marioStateBytes))
    .update(ram.subarray(objectPool, objectPool + objectBytes * objectCount))
    .digest('hex');
}

const s16 = (value: number) => ((((Math.round(value) % 65536) + 98304) % 65536) - 32768) | 0;
const toAngle = (radians: number) => (radians * 32768) / Math.PI;

export interface DriveResult {
  route: N64RouteEvent[];
  polls: number;
  /** Where each step finished, for reviewing the route. */
  steps: { poll: number; step: number; x: number; y: number; z: number; action: number }[];
}

/**
 * Generate a route by steering. SM64 turns stick input into an intended yaw
 * relative to the camera, so the driver learns the camera's yaw from the
 * intended yaw the game computed for its previous stick input, then aims the
 * stick at the next waypoint. Dialog actions are advanced with B.
 */
export async function driveSm64Route(
  pkg: Sm64Package,
  plan: RoutePlan,
  options: { shots?: string; shotEvery?: number; onProgress?: (message: string) => void } = {},
): Promise<DriveResult> {
  const { player, picture } = sm64Player(pkg, 'play');
  const route: N64RouteEvent[] = plan.prefix.map((event) => ({ ...event }));
  // The controls read this array as it grows: each decision is appended just
  // before the poll it applies to, exactly as a replay would apply it.
  player.controls.setRoute(route);
  const ram = new DataView(player.system.memory.ram.bytes.buffer);
  const prefixEnd = route.length ? route[route.length - 1]!.poll : 0;
  const steps: DriveResult['steps'] = [];
  let step = 0,
    stepStart = -1,
    camera: number | undefined,
    last = '',
    stick: [number, number] = [0, 0],
    failure: string | undefined,
    done = false;
  const decide = (poll: number): N64Input | undefined => {
    const m = mario(ram);
    if ((stick[0] || stick[1]) && m.intendedMag > 0) {
      camera = s16(m.intendedYaw - toAngle(Math.atan2(stick[0], -stick[1])));
    }
    // Reading automatic or NPC dialog, a sign, or waiting for dialog.
    if ([0x20001305, 0x20001306, 0x1308, 0x130a].includes(m.action)) {
      if (stepStart >= 0) {
        stepStart++;
      }
      return { pressed: (poll >> 3) & 1 ? ['KeyX'] : [] };
    }
    while (step < plan.steps.length) {
      const p = plan.steps[step]!;
      if (stepStart < 0) {
        stepStart = poll;
      }
      const age = poll - stepStart;
      let finished = false,
        input: N64Input = { pressed: [] };
      if ('goto' in p) {
        const dx = p.goto[0] - m.x,
          dz = p.goto[1] - m.z;
        if (Math.hypot(dx, dz) < (p.r ?? 120)) {
          finished = true;
        } else if (age > (p.max ?? 750)) {
          if (!p.soft) {
            failure = `Step ${step} did not reach (${p.goto.join(', ')}) by poll ${poll}; Mario is at (${Math.round(m.x)}, ${Math.round(m.z)}).`;
            return undefined;
          }
          finished = true;
        } else {
          const relative =
              ((toAngle(Math.atan2(dx, dz)) - (camera ?? s16(m.yaw + 32768))) * Math.PI) / 32768,
            magnitude = p.mag ?? 80;
          input = {
            pressed: p.pressed ?? [],
            stickX: Math.round(magnitude * Math.sin(relative)),
            stickY: Math.round(-magnitude * Math.cos(relative)),
          };
        }
      } else if ('press' in p) {
        const polls = p.polls ?? 1;
        if (age >= polls + (p.after ?? 0)) {
          finished = true;
        } else if (age < polls) {
          input = { pressed: [p.press] };
        }
      } else if ('hold' in p) {
        if (age >= p.polls) {
          finished = true;
        } else {
          input = p.hold;
        }
      } else if (age >= p.wait) {
        finished = true;
      }
      if (finished) {
        steps.push({ poll, step, x: m.x, y: m.y, z: m.z, action: m.action });
        step++;
        stepStart = -1;
        continue;
      }
      return input;
    }
    done = true;
    return undefined;
  };
  const serial = player.system.memory.serial,
    read = serial.onControllerRead;
  serial.onControllerRead = () => {
    const poll = player.controls.polls + 1;
    if (poll > prefixEnd && !done && !failure) {
      const input = decide(poll);
      if (input) {
        const full = {
          pressed: input.pressed,
          stickX: input.stickX ?? 0,
          stickY: input.stickY ?? 0,
        };
        const key = JSON.stringify(full);
        if (key !== last) {
          route.push({ poll, input: full });
          last = key;
        }
        stick = [full.stickX, full.stickY];
      }
    }
    read?.();
  };
  if (options.shots) {
    await mkdir(options.shots, { recursive: true });
  }
  let nextShot = 0,
    nextProgress = Date.now() + 10000;
  while (!done && !failure && !player.gap) {
    player.advance(50);
    const polls = player.controls.polls;
    if (options.shots && polls >= nextShot) {
      await writeFile(
        join(options.shots, `poll-${String(polls).padStart(5, '0')}.png`),
        encodePng(pkg.launch.width, pkg.launch.height, picture()),
      );
      nextShot = polls + (options.shotEvery ?? 25);
    }
    if (Date.now() >= nextProgress) {
      const m = mario(ram);
      options.onProgress?.(
        `poll ${polls}, step ${step}/${plan.steps.length}, Mario at (${Math.round(m.x)}, ${Math.round(m.y)}, ${Math.round(m.z)})`,
      );
      nextProgress = Date.now() + 10000;
    }
  }
  if (player.gap) {
    throw new Diagnostic(
      'SM64_ROUTE_GAP',
      `The route reached a recovery gap: ${player.gap.detail}`,
    );
  }
  if (failure) {
    throw new Diagnostic('SM64_ROUTE_STEP', failure);
  }
  return { route, polls: player.controls.polls, steps };
}

/** Declared picture tolerance, play tier against reference tier. Fast3D's
 * vertex rounding differs from the microcode's fixed point at sub-pixel
 * level, so edges and texture sample positions move by a fraction of a pixel.
 * A frame is within tolerance when at most 0.5% of its pixels differ by more
 * than 32 of 255 in any channel and the mean channel error is at most 2. */
export const pictureTolerance = { channel: 32, fraction: 0.005, meanError: 2 } as const;

export interface TierComparison {
  polls: number;
  /** Polls at which play-tier and reference-tier game state were compared. */
  statesCompared: number;
  firstMismatch?: {
    poll: number;
    play: ReturnType<typeof mario>;
    reference: ReturnType<typeof mario>;
  };
  pictures: { frame: number; differingPixels: number; meanError: number; within: boolean }[];
  /** All compared pictures are within `pictureTolerance`. */
  picturesWithin: boolean;
  seconds: { play: number; reference: number };
}

/** Run one tier over a route, calling `visit` at every poll (before the game
 * reads the controller) and `frame` after every completed graphics task. */
async function runTier(
  pkg: Sm64Package,
  tier: Sm64Tier,
  route: readonly N64RouteEvent[],
  polls: number,
  visit: (poll: number, ram: Uint8Array) => boolean,
  frame: (index: number, picture: () => Uint8Array) => void,
  onProgress?: (message: string) => void,
): Promise<number> {
  const { player, picture } = sm64Player(pkg, tier);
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
      onProgress?.(`${tier} tier: poll ${player.controls.polls}/${polls}`);
      nextProgress = Date.now() + 10000;
    }
  }
  if (player.gap) {
    throw new Diagnostic(
      'SM64_ROUTE_GAP',
      `${tier} tier reached a recovery gap: ${player.gap.detail}`,
    );
  }
  return (Date.now() - started) / 1000;
}

/**
 * Replay a route in both tiers. Game state (Mario and the object pool) must
 * match at every poll. Pictures are compared at every `pictureEvery`th
 * completed graphics task against `pictureTolerance`.
 */
export async function compareSm64Tiers(
  pkg: Sm64Package,
  route: readonly N64RouteEvent[],
  polls: number,
  options: { pictureEvery?: number; onProgress?: (message: string) => void } = {},
): Promise<TierComparison> {
  const every = options.pictureEvery ?? 100;
  const digests: string[] = [];
  const marios: ReturnType<typeof mario>[] = [];
  const playPictures = new Map<number, Uint8Array>();
  const play = await runTier(
    pkg,
    'play',
    route,
    polls,
    (poll, ram) => {
      digests[poll] = stateDigest(ram);
      marios[poll] = mario(new DataView(ram.buffer, ram.byteOffset));
      return true;
    },
    (index, picture) => {
      if (index % every === 0) {
        playPictures.set(index, picture());
      }
    },
    options.onProgress,
  );
  let compared = 0;
  let firstMismatch: TierComparison['firstMismatch'];
  const pictures: TierComparison['pictures'] = [];
  const reference = await runTier(
    pkg,
    'reference',
    route,
    polls,
    (poll, ram) => {
      if (digests[poll] === undefined) {
        return true;
      }
      compared++;
      if (stateDigest(ram) !== digests[poll]) {
        firstMismatch = {
          poll,
          play: marios[poll]!,
          reference: mario(new DataView(ram.buffer, ram.byteOffset)),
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
      const actual = picture();
      let differing = 0,
        error = 0;
      for (let i = 0; i < actual.length; i += 4) {
        let worst = 0;
        for (let c = 0; c < 3; c++) {
          const d = Math.abs(actual[i + c]! - expected[i + c]!);
          error += d;
          worst = Math.max(worst, d);
        }
        if (worst > pictureTolerance.channel) {
          differing++;
        }
      }
      const pixels = actual.length / 4,
        meanError = Math.round((error / (pixels * 3)) * 100) / 100;
      pictures.push({
        frame: index,
        differingPixels: differing,
        meanError,
        within:
          differing <= pixels * pictureTolerance.fraction &&
          meanError <= pictureTolerance.meanError,
      });
    },
    options.onProgress,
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
