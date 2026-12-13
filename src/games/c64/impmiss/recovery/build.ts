import { join } from 'node:path';
import {
  buildC64Game,
  type C64BuildOptions,
  type C64GameStudy,
} from '../../../../build/c64-package.js';
import { repositoryRoot } from '../../../../paths.js';
import { bootC64Tap } from '../../../../systems/c64/boot.js';
import { c64Input } from '../../../../systems/c64/input.js';

export const impmissStudy: C64GameStudy = {
  id: 'impmiss',
  title: 'Impossible Mission',
  timing: 'pal-6569',
  joystickPort: 2,
  buildStatus: 'release-ready',
  artifact: 'static-c64-tape-study',
  launchCheckpointLabel: 'original-tape-elevator-entry',
  bootProgress: 'Loading Impossible Mission from TAP via C64 Datasette and native turbo loader',
  limitations: [
    'Bounded elevator and opening room routes verify startup, movement, somersaults and display/audio replay; full puzzle assembly and game completion remain unverified.',
    'Digitized speech through SID $D418 volume modulation is approximate; analogue output and hardware-level timing parity remain unverified.',
  ],
  routes: [
    { id: 'idle', frames: 180, inputs: [c64Input(1)] },
    {
      id: 'example',
      frames: 360,
      inputs: [
        c64Input(1),
        c64Input(120, [], 253), // Elevator down
        c64Input(160),
        c64Input(200, [], 247), // Run right into room
        c64Input(260, [], 231), // Somersault right
        c64Input(290, [], 247),
        c64Input(330),
      ],
    },
  ],
  async boot(options) {
    const boot = await bootC64Tap({
      ...options,
      recipePath: join(repositoryRoot, 'src/games/c64/impmiss/recipe.json'),
      minPulsesLoaded: 400_000,
      motorOffCycles: 2_000_000,
      settleFrames: 240,
    });
    return {
      checkpoint: boot.checkpoint,
      buildId: boot.buildId,
      mediaSha256: boot.mediaSha256,
    };
  },
};

export const buildImpmissWeb = (options: C64BuildOptions = {}) =>
  buildC64Game(impmissStudy, options);
