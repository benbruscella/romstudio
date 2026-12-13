import { join } from 'node:path';
import {
  buildC64Game,
  type C64BuildOptions,
  type C64GameStudy,
} from '../../../../build/c64-package.js';
import { repositoryRoot } from '../../../../paths.js';
import { bootC64Tap } from '../../../../systems/c64/boot.js';
import { c64Input } from '../../../../systems/c64/input.js';

export const uridiumStudy: C64GameStudy = {
  id: 'uridium',
  title: 'Uridium',
  timing: 'pal-6569',
  joystickPort: 2,
  buildStatus: 'release-ready',
  artifact: 'static-c64-tape-study',
  launchCheckpointLabel: 'original-tape-title-screen',
  bootProgress: 'Loading Uridium from TAP via C64 Datasette and native turbo loader',
  limitations: [
    'Bounded title and opening Dreadnought flight routes verify startup, scrolling, firing and turning; landing sequence and full campaign completion remain unverified.',
    'Approximate SID synthesis, VIC-II raster timing and independent hardware parity remain unverified.',
  ],
  routes: [
    { id: 'title-idle', frames: 120, inputs: [c64Input(1)] },
    {
      id: 'example',
      frames: 360,
      inputs: [
        c64Input(1),
        c64Input(30, [], 239), // Fire to start
        c64Input(45),
        c64Input(120, [], 247), // Accelerate right
        c64Input(170, [], 231), // Right + Fire
        c64Input(200, [], 246), // Right + Up
        c64Input(240, [], 237), // Down + Fire
        c64Input(280, [], 251), // Flip left
        c64Input(320),
      ],
    },
  ],
  async boot(options) {
    const boot = await bootC64Tap({
      ...options,
      recipePath: join(repositoryRoot, 'src/games/c64/uridium/recipe.json'),
      minPulsesLoaded: 350_000,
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

export const buildUridiumWeb = (options: C64BuildOptions = {}) =>
  buildC64Game(uridiumStudy, options);
