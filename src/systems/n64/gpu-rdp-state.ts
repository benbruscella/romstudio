/**
 * Pure-TypeScript state decoders for the N64 Play-tier WebGL2 ("RT64-lite")
 * renderer. Kept free of DOM/WebGL types so combiner muxes, blender/fog/cutout
 * modes, widescreen heuristics and HD viewport math are unit-testable in Node.
 */

export type GpuTextureFilter = 'n64-3pt' | 'smooth' | 'crisp';

export interface GpuDisplaySettings {
  /** 'gpu' uses WebGL2 hardware rendering; 'software' uses the CPU band-workers. */
  renderer: 'gpu' | 'software';
  /** Internal resolution multiplier (1 = 320x240, 2 = 640x480, 3 = 960x720, 4 = 1280x960). */
  scale: 1 | 2 | 3 | 4;
  /** True 16:9 widescreen (expands 3D perspective frustum by 4/3 while keeping 2D HUD unstretched). */
  widescreen: boolean;
  /** Hardware texture filter mode. */
  filter: GpuTextureFilter;
}

export const defaultGpuSettings: GpuDisplaySettings = {
  renderer: 'gpu',
  scale: 3,
  widescreen: true,
  filter: 'n64-3pt',
};

/** Encoded combiner mux IDs consumed directly by the GLSL ES 3.00 fragment shader.
 * Matches `PreparedRdpCombiner` in `rdp-combiner.ts`:
 *   0=COMBINED, 1=TEXEL0, 2=TEXEL1, 3=PRIM, 4=SHADE, 5=ENV,
 *   6=ONE, 7=ZERO, 8=NOISE, 9=PRIM_LOD_FRAC,
 *   10=COMBINED_A, 11=TEXEL0_A, 12=TEXEL1_A, 13=PRIM_A, 14=SHADE_A, 15=ENV_A. */
export const MUX_COMBINED = 0;
export const MUX_TEXEL0 = 1;
export const MUX_TEXEL1 = 2;
export const MUX_PRIM = 3;
export const MUX_SHADE = 4;
export const MUX_ENV = 5;
export const MUX_ONE = 6;
export const MUX_ZERO = 7;
export const MUX_NOISE = 8;
export const MUX_PRIM_LOD_FRAC = 9;
export const MUX_COMBINED_A = 10;
export const MUX_TEXEL0_A = 11;
export const MUX_TEXEL1_A = 12;
export const MUX_PRIM_A = 13;
export const MUX_SHADE_A = 14;
export const MUX_ENV_A = 15;

export interface DecodedCombiner {
  /** Cycle 0 RGB [a, b, c, d]. */
  rgb0: [number, number, number, number];
  /** Cycle 0 Alpha [a, b, c, d]. */
  alpha0: [number, number, number, number];
  /** Cycle 1 RGB [a, b, c, d]. */
  rgb1: [number, number, number, number];
  /** Cycle 1 Alpha [a, b, c, d]. */
  alpha1: [number, number, number, number];
  usesTex0: boolean;
  usesTex1: boolean;
  usesNoise: boolean;
}

function decodeRgbSlot(selector: number, slot: 'a' | 'b' | 'c' | 'd'): number {
  if (selector < 6) {
    return selector;
  }
  if (slot === 'd') {
    return selector === 6 ? MUX_ONE : MUX_ZERO;
  }
  if (slot === 'c') {
    if (selector >= 7 && selector <= 12) {
      return MUX_COMBINED_A + (selector - 7);
    }
    if (selector === 14) {
      return MUX_PRIM_LOD_FRAC;
    }
    return MUX_ZERO;
  }
  if (slot === 'a') {
    if (selector === 6) {
      return MUX_ONE;
    }
    if (selector === 7) {
      return MUX_NOISE;
    }
  }
  return MUX_ZERO;
}

function decodeAlphaSlot(selector: number, multiplier: boolean): number {
  if (multiplier && selector === 0) {
    return MUX_ZERO; // LOD fraction is 0 on base mip level.
  }
  if (selector < 6) {
    return selector;
  }
  if (selector === 7) {
    return MUX_ZERO;
  }
  return multiplier ? MUX_PRIM_LOD_FRAC : MUX_ONE;
}

/** Decode N64 64-bit `SetCombine` words into uniform-ready mux vectors. */
export function decodeCombinerMux(high: number, low: number, cycleType: number): DecodedCombiner {
  const decodeCycle = (cycle: 0 | 1) => {
    const a = cycle === 0 ? (high >>> 20) & 15 : (high >>> 5) & 15;
    const b = cycle === 0 ? (low >>> 28) & 15 : (low >>> 24) & 15;
    const c = cycle === 0 ? (high >>> 15) & 31 : high & 31;
    const d = cycle === 0 ? (low >>> 15) & 7 : (low >>> 6) & 7;
    const aa = cycle === 0 ? (high >>> 12) & 7 : (low >>> 21) & 7;
    const ab = cycle === 0 ? (low >>> 12) & 7 : (low >>> 3) & 7;
    const ac = cycle === 0 ? (high >>> 9) & 7 : (low >>> 18) & 7;
    const ad = cycle === 0 ? (low >>> 9) & 7 : low & 7;

    const rgb: [number, number, number, number] =
      a === b || c >= 16
        ? [MUX_ZERO, MUX_ZERO, MUX_ZERO, decodeRgbSlot(d, 'd')]
        : [
            decodeRgbSlot(a, 'a'),
            decodeRgbSlot(b, 'b'),
            decodeRgbSlot(c, 'c'),
            decodeRgbSlot(d, 'd'),
          ];
    const alpha: [number, number, number, number] =
      aa === ab || ac === 7
        ? [MUX_ZERO, MUX_ZERO, MUX_ZERO, decodeAlphaSlot(ad, false)]
        : [
            decodeAlphaSlot(aa, false),
            decodeAlphaSlot(ab, false),
            decodeAlphaSlot(ac, true),
            decodeAlphaSlot(ad, false),
          ];
    return { rgb, alpha };
  };

  const c0 = decodeCycle(0);
  const c1 = decodeCycle(1);
  // In 1-cycle mode, the N64 evaluates only cycle 1 (index 1 in our decoder).
  const active = cycleType === 1 ? [c0.rgb, c0.alpha, c1.rgb, c1.alpha] : [c1.rgb, c1.alpha];
  let usesTex0 = false;
  let usesTex1 = false;
  let usesNoise = false;
  for (const tuple of active) {
    for (const s of tuple) {
      if (s === MUX_TEXEL0 || s === MUX_TEXEL0_A) {
        usesTex0 = true;
      } else if (s === MUX_TEXEL1 || s === MUX_TEXEL1_A) {
        usesTex1 = true;
      } else if (s === MUX_NOISE) {
        usesNoise = true;
      }
    }
  }
  return {
    rgb0: c0.rgb,
    alpha0: c0.alpha,
    rgb1: c1.rgb,
    alpha1: c1.alpha,
    usesTex0,
    usesTex1,
    usesNoise,
  };
}

export type GpuBlendMode = 'none' | 'alpha' | 'additive' | 'fog-alpha' | 'shade-alpha';

export interface DecodedBlender {
  cycleType: number;
  bilerp: boolean;
  alphaCompare: boolean;
  alphaCutout: boolean;
  zCompare: boolean;
  zUpdate: boolean;
  decal: boolean;
  fogEnabled: boolean;
  blendMode: GpuBlendMode;
}

/** Decode N64 `OtherMode` high/low words into WebGL2 depth, fog, cutout and blend state. */
export function decodeBlenderState(modeHigh: number, modeLow: number): DecodedBlender {
  const cycleType = (modeHigh >>> 20) & 3;
  const bilerp = (modeHigh & 0x2000) !== 0 && (modeHigh & 0xc00) !== 0;
  const alphaCompare = (modeLow & 1) !== 0;
  const zCompare = (modeLow & 0x10) !== 0;
  const zUpdate = (modeLow & 0x20) !== 0;
  const zMode = (modeLow >>> 10) & 3;
  const decal = zMode === 3;
  const cvgXAlpha = (modeLow & 0x1000) !== 0;
  const alphaCvgSel = (modeLow & 0x2000) !== 0;
  const forceBlend = (modeLow & 0x4000) !== 0;

  // Cycle 0 fog check (2-cycle mode): (FOG * SHADE_A + IN * (1 - SHADE_A)).
  const p0 = (modeLow >>> 30) & 3;
  const a0 = (modeLow >>> 26) & 3;
  const m0 = (modeLow >>> 22) & 3;
  const b0 = (modeLow >>> 18) & 3;
  const fogEnabled = cycleType === 1 && p0 === 3 && a0 === 2 && m0 === 0 && b0 === 0;

  // Active output blender cycle.
  const p = cycleType === 1 ? (modeLow >>> 28) & 3 : p0;
  const a = cycleType === 1 ? (modeLow >>> 24) & 3 : a0;
  const m = cycleType === 1 ? (modeLow >>> 20) & 3 : m0;
  const b = cycleType === 1 ? (modeLow >>> 16) & 3 : b0;

  let blendMode: GpuBlendMode = 'none';
  if (cycleType < 2 && (forceBlend || zMode === 2)) {
    if (m === 1) {
      if (b === 2) {
        blendMode = 'additive';
      } else if (a === 1) {
        blendMode = 'fog-alpha';
      } else if (a === 2) {
        blendMode = 'shade-alpha';
      } else {
        blendMode = 'alpha';
      }
    } else if (p === 0 && m === 0 && b === 3) {
      blendMode = 'none';
    }
  }

  // Cutout alpha-test (TEX_EDGE / AA_ZB_TEX_EDGE): cvg_x_alpha without translucency blending.
  const alphaCutout =
    cycleType < 2 && cvgXAlpha && (blendMode === 'none' || (alphaCvgSel && !forceBlend));

  return {
    cycleType,
    bilerp,
    alphaCompare,
    alphaCutout,
    zCompare,
    zUpdate,
    decal,
    fogEnabled,
    blendMode,
  };
}

/** True when a FillRect or SetScissor covers the full 4:3 framebuffer (eligible to span 16:9). */
export function isFullScreenRect(
  left: number,
  top: number,
  right: number,
  bottom: number,
  fbWidth: number,
  fbHeight: number,
): boolean {
  return left <= 8 && top <= 8 && right >= fbWidth - 8 && bottom >= fbHeight - 8;
}

/** Compute HD output canvas dimensions for a given N64 logical size, scale, and aspect mode. */
export function computeGpuViewport(
  fbWidth: number,
  fbHeight: number,
  scale: number,
  widescreen: boolean,
): { width: number; height: number } {
  const safeScale = Math.max(1, Math.min(4, Math.floor(scale)));
  const height = Math.max(1, Math.round(fbHeight * safeScale));
  const width = widescreen
    ? Math.max(1, Math.round((fbWidth * safeScale * 4) / 3))
    : Math.max(1, Math.round(fbWidth * safeScale));
  return { width, height };
}

/** Unpack big-endian 32-bit RGBA color word to normalized [0..1] floats. */
export function unpackRgba32(word: number): [number, number, number, number] {
  return [
    ((word >>> 24) & 255) / 255,
    ((word >>> 16) & 255) / 255,
    ((word >>> 8) & 255) / 255,
    (word & 255) / 255,
  ];
}

/** Unpack N64 16-bit RGBA5551 fill color word (upper 16 bits of SetFillColor) to [0..1]. */
export function unpackFillColor16(word: number): [number, number, number, number] {
  const half = (word >>> 16) & 0xffff;
  const r = (half >>> 11) & 31;
  const g = (half >>> 6) & 31;
  const b = (half >>> 1) & 31;
  return [
    ((r << 3) | (r >>> 2)) / 255,
    ((g << 3) | (g >>> 2)) / 255,
    ((b << 3) | (b >>> 2)) / 255,
    1,
  ];
}
