import { snesBrowserTitle } from '../../../../systems/snes/title.js';

export const title = snesBrowserTitle({
  id: 'dkc',
  title: 'Donkey Kong Country',
  goal: 'RECLAIM THE BANANA HOARD',
  heading: 'Donkey Kong Country',
  description:
    'Boot the original 4 MiB PAL HiROM cartridge through WDC 65C816, S-PPU HDMA sky gradients, and Rare’s custom SPC700/S-DSP stereo soundtrack. Battery SRAM saves automatically in your browser.',
  actions: [
    { id: 'start', label: 'Enter · Start / Pause', code: 'Enter', offsets: [1, 2, 3] },
    { id: 'jump', label: 'Space/Z · Jump (B)', code: 'Space', offsets: [1, 2, 3] },
    { id: 'roll', label: 'A/Shift · Run / Roll (Y)', code: 'KeyA', offsets: [1, 2, 3] },
    { id: 'tag', label: 'X · Tag Partner (A)', code: 'KeyX', offsets: [1, 2, 3] },
  ],
  help: [
    'Arrows: move / duck / navigate Donkey Kong Island.',
    'Space or Z: Jump / Confirm (B). A or Left Shift: Run / Roll / Carry Barrel (Y).',
    'X: Tag DK / Diddy (A). Enter: Start / Pause.',
    'Gamepad supported. 2 KiB battery SRAM saves persist automatically in IndexedDB.',
  ],
  example:
    'Replays cold boot through the Rareware & Nintendo logos, file select, Kongo Jungle map, and Jungle Hijinxs gameplay.',
});
