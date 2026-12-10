import { writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { Diagnostic } from '../../../../core.js';
import {
  compareN64Tiers,
  createN64TierPlayer,
  loadN64Package,
  n64PictureTolerance,
  type N64Package,
  type N64Tier,
  type N64TierComparison,
} from '../../../../build/n64-route.js';
import type { N64Input, N64RouteEvent } from '../../../../systems/n64/input.js';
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

export type Sm64Package = N64Package;
export type Sm64Tier = N64Tier;
export const loadSm64Package = loadN64Package;
export const sm64Player = createN64TierPlayer;
export const pictureTolerance = n64PictureTolerance;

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
  const { player, picture } = createN64TierPlayer(pkg, 'play');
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

export type TierComparison = N64TierComparison<ReturnType<typeof mario>>;

/**
 * Replay a route in both tiers. Game state (Mario and the object pool) must
 * match at every poll. Pictures are compared at every `pictureEvery`th
 * completed graphics task against `pictureTolerance`.
 */
export function compareSm64Tiers(
  pkg: Sm64Package,
  route: readonly N64RouteEvent[],
  polls: number,
  options: { pictureEvery?: number; onProgress?: (message: string) => void } = {},
): Promise<TierComparison> {
  return compareN64Tiers(
    pkg,
    route,
    polls,
    { digest: stateDigest, inspect: mario },
    { ...options, diagnosticCode: 'SM64_ROUTE_GAP' },
  );
}
