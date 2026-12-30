import { buildSnesGame, type SnesBuildOptions } from '../../../../build/snes-package.js';

export function buildDkcWeb(options: SnesBuildOptions = {}) {
  return buildSnesGame(
    {
      id: 'dkc',
      title: 'Donkey Kong Country',
      // FastROM HiROM mirror code banks ($00, $80-$BF:$8000-$FFFF) covering boot, logos,
      // Cranky intro, menus, Donkey Kong Island overworld, and Jungle Hijinxs gameplay.
      codeBanks: [0x00, 0x80, 0x81, 0x8a, 0xb5, 0xb6, 0xb8, 0xb9, 0xbb, 0xbc, 0xbd, 0xbe, 0xbf],
      routes: [
        {
          id: 'example',
          frames: 2220,
          controls: [
            { frame: 650, buttons: 0x1000 }, // Skip Cranky intro
            { frame: 658, buttons: 0 },
            { frame: 760, buttons: 0x1000 }, // Start on title
            { frame: 768, buttons: 0 },
            { frame: 1380, buttons: 0x1000 }, // Select Game 1
            { frame: 1388, buttons: 0 },
            { frame: 1480, buttons: 0x1000 }, // Select One player
            { frame: 1488, buttons: 0 },
            { frame: 1720, buttons: 0x8000 }, // Enter Kongo Jungle
            { frame: 1728, buttons: 0 },
            { frame: 1860, buttons: 0x8000 }, // Enter Jungle Hijinxs
            { frame: 1868, buttons: 0 },
            { frame: 2060, buttons: 0x0100 }, // Run right out of treehouse
            { frame: 2130, buttons: 0x8100 }, // Jump + right onto Kremling
            { frame: 2155, buttons: 0x0100 },
            { frame: 2200, buttons: 0 },
          ],
        },
      ],
    },
    options,
  );
}
