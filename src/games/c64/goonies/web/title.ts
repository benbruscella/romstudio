import { c64BrowserTitle } from '../../../../systems/c64/title.js';
import { c64KeyboardMap } from '../../../../systems/c64/input.js';

export const title = c64BrowserTitle({
  id: 'goonies',
  title: 'The Goonies',
  eyebrow: 'C64 / THE GOONIES',
  edition: 'DATASOFT / U.S. GOLD 1985',
  goal: "FIND ONE-EYED WILLIE'S TREASURE",
  heading: 'Two Goonies. Eight puzzle-action screens.',
  description:
    'Press Fire/Space to start. Guide both Goonies through the Fratelli hideout and caverns. Arrows move and climb; Fire jumps/kicks; Space or F1 switches Goonies.',
  actions: [
    { id: 'fire', label: 'Jump / Start', hint: 'SPACE', code: 'Space', offsets: [1, 2, 3, 4] },
    { id: 'switch', label: 'Switch Goonie', hint: 'RETURN', code: 'Enter', offsets: [1, 2, 3, 4] },
  ],
  help: [
    'Space / Fire: start game, jump, or attack.',
    'Arrows: run left/right and climb ladders.',
    'Return / F1: switch between the two Goonies.',
  ],
  example:
    'A recorded sequence starts from the Datasoft title screen into the first Fratelli hideout puzzle screen.',
  learn: [{ text: 'The Goonies study', href: './learn/README.md' }],
  joystickPort: 2,
  keyMap: c64KeyboardMap('Space', 'Enter', 'F1', 'F3', 'F5', 'F7', 'KeyP'),
});
