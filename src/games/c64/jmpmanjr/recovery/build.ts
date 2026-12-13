import { join } from 'node:path';
import {
  buildC64Game,
  type C64BuildOptions,
  type C64GameStudy,
} from '../../../../build/c64-package.js';
import { repositoryRoot } from '../../../../paths.js';
import { bootC64Cartridge } from '../../../../systems/c64/boot.js';
import { c64Input } from '../../../../systems/c64/input.js';

export const jmpmanjrStudy: C64GameStudy = {
  id: 'jmpmanjr',
  title: 'Jumpman Junior',
  timing: 'pal-6569',
  joystickPort: 2,
  buildStatus: 'release-ready',
  artifact: 'static-c64-cartridge-study',
  launchCheckpointLabel: 'original-cartridge-title-menu',
  bootProgress: 'Cold-booting Jumpman Junior 16 KiB cartridge',
  limitations: [
    'Bounded title-menu and Level 1 ("Nothing to it.") routes verify startup, player/speed selection, running, climbing and jumping; later levels and full completion remain unverified.',
    'Approximate SID synthesis, VIC-II raster timing and independent hardware parity remain unverified.',
  ],
  routes: [
    { id: 'title-idle', frames: 120, inputs: [c64Input(1)] },
    {
      id: 'example',
      frames: 320,
      inputs: [
        c64Input(1),
        c64Input(20, [56]), // '1' -> 1 player
        c64Input(30),
        c64Input(60, [8]), // '3' -> speed 3
        c64Input(70),
        c64Input(180, [], 247), // Run right
        c64Input(230, [], 231), // Jump right (Right + Fire)
        c64Input(250, [], 247),
        c64Input(290, [], 251), // Run left
        c64Input(310),
      ],
    },
  ],
  async boot(options) {
    const boot = await bootC64Cartridge({
      ...options,
      recipePath: join(repositoryRoot, 'src/games/c64/jmpmanjr/recipe.json'),
      frames: 120,
    });
    return {
      checkpoint: boot.checkpoint,
      buildId: boot.buildId,
      mediaSha256: boot.mediaSha256,
    };
  },
};

export const buildJmpmanjrWeb = (options: C64BuildOptions = {}) =>
  buildC64Game(jmpmanjrStudy, options);
