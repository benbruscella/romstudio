import { c64BrowserTitle } from '../../../../systems/c64/title.js';
import { c64KeyboardMap } from '../../../../systems/c64/input.js';

export const title = c64BrowserTitle({
  id: 'impmiss',
  title: 'Impossible Mission',
  eyebrow: 'C64 / IMPOSSIBLE MISSION',
  edition: 'EPYX / U.S. GOLD 1984',
  goal: 'STOP ELVIN ATOMBENDER',
  heading: 'Another visitor. Stay awhile... stay forever!',
  description:
    'Infiltrate Elvin Atombender’s underground fortress. Ride elevators with Up/Down, run Left/Right into rooms, search objects with Up, and somersault with Fire/Space.',
  actions: [
    { id: 'fire', label: 'Jump / Computer', hint: 'SPACE', code: 'Space', offsets: [1, 2, 3, 4] },
    { id: 'pocket', label: 'Pocket PC', hint: 'RETURN', code: 'Enter', offsets: [1, 2, 3, 4] },
  ],
  help: [
    'Up / Down: ride elevators, search furniture, or open the pocket computer in an elevator.',
    'Left / Right: run into rooms and across platforms.',
    'Space / Fire: somersault over robots and gaps.',
  ],
  example:
    'A recorded sequence completes the opening speech, rides down the initial elevator shaft and enters the first security room.',
  learn: [{ text: 'Impossible Mission study', href: './learn/README.md' }],
  joystickPort: 2,
  keyMap: c64KeyboardMap('Space', 'Enter', 'F1', 'F3', 'F5', 'F7', 'Escape'),
});
