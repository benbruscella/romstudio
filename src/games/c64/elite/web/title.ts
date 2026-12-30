import { c64BrowserTitle } from '../../../../systems/c64/title.js';
import { c64FunctionKeys, c64KeyboardMap } from '../../../../systems/c64/input.js';

const keyPulse = Array.from({ length: 24 }, (_, index) => index + 1);

export const title = c64BrowserTitle({
  id: 'elite',
  title: 'Elite',
  eyebrow: 'C64 / ELITE',
  edition: 'COMMANDER JAMESON STUDY',
  minimumInputPolls: 24,
  goal: 'LEAVE LAVE',
  heading: 'From a binary to a galaxy.',
  description:
    'Press N for a new commander, then Z at the title prompt. Q launches from the station (C64 F1). Arrows pitch and roll; Z fires lasers.',
  actions: [
    { id: 'new-commander', label: 'New commander', hint: 'N', code: 'KeyN', offsets: keyPulse },
    { id: 'start-fire', label: 'Start / Fire', hint: 'Z', code: 'KeyZ', offsets: keyPulse },
    { id: 'launch', label: 'Launch / Front', hint: 'Q', code: 'KeyQ', offsets: keyPulse },
    { id: 'rear', label: 'Rear', hint: 'W', code: 'KeyW', offsets: keyPulse },
    { id: 'left-view', label: 'Left view', hint: 'E', code: 'KeyE', offsets: keyPulse },
    { id: 'right-view', label: 'Right view', hint: 'R', code: 'KeyR', offsets: keyPulse },
  ],
  keyLegend: [
    {
      keys: ['↑', '↓', '←', '→'],
      codes: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
      label: 'Pitch & Roll',
    },
    { keys: ['N'], codes: ['KeyN'], label: 'New Commander' },
    { keys: ['Z'], codes: ['KeyZ'], label: 'Start / Fire' },
    { keys: ['Q'], codes: ['KeyQ'], label: 'Launch / Front' },
    { keys: ['W', 'E', 'R'], codes: ['KeyW', 'KeyE', 'KeyR'], label: 'Rear / L / R View' },
  ],
  help: [
    'N: new Commander Jameson. Z: continue from the title & fire lasers.',
    'Q: launch while docked / front view. W / E / R: rear / left / right views.',
    'Arrows: pitch and roll.',
  ],
  example:
    'The original new-commander, title, launch and bounded flight controls. It is not a completed trading or combat run.',
  learn: [{ text: 'Elite study', href: './learn/README.md' }],
  controlAddress: 0xa90d,
  joystickPort: 2,
  // Map KeyZ to C64 Spacebar (switch 60) as well as Joystick Fire, and map
  // Q/W/E/R to C64 F1/F3/F5/F7 so Mac users never need Space or F-keys.
  keyMap: { ...c64KeyboardMap('KeyN'), ...c64FunctionKeys(), KeyZ: 60 },
});
