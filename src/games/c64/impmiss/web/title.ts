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
    'Infiltrate Elvin Atombender’s underground fortress. Ride elevators with Up/Down, run Left/Right into rooms, search objects with Up, and somersault with Z.',
  actions: [
    { id: 'fire', label: 'Jump / Computer', hint: 'Z', code: 'KeyZ', offsets: [1, 2, 3, 4] },
    { id: 'pocket', label: 'Pocket PC', hint: 'ENTER', code: 'Enter', offsets: [1, 2, 3, 4] },
  ],
  keyLegend: [
    {
      keys: ['↑', '↓', '←', '→'],
      codes: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
      label: 'Run / Search / Lift',
    },
    { keys: ['Z'], codes: ['KeyZ'], label: 'Somersault / Fire' },
    { keys: ['Enter'], codes: ['Enter'], label: 'Pocket PC' },
    { keys: ['Esc'], codes: ['Escape'], label: 'Abort (RUN/STOP)' },
  ],
  help: [
    'Up / Down: ride elevators, search furniture, or open the pocket computer.',
    'Left / Right: run into rooms and across platforms. Z: somersault. Esc: abort.',
  ],
  example:
    'A recorded sequence completes the opening speech, rides down the initial elevator shaft and enters the first security room.',
  learn: [{ text: 'Impossible Mission study', href: './learn/README.md' }],
  joystickPort: 2,
  keyMap: c64KeyboardMap('Enter', 'Escape'),
});
