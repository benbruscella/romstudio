import { Diagnostic } from '../../contracts.js';

export type C64TimingId = 'pal-6569' | 'ntsc-6567';

export interface C64TimingSpec {
  readonly id: C64TimingId;
  readonly region: 'PAL' | 'NTSC';
  readonly cpuHz: number;
  readonly cyclesPerLine: number;
  readonly linesPerFrame: number;
  readonly frameCycles: number;
  /** Default KERNAL 60 Hz CIA1 Timer A latch ($DC04/$DC05). */
  readonly ciaTimerALatch: number;
}

export const C64_DISPLAY_WIDTH = 320;
export const C64_DISPLAY_HEIGHT = 200;

export const C64_PAL_CPU_HZ = 985248;
export const C64_PAL_CYCLES_PER_LINE = 63;
export const C64_PAL_LINES_PER_FRAME = 312;
export const C64_PAL_FRAME_CYCLES = C64_PAL_CYCLES_PER_LINE * C64_PAL_LINES_PER_FRAME;

export const C64_NTSC_CPU_HZ = 1022727;
export const C64_NTSC_CYCLES_PER_LINE = 65;
export const C64_NTSC_LINES_PER_FRAME = 263;
export const C64_NTSC_FRAME_CYCLES = C64_NTSC_CYCLES_PER_LINE * C64_NTSC_LINES_PER_FRAME;

const timings: Record<C64TimingId, C64TimingSpec> = {
  'pal-6569': {
    id: 'pal-6569',
    region: 'PAL',
    cpuHz: C64_PAL_CPU_HZ,
    cyclesPerLine: C64_PAL_CYCLES_PER_LINE,
    linesPerFrame: C64_PAL_LINES_PER_FRAME,
    frameCycles: C64_PAL_FRAME_CYCLES,
    ciaTimerALatch: 0x4025,
  },
  'ntsc-6567': {
    id: 'ntsc-6567',
    region: 'NTSC',
    cpuHz: C64_NTSC_CPU_HZ,
    cyclesPerLine: C64_NTSC_CYCLES_PER_LINE,
    linesPerFrame: C64_NTSC_LINES_PER_FRAME,
    frameCycles: C64_NTSC_FRAME_CYCLES,
    ciaTimerALatch: 0x4295,
  },
};

export function isC64TimingId(value: string): value is C64TimingId {
  return value === 'pal-6569' || value === 'ntsc-6567';
}

/** Resolve explicit C64 machine timing (PAL 6569 or NTSC 6567). Never guesses. */
export function c64Timing(id: C64TimingId): C64TimingSpec {
  if (!isC64TimingId(id)) {
    throw new Diagnostic('C64_TIMING', `Unsupported C64 timing profile: ${String(id)}.`);
  }
  return timings[id];
}
