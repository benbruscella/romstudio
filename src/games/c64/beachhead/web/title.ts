import { c64BrowserTitle } from '../../../../systems/c64/title.js';
import { c64KeyboardMap } from '../../../../systems/c64/input.js';

export const title = c64BrowserTitle({
  id: 'beachhead',
  title: 'Beach-Head',
  eyebrow: 'C64 / BEACH-HEAD',
  edition: 'ACCESS SOFTWARE / U.S. GOLD 1983',
  goal: 'DESTROY THE KUEHNEL FORTRESS',
  heading: 'Navigate the passage, repel the air raid, storm the beach.',
  description:
    'Press Fire/Space or F1–F7 to start the amphibious assault. Use Arrow keys to steer and aim, and Space/Fire to fire cannons and guns.',
  actions: [
    { id: 'fire', label: 'Fire / Start', hint: 'SPACE', code: 'Space', offsets: [1, 2, 3, 4] },
    { id: 'f1', label: 'Start (F1)', hint: 'F1', code: 'F1', offsets: [1, 2, 3, 4] },
    { id: 'f3', label: 'Players (F3)', hint: 'F3', code: 'F3', offsets: [1, 2, 3, 4] },
  ],
  help: [
    'Space / Fire or F1: begin mission from the title screen.',
    'Arrows: steer ships/tanks and aim sights.',
    'Space / Fire: fire weapons.',
    'F3 / F5 / F7: select player count and difficulty level.',
  ],
  example:
    'A recorded sequence starts from the Access Software title screen and enters the opening fleet assault.',
  learn: [{ text: 'Beach-Head study', href: './learn/README.md' }],
  joystickPort: 2,
  keyMap: c64KeyboardMap('Space', 'Enter', 'F1', 'F3', 'F5', 'F7', 'KeyP'),
});
