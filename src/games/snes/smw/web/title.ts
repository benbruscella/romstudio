import type { Wdc65816Machine } from '../../../../runtime/wdc65816.js';
import type { BrowserTitle, ShellPlayer } from '../../../../web/shell-types.js';
import { wdc65816Desk } from '../../../../web/desk/wdc65816.js';
import {
  replaySnesControls,
  snesButtonsFromControls,
  SnesPlayer,
  type RecordedSnesControls,
  type SnesPackageLaunch,
} from '../../../../systems/snes/player.js';

interface SmwShellPlayer extends ShellPlayer {
  readonly snesPlayer: SnesPlayer;
}

export const title: BrowserTitle = {
  id: 'smw',
  title: 'Super Mario World',
  eyebrow: 'SUPER NES / EUROPE PAL',
  edition: 'ORIGINAL ROM STUDY',
  goal: 'EXPLORE DINOSAUR LAND',
  heading: 'Super Mario World',
  description:
    'Boot the original PAL Super Mario World cartridge through WDC 65C816, S-PPU, and SPC700/S-DSP. Battery SRAM saves automatically in your browser.',
  display: { width: 256, height: 224, frameSeconds: 1 / 50 },
  audioSupported: true,
  audioChannels: 2,
  audioDescription: 'Stereo SPC700 + S-DSP BRR synthesis with Gaussian interpolation and echo.',
  saveKey: 'snes/smw/sram',
  stats: [
    { id: 'lives', label: 'Lives' },
    { id: 'coins', label: 'Coins' },
    { id: 'mode', label: 'Mode' },
  ],
  actions: [
    { id: 'start', label: 'Enter · Start', code: 'Enter', offsets: [1, 2, 3] },
    { id: 'jump', label: 'Space/Z · Jump (B)', code: 'Space', offsets: [1, 2, 3] },
    { id: 'spin', label: 'X · Spin Jump (A)', code: 'KeyX', offsets: [1, 2, 3] },
    { id: 'run', label: 'A/Shift · Run (Y)', code: 'KeyA', offsets: [1, 2, 3] },
  ],
  help: [
    'Arrows: move / look up / duck.',
    'Space or Z: Jump (B). X: Spin Jump (A). A or Left Shift: Run / Fire (Y).',
    'Enter: Start / pause. Right Shift: Select (drop reserve item). Q / W: L / R camera.',
    'Gamepad supported (D-pad / stick, A/B/X/Y, L/R, Start/Select). Saves persist automatically.',
  ],
  example: 'Replays cold boot through the Title Screen, File Select, and Dinosaur Land intro.',
  learn: [{ text: 'About this recovery', href: './learn/README.md' }],
  createDesk({ player, pause, resume, restart, picture }) {
    return wdc65816Desk({
      host: () => (player() as SmwShellPlayer | undefined)?.snesPlayer,
      pause,
      resume,
      restart,
      picture,
    });
  },
  create(checkpoint, step, input, recording) {
    const launch = checkpoint as SnesPackageLaunch;
    const step65816 = step as unknown as (cpu: Wdc65816Machine) => void;
    const driver = recording
      ? replaySnesControls(recording as RecordedSnesControls[])
      : (frame: number) => ({ buttons: snesButtonsFromControls(input(frame)) });
    const snesPlayer = new SnesPlayer(launch, step65816, driver);
    const wram = snesPlayer.system.bus.wram;
    const shell: SmwShellPlayer = {
      snesPlayer,
      get controlFrames() {
        return snesPlayer.controlFrames;
      },
      get gap() {
        return snesPlayer.gap;
      },
      result: undefined,
      display: snesPlayer.display,
      loadSave(bytes: Uint8Array) {
        const sram = snesPlayer.system.bus.sram;
        if (bytes.length === sram.length) {
          sram.set(bytes);
        }
      },
      setSaveHandler(handler: (bytes: Uint8Array) => void) {
        snesPlayer.system.bus.onSramWrite = handler;
      },
      advanceFrame: () => snesPlayer.advanceFrame(),
      enableAudio: (rate: number) => snesPlayer.enableAudio(rate),
      takeAudio: () => snesPlayer.takeAudio(),
      stats: () => ({
        lives: (wram[0x0dbe] ?? 0) + 1,
        coins: wram[0x0dbf] ?? 0,
        mode: `$${(wram[0x0100] ?? 0).toString(16).toUpperCase().padStart(2, '0')}`,
      }),
      selected: () => false,
    };
    return shell;
  },
};
