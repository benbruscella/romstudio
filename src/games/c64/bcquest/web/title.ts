import { c64BrowserTitle } from '../../../../systems/c64/title.js';
import { c64KeyboardMap } from '../../../../systems/c64/input.js';

export const title = c64BrowserTitle({
  id: 'bcquest',
  title: "BC's Quest for Tires",
  eyebrow: "C64 / BC'S QUEST FOR TIRES",
  edition: 'SIERRA ON-LINE 1983 CARTRIDGE',
  goal: 'RESCUE CUTE CHICK',
  heading: 'One wheel. Prehistoric obstacles ahead.',
  description:
    'Guide Thor on his stone wheel across rocks, craters and rivers. Left/Right changes speed, Down ducks under branches, and Fire/Space jumps.',
  actions: [
    { id: 'fire', label: 'Jump / Start', hint: 'SPACE', code: 'Space', offsets: [1, 2, 3, 4] },
    { id: 'start', label: 'F1', hint: 'F1', code: 'F1', offsets: [1, 2, 3, 4] },
  ],
  help: [
    'Space / Fire: jump over rocks and potholes (or start).',
    'Left / Right: slow down or speed up.',
    'Down: duck under overhanging branches.',
    'F1: restart or switch player options.',
  ],
  example:
    'A recorded sequence rides Thor across the opening course, accelerating, ducking and jumping over early obstacles.',
  learn: [{ text: "BC's Quest for Tires study", href: './learn/README.md' }],
  joystickPort: 2,
  keyMap: c64KeyboardMap('F1', 'F3', 'F5', 'F7', 'Space', 'Enter'),
});
