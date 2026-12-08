import type { N64WebTitle } from '../../../../systems/n64/web/protocol.js';

export const title: N64WebTitle = {
  id: 'dk64',
  title: 'Donkey Kong 64',
  eyebrow: 'NINTENDO 64 / USA',
  description:
    'Start at Donkey Kong 64’s original title screen. Press Enter to open the Adventure menu, then Space to begin a game. This N64 recovery is still being tested.',
  actions: [
    { code: 'Enter', label: 'Enter · Start' },
    { code: 'Space', label: 'Space · A' },
    { code: 'KeyX', label: 'X · B' },
    { code: 'ShiftLeft', label: 'Left Shift · Z' },
    { code: 'ShiftRight', label: 'Right Shift · R' },
    { code: 'KeyI', label: 'I · C↑' },
    { code: 'KeyJ', label: 'J · C←' },
    { code: 'KeyK', label: 'K · C↓' },
    { code: 'KeyL', label: 'L · C→' },
  ],
  help: [
    'Arrows: analog stick / move through menus.',
    'Enter: Start / pause. Space or Z: A / jump. X: B.',
    'Left Shift: Z. Right Shift: R. I/J/K/L: camera C buttons.',
    'From the title screen, press Enter to open the Adventure menu, then Space to select a file.',
  ],
};
