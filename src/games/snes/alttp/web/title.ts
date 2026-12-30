import { snesBrowserTitle } from '../../../../systems/snes/title.js';

export const title = snesBrowserTitle({
  id: 'alttp',
  title: 'The Legend of Zelda: A Link to the Past',
  goal: 'RESCUE HYRULE',
  heading: 'The Legend of Zelda: A Link to the Past',
  description:
    'Boot the original PAL 1 MiB LoROM cartridge through WDC 65C816, S-PPU HDMA windowing and color math, and stereo N-SPC audio. 8 KiB battery SRAM saves automatically in your browser.',
  actions: [
    { id: 'start', label: 'Enter · Start / Inventory', code: 'Enter', offsets: [1, 2, 3] },
    { id: 'sword', label: 'Space/Z · Sword (B)', code: 'Space', offsets: [1, 2, 3] },
    { id: 'action', label: 'X · Dash / Pull (A)', code: 'KeyX', offsets: [1, 2, 3] },
    { id: 'item', label: 'A/Shift · Item (Y)', code: 'KeyA', offsets: [1, 2, 3] },
  ],
  help: [
    'Arrows: move Link and navigate menus.',
    'Space or Z: Sword / Cancel (B). X: Action / Dash / Talk (A). A or Left Shift: Equipped Item (Y).',
    'S: Overworld Map (X). Enter: Start / Inventory. Right Shift: Select (Save & Quit).',
    'Gamepad supported. 8 KiB battery SRAM saves persist automatically in IndexedDB.',
  ],
  example:
    'Replays cold boot through the spinning Triforce intro, file registration, HDMA iris-open, and Link’s House.',
});
