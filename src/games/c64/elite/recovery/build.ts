import {
  buildC64Game,
  type C64BuildOptions,
  type C64GameStudy,
} from '../../../../build/c64-package.js';
import { c64Input } from '../../../../systems/c64/input.js';
import { bootElite } from './boot.js';

const start = [
  c64Input(1),
  c64Input(40, [39]),
  c64Input(70),
  c64Input(400, [60]),
  c64Input(430),
  c64Input(1000, [4]),
  c64Input(1030),
];

export const eliteStudy: C64GameStudy = {
  id: 'elite',
  title: 'Elite',
  timing: 'pal-6569',
  joystickPort: 2,
  controlAddress: 0xa90d,
  buildStatus: 'release-ready',
  artifact: 'static-commander-and-flight-study',
  launchCheckpointLabel: 'original-new-commander-title',
  bootProgress: 'Booting Elite and declining ten trainers',
  limitations: [
    'Bounded new-commander, docked status, launch, flight and view controls. Saved commanders, trading, combat outcomes and full progression are unverified.',
    'Startup uses declared workspace, functional KERNAL services and a guarded discarded-read annotation; service timing is approximate.',
    'Video, SID and independent hardware parity remain unverified.',
  ],
  routes: [
    // The rotating ship reaches an uncovered drawing instruction after poll
    // 608. The earlier 400-poll check stopped before ordinary title-screen use.
    { id: 'title-idle', frames: 5000, inputs: [c64Input(1)] },
    {
      id: 'title-arrows',
      frames: 5000,
      inputs: [
        c64Input(1),
        c64Input(20, [], 254),
        c64Input(600),
        c64Input(700, [], 253),
        c64Input(1300),
        c64Input(1400, [], 251),
        c64Input(2000),
        c64Input(2100, [], 247),
        c64Input(2700),
        c64Input(2800, [], 246),
        c64Input(3400),
        c64Input(3500, [], 249),
        c64Input(4100),
      ],
    },
    {
      id: 'example',
      frames: 2000,
      inputs: [
        ...start,
        c64Input(1500, [], 247),
        c64Input(1560),
        c64Input(1600, [], 254),
        c64Input(1660),
        c64Input(1700, [60], 239),
        c64Input(1740),
        c64Input(1800, [5]),
        c64Input(1830),
        c64Input(1860, [6]),
        c64Input(1890),
        c64Input(1920, [3]),
        c64Input(1950),
      ],
    },
    {
      id: 'flight-and-views',
      frames: 2000,
      inputs: [
        ...start,
        c64Input(1500, [], 251),
        c64Input(1560),
        c64Input(1600, [], 253),
        c64Input(1660),
        c64Input(1700, [4]),
        c64Input(1730),
        c64Input(1760, [5]),
        c64Input(1790),
        c64Input(1820, [6]),
        c64Input(1850),
        c64Input(1880, [3]),
        c64Input(1910),
      ],
    },
  ],
  async boot(options) {
    const boot = await bootElite(options);
    return {
      checkpoint: boot.checkpoint,
      buildId: boot.report.bootId,
      mediaSha256: boot.report.media,
    };
  },
};

export const buildEliteWeb = (options: C64BuildOptions = {}) => buildC64Game(eliteStudy, options);
