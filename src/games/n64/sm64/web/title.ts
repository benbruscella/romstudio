import { n64StandardActions, type N64WebTitle } from '../../../../systems/n64/web/protocol.js';

export const title: N64WebTitle = {
  id: 'sm64',
  title: 'Super Mario 64',
  eyebrow: 'NINTENDO 64 / EUROPE',
  description:
    'Start at Mario’s original title screen. Press Enter to start, choose your language, then select a save file. This N64 recovery is still being tested.',
  actions: n64StandardActions,
  help: [
    'Arrows: analog stick / move the menu hand.',
    'Enter: Start / pause. Z: A / jump. X: B.',
    'A or Left Shift: Z trigger. Q: L. W or Right Shift: R. I/J/K/L: camera C buttons.',
    'With no saves, this European version first opens language settings. Move the hand to Return and press Z to reach file select.',
  ],
};
