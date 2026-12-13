import { c64BrowserTitle } from '../../../../systems/c64/title.js';
import { c64KeyboardMap } from '../../../../systems/c64/input.js';

export const title = c64BrowserTitle({
  id: 'caligame',
  title: 'California Games',
  eyebrow: 'C64 / CALIFORNIA GAMES',
  edition: 'EPYX / U.S. GOLD 1987 (TITLE STUDY)',
  goal: 'TITLE & MENU STUDY',
  heading: 'Sun, surf, and six coastal events.',
  description:
    'This multi-load cassette study boots Side 1 through its native turbo loader to the Epyx title screen and SID soundtrack. Individual sporting events load on demand from tape and are outside this static slice.',
  actions: [
    { id: 'fire', label: 'Fire / Continue', hint: 'SPACE', code: 'Space', offsets: [1, 2, 3, 4] },
  ],
  help: [
    'Space / Fire: advance from the title screen.',
    'Note: California Games is a multi-load cassette; launching individual events requires live tape streaming, which is outside this static snapshot.',
  ],
  example:
    'A recorded sequence runs the iconic license-plate title screen and plays the opening SID soundtrack.',
  learn: [{ text: 'California Games study', href: './learn/README.md' }],
  joystickPort: 2,
  keyMap: c64KeyboardMap('Space', 'Enter', 'F1', 'F3', 'F5', 'F7'),
});
