import { LemmingsPlayer } from '../player.js';
import {
  c64ControlsFromBrowser,
  c64KeyboardMap,
  replayC64Controls,
  type RecordedControls,
} from '../../../../systems/c64/input.js';
import type { C64Checkpoint } from '../../../../systems/c64/snapshot.js';
import { c64BrowserTitle } from '../../../../systems/c64/title.js';

const lemmingsKeys = c64KeyboardMap('Digit8', 'Delete', 'Backspace');

export const lemmings = c64BrowserTitle({
  id: 'lemmings',
  title: 'Just dig!',
  eyebrow: 'LEMMINGS / LEVEL 01',
  edition: 'FIRST LEVEL TRIAL',
  goal: 'GET THEM HOME',
  heading: 'A little digging goes a long way.',
  description:
    'Guide at least five lemmings to the exit. Select a digger, move the crosshair over a walking lemming, then press fire.',
  stats: [
    { id: 'rescued', label: 'RESCUED' },
    { id: 'need', label: 'NEED' },
    { id: 'remaining', label: 'ACTIVE' },
    { id: 'clock', label: 'TIME' },
  ],
  actions: [
    {
      id: 'digger',
      label: 'Digger',
      hint: '8',
      code: 'Digit8',
      offsets: [1, 2, 3, 4, 5, 6],
      toggle: true,
      counter: { stat: 'stock', id: 'stock' },
    },
    {
      id: 'nuke',
      label: 'Nuke remaining',
      hint: 'DEL',
      code: 'Delete',
      offsets: [1, 2, 3, 4, 5, 6, 13, 14, 15, 16, 17, 18],
      quiet: true,
    },
  ],
  keyLegend: [
    {
      keys: ['↑', '↓', '←', '→'],
      codes: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
      label: 'Move crosshair',
    },
    { keys: ['Z'], codes: ['KeyZ'], label: 'Assign skill (Fire)' },
    { keys: ['8'], codes: ['Digit8'], label: 'Select Digger' },
    { keys: ['Del'], codes: ['Delete'], label: 'Nuke (tap twice)' },
  ],
  gamepadShortcut: 'digger',
  help: [
    'Arrows move the crosshair. 8 selects digger. Z assigns it to a walking lemming.',
    'Tap Delete / Backspace twice to end remaining lemmings.',
  ],
  example:
    'One digger opens a passage. Six lemmings reach the exit; the example then ends the two trapped lemmings using the original nuke control. It plays at 4× speed.',
  learn: [
    { text: 'Named digger routines', href: './learn/digger.ts' },
    { text: 'Digger walkthrough', href: './learn/LEMMINGS-DIGGER.md' },
  ],
  createPlayer(checkpoint, step, input, recording) {
    const controlsAt = recording
      ? replayC64Controls(recording as RecordedControls[])
      : (frame: number) => c64ControlsFromBrowser(input(frame), lemmingsKeys);
    const player = new LemmingsPlayer(checkpoint as C64Checkpoint, step, (frame) => {
      const controls = controlsAt(frame);
      return {
        joystick: controls.joystick,
        key8: controls.keys.includes(27),
        deleteKey: controls.keys.includes(0),
      };
    });
    return {
      get controlFrames() {
        return player.controlFrames;
      },
      get gap() {
        return player.gap;
      },
      display: player.display,
      get result() {
        const result = player.outcome;
        return result
          ? {
              won: result.won,
              title: result.won ? 'You did it!' : 'Try another route',
              detail: `${result.rescued} of ${result.total} rescued · ${result.percent}% saved · ${result.required}% needed`,
            }
          : undefined;
      },
      advanceFrame: () => player.advanceFrame(),
      desk: player,
      enableAudio: (rate) => player.enableAudio(rate),
      takeAudio: () => player.takeAudio(),
      stats: () => {
        const s = player.stats();
        return {
          rescued: `${s.rescued}/${s.total}`,
          need: `${player.header.rescuePercentShown}%`,
          remaining: s.alive,
          clock: `${Math.floor(s.seconds / 60)}:${String(s.seconds % 60).padStart(2, '0')}`,
          stock: s.stock,
        };
      },
      selected: (action) => action === 'digger' && player.bus.bytes[0x5c0] === 7,
    };
  },
});

export { lemmings as title };
