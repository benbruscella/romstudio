/**
 * Zero-dependency pure-TypeScript Animated GIF89a encoder.
 * Used to generate real looping gameplay previews for ROM Studio library tiles
 * directly from recovered C64, NES, SNES and N64 framebuffers.
 */

export interface GifFrame {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
  /** Frame delay in centiseconds (1/100 s), e.g. 10 = 100 ms (10 fps). */
  readonly delayCs: number;
}

/** Downscale an RGBA framebuffer with fast box/nearest sampling for compact previews. */
export function scaleRgba(
  src: Uint8Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  smooth = false,
): Uint8Array {
  if (srcW === dstW && srcH === dstH) {
    return src.slice();
  }
  const out = new Uint8Array(dstW * dstH * 4);
  for (let y = 0; y < dstH; y++) {
    const sy = (y * srcH) / dstH;
    const y0 = Math.min(srcH - 1, Math.floor(sy));
    const y1 = Math.min(srcH - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < dstW; x++) {
      const sx = (x * srcW) / dstW;
      const x0 = Math.min(srcW - 1, Math.floor(sx));
      const dst = (y * dstW + x) * 4;
      if (!smooth) {
        const s = (y0 * srcW + x0) * 4;
        out[dst] = src[s]!;
        out[dst + 1] = src[s + 1]!;
        out[dst + 2] = src[s + 2]!;
        out[dst + 3] = 255;
      } else {
        const x1 = Math.min(srcW - 1, x0 + 1);
        const fx = sx - x0;
        const p00 = (y0 * srcW + x0) * 4;
        const p10 = (y0 * srcW + x1) * 4;
        const p01 = (y1 * srcW + x0) * 4;
        const p11 = (y1 * srcW + x1) * 4;
        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;
        for (let c = 0; c < 3; c++) {
          out[dst + c] = Math.round(
            src[p00 + c]! * w00 + src[p10 + c]! * w10 + src[p01 + c]! * w01 + src[p11 + c]! * w11,
          );
        }
        out[dst + 3] = 255;
      }
    }
  }
  return out;
}

/** Build a 256-color palette tailored to the frame sequence: preserves exact colors
 * for low-color retro systems (C64/NES/SNES) and falls back to 6x7x6 + grayscale
 * perceptual quantization when more than 256 unique RGB555 colors appear. */
function buildPalette(frames: readonly GifFrame[]): {
  palette: Uint8Array;
  mapPixel: (r: number, g: number, b: number) => number;
} {
  const palette = new Uint8Array(256 * 3);
  const exact = new Map<number, number>();
  let exactCount = 0;
  let overflow = false;

  outer: for (const frame of frames) {
    const px = frame.pixels;
    for (let i = 0; i < px.length; i += 4) {
      const rgb = ((px[i]! & 0xff) << 16) | ((px[i + 1]! & 0xff) << 8) | (px[i + 2]! & 0xff);
      if (!exact.has(rgb)) {
        if (exactCount >= 256) {
          overflow = true;
          break outer;
        }
        exact.set(rgb, exactCount);
        palette[exactCount * 3] = (rgb >>> 16) & 255;
        palette[exactCount * 3 + 1] = (rgb >>> 8) & 255;
        palette[exactCount * 3 + 2] = rgb & 255;
        exactCount++;
      }
    }
  }

  if (!overflow) {
    return {
      palette,
      mapPixel: (r, g, b) => exact.get(((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff)) ?? 0,
    };
  }

  // Perceptual 6x7x6 RGB cube (252 entries) + 4 extra neutral grays (256 total).
  let idx = 0;
  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 7; g++) {
      for (let b = 0; b < 6; b++) {
        palette[idx * 3] = Math.round((r * 255) / 5);
        palette[idx * 3 + 1] = Math.round((g * 255) / 6);
        palette[idx * 3 + 2] = Math.round((b * 255) / 5);
        idx++;
      }
    }
  }
  const grays = [28, 84, 148, 224];
  for (const v of grays) {
    palette[idx * 3] = v;
    palette[idx * 3 + 1] = v;
    palette[idx * 3 + 2] = v;
    idx++;
  }
  return {
    palette,
    mapPixel: (r, g, b) => {
      const ri = Math.round((r * 5) / 255);
      const gi = Math.round((g * 6) / 255);
      const bi = Math.round((b * 5) / 255);
      return ri * 42 + gi * 6 + bi;
    },
  };
}

/** Standard GIF variable-width LZW encoder (minCodeSize = 8 -> 256-color table). */
function lzwEncode(indices: Uint8Array, minCodeSize: number): Uint8Array {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  const chunks: number[] = [];
  let bitBuffer = 0;
  let bitCount = 0;
  const subBlock: number[] = [];

  const flushSubBlock = () => {
    if (subBlock.length > 0) {
      chunks.push(subBlock.length, ...subBlock);
      subBlock.length = 0;
    }
  };

  const emitCode = (code: number, size: number) => {
    bitBuffer |= code << bitCount;
    bitCount += size;
    while (bitCount >= 8) {
      subBlock.push(bitBuffer & 0xff);
      bitBuffer >>>= 8;
      bitCount -= 8;
      if (subBlock.length === 255) {
        flushSubBlock();
      }
    }
  };

  // Flat hash table for (prefix << 8) | suffix -> code (12-bit max = 4096).
  const tableKeys = new Int32Array(8192).fill(-1);
  const tableVals = new Int16Array(8192);
  let nextCode = endCode + 1;
  let codeSize = minCodeSize + 1;

  const resetTable = () => {
    tableKeys.fill(-1);
    nextCode = endCode + 1;
    codeSize = minCodeSize + 1;
  };

  emitCode(clearCode, codeSize);
  if (indices.length > 0) {
    let prefix = indices[0]!;
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i]!;
      const key = (prefix << 8) | k;
      let slot = ((key * 2654435761) >>> 19) & 8191;
      let found = -1;
      while (tableKeys[slot] !== -1) {
        if (tableKeys[slot] === key) {
          found = tableVals[slot]!;
          break;
        }
        slot = (slot + 1) & 8191;
      }
      if (found >= 0) {
        prefix = found;
      } else {
        emitCode(prefix, codeSize);
        if (nextCode < 4096) {
          tableKeys[slot] = key;
          tableVals[slot] = nextCode++;
          if (nextCode > 1 << codeSize && codeSize < 12) {
            codeSize++;
          }
        } else {
          emitCode(clearCode, codeSize);
          resetTable();
        }
        prefix = k;
      }
    }
    emitCode(prefix, codeSize);
  }
  emitCode(endCode, codeSize);
  if (bitCount > 0) {
    subBlock.push(bitBuffer & 0xff);
  }
  flushSubBlock();
  chunks.push(0); // Block terminator.
  return Uint8Array.from(chunks);
}

/** Encode a sequence of equal-sized RGBA frames into a looping GIF89a buffer. */
export function encodeAnimatedGif(frames: readonly GifFrame[]): Uint8Array {
  if (frames.length === 0) {
    throw new Error('encodeAnimatedGif requires at least one frame.');
  }
  const width = frames[0]!.width;
  const height = frames[0]!.height;
  for (const frame of frames) {
    if (frame.width !== width || frame.height !== height) {
      throw new Error('All GIF frames must share the same dimensions.');
    }
  }

  const { palette, mapPixel } = buildPalette(frames);
  const parts: Uint8Array[] = [];

  // Header + Logical Screen Descriptor (256-color global palette: packed = 0xf7).
  const header = new Uint8Array(13);
  header.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0); // GIF89a
  header[6] = width & 0xff;
  header[7] = (width >>> 8) & 0xff;
  header[8] = height & 0xff;
  header[9] = (height >>> 8) & 0xff;
  header[10] = 0xf7; // Global Color Table flag, 8-bit color, 256 entries
  header[11] = 0; // Background index
  header[12] = 0; // Aspect ratio
  parts.push(header, palette);

  // NETSCAPE2.0 infinite loop application extension.
  if (frames.length > 1) {
    parts.push(
      Uint8Array.from([
        0x21, 0xff, 0x0b, 0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30, 0x03,
        0x01, 0x00, 0x00, 0x00,
      ]),
    );
  }

  const indices = new Uint8Array(width * height);
  for (const frame of frames) {
    const px = frame.pixels;
    for (let p = 0, i = 0; p < indices.length; p++, i += 4) {
      indices[p] = mapPixel(px[i]!, px[i + 1]!, px[i + 2]!);
    }
    const delay = Math.max(2, Math.min(65535, Math.round(frame.delayCs)));
    // Graphic Control Extension (no disposal needed for full-frame opaque updates).
    parts.push(Uint8Array.from([0x21, 0xf9, 0x04, 0x04, delay & 0xff, (delay >>> 8) & 0xff, 0, 0]));
    // Image Descriptor + LZW min code size (8).
    parts.push(
      Uint8Array.from([
        0x2c,
        0,
        0,
        0,
        0,
        width & 0xff,
        (width >>> 8) & 0xff,
        height & 0xff,
        (height >>> 8) & 0xff,
        0,
        8,
      ]),
    );
    parts.push(lzwEncode(indices, 8));
  }

  // GIF trailer.
  parts.push(Uint8Array.from([0x3b]));

  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}
