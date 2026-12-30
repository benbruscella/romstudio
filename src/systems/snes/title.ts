import type { Wdc65816Machine } from '../../runtime/wdc65816.js';
import type { BrowserTitle, KeyLegendRow, ShellPlayer } from '../../web/shell-types.js';
import { wdc65816Desk } from '../../web/desk/wdc65816.js';
import {
  replaySnesControls,
  snesButtonsFromControls,
  SnesPlayer,
  type RecordedSnesControls,
  type SnesPackageLaunch,
} from './player.js';

interface SnesShellPlayer extends ShellPlayer {
  readonly snesPlayer: SnesPlayer;
}

export interface SnesTitleConfig {
  readonly id: string;
  readonly title: string;
  readonly eyebrow?: string;
  readonly edition?: string;
  readonly goal?: string;
  readonly heading: string;
  readonly description: string;
  readonly pal?: boolean;
  readonly stats?: BrowserTitle['stats'];
  readonly readStats?: (wram: Uint8Array) => Record<string, string | number>;
  readonly actions?: BrowserTitle['actions'];
  readonly keyLegend?: readonly KeyLegendRow[];
  readonly help: BrowserTitle['help'];
  readonly example: string;
  readonly learn?: BrowserTitle['learn'];
}

/** Shared SNES browser title adapter: wires WDC 65C816 playback, stereo SPC700/S-DSP
 * audio, IndexedDB battery SRAM persistence, and ROM Desk without per-game boilerplate. */
export function snesBrowserTitle(game: SnesTitleConfig): BrowserTitle {
  const pal = game.pal ?? true;
  return {
    id: game.id,
    title: game.title,
    eyebrow: game.eyebrow ?? (pal ? 'SUPER NES / EUROPE PAL' : 'SUPER NES / NTSC'),
    edition: game.edition ?? 'ORIGINAL ROM STUDY',
    goal: game.goal ?? 'PLAY THE ORIGINAL',
    heading: game.heading,
    description: game.description,
    display: { width: 256, height: 224, frameSeconds: pal ? 1 / 50 : 1 / 60 },
    audioSupported: true,
    audioChannels: 2,
    audioDescription: 'Stereo SPC700 + S-DSP BRR synthesis with Gaussian interpolation and echo.',
    saveKey: `snes/${game.id}/sram`,
    stats: game.stats ?? [],
    actions: game.actions ?? [
      { id: 'start', label: 'Start', hint: 'ENTER', code: 'Enter', offsets: [1, 2, 3] },
      { id: 'b', label: 'B', hint: 'Z', code: 'KeyZ', offsets: [1, 2, 3] },
      { id: 'a', label: 'A', hint: 'X', code: 'KeyX', offsets: [1, 2, 3] },
      { id: 'y', label: 'Y', hint: 'A', code: 'KeyA', offsets: [1, 2, 3] },
    ],
    keys: [
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
      'KeyZ',
      'KeyX',
      'KeyA',
      'ShiftLeft',
      'KeyS',
      'KeyQ',
      'KeyW',
      'Enter',
      'ShiftRight',
      'Tab',
    ],
    keyLegend: game.keyLegend ?? [
      {
        keys: ['↑', '↓', '←', '→'],
        codes: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
        label: 'D-Pad',
      },
      { keys: ['Z'], codes: ['KeyZ'], label: 'B (Jump / Primary)' },
      { keys: ['X'], codes: ['KeyX'], label: 'A (Action / Spin)' },
      { keys: ['A', 'L⇧'], codes: ['KeyA', 'ShiftLeft'], label: 'Y (Run / Item)' },
      { keys: ['S'], codes: ['KeyS'], label: 'X (Special / Map)' },
      { keys: ['Q', 'W'], codes: ['KeyQ', 'KeyW'], label: 'L / R Shoulders' },
      { keys: ['Enter'], codes: ['Enter'], label: 'Start / Pause' },
      { keys: ['Tab', 'R⇧'], codes: ['Tab', 'ShiftRight'], label: 'Select' },
    ],
    help: game.help,
    example: game.example,
    learn: game.learn ?? [{ text: 'About this recovery', href: './learn/README.md' }],
    createDesk({ player, pause, resume, restart, picture }) {
      return wdc65816Desk({
        host: () => (player() as SnesShellPlayer | undefined)?.snesPlayer,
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
      const shell: SnesShellPlayer = {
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
        stats: () => game.readStats?.(wram) ?? {},
        selected: () => false,
      };
      return shell;
    },
  };
}
