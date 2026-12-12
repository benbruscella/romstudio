import { buildSnesGame, type SnesBuildOptions } from '../../../../build/snes-package.js';

export function buildSmwWeb(options: SnesBuildOptions = {}) {
  return buildSnesGame(
    {
      id: 'smw',
      title: 'Super Mario World',
      // SMW LoROM executable code banks ($00-$05 core/levels/sprites/overworld, $07/$0D extra code).
      codeBanks: [0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x07, 0x0d],
      routes: [
        {
          id: 'example',
          frames: 720,
          controls: [
            { frame: 210, buttons: 0x1000 }, // Start on Title screen
            { frame: 216, buttons: 0 },
            { frame: 250, buttons: 0x1000 }, // Start on Mario A
            { frame: 256, buttons: 0 },
            { frame: 290, buttons: 0x1000 }, // Start on 1 Player Game
            { frame: 296, buttons: 0 },
            { frame: 650, buttons: 0x0100 }, // Walk right in Yoshi's House intro
            { frame: 670, buttons: 0x8100 }, // Jump + Right
            { frame: 685, buttons: 0x0100 },
            { frame: 700, buttons: 0 },
          ],
        },
      ],
    },
    options,
  );
}
