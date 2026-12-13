import { c64BrowserTitle } from '../../../../systems/c64/title.js';
import { c64KeyboardMap } from '../../../../systems/c64/input.js';

export const title = c64BrowserTitle({
  id: 'boulderdash',
  title: 'Boulder Dash',
  eyebrow: 'C64 / BOULDER DASH',
  edition: 'FIRST STAR SOFTWARE 1984',
  goal: 'COLLECT DIAMONDS & REACH THE EXIT',
  heading: 'Dig through caves, dodge falling boulders, grab the diamonds.',
  description:
    'Press Fire/Space on the title screen to enter Cave A. Move Rockford with the Arrow keys, or hold Space + an Arrow key to dig/grab an adjacent tile without stepping into it.',
  actions: [
    { id: 'fire', label: 'Start / Grab', hint: 'SPACE', code: 'Space', offsets: [1, 2, 3, 4] },
    { id: 'cave', label: 'Select Cave', hint: 'F1', code: 'F1', offsets: [1, 2, 3, 4] },
    { id: 'level', label: 'Difficulty', hint: 'F3', code: 'F3', offsets: [1, 2, 3, 4] },
  ],
  help: [
    'Space / Fire: start game; hold Space + Arrow in-game to dig an adjacent square.',
    'Arrows: move Rockford through dirt and push boulders.',
    'F1 / F3 / F5: choose player count, starting cave and difficulty on the title screen.',
  ],
  example:
    'A recorded sequence starts from the First Star title screen, enters Cave A and digs for the first diamonds.',
  learn: [{ text: 'Boulder Dash study', href: './learn/README.md' }],
  joystickPort: 2,
  keyMap: c64KeyboardMap('Space', 'Enter', 'F1', 'F3', 'F5', 'F7', 'Escape'),
});
