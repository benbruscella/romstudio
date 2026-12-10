import { Diagnostic } from '../../contracts.js';

export type NesTimingId = 'pal-2a07' | 'ntsc-2a03';

export interface NesTimingSpec {
  readonly id: NesTimingId;
  readonly region: 'PAL' | 'NTSC';
  readonly cpuHz: number;
  /** PPU dots per CPU cycle as a rational number (PAL 16/5, NTSC 3/1). */
  readonly ppuDotsNum: number;
  readonly ppuDotsDen: number;
  readonly linesPerFrame: number;
  readonly preRenderLine: number;
  readonly frameCycles: number;
  /** APU frame divider events in CPU cycles:
   * [q1, q2, q3, irqStart, q4, wrap4, q5, wrap5]. */
  readonly frameSteps: readonly [number, number, number, number, number, number, number, number];
  readonly noisePeriods: readonly number[];
  readonly dmcPeriods: readonly number[];
}

export const PAL_NOISE_PERIODS = [
  4, 8, 14, 30, 60, 88, 118, 148, 188, 236, 354, 472, 708, 944, 1890, 3778,
] as const;

export const NTSC_NOISE_PERIODS = [
  4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068,
] as const;

export const PAL_DMC_PERIODS = [
  398, 354, 316, 298, 276, 236, 210, 198, 176, 148, 132, 118, 98, 78, 66, 50,
] as const;

export const NTSC_DMC_PERIODS = [
  428, 380, 340, 320, 286, 254, 226, 214, 190, 160, 142, 128, 106, 84, 72, 54,
] as const;

export const NES_PAL_CPU_HZ = 1662607;
export const NES_PAL_FRAME_CYCLES = (341 * 312 * 5) / 16;

export const NES_NTSC_CPU_HZ = 1789773;
export const NES_NTSC_FRAME_CYCLES = (341 * 262) / 3;

const timings: Record<NesTimingId, NesTimingSpec> = {
  'pal-2a07': {
    id: 'pal-2a07',
    region: 'PAL',
    cpuHz: NES_PAL_CPU_HZ,
    ppuDotsNum: 16,
    ppuDotsDen: 5,
    linesPerFrame: 312,
    preRenderLine: 311,
    frameCycles: NES_PAL_FRAME_CYCLES,
    frameSteps: [8313, 16627, 24939, 33252, 33253, 33254, 41565, 41566],
    noisePeriods: PAL_NOISE_PERIODS,
    dmcPeriods: PAL_DMC_PERIODS,
  },
  'ntsc-2a03': {
    id: 'ntsc-2a03',
    region: 'NTSC',
    cpuHz: NES_NTSC_CPU_HZ,
    ppuDotsNum: 3,
    ppuDotsDen: 1,
    linesPerFrame: 262,
    preRenderLine: 261,
    frameCycles: NES_NTSC_FRAME_CYCLES,
    frameSteps: [7457, 14913, 22371, 29828, 29829, 29830, 37281, 37282],
    noisePeriods: NTSC_NOISE_PERIODS,
    dmcPeriods: NTSC_DMC_PERIODS,
  },
};

export function isNesTimingId(value: string): value is NesTimingId {
  return value === 'pal-2a07' || value === 'ntsc-2a03';
}

/** Resolve explicit NES machine timing (PAL 2A07 or NTSC 2A03). Never guesses. */
export function nesTiming(id: NesTimingId): NesTimingSpec {
  if (!isNesTimingId(id)) {
    throw new Diagnostic('NES_TIMING', `Unsupported NES timing profile: ${String(id)}.`);
  }
  return timings[id];
}
