import { nesBrowserTitle } from '../../../../systems/nes/title.js';

export const title = nesBrowserTitle({
  id: 'smb3',
  title: 'Super Mario Bros. 3',
  eyebrow: 'NES / SUPER MARIO BROS. 3',
  heading: 'MMC3 bank switching and scanline splits, opened up.',
  description:
    'Play runs the original PAL NES-TSROM cartridge through MMC3 PRG/CHR banking and scanline IRQs. Press Enter on the curtain/title screen, then arrows and Space/Z to enter World 1-1.',
  help: [
    'Enter: Start / pause. Right Shift: Select (1P / 2P).',
    'Arrows: move on the World 1 map and walk/duck in levels.',
    'Z or Space: A (enter stage / jump). X: B (run / map inventory).',
  ],
  example:
    'Replays cold boot through the title curtain, World 1 map, and World 1-1 movement and jumping with MMC3 scanline IRQ splits.',
});
