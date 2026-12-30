import { c64BrowserTitle } from '../../../../systems/c64/title.js';
import { C64_KEY_MATRIX, c64FunctionKeys } from '../../../../systems/c64/input.js';

export const title = c64BrowserTitle({
  id: 'boulderdash',
  title: 'Boulder Dash',
  eyebrow: 'C64 / BOULDER DASH',
  edition: 'FIRST STAR SOFTWARE 1984',
  goal: 'COLLECT DIAMONDS & REACH THE EXIT',
  heading: 'Dig through caves, dodge falling boulders, grab the diamonds.',
  description:
    'Press Enter (or Q) on the First Star splash to open the menu, then press Z to enter Cave A. Move Rockford with Arrows, or hold Z + an Arrow to grab an adjacent tile.',
  actions: [
    { id: 'menu', label: 'Menu / Players', hint: 'ENTER', code: 'Enter', offsets: [1, 2, 3, 4] },
    { id: 'fire', label: 'Start / Grab', hint: 'Z', code: 'KeyZ', offsets: [1, 2, 3, 4] },
    { id: 'cave', label: 'Cave', hint: 'W', code: 'KeyW', offsets: [1, 2, 3, 4] },
    { id: 'level', label: 'Difficulty', hint: 'E', code: 'KeyE', offsets: [1, 2, 3, 4] },
  ],
  keyLegend: [
    {
      keys: ['↑', '↓', '←', '→'],
      codes: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
      label: 'Dig / Move',
    },
    { keys: ['Enter', 'Q'], codes: ['Enter', 'KeyQ'], label: 'Menu / Players' },
    { keys: ['Z'], codes: ['KeyZ'], label: 'Start Cave / Grab' },
    { keys: ['W', 'E', 'R'], codes: ['KeyW', 'KeyE', 'KeyR'], label: 'Cave / Level / Reset' },
    { keys: ['Esc'], codes: ['Escape'], label: 'Abort Cave (RUN/STOP)' },
  ],
  help: [
    'Enter or Q (C64 F1): leave the First Star splash to the menu, or switch 1/2 players.',
    'Z (Port 1 Fire): start Cave A; hold Z + Arrow in-game to dig an adjacent square.',
    'W / E / R (C64 F3 / F5 / F7): choose cave, difficulty, or reset on the menu.',
    'Esc (C64 RUN/STOP): abort / restart the current cave if trapped.',
  ],
  example:
    'A recorded sequence starts from the First Star title screen, enters Cave A and digs for the first diamonds.',
  learn: [{ text: 'Boulder Dash study', href: './learn/README.md' }],
  joystickPort: 1,
  keyMap: {
    ...c64FunctionKeys(),
    Enter: C64_KEY_MATRIX.F1!,
    Escape: C64_KEY_MATRIX.Escape!,
  },
});
