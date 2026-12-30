import { snesBrowserTitle } from '../../../../systems/snes/title.js';

export const title = snesBrowserTitle({
  id: 'alttp',
  title: 'The Legend of Zelda: A Link to the Past',
  goal: 'RESCUE HYRULE',
  heading: 'The Legend of Zelda: A Link to the Past',
  description:
    'Boot the original PAL 1 MiB LoROM cartridge through WDC 65C816, S-PPU HDMA windowing and color math, and stereo N-SPC audio. 8 KiB battery SRAM saves automatically in your browser.',
  actions: [
    { id: 'start', label: 'Start / Menu', hint: 'ENTER', code: 'Enter', offsets: [1, 2, 3] },
    { id: 'sword', label: 'Sword (B)', hint: 'Z', code: 'KeyZ', offsets: [1, 2, 3] },
    { id: 'action', label: 'Action (A)', hint: 'X', code: 'KeyX', offsets: [1, 2, 3] },
    { id: 'item', label: 'Item (Y)', hint: 'A', code: 'KeyA', offsets: [1, 2, 3] },
    { id: 'map', label: 'Map (X)', hint: 'S', code: 'KeyS', offsets: [1, 2, 3] },
  ],
  help: [
    'Arrows: move Link and navigate menus.',
    'Z: Sword / Cancel (B). X: Action / Dash / Talk (A). A or Left Shift: Item (Y). S: Map (X).',
    'Q / W: L / R. Enter: Start / Inventory. Tab: Select (Save & Quit).',
    'Gamepad supported. 8 KiB battery SRAM saves persist automatically.',
  ],
  example:
    'Replays cold boot through the spinning Triforce intro, file registration, HDMA iris-open, and Link’s House.',
});
