import { join } from 'node:path';
import {
  buildC64Game,
  type C64BuildOptions,
  type C64GameStudy,
} from '../../../../build/c64-package.js';
import { repositoryRoot } from '../../../../paths.js';
import { bootC64Cartridge } from '../../../../systems/c64/boot.js';
import { c64Input } from '../../../../systems/c64/input.js';

export const bcquestStudy: C64GameStudy = {
  id: 'bcquest',
  title: "BC's Quest for Tires",
  timing: 'pal-6569',
  joystickPort: 2,
  buildStatus: 'release-ready',
  artifact: 'static-c64-cartridge-study',
  launchCheckpointLabel: 'original-cartridge-course-entry',
  bootProgress: "Cold-booting BC's Quest for Tires 16 KiB cartridge",
  limitations: [
    'Bounded opening-course routes verify startup, movement, jumping, ducking and collision handling; later screens and full completion remain unverified.',
    'Approximate SID synthesis, VIC-II raster timing and independent hardware parity remain unverified.',
  ],
  routes: [
    { id: 'idle', frames: 180, inputs: [c64Input(1)] },
    {
      id: 'example',
      frames: 360,
      inputs: [
        c64Input(1, [], 239), // Fire to launch / start
        c64Input(20),
        c64Input(60, [], 247), // Speed up (Right)
        c64Input(120, [], 231), // Right + Jump (Fire)
        c64Input(140, [], 247),
        c64Input(200, [], 253), // Duck (Down)
        c64Input(230),
        c64Input(260, [], 239), // Jump
        c64Input(280),
      ],
    },
  ],
  async boot(options) {
    const boot = await bootC64Cartridge({
      ...options,
      recipePath: join(repositoryRoot, 'src/games/c64/bcquest/recipe.json'),
      frames: 560,
    });
    return {
      checkpoint: boot.checkpoint,
      buildId: boot.buildId,
      mediaSha256: boot.mediaSha256,
    };
  },
};

export const buildBcquestWeb = (options: C64BuildOptions = {}) =>
  buildC64Game(bcquestStudy, options);
