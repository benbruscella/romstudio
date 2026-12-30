import { c64BrowserTitle } from '../../../../systems/c64/title.js';
import { C64_KEY_MATRIX } from '../../../../systems/c64/input.js';

export const title = c64BrowserTitle({
  id: 'bcquest',
  title: "BC's Quest for Tires",
  eyebrow: "C64 / BC'S QUEST FOR TIRES",
  edition: 'SIERRA ON-LINE 1983 CARTRIDGE',
  goal: 'RESCUE CUTE CHICK',
  heading: 'One wheel. Prehistoric obstacles ahead.',
  description:
    'Guide Thor on his stone wheel across rocks, craters and rivers. Left/Right changes speed, Down ducks under branches, and Z jumps.',
  actions: [
    { id: 'fire', label: 'Jump / Start', hint: 'Z', code: 'KeyZ', offsets: [1, 2, 3, 4] },
    { id: 'start', label: 'Options', hint: 'Q', code: 'KeyQ', offsets: [1, 2, 3, 4] },
  ],
  keyLegend: [
    {
      keys: ['↑', '↓', '←', '→'],
      codes: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
      label: 'Speed & Duck',
    },
    { keys: ['Z'], codes: ['KeyZ'], label: 'Jump / Start' },
    { keys: ['Q'], codes: ['KeyQ'], label: 'Options (C64 F1)' },
  ],
  help: [
    'Z (Fire): jump over rocks and potholes, or start.',
    'Left / Right: slow down or speed up. Down: duck.',
    'Q (C64 F1): restart or switch player options.',
  ],
  example:
    'A recorded sequence rides Thor across the opening course, accelerating, ducking and jumping over early obstacles.',
  learn: [{ text: "BC's Quest for Tires study", href: './learn/README.md' }],
  joystickPort: 2,
  keyMap: { KeyQ: C64_KEY_MATRIX.F1! },
});
