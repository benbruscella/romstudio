import type { N64Input, N64RouteEvent } from '../input.js';
import type { N64PlayerGap } from '../player.js';
import type { N64Display } from '../display.js';
import type { RdpFrame } from '../rdp-stream.js';
import type { GpuFrame } from '../gpu-stream.js';
import type { DeskStepKind } from '../../../web/desk/types.js';

/** Real-time pacing of the machine worker, shared with the page so the audio
 * queue can hold everything the pacer may produce early (issue #11).
 * - `leadMilliseconds`: how far the guest may run ahead of wall time.
 * - `loadAfterMilliseconds`: guest time without a frame that marks a level
 *   load; nothing on screen depends on pacing then.
 * - `loadLeadMilliseconds`: the lead allowed during a load, so slow stretches
 *   spend the bank instead of falling behind.
 * - `maximumLagMilliseconds`: further behind than this, pacing restarts
 *   instead of catching up. */
export const n64Pacing = {
  leadMilliseconds: 20,
  loadAfterMilliseconds: 100,
  loadLeadMilliseconds: 300,
  maximumLagMilliseconds: 120,
} as const;
/** Audio the page must accept beyond its lead: a full load bank plus a full
 * catch-up after an underrun, and 150 ms for one batch and timer jitter. */
export const n64AudioHeadroomSeconds =
  (n64Pacing.loadLeadMilliseconds + n64Pacing.maximumLagMilliseconds) / 1000 + 0.15;

/** Play uses the play tier; `reference` runs every original RSP task, for
 * comparison. See docs/ARCHITECTURE.md#execution-tiers. */
export type N64ExecutionTier = 'play' | 'reference';

export type N64WorkerRequest =
  /** `rdpWorkers`: play tier band workers (default chosen from the host).
   * `gpu`: when true, stream GPU geometry packets directly to WebGL2 instead of CPU band workers. */
  | {
      type: 'load';
      base: string;
      tier: N64ExecutionTier;
      rdpWorkers?: number;
      save?: Uint8Array;
      gpu?: boolean;
      widescreen?: boolean;
    }
  | { type: 'gpu-config'; renderer: 'gpu' | 'software'; widescreen: boolean }
  | { type: 'input'; input: N64Input; mark?: number }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'reset' }
  | { type: 'clear-save' }
  | { type: 'audio'; sampleRate: number }
  /** Measurement (issue #11): report frame timing, optionally replaying a route. */
  | { type: 'measure'; route?: N64RouteEvent[] }
  | { type: 'desk'; id: number; request: N64DeskRequest };
/** ROM Desk (docs/DESK.md): the page's adapter forwards each call here. */
export type N64DeskRequest =
  | { op: 'open' }
  | { op: 'close' }
  | { op: 'state' }
  | { op: 'step'; kind: DeskStepKind }
  | { op: 'run'; breakpoints: number[]; frames: number }
  | { op: 'interrupt' }
  | { op: 'read'; space: string; address: number; length: number }
  | { op: 'restart' }
  | { op: 'checkpoints' }
  | { op: 'rewind'; id: number }
  | { op: 'inspectPixel'; x: number; y: number };
export type N64WorkerReply =
  /** `ramBytes`: installed RDRAM, from the cartridge's declared hardware. */
  | {
      type: 'ready';
      pixels: Uint8Array;
      ramBytes: number;
      eepromBytes: number;
      width: number;
      height: number;
    }
  | { type: 'save'; bytes: Uint8Array }
  | {
      type: 'update';
      pixels?: Uint8Array;
      gpuFrame?: GpuFrame;
      width?: number;
      height?: number;
      /** Play tier: guest ticks when this picture's task was produced. */
      frameTicks?: number;
      audio: Float32Array;
      polls: number;
      ticks: number;
      fullSyncs: number;
      fps: number;
      rspSpanInstructions: number;
      highLevelTasks: number;
      gap?: N64PlayerGap;
      /** While measuring: events since the previous update, as epoch milliseconds. */
      timing?: N64FrameTiming;
    }
  | { type: 'error'; detail: string }
  | { type: 'desk'; id: number; value?: unknown; error?: string; pixels?: Uint8Array };
/** Play tier: the machine worker streams each graphics task to a parallel
 * RDP worker, which owns the framebuffer and returns finished frames. */
export type N64RdpRequest =
  | {
      type: 'init';
      generation: number;
      ram: Uint8Array;
      display: ReturnType<N64Display['snapshot']>;
      height: number;
      /** This worker draws and returns rows [top, bottom) only. */
      band: { top: number; bottom: number };
    }
  | { type: 'frame'; generation: number; frame: RdpFrame; marks?: N64InputMark[] };
export type N64RdpReply =
  | {
      type: 'drawn';
      generation: number;
      /** Rows [top, top + pixels.length / (width * 4)) of the picture. */
      pixels?: Uint8Array;
      width?: number;
      top?: number;
      busy: number;
      marks?: N64InputMark[];
    }
  | { type: 'error'; generation: number; detail: string };
export interface N64WebTitle {
  id: string;
  title: string;
  eyebrow: string;
  description: string;
  actions: readonly { code: string; hint?: string; label: string }[];
  keyLegend?: readonly {
    readonly keys: readonly string[];
    readonly codes: readonly string[];
    readonly label: string;
  }[];
  help: readonly string[];
}
/** Standard N64 controller action buttons shared across cartridge title pages. */
export const n64StandardActions: readonly { code: string; hint: string; label: string }[] = [
  { code: 'Enter', hint: 'ENTER', label: 'Start' },
  { code: 'KeyZ', hint: 'Z', label: 'A' },
  { code: 'KeyX', hint: 'X', label: 'B' },
  { code: 'KeyA', hint: 'A', label: 'Z Trigger' },
  { code: 'KeyQ', hint: 'Q', label: 'L' },
  { code: 'KeyW', hint: 'W', label: 'R' },
  { code: 'KeyI', hint: 'I', label: 'C↑' },
  { code: 'KeyJ', hint: 'J', label: 'C←' },
  { code: 'KeyK', hint: 'K', label: 'C↓' },
  { code: 'KeyL', hint: 'L', label: 'C→' },
];
/** Standard N64 keycap legend displayed in the Controls panel. */
export const n64StandardLegend: readonly {
  readonly keys: readonly string[];
  readonly codes: readonly string[];
  readonly label: string;
}[] = [
  {
    keys: ['↑', '↓', '←', '→'],
    codes: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
    label: 'Control Stick',
  },
  { keys: ['Z'], codes: ['KeyZ'], label: 'A (Jump / Confirm)' },
  { keys: ['X'], codes: ['KeyX'], label: 'B (Attack / Back)' },
  { keys: ['A', 'L⇧'], codes: ['KeyA', 'ShiftLeft'], label: 'Z Trigger' },
  { keys: ['Q', 'W', 'R⇧'], codes: ['KeyQ', 'KeyW', 'ShiftRight'], label: 'L / R Shoulders' },
  {
    keys: ['I', 'J', 'K', 'L'],
    codes: ['KeyI', 'KeyJ', 'KeyK', 'KeyL'],
    label: 'C Buttons',
  },
  { keys: ['Enter'], codes: ['Enter'], label: 'Start / Pause' },
];
/** All host keyboard codes accepted by the N64 controller adapter. */
export const n64AcceptedKeys: readonly string[] = [
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'KeyZ',
  'KeyX',
  'KeyA',
  'ShiftLeft',
  'KeyQ',
  'KeyW',
  'ShiftRight',
  'Enter',
  'KeyI',
  'KeyJ',
  'KeyK',
  'KeyL',
];
/** Frame timing from the machine worker. `produced`: the guest finished a
 * frame (VI FullSync). `drawn`: a finished picture became available. `busy`:
 * milliseconds spent running the machine since the previous report. */
/** One measured key press through the play pipeline, as epoch milliseconds:
 * the page's key event, its arrival in the machine worker, completion of the
 * first graphics task after a controller poll sampled it, and the RDP worker
 * finishing that picture. The page adds when it reached the screen. */
export interface N64InputMark {
  pressed: number;
  received: number;
  produced?: number;
  drawn?: number;
  presented?: number;
}
export interface N64FrameTiming {
  produced: { at: number; ticks: number; polls: number }[];
  drawn: number[];
  busy: number;
  /** RDP worker milliseconds spent drawing, and machine milliseconds spent
   * waiting because two tasks were already in flight. */
  rdpBusy: number;
  stalled: number;
  /** Measured key presses whose picture was drawn since the last update. */
  marks: N64InputMark[];
}
