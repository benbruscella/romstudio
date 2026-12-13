import { c64BrowserTitle } from '../../../../systems/c64/title.js';
import { c64KeyboardMap } from '../../../../systems/c64/input.js';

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
    'Press N for a new commander, then Space at the title prompt. F1 launches from the station. Arrows control the joystick; Space fires.',
  actions: [
    { id: 'new-commander', label: 'New commander', hint: 'N', code: 'KeyN', offsets: keyPulse },
    { id: 'start-fire', label: 'Start / Fire', hint: 'SPACE', code: 'Space', offsets: keyPulse },
    { id: 'launch', label: 'Launch / Front', hint: 'F1', code: 'F1', offsets: keyPulse },
    { id: 'rear', label: 'Rear', hint: 'F3', code: 'F3', offsets: keyPulse },
    { id: 'left-view', label: 'Left view', hint: 'F5', code: 'F5', offsets: keyPulse },
    { id: 'right-view', label: 'Right view', hint: 'F7', code: 'F7', offsets: keyPulse },
  ],
  help: [
    'N: use a new Commander Jameson. Space: continue from the title.',
    'F1: launch while docked / front view in flight.',
    'F3 / F5 / F7: rear / left / right views.',
    'Arrows: joystick. Space: fire. Saved commanders and full progression are outside this slice.',
  ],
  example:
    'The original new-commander, title, launch and bounded flight controls. It is not a completed trading or combat run.',
  learn: [{ text: 'Elite study', href: './learn/README.md' }],
  controlAddress: 0xa90d,
  joystickPort: 2,
  keyMap: c64KeyboardMap('KeyN', 'Space', 'F1', 'F3', 'F5', 'F7'),
});
