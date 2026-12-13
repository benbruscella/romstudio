import { c64BrowserTitle } from '../../../../systems/c64/title.js';
import { c64KeyboardMap } from '../../../../systems/c64/input.js';

export const title = c64BrowserTitle({
  id: 'uridium',
  title: 'Uridium',
  eyebrow: 'C64 / URIDIUM',
  edition: 'GRAFTGOLD / HEWSON 1986',
  goal: 'DESTROY THE DREADNOUGHT',
  heading: 'High-speed scrolling across sixteen metallic dreadnoughts.',
  description:
    'Press Fire/Space to launch your Manta fighter over the Dreadnought. Left/Right accelerates and reverses direction; Up/Down strafes; Space fires.',
  actions: [
    { id: 'fire', label: 'Fire / Start', hint: 'SPACE', code: 'Space', offsets: [1, 2, 3, 4] },
    { id: 'pause', label: 'Pause', hint: 'P', code: 'KeyP', offsets: [1, 2, 3, 4] },
  ],
  help: [
    'Space / Fire: start game and fire lasers.',
    'Left / Right: accelerate, brake, or flip direction.',
    'Up / Down: steer vertically across the Dreadnought deck.',
    'P: pause; F1/F3: toggle music and player options on the title screen.',
  ],
  example:
    'A recorded sequence starts from the Hewson title screen, launches the Manta over the first Dreadnought, accelerates, banks and fires.',
  learn: [{ text: 'Uridium study', href: './learn/README.md' }],
  joystickPort: 2,
  keyMap: c64KeyboardMap('Space', 'KeyP', 'F1', 'F3', 'F5', 'F7', 'Escape'),
});
