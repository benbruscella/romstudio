import { c64BrowserTitle } from '../../../../systems/c64/title.js';
import { C64_KEY_MATRIX, c64KeyboardMap } from '../../../../systems/c64/input.js';

export const title = c64BrowserTitle({
  id: 'goonies',
  title: 'The Goonies',
  eyebrow: 'C64 / THE GOONIES',
  edition: 'DATASOFT / U.S. GOLD 1985',
  goal: "FIND ONE-EYED WILLIE'S TREASURE",
  heading: 'Two Goonies. Eight puzzle-action screens.',
  description:
    'Press Z to start. Guide both Goonies through the Fratelli hideout and caverns. Arrows move and climb; Z jumps/kicks; Enter or Q switches Goonies.',
  actions: [
    { id: 'fire', label: 'Jump / Start', hint: 'Z', code: 'KeyZ', offsets: [1, 2, 3, 4] },
    { id: 'switch', label: 'Switch Goonie', hint: 'ENTER', code: 'Enter', offsets: [1, 2, 3, 4] },
  ],
  keyLegend: [
    {
      keys: ['↑', '↓', '←', '→'],
      codes: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
      label: 'Move & Climb',
    },
    { keys: ['Z'], codes: ['KeyZ'], label: 'Jump / Start' },
    { keys: ['Enter', 'Q'], codes: ['Enter', 'KeyQ'], label: 'Switch Goonie' },
    { keys: ['P'], codes: ['KeyP'], label: 'Pause' },
  ],
  help: [
    'Z (Fire): start game, jump, or attack. P: pause.',
    'Arrows: run left/right and climb ladders. Enter / Q: switch Goonies.',
  ],
  example:
    'A recorded sequence starts from the Datasoft title screen into the first Fratelli hideout puzzle screen.',
  learn: [{ text: 'The Goonies study', href: './learn/README.md' }],
  joystickPort: 2,
  keyMap: { ...c64KeyboardMap('Enter', 'KeyP'), KeyQ: C64_KEY_MATRIX.F1! },
});
