import { snesBrowserTitle } from '../../../../systems/snes/title.js';

export const title = snesBrowserTitle({
  id: 'dkc',
  title: 'Donkey Kong Country',
  goal: 'RECLAIM THE BANANA HOARD',
  heading: 'Donkey Kong Country',
  description:
    'Boot the original 4 MiB PAL HiROM cartridge through WDC 65C816, S-PPU HDMA sky gradients, and Rare’s custom SPC700/S-DSP stereo soundtrack. Battery SRAM saves automatically in your browser.',
  actions: [
    { id: 'start', label: 'Start / Pause', hint: 'ENTER', code: 'Enter', offsets: [1, 2, 3] },
    { id: 'jump', label: 'Jump (B)', hint: 'Z', code: 'KeyZ', offsets: [1, 2, 3] },
    { id: 'roll', label: 'Run / Roll (Y)', hint: 'A', code: 'KeyA', offsets: [1, 2, 3] },
    { id: 'tag', label: 'Tag (A)', hint: 'X', code: 'KeyX', offsets: [1, 2, 3] },
  ],
  help: [
    'Arrows: move / duck / navigate Donkey Kong Island.',
    'Z: Jump / Confirm (B). A or Left Shift: Run / Roll / Carry Barrel (Y). X: Tag (A).',
    'Q / W: L / R. Enter: Start / Pause. Tab: Select.',
    'Gamepad supported. 2 KiB battery SRAM saves persist automatically.',
  ],
  example:
    'Replays cold boot through the Rareware & Nintendo logos, file select, Kongo Jungle map, and Jungle Hijinxs gameplay.',
});
