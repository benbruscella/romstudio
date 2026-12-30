import { c64BrowserTitle } from '../../../../systems/c64/title.js';
import { c64FunctionKeys, c64KeyboardMap } from '../../../../systems/c64/input.js';

export const title = c64BrowserTitle({
  id: 'beachhead',
  title: 'Beach-Head',
  eyebrow: 'C64 / BEACH-HEAD',
  edition: 'ACCESS SOFTWARE / U.S. GOLD 1983',
  goal: 'DESTROY THE KUEHNEL FORTRESS',
  heading: 'Navigate the passage, repel the air raid, storm the beach.',
  description:
    'Press Z or Q to start the amphibious assault. Use Arrow keys to steer and aim, and Z to fire cannons and guns.',
  actions: [
    { id: 'fire', label: 'Fire / Start', hint: 'Z', code: 'KeyZ', offsets: [1, 2, 3, 4] },
    { id: 'f1', label: 'Start', hint: 'Q', code: 'KeyQ', offsets: [1, 2, 3, 4] },
    { id: 'f3', label: 'Players', hint: 'W', code: 'KeyW', offsets: [1, 2, 3, 4] },
  ],
  keyLegend: [
    {
      keys: ['↑', '↓', '←', '→'],
      codes: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
      label: 'Steer / Aim',
    },
    { keys: ['Z'], codes: ['KeyZ'], label: 'Fire / Start' },
    {
      keys: ['Q', 'W', 'E', 'R'],
      codes: ['KeyQ', 'KeyW', 'KeyE', 'KeyR'],
      label: 'Start / Players / Level',
    },
    { keys: ['P'], codes: ['KeyP'], label: 'Pause' },
  ],
  help: [
    'Z (Fire) or Q (C64 F1): begin mission from the title screen.',
    'Arrows: steer ships/tanks and aim sights. Z: fire. P: pause.',
    'W / E / R (C64 F3 / F5 / F7): select player count and difficulty level.',
  ],
  example:
    'A recorded sequence starts from the Access Software title screen and enters the opening fleet assault.',
  learn: [{ text: 'Beach-Head study', href: './learn/README.md' }],
  joystickPort: 2,
  keyMap: { ...c64KeyboardMap('KeyP'), ...c64FunctionKeys() },
});
