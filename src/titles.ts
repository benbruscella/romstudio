import { resolveGameKey } from './game-id.js';
import { join } from 'node:path';
import { gameBuildDirectory } from './paths.js';
import { buildSmbWeb } from './games/nes/smb/recovery/build.js';
import { buildTetrisWeb } from './games/nes/tetris/recovery/build.js';
import { repositoryRoot } from './paths.js';
import { bootElite } from './games/c64/elite/recovery/boot.js';
import { buildEliteWeb } from './games/c64/elite/recovery/build.js';
import { bootTrial } from './games/c64/lemmings/recovery/boot.js';
import { bootNebulus } from './games/c64/nebulus/recovery/boot.js';
import { buildWeb, defaultWebDirectory } from './games/c64/lemmings/recovery/build.js';
import { buildNebulusWeb, defaultNebulusWebDirectory } from './games/c64/nebulus/recovery/build.js';
import { bootSm64 } from './games/n64/sm64/recovery/boot.js';
import { buildSm64Web, packageSm64Web } from './games/n64/sm64/recovery/build.js';
import { hasSm64Capture } from './games/n64/sm64/recovery/playback.js';
import { buildDk64Web, packageDk64Web } from './games/n64/dk64/recovery/build.js';
import { hasDk64Capture } from './games/n64/dk64/recovery/playback.js';
import { buildQuake64Web, packageQuake64Web } from './games/n64/quake64/recovery/build.js';
import { hasQuake64Capture } from './games/n64/quake64/recovery/playback.js';
import { buildSmwWeb } from './games/snes/smw/recovery/build.js';

/** Node-side composition root. Per-title launch/recovery belongs in its recipe
 * and adapter; the CLI uses the same build/serve flow for either title. */
export const titles = {
  'c64/elite': {
    system: 'c64',
    id: 'elite',
    name: 'Elite',
    boot: bootElite,
    bootStage: 'menu-reached',
    web: buildEliteWeb,
    webDirectory: gameBuildDirectory('c64/elite'),
    defaultPort: 4178,
    mediaDirectory: join(repositoryRoot, 'roms/c64/elite'),
    controls: 'N: new commander · Space: start/fire · F1: launch · Arrows: joystick',
  },
  'nes/smb': {
    system: 'nes',
    id: 'smb',
    name: 'Super Mario Bros.',
    web: buildSmbWeb,
    webDirectory: gameBuildDirectory('nes/smb'),
    defaultPort: 4176,
    mediaDirectory: join(repositoryRoot, 'roms/nes/smb'),
    controls: 'Arrows: D-pad · Enter: Start · Z/Space: A · X: B',
  },
  'nes/tetris': {
    system: 'nes',
    id: 'tetris',
    name: 'Tetris',
    web: buildTetrisWeb,
    webDirectory: gameBuildDirectory('nes/tetris'),
    defaultPort: 4177,
    mediaDirectory: join(repositoryRoot, 'roms/nes/testris'),
    controls: 'Arrows: D-pad · Enter: Start · Z/Space: A · X: B',
  },
  'snes/smw': {
    system: 'snes',
    id: 'smw',
    name: 'Super Mario World — Europe',
    web: buildSmwWeb,
    webDirectory: gameBuildDirectory('snes/smw'),
    defaultPort: 4182,
    mediaDirectory: join(repositoryRoot, 'roms/snes/smw'),
    controls: 'Arrows: D-pad · Space/Z: Jump (B) · X: Spin (A) · A/Shift: Run (Y) · Enter: Start',
  },
  'n64/sm64': {
    system: 'n64',
    id: 'sm64',
    name: 'Super Mario 64 — Europe',
    boot: bootSm64,
    bootStage: 'first-rsp-task-reached',
    /** Full original recovery, original/static verification and packaging. */
    web: buildSm64Web,
    /** Packaging from the saved recovery capture with the current code. */
    package: packageSm64Web,
    /** Build planning: whether packaging can reuse a saved capture. */
    hasCapture: hasSm64Capture,
    webDirectory: gameBuildDirectory('n64/sm64'),
    defaultPort: 4179,
    mediaDirectory: join(repositoryRoot, 'roms/n64/sm64'),
    controls: 'Arrows: stick · Enter: Start · Space/Z: A · X: B · Shift: Z/R · IJKL: camera',
  },
  'n64/dk64': {
    system: 'n64',
    id: 'dk64',
    name: 'Donkey Kong 64 — USA',
    /** Full original recovery, original/static verification and packaging. */
    web: buildDk64Web,
    /** Packaging from the saved recovery capture with the current code. */
    package: packageDk64Web,
    /** Build planning: whether packaging can reuse a saved capture. */
    hasCapture: hasDk64Capture,
    webDirectory: gameBuildDirectory('n64/dk64'),
    defaultPort: 4180,
    mediaDirectory: join(repositoryRoot, 'roms/n64/dk64'),
    controls: 'Arrows: stick · Enter: Start · Space/Z: A · X: B · Shift: Z/R · IJKL: camera',
  },
  'n64/quake64': {
    system: 'n64',
    id: 'quake64',
    name: 'Quake 64 — USA',
    /** Full original recovery, original/static verification and packaging. */
    web: buildQuake64Web,
    /** Packaging from the saved recovery capture with the current code. */
    package: packageQuake64Web,
    /** Build planning: whether packaging can reuse a saved capture. */
    hasCapture: hasQuake64Capture,
    webDirectory: gameBuildDirectory('n64/quake64'),
    defaultPort: 4181,
    mediaDirectory: join(repositoryRoot, 'roms/n64/quake64'),
    controls:
      'Arrows: stick · Enter: Start · Space/Z: A · X: B · Shift: fire/R · IJKL: move/strafe',
  },
  'c64/lemmings': {
    system: 'c64',
    id: 'lemmings',
    name: 'Lemmings — Just dig!',
    boot: bootTrial,
    bootStage: 'menu-reached',
    web: buildWeb,
    webDirectory: defaultWebDirectory,
    defaultPort: 4173,
    mediaDirectory: join(repositoryRoot, 'roms/c64/lemmings'),
    controls: 'Arrow keys: cursor · 8: digger · Space: fire',
  },
  'c64/nebulus': {
    system: 'c64',
    id: 'nebulus',
    name: 'Nebulus — Tower Toppler',
    boot: bootNebulus,
    bootStage: 'menu-reached',
    web: buildNebulusWeb,
    webDirectory: defaultNebulusWebDirectory,
    defaultPort: 4174,
    mediaDirectory: join(repositoryRoot, 'roms/c64/nebulus'),
    controls: 'Arrow keys: joystick · Space: fire / jump',
  },
} as const;
export type TitleId = keyof typeof titles;

/** The agreed v0.1 release includes these six playable targets. A recipe or a
 * successful identification alone cannot satisfy the release requirement. */
export const requiredReleaseGames = [
  'c64/lemmings',
  'c64/nebulus',
  'c64/elite',
  'nes/smb',
  'nes/tetris',
  'snes/smw',
  'n64/sm64',
  'n64/dk64',
  'n64/quake64',
] as const;

export function resolveTitleId(selection: string, system?: string): TitleId {
  return resolveGameKey(selection, Object.values(titles), system) as TitleId;
}
