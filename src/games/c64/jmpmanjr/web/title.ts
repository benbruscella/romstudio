import { c64BrowserTitle } from '../../../../systems/c64/title.js';
import { c64KeyboardMap } from '../../../../systems/c64/input.js';

export const title = c64BrowserTitle({
  id: 'jmpmanjr',
  title: 'Jumpman Junior',
  eyebrow: 'C64 / JUMPMAN JUNIOR',
  edition: 'EPYX 1983 CARTRIDGE',
  goal: 'DEFUSE THE BOMBS',
  heading: 'Twelve levels. Collect every bomb before time runs out.',
  description:
    'Press 1 for one player, then 1–8 for game speed (3 is standard). Use Arrow keys to run and climb ladders/ropes, and Z to jump.',
  actions: [
    { id: 'one-player', label: '1 Player', hint: '1', code: 'Digit1', offsets: [1, 2, 3, 4] },
    { id: 'speed-3', label: 'Speed 3', hint: '3', code: 'Digit3', offsets: [1, 2, 3, 4] },
    { id: 'jump', label: 'Jump', hint: 'Z', code: 'KeyZ', offsets: [1, 2, 3, 4] },
  ],
  keyLegend: [
    {
      keys: ['↑', '↓', '←', '→'],
      codes: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
      label: 'Run & Climb',
    },
    { keys: ['Z'], codes: ['KeyZ'], label: 'Jump (Fire)' },
    { keys: ['1–4'], codes: ['Digit1', 'Digit2', 'Digit3', 'Digit4'], label: 'Players' },
    {
      keys: ['1–8'],
      codes: ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8'],
      label: 'Speed (3 std)',
    },
    { keys: ['P'], codes: ['KeyP'], label: 'Pause' },
  ],
  help: [
    'On the title screen: press 1–4 for players, then 1–8 for speed (3 recommended).',
    'Arrows run and climb ladders/ropes. Z jumps. P pauses.',
  ],
  example:
    'A recorded sequence selects 1 player at speed 3, enters Level 1 ("Nothing to it.") and runs and jumps across the lower girder.',
  learn: [{ text: 'Jumpman Junior study', href: './learn/README.md' }],
  joystickPort: 2,
  keyMap: c64KeyboardMap(
    'Digit1',
    'Digit2',
    'Digit3',
    'Digit4',
    'Digit5',
    'Digit6',
    'Digit7',
    'Digit8',
    'KeyP',
  ),
});
