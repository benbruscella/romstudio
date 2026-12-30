import type { BrowserTitle, KeyLegendRow } from '../../web/shell-types.js';
import { C64_DISPLAY_HEIGHT, C64_DISPLAY_WIDTH, c64Timing, type C64TimingId } from './hardware.js';
import {
  applyC64Controls,
  c64ControlsFromBrowser,
  replayC64Controls,
  type C64Controls,
  type RecordedControls,
} from './input.js';
import { C64Player } from './player.js';
import type { C64Checkpoint } from './snapshot.js';

export interface C64TitleConfig extends Pick<
  BrowserTitle,
  'id' | 'title' | 'eyebrow' | 'heading' | 'description' | 'help' | 'example' | 'actions' | 'learn'
> {
  edition?: string;
  goal?: string;
  timing?: C64TimingId;
  minimumInputPolls?: number;
  gamepadShortcut?: string;
  stats?: BrowserTitle['stats'];
  /** Observed PC where controls are sampled (used by default C64Player). */
  controlAddress?: number;
  logicAddress?: number;
  joystickPort?: 1 | 2;
  /** Host KeyboardEvent.code → C64 CIA1 matrix index map. */
  keyMap?: Readonly<Record<string, number>>;
  /** Optional custom player adapter for titles with extra UI stats/outcomes. */
  createPlayer?: BrowserTitle['create'];
  /** Structured keycap legend for the Controls panel. */
  keyLegend?: readonly KeyLegendRow[];
}

/** Shared C64 browser wiring; game-specific prose, controls and routes stay in games/. */
export function c64BrowserTitle(game: C64TitleConfig): BrowserTitle {
  const timing = c64Timing(game.timing ?? 'pal-6569');
  const port = game.joystickPort ?? 2;
  const keys = [
    ...new Set([
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
      'KeyZ',
      ...Object.keys(game.keyMap ?? {}),
      ...game.actions.map((action) => action.code),
    ]),
  ];
  const defaultLegend: KeyLegendRow[] = [
    {
      keys: ['↑', '↓', '←', '→'],
      codes: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
      label: 'Joystick',
    },
    ...game.actions.map((action) => ({
      keys: [action.hint ?? action.code],
      codes: [action.code],
      label: action.label,
    })),
  ];
  return {
    id: game.id,
    title: game.title,
    eyebrow: game.eyebrow,
    edition: game.edition ?? `${timing.region} C64 STUDY`,
    display: {
      width: C64_DISPLAY_WIDTH,
      height: C64_DISPLAY_HEIGHT,
      frameSeconds: timing.frameCycles / timing.cpuHz,
    },
    minimumInputPolls: game.minimumInputPolls ?? 3,
    ...(game.gamepadShortcut !== undefined ? { gamepadShortcut: game.gamepadShortcut } : {}),
    audioSupported: true,
    audioDescription: 'Approximate SID sound',
    stats: game.stats ?? [],
    goal: game.goal ?? 'PLAY THE ORIGINAL',
    heading: game.heading,
    description: game.description,
    actions: game.actions,
    keys,
    keyLegend: game.keyLegend ?? defaultLegend,
    help: game.help,
    example: game.example,
    learn: game.learn,
    create(checkpoint, step, input, recording) {
      if (game.createPlayer) {
        return game.createPlayer(checkpoint, step, input, recording);
      }
      const replay = recording ? replayC64Controls(recording as RecordedControls[]) : undefined;
      const controlsAt = replay
        ? replay
        : (frame: number) => c64ControlsFromBrowser(input(frame), game.keyMap ?? {});
      const player = new C64Player<C64Controls>(checkpoint as C64Checkpoint, step, controlsAt, {
        ...(game.controlAddress !== undefined ? { controlAddress: game.controlAddress } : {}),
        ...(game.logicAddress !== undefined ? { logicAddress: game.logicAddress } : {}),
        applyInput: (bus, controls) => applyC64Controls(bus, controls, port),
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
        enableAudio: (rate: number) => player.enableAudio(rate),
        takeAudio: () => player.takeAudio(),
        stats: () => ({}),
        selected: () => false,
      };
    },
  };
}
