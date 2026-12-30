import { n64StandardActions, type N64WebTitle } from '../../../../systems/n64/web/protocol.js';

export const title: N64WebTitle = {
  id: 'quake64',
  title: 'Quake 64',
  eyebrow: 'NINTENDO 64 / USA',
  description:
    'Start at Quake 64’s original main menu. Press Z to select New Game, pick a skill level, choose Do Not Use Pak on the Rumble Pak prompt, and enter The Slipgate Complex.',
  actions: n64StandardActions,
  help: [
    'Arrows: analog stick / turn and move.',
    'Enter: Start / pause. Z: A / confirm / jump. X: B.',
    'A or Left Shift: Z (fire). Q: L. W or Right Shift: R. I/J/K/L: C buttons (move/strafe).',
    'At the Rumble Pak prompt, press Down and Z to choose Do Not Use Pak.',
  ],
};
