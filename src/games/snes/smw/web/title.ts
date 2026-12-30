import { snesBrowserTitle } from '../../../../systems/snes/title.js';

export const title = snesBrowserTitle({
  id: 'smw',
  title: 'Super Mario World',
  goal: 'EXPLORE DINOSAUR LAND',
  heading: 'Super Mario World',
  description:
    'Boot the original PAL Super Mario World cartridge through WDC 65C816, S-PPU, and SPC700/S-DSP. Battery SRAM saves automatically in your browser.',
  stats: [
    { id: 'lives', label: 'Lives' },
    { id: 'coins', label: 'Coins' },
    { id: 'mode', label: 'Mode' },
  ],
  readStats: (wram) => ({
    lives: (wram[0x0dbe] ?? 0) + 1,
    coins: wram[0x0dbf] ?? 0,
    mode: `$${(wram[0x0100] ?? 0).toString(16).toUpperCase().padStart(2, '0')}`,
  }),
  actions: [
    { id: 'start', label: 'Enter · Start', code: 'Enter', offsets: [1, 2, 3] },
    { id: 'jump', label: 'Space/Z · Jump (B)', code: 'Space', offsets: [1, 2, 3] },
    { id: 'spin', label: 'X · Spin Jump (A)', code: 'KeyX', offsets: [1, 2, 3] },
    { id: 'run', label: 'A/Shift · Run (Y)', code: 'KeyA', offsets: [1, 2, 3] },
  ],
  help: [
    'Arrows: move / look up / duck.',
    'Space or Z: Jump (B). X: Spin Jump (A). A or Left Shift: Run / Fire (Y).',
    'Enter: Start / pause. Right Shift: Select (drop reserve item). Q / W: L / R camera.',
    'Gamepad supported (D-pad / stick, A/B/X/Y, L/R, Start/Select). Saves persist automatically.',
  ],
  example: 'Replays cold boot through the Title Screen, File Select, and Dinosaur Land intro.',
});
