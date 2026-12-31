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
    'Press Z to start. Press Up to jump over rocks and potholes, Down to duck under branches, Left/Right to position Thor, and hold Z + Left/Right to slow down or speed up.',
  actions: [
    { id: 'start', label: 'Start / Speed', hint: 'Z', code: 'KeyZ', offsets: [1, 2, 3, 4] },
    { id: 'jump', label: 'Jump', hint: '↑', code: 'ArrowUp', offsets: [1, 2, 3, 4] },
    { id: 'duck', label: 'Duck', hint: '↓', code: 'ArrowDown', offsets: [1, 2, 3, 4] },
    { id: 'options', label: 'Options', hint: 'Q', code: 'KeyQ', offsets: [1, 2, 3, 4] },
  ],
  keyLegend: [
    { keys: ['↑'], codes: ['ArrowUp'], label: 'Jump' },
    { keys: ['↓'], codes: ['ArrowDown'], label: 'Duck' },
    { keys: ['←', '→'], codes: ['ArrowLeft', 'ArrowRight'], label: 'Move Left / Right' },
    { keys: ['Z'], codes: ['KeyZ'], label: 'Start / Hold + ←→ Speed' },
    { keys: ['Q'], codes: ['KeyQ'], label: 'Options (C64 F1)' },
  ],
  help: [
    'Up: jump over rocks, craters and rivers. Down: duck under branches.',
    'Left / Right: move Thor across the screen. Hold Z + Left / Right: slow down or speed up.',
    'Z: start game on title screen. Q (C64 F1): options.',
  ],
  example:
    'A recorded sequence rides Thor across the opening course, accelerating, ducking and jumping over early obstacles.',
  learn: [{ text: "BC's Quest for Tires study", href: './learn/README.md' }],
  joystickPort: 2,
  keyMap: { KeyQ: C64_KEY_MATRIX.F1! },
});
