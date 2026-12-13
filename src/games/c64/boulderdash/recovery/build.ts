import { join } from 'node:path';
import {
  buildC64Game,
  type C64BuildOptions,
  type C64GameStudy,
} from '../../../../build/c64-package.js';
import { repositoryRoot } from '../../../../paths.js';
import { bootC64Tap } from '../../../../systems/c64/boot.js';
import { c64Input } from '../../../../systems/c64/input.js';

export const boulderdashStudy: C64GameStudy = {
  id: 'boulderdash',
  title: 'Boulder Dash',
  timing: 'pal-6569',
  joystickPort: 2,
  buildStatus: 'release-ready',
  artifact: 'static-c64-tape-study',
  launchCheckpointLabel: 'original-tape-title-screen',
  bootProgress: 'Loading Boulder Dash from Pack of Aces TAP via C64 Datasette',
  limitations: [
    'Loads the standalone Boulder Dash track (pulse offset 1,225,536) from the Pack of Aces Side A compilation cassette using its native Freeload turbo loader (with opt-in NMOS DCP $C7).',
    'Bounded title and Cave A movement routes verify startup and replay; later caves, fireflies/butterflies and full completion remain unverified.',
    'Approximate SID synthesis, VIC-II raster timing and independent hardware parity remain unverified.',
  ],
  routes: [
    { id: 'title-idle', frames: 120, inputs: [c64Input(1)] },
    {
      id: 'example',
      frames: 320,
      inputs: [
        c64Input(1),
        c64Input(30, [], 239), // Fire to start Cave A
        c64Input(50),
        c64Input(140, [], 247), // Dig right
        c64Input(190, [], 253), // Dig down
        c64Input(240, [], 251), // Dig left
        c64Input(290),
      ],
    },
  ],
  async boot(options) {
    const boot = await bootC64Tap({
      ...options,
      recipePath: join(repositoryRoot, 'src/games/c64/boulderdash/recipe.json'),
      startPulse: 1_225_536,
      minPulsesLoaded: 100_000,
      motorOffCycles: 6_000_000,
      settleFrames: 120,
      undocumentedOpcodes: [
        0x1a, 0x3a, 0x5a, 0x7a, 0xda, 0xfa, 0x80, 0x82, 0x89, 0xc2, 0xe2, 0x04, 0x44, 0x64, 0x14,
        0x34, 0x54, 0x74, 0xd4, 0xf4, 0x0c, 0x1c, 0x3c, 0x5c, 0x7c, 0xdc, 0xfc, 0xc7, 0xd7, 0xcf,
        0xdf, 0xdb, 0xc3, 0xd3,
      ],
    });
    return {
      checkpoint: boot.checkpoint,
      buildId: boot.buildId,
      mediaSha256: boot.mediaSha256,
    };
  },
};

export const buildBoulderdashWeb = (options: C64BuildOptions = {}) =>
  buildC64Game(boulderdashStudy, options);
