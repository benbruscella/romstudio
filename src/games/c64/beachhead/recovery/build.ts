import { join } from 'node:path';
import {
  buildC64Game,
  type C64BuildOptions,
  type C64GameStudy,
} from '../../../../build/c64-package.js';
import { repositoryRoot } from '../../../../paths.js';
import { bootC64Tap } from '../../../../systems/c64/boot.js';
import { c64Input } from '../../../../systems/c64/input.js';

export const beachheadStudy: C64GameStudy = {
  id: 'beachhead',
  title: 'Beach-Head',
  timing: 'pal-6569',
  joystickPort: 2,
  buildStatus: 'release-ready',
  artifact: 'static-c64-tape-study',
  launchCheckpointLabel: 'original-tape-title-screen',
  bootProgress: 'Loading Beach-Head from TAP via C64 Datasette and native turbo loader',
  limitations: [
    'Bounded title and opening assault routes verify startup, menu entry and control replay; later battle phases and fortress destruction remain unverified.',
    'Approximate SID synthesis, VIC-II raster timing and independent hardware parity remain unverified.',
  ],
  routes: [
    { id: 'title-idle', frames: 120, inputs: [c64Input(1)] },
    {
      id: 'example',
      frames: 360,
      inputs: [
        c64Input(1),
        c64Input(30, [4], 239), // F1 / Fire to start
        c64Input(50),
        c64Input(120, [], 239), // Fire to confirm/launch
        c64Input(140),
        c64Input(200, [], 247), // Steer right
        c64Input(240, [], 231), // Right + Fire
        c64Input(280, [], 251), // Steer left
        c64Input(320),
      ],
    },
  ],
  async boot(options) {
    const boot = await bootC64Tap({
      ...options,
      recipePath: join(repositoryRoot, 'src/games/c64/beachhead/recipe.json'),
      minPulsesLoaded: 400_000,
      motorOffCycles: 2_000_000,
      settleFrames: 120,
    });
    return {
      checkpoint: boot.checkpoint,
      buildId: boot.buildId,
      mediaSha256: boot.mediaSha256,
    };
  },
};

export const buildBeachheadWeb = (options: C64BuildOptions = {}) =>
  buildC64Game(beachheadStudy, options);
