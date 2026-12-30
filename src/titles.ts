import { resolveGameKey } from './game-id.js';
import { join } from 'node:path';
import { gameBuildDirectory } from './paths.js';
import { buildSmbWeb } from './games/nes/smb/recovery/build.js';
import { buildSmb3Web } from './games/nes/smb3/recovery/build.js';
import { buildTetrisWeb } from './games/nes/tetris/recovery/build.js';
import { repositoryRoot } from './paths.js';
import { bootElite } from './games/c64/elite/recovery/boot.js';
import { buildEliteWeb } from './games/c64/elite/recovery/build.js';
import { buildBcquestWeb } from './games/c64/bcquest/recovery/build.js';
import { buildJmpmanjrWeb } from './games/c64/jmpmanjr/recovery/build.js';
import { buildUridiumWeb } from './games/c64/uridium/recovery/build.js';
import { buildBeachheadWeb } from './games/c64/beachhead/recovery/build.js';
import { buildGooniesWeb } from './games/c64/goonies/recovery/build.js';
import { buildBoulderdashWeb } from './games/c64/boulderdash/recovery/build.js';
import { buildCaligameWeb } from './games/c64/caligame/recovery/build.js';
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
import { buildAlttpWeb } from './games/snes/alttp/recovery/build.js';
import { buildDkcWeb } from './games/snes/dkc/recovery/build.js';

/** Node-side composition root. Per-title launch/recovery belongs in its recipe
 * and adapter; the CLI uses the same build/serve flow for either title. */
export const titles = {
  'c64/bcquest': {
    system: 'c64',
    id: 'bcquest',
    name: "BC's Quest for Tires",
    web: buildBcquestWeb,
    webDirectory: gameBuildDirectory('c64/bcquest'),
    defaultPort: 4183,
    mediaDirectory: join(repositoryRoot, 'roms/c64/bcquest'),
    controls: '↑: jump · ↓: duck · ←/→: move · Z: start / +←→ speed · Q: options',
  },
  'c64/jmpmanjr': {
    system: 'c64',
    id: 'jmpmanjr',
    name: 'Jumpman Junior',
    web: buildJmpmanjrWeb,
    webDirectory: gameBuildDirectory('c64/jmpmanjr'),
    defaultPort: 4184,
    mediaDirectory: join(repositoryRoot, 'roms/c64/jmpmanjr'),
    controls: '1–4: players · 1–8: speed · Arrows: move/climb · Z+←/→: jump',
  },
  'c64/uridium': {
    system: 'c64',
    id: 'uridium',
    name: 'Uridium',
    web: buildUridiumWeb,
    webDirectory: gameBuildDirectory('c64/uridium'),
    defaultPort: 4185,
    mediaDirectory: join(repositoryRoot, 'roms/c64/uridium'),
    controls: 'Arrows: fly/flip · Z: fire/start · Esc: pause · Q/W: options',
  },
  'c64/beachhead': {
    system: 'c64',
    id: 'beachhead',
    name: 'Beach-Head',
    web: buildBeachheadWeb,
    webDirectory: gameBuildDirectory('c64/beachhead'),
    defaultPort: 4187,
    mediaDirectory: join(repositoryRoot, 'roms/c64/beachhead'),
    controls: 'Arrows: steer/aim · Z: fire/start · Q/W: options',
  },
  'c64/goonies': {
    system: 'c64',
    id: 'goonies',
    name: 'The Goonies',
    web: buildGooniesWeb,
    webDirectory: gameBuildDirectory('c64/goonies'),
    defaultPort: 4188,
    mediaDirectory: join(repositoryRoot, 'roms/c64/goonies'),
    controls: 'Arrows: move/climb · Z: jump/start · Enter: switch Goonie',
  },
  'c64/boulderdash': {
    system: 'c64',
    id: 'boulderdash',
    name: 'Boulder Dash',
    web: buildBoulderdashWeb,
    webDirectory: gameBuildDirectory('c64/boulderdash'),
    defaultPort: 4189,
    mediaDirectory: join(repositoryRoot, 'roms/c64/boulderdash'),
    controls: 'Enter/Q: menu · Z: start/grab · Arrows: dig/move · W/E: cave/level',
  },
  'c64/caligame': {
    system: 'c64',
    id: 'caligame',
    name: 'California Games',
    web: buildCaligameWeb,
    webDirectory: gameBuildDirectory('c64/caligame'),
    defaultPort: 4190,
    mediaDirectory: join(repositoryRoot, 'roms/c64/caligame'),
    controls: 'Z: continue (title & soundtrack study)',
  },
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
    controls: 'N: new commander · Z: start/fire · Q: launch · W/E/R: views · Arrows: flight',
  },
  'nes/smb': {
    system: 'nes',
    id: 'smb',
    name: 'Super Mario Bros.',
    web: buildSmbWeb,
    webDirectory: gameBuildDirectory('nes/smb'),
    defaultPort: 4176,
    mediaDirectory: join(repositoryRoot, 'roms/nes/smb'),
    controls: 'Arrows: D-pad · Z: A · X: B · Enter: Start · Tab: Select',
  },
  'nes/smb3': {
    system: 'nes',
    id: 'smb3',
    name: 'Super Mario Bros. 3',
    web: buildSmb3Web,
    webDirectory: gameBuildDirectory('nes/smb3'),
    defaultPort: 4191,
    mediaDirectory: join(repositoryRoot, 'roms/nes/smb3'),
    controls: 'Arrows: D-pad · Z: A (Jump) · X: B (Run) · Enter: Start · Tab: Select',
  },
  'nes/tetris': {
    system: 'nes',
    id: 'tetris',
    name: 'Tetris',
    web: buildTetrisWeb,
    webDirectory: gameBuildDirectory('nes/tetris'),
    defaultPort: 4177,
    mediaDirectory: join(repositoryRoot, 'roms/nes/testris'),
    controls: 'Arrows: D-pad · Z: A · X: B · Enter: Start · Tab: Select',
  },
  'snes/smw': {
    system: 'snes',
    id: 'smw',
    name: 'Super Mario World — Europe',
    web: buildSmwWeb,
    webDirectory: gameBuildDirectory('snes/smw'),
    defaultPort: 4182,
    mediaDirectory: join(repositoryRoot, 'roms/snes/smw'),
    controls:
      'Arrows: move · Z: Jump (B) · X: Spin (A) · A/L-Shift: Run (Y) · Q/W: L/R · Enter: Start',
  },
  'snes/alttp': {
    system: 'snes',
    id: 'alttp',
    name: 'The Legend of Zelda: A Link to the Past — Europe',
    web: buildAlttpWeb,
    webDirectory: gameBuildDirectory('snes/alttp'),
    defaultPort: 4192,
    mediaDirectory: join(repositoryRoot, 'roms/snes/alttp'),
    controls:
      'Arrows: move · Z: Sword (B) · X: Action (A) · A/L-Shift: Item (Y) · S: Map (X) · Enter: Start',
  },
  'snes/dkc': {
    system: 'snes',
    id: 'dkc',
    name: 'Donkey Kong Country — Europe',
    web: buildDkcWeb,
    webDirectory: gameBuildDirectory('snes/dkc'),
    defaultPort: 4193,
    mediaDirectory: join(repositoryRoot, 'roms/snes/dkc'),
    controls: 'Arrows: move · Z: Jump (B) · A/L-Shift: Run/Roll (Y) · X: Tag (A) · Enter: Start',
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
    controls: 'Arrows: stick · Z: A · X: B · A/L-Shift: Z · Q/W: L/R · IJKL: C-cam · Enter: Start',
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
    controls: 'Arrows: stick · Z: A · X: B · A/L-Shift: Z · Q/W: L/R · IJKL: C-cam · Enter: Start',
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
      'Arrows: stick · Z: A · X: B · A/L-Shift: Fire (Z) · Q/W: L/R · IJKL: C-strafe · Enter: Start',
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
    controls: 'Arrows: cursor · 8: digger · Z: assign · Del×2: nuke',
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
    controls: 'Arrows: joystick · Z: fire / jump',
  },
} as const;
export type TitleId = keyof typeof titles;

/** Required release-ready playable targets across C64, NES, SNES and N64
 * (17 games total, meeting the 3-game platform bar on every system). A recipe
 * or a successful identification alone cannot satisfy the release requirement. */
export const requiredReleaseGames = [
  'c64/lemmings',
  'c64/nebulus',
  'c64/elite',
  'c64/bcquest',
  'c64/jmpmanjr',
  'c64/uridium',
  'c64/beachhead',
  'c64/boulderdash',
  'nes/smb',
  'nes/smb3',
  'nes/tetris',
  'snes/smw',
  'snes/alttp',
  'snes/dkc',
  'n64/sm64',
  'n64/dk64',
  'n64/quake64',
] as const;

export function resolveTitleId(selection: string, system?: string): TitleId {
  return resolveGameKey(selection, Object.values(titles), system) as TitleId;
}
