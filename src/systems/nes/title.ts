import type { BrowserTitle } from '../../web/shell-types.js';
import { nesTiming, type NesTimingId } from './hardware.js';
import { NesPlayer, replayNesControls, type RecordedNesControls } from './player.js';
import type { NesLaunch } from './system.js';

/** Shared NES browser wiring; game-specific prose and examples stay in games/. */
export function nesBrowserTitle(
  game: Pick<
    BrowserTitle,
    'id' | 'title' | 'eyebrow' | 'heading' | 'description' | 'example' | 'help'
  > & { timing?: NesTimingId },
): BrowserTitle {
  const timing = nesTiming(game.timing ?? 'pal-2a07');
  return {
    ...game,
    edition: `${timing.region} NES STUDY`,
    goal: 'PLAY THE ORIGINAL',
    display: { width: 256, height: 240, frameSeconds: timing.frameCycles / timing.cpuHz },
    minimumInputPolls: 4,
    audioSupported: true,
    audioDescription: `Original ${timing.region} NES audio; analogue output is approximate.`,
    stats: [],
    actions: [
      { id: 'start', label: 'Start', hint: 'ENTER', code: 'Enter', offsets: [1, 2, 3, 4] },
      { id: 'select', label: 'Select', hint: 'TAB', code: 'Tab', offsets: [1, 2, 3, 4] },
      { id: 'a', label: 'A', hint: 'Z', code: 'KeyZ', offsets: [1, 2, 3, 4] },
      { id: 'b', label: 'B', hint: 'X', code: 'KeyX', offsets: [1, 2, 3, 4] },
    ],
    keys: [
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
      'KeyZ',
      'KeyX',
      'Enter',
      'ShiftRight',
      'Tab',
    ],
    keyLegend: [
      {
        keys: ['↑', '↓', '←', '→'],
        codes: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
        label: 'D-Pad',
      },
      { keys: ['Z'], codes: ['KeyZ'], label: 'A (Jump / Confirm)' },
      { keys: ['X'], codes: ['KeyX'], label: 'B (Run / Action)' },
      { keys: ['Enter'], codes: ['Enter'], label: 'Start / Pause' },
      { keys: ['Tab', 'R⇧'], codes: ['Tab', 'ShiftRight'], label: 'Select' },
    ],
    gamepadShortcut: 'b',
    learn: [{ text: 'About this game study', href: './learn/README.md' }],
    create(checkpoint, step, input, recording) {
      const replay = recording ? replayNesControls(recording as RecordedNesControls[]) : undefined;
      const player = new NesPlayer(checkpoint as NesLaunch, step, (frame) => {
        if (replay) {
          return replay(frame);
        }
        const keys = new Set(input(frame).pressed);
        let buttons = 0;
        for (const [key, bit] of [
          ['Space', 1],
          ['KeyZ', 1],
          ['KeyX', 2],
          ['ShiftRight', 4],
          ['Tab', 4],
          ['Enter', 8],
          ['ArrowUp', 16],
          ['ArrowDown', 32],
          ['ArrowLeft', 64],
          ['ArrowRight', 128],
        ] as const) {
          if (keys.has(key)) {
            buttons |= bit;
          }
        }
        return { buttons };
      });
      return {
        get controlFrames() {
          return player.controlFrames;
        },
        get gap() {
          return player.gap;
        },
        get result() {
          return undefined;
        },
        display: player.display,
        advanceFrame: () => player.advanceFrame(),
        desk: player,
        enableAudio: (rate) => player.enableAudio(rate),
        takeAudio: () => player.takeAudio(),
        stats: () => ({}),
        selected: () => false,
      };
    },
  };
}
