import { n64StandardActions, type N64WebTitle } from '../../../../systems/n64/web/protocol.js';

export const title: N64WebTitle = {
  id: 'dk64',
  title: 'Donkey Kong 64',
  eyebrow: 'NINTENDO 64 / USA',
  description:
    'Start at Donkey Kong 64’s original title screen. Press Enter to open the Adventure menu, then Z to begin a game.',
  actions: n64StandardActions,
  help: [
    'Arrows: analog stick / move through menus.',
    'Enter: Start / pause. Z: A / jump. X: B.',
    'A or Left Shift: Z trigger. Q: L. W or Right Shift: R. I/J/K/L: camera C buttons.',
    'From the title screen, press Enter to open the Adventure menu, then Z to select a file.',
  ],
};
