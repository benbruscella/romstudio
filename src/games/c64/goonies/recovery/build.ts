import { join } from 'node:path';
import {
  buildC64Game,
  type C64BuildOptions,
  type C64GameStudy,
} from '../../../../build/c64-package.js';
import { repositoryRoot } from '../../../../paths.js';
import { bootC64Tap } from '../../../../systems/c64/boot.js';
import { c64Input } from '../../../../systems/c64/input.js';

export const gooniesStudy: C64GameStudy = {
  id: 'goonies',
  title: 'The Goonies',
  timing: 'pal-6569',
  joystickPort: 2,
  buildStatus: 'partial-title',
  artifact: 'static-c64-title-study',
  launchCheckpointLabel: 'original-tape-title-screen',
  bootProgress: 'Loading The Goonies from TAP via C64 Datasette and native turbo loader',
  limitations: [
    'The Goonies cassette loads its Datasoft title screen first and streams level blocks from tape after pressing Fire. This static study verifies the native turbo-loader boot and title screen; live multi-load level streaming is outside this snapshot.',
    'Approximate SID synthesis, VIC-II raster timing and independent hardware parity remain unverified.',
  ],
  routes: [{ id: 'example', frames: 180, inputs: [c64Input(1)] }],
  async boot(options) {
    const boot = await bootC64Tap({
      ...options,
      recipePath: join(repositoryRoot, 'src/games/c64/goonies/recipe.json'),
      minPulsesLoaded: 350_000,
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

export const buildGooniesWeb = (options: C64BuildOptions = {}) =>
  buildC64Game(gooniesStudy, options);
