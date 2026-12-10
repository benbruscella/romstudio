import { n64StandardActions, type N64WebTitle } from '../../../../systems/n64/web/protocol.js';

export const title: N64WebTitle = {
  id: 'dk64',
  title: 'Donkey Kong 64',
  eyebrow: 'NINTENDO 64 / USA',
  description:
    'Start at Donkey Kong 64’s original title screen. Press Enter to open the Adventure menu, then Space to begin a game. This N64 recovery is still being tested.',
  actions: n64StandardActions,
  help: [
    'Arrows: analog stick / move through menus.',
    'Enter: Start / pause. Space or Z: A / jump. X: B.',
    'Left Shift: Z. Right Shift: R. I/J/K/L: camera C buttons.',
    'From the title screen, press Enter to open the Adventure menu, then Space to select a file.',
  ],
};
