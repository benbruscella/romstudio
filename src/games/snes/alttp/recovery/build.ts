import { buildSnesGame, type SnesBuildOptions } from '../../../../build/snes-package.js';

export function buildAlttpWeb(options: SnesBuildOptions = {}) {
  return buildSnesGame(
    {
      id: 'alttp',
      title: 'The Legend of Zelda: A Link to the Past',
      // LoROM executable code banks covering boot, title/Triforce, file select, overworld,
      // dungeons, sprites, dialog, HDMA windowing, and N-SPC audio control.
      codeBanks: [
        0x00, 0x01, 0x02, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0c, 0x0d, 0x0e, 0x0f, 0x1b, 0x1d,
      ],
      routes: [
        {
          id: 'example',
          frames: 1400,
          controls: [
            { frame: 600, buttons: 0x1000 }, // Start on Triforce title
            { frame: 608, buttons: 0 },
            { frame: 720, buttons: 0x1000 }, // Select file 1
            { frame: 728, buttons: 0 },
            { frame: 820, buttons: 0x1000 }, // Register name
            { frame: 828, buttons: 0 },
            { frame: 900, buttons: 0x8000 }, // Enter letter
            { frame: 908, buttons: 0 },
            { frame: 960, buttons: 0x1000 }, // Confirm END
            { frame: 968, buttons: 0 },
            { frame: 1040, buttons: 0x1000 }, // Start quest
            { frame: 1048, buttons: 0 },
            { frame: 1120, buttons: 0x1000 },
            { frame: 1128, buttons: 0 },
            { frame: 1250, buttons: 0x0080 }, // Advance Zelda telepathy
            { frame: 1258, buttons: 0 },
            { frame: 1350, buttons: 0x0080 },
            { frame: 1358, buttons: 0 },
          ],
        },
      ],
    },
    options,
  );
}
