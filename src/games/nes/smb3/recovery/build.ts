import { buildNesGame, type NesBuildOptions } from '../../../../build/nes-package.js';

export const smb3Study = {
  id: 'smb3',
  title: 'Super Mario Bros. 3',
  // SMB3 runs in MMC3 PRG mode 1 ($8000 fixed to bank 30, $E000 fixed to bank 31).
  // Banks 0-15 and 24-29 hold executable gameplay/map/title/audio code; banks 16-23 hold level/tile data.
  mmc3Windows: {
    bank8000: [30],
    bankA000: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 24, 25, 26, 27, 28, 29],
    bankC000: [0, 10, 11, 12, 14, 24, 25, 26, 27, 28, 29, 30],
  },
  routes: [
    { id: 'title-idle', frames: 260, inputs: [{ frame: 0, buttons: 0 }] },
    {
      id: 'example',
      frames: 1150,
      inputs: [
        { frame: 0, buttons: 0 },
        { frame: 260, buttons: 8 }, // Start on curtain/title
        { frame: 270, buttons: 0 },
        { frame: 320, buttons: 8 }, // Start on 1 Player Game
        { frame: 330, buttons: 0 },
        { frame: 620, buttons: 128 }, // Right on World 1 map
        { frame: 635, buttons: 0 },
        { frame: 660, buttons: 16 }, // Up to Stage 1
        { frame: 675, buttons: 0 },
        { frame: 710, buttons: 1 }, // A to enter World 1-1
        { frame: 725, buttons: 0 },
        { frame: 850, buttons: 128 }, // Walk right in World 1-1
        { frame: 910, buttons: 129 }, // Jump + right
        { frame: 935, buttons: 128 },
        { frame: 980, buttons: 130 }, // Run right
        { frame: 1040, buttons: 131 }, // Running jump over pipe
        { frame: 1070, buttons: 128 },
        { frame: 1120, buttons: 0 },
      ],
    },
  ],
};

export const buildSmb3Web = (options: NesBuildOptions = {}) => buildNesGame(smb3Study, options);
