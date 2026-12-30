import { c64BrowserTitle } from '../../../../systems/c64/title.js';
import { C64_KEY_MATRIX, c64KeyboardMap } from '../../../../systems/c64/input.js';

export const title = c64BrowserTitle({
  id: 'uridium',
  title: 'Uridium',
  eyebrow: 'C64 / URIDIUM',
  edition: 'GRAFTGOLD / HEWSON 1986',
  goal: 'DESTROY THE DREADNOUGHT',
  heading: 'High-speed scrolling across sixteen metallic dreadnoughts.',
  description:
    'Press Z to launch your Manta fighter over the Dreadnought. Left/Right accelerates and reverses direction; Up/Down strafes; Z fires.',
  actions: [
    { id: 'fire', label: 'Fire / Start', hint: 'Z', code: 'KeyZ', offsets: [1, 2, 3, 4] },
    { id: 'pause', label: 'Pause', hint: 'ESC', code: 'Escape', offsets: [1, 2, 3, 4] },
    { id: 'options', label: 'Options', hint: 'Q', code: 'KeyQ', offsets: [1, 2, 3, 4] },
  ],
  keyLegend: [
    {
      keys: ['↑', '↓', '←', '→'],
      codes: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
      label: 'Fly / Flip',
    },
    { keys: ['Z'], codes: ['KeyZ'], label: 'Fire / Start' },
    { keys: ['Esc'], codes: ['Escape'], label: 'Pause (RUN/STOP)' },
    { keys: ['Q', 'W'], codes: ['KeyQ', 'KeyW'], label: 'Title Options' },
  ],
  help: [
    'Z (Fire): start game and fire lasers.',
    'Left / Right: accelerate, brake, or flip. Up / Down: strafe.',
    'Esc (C64 RUN/STOP): pause; Q / W (C64 F1 / F3): music and player options on title.',
  ],
  example:
    'A recorded sequence starts from the Hewson title screen, launches the Manta over the first Dreadnought, accelerates, banks and fires.',
  learn: [{ text: 'Uridium study', href: './learn/README.md' }],
  joystickPort: 2,
  keyMap: {
    ...c64KeyboardMap('Escape'),
    KeyQ: C64_KEY_MATRIX.F1!,
    KeyW: C64_KEY_MATRIX.F3!,
  },
});
