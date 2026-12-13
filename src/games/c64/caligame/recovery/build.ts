import { join } from 'node:path';
import {
  buildC64Game,
  type C64BuildOptions,
  type C64GameStudy,
} from '../../../../build/c64-package.js';
import { repositoryRoot } from '../../../../paths.js';
import { bootC64Tap } from '../../../../systems/c64/boot.js';
import { c64Input } from '../../../../systems/c64/input.js';

export const caligameStudy: C64GameStudy = {
  id: 'caligame',
  title: 'California Games',
  timing: 'pal-6569',
  joystickPort: 2,
  buildStatus: 'partial-title',
  artifact: 'static-c64-title-study',
  launchCheckpointLabel: 'original-tape-title-screen',
  bootProgress: 'Loading California Games Side 1 from TAP via C64 Datasette',
  limitations: [
    'California Games is a two-side multi-load cassette. This study verifies the native turbo-loader boot to the Side 1 title screen and SID soundtrack; individual sporting events load on demand from tape and are not yet streamed in the browser.',
    'Approximate SID synthesis, VIC-II raster timing and independent hardware parity remain unverified.',
  ],
  routes: [{ id: 'example', frames: 240, inputs: [c64Input(1)] }],
  async boot(options) {
    const boot = await bootC64Tap({
      ...options,
      recipePath: join(repositoryRoot, 'src/games/c64/caligame/recipe.json'),
      minPulsesLoaded: 300_000,
      motorOffCycles: 3_000_000,
      settleFrames: 120,
    });
    return {
      checkpoint: boot.checkpoint,
      buildId: boot.buildId,
      mediaSha256: boot.mediaSha256,
    };
  },
};

export const buildCaligameWeb = (options: C64BuildOptions = {}) =>
  buildC64Game(caligameStudy, options);
