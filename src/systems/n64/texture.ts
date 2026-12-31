/** RDP texture descriptors and the processor's separate 4 KiB texture memory.
 * Image/descriptor coordinates are kept in their encoded fixed-point units. */
export interface N64Tile {
  format: number;
  size: number;
  line: number;
  tmem: number;
  palette: number;
  clampS: boolean;
  mirrorS: boolean;
  maskS: number;
  shiftS: number;
  clampT: boolean;
  mirrorT: boolean;
  maskT: number;
  shiftT: number;
  sl: number;
  tl: number;
  sh: number;
  th: number;
}

/** Encoded tile masks are powers of two. Wrapping an integer texel index
 * needs its low bits, including for negative coordinates; no division or
 * repeated floating-point remainder is needed. Nonfinite debugger inputs
 * retain the previous propagation through address calculation. */
function tileCoordinate(
  value: number,
  limit: number,
  mask: number,
  mirror: boolean,
  clamp: boolean,
) {
  if (clamp || mask === 0) {
    value = Math.max(0, Math.min(limit, value));
  }
  if (mask && Number.isFinite(value)) {
    const width = 1 << mask,
      period = mirror ? width * 2 : width;
    value &= period - 1;
    if (mirror && value >= width) {
      value = period - 1 - value;
    }
  }
  return value;
}

const rgba = (r: number, g: number, b: number, a: number) => (r << 24) | (g << 16) | (b << 8) | a;
const decodeRgba16 = (half: number) => {
  const r = half >>> 11,
    g = (half >>> 6) & 31,
    b = (half >>> 1) & 31;
  return rgba((r << 3) | (r >>> 2), (g << 3) | (g >>> 2), (b << 3) | (b >>> 2), (half & 1) * 255);
};
/** Precomputed RGBA16 (5551) -> packed RGBA32 lookup table. */
const rgba16Table = new Int32Array(65536);
for (let half = 0; half < 65536; half++) {
  rgba16Table[half] = decodeRgba16(half);
}
const decodeIa16 = (half: number) => {
  const i = half >>> 8;
  return rgba(i, i, i, half & 255);
};
/** Unrolled 3-tap bilinear channel blend; weights sum to at most 32. */
function blendThree(a: number, b: number, c: number, wb: number, wc: number): number {
  const a0 = a >>> 24,
    a1 = (a >>> 16) & 255,
    a2 = (a >>> 8) & 255,
    a3 = a & 255;
  const r0 = (a0 * 32 + ((b >>> 24) - a0) * wb + ((c >>> 24) - a0) * wc + 16) >> 5,
    r1 = (a1 * 32 + (((b >>> 16) & 255) - a1) * wb + (((c >>> 16) & 255) - a1) * wc + 16) >> 5,
    r2 = (a2 * 32 + (((b >>> 8) & 255) - a2) * wb + (((c >>> 8) & 255) - a2) * wc + 16) >> 5,
    r3 = (a3 * 32 + ((b & 255) - a3) * wb + ((c & 255) - a3) * wc + 16) >> 5;
  return (r0 << 24) | (r1 << 16) | (r2 << 8) | r3;
}
function makeCoordinateWrapper(
  limit: number,
  mask: number,
  mirror: boolean,
  clamp: boolean,
): (value: number) => number {
  const bound = clamp || mask === 0,
    width = 1 << mask,
    period = (mirror ? width * 2 : width) - 1;
  if (!bound && mask && !mirror) {
    return (value) => value & period;
  }
  if (bound && !mask) {
    return (value) => (value <= 0 ? 0 : value >= limit ? limit : value);
  }
  return (value) => {
    if (bound) {
      value = value <= 0 ? 0 : value >= limit ? limit : value;
    }
    if (mask) {
      value &= period;
      if (mirror && value >= width) {
        value = period - value;
      }
    }
    return value;
  };
}
const unpack = (color: number): [number, number, number, number] => [
  color >>> 24,
  (color >>> 16) & 255,
  (color >>> 8) & 255,
  color & 255,
];

export class N64Texture {
  readonly bytes = new Uint8Array(4096);
  readonly tiles: N64Tile[] = Array.from({ length: 8 }, () => ({
    format: 0,
    size: 0,
    line: 0,
    tmem: 0,
    palette: 0,
    clampS: false,
    mirrorS: false,
    maskS: 0,
    shiftS: 0,
    clampT: false,
    mirrorT: false,
    maskT: 0,
    shiftT: 0,
    sl: 0,
    tl: 0,
    sh: 0,
    th: 0,
  }));
  image = { format: 0, size: 0, width: 1, address: 0 };
  /** Other-mode TLUT bits (47:46 of the 64-bit word): 0 off, 2 RGBA16
   * entries, 3 IA16 entries. With a TLUT on, 4- and 8-bit texels are
   * indices into the palette held in the upper half of TMEM. */
  tlut = 0;
  /** Monotonically incremented whenever LoadBlock, LoadTile, LoadTLUT or TLUT mode mutates TMEM. */
  tmemGeneration = 1;
  readonly loads: { tile: number; source: number; bytes: number; dxt: number }[] = [];

  constructor(private readonly unsupported: (kind: string, message: string) => never) {}

  setImage(high: number, low: number): void {
    this.image = {
      format: (high >>> 21) & 7,
      size: (high >>> 19) & 3,
      width: (high & 1023) + 1,
      address: low & 0x3ffffff,
    };
  }

  setTile(high: number, low: number): void {
    Object.assign(this.tiles[(low >>> 24) & 7]!, {
      format: (high >>> 21) & 7,
      size: (high >>> 19) & 3,
      line: (high >>> 9) & 511,
      tmem: high & 511,
      palette: (low >>> 20) & 15,
      clampT: (low & 0x80000) !== 0,
      mirrorT: (low & 0x40000) !== 0,
      maskT: (low >>> 14) & 15,
      shiftT: (low >>> 10) & 15,
      clampS: (low & 0x200) !== 0,
      mirrorS: (low & 0x100) !== 0,
      maskS: (low >>> 4) & 15,
      shiftS: low & 15,
    });
  }

  setSize(high: number, low: number): void {
    Object.assign(this.tiles[(low >>> 24) & 7]!, {
      sl: (high >>> 12) & 4095,
      tl: high & 4095,
      sh: (low >>> 12) & 4095,
      th: low & 4095,
    });
  }

  /** LoadBlock's S/H fields count texels, while DXT is unsigned 1.11. Each
   * transferred 64-bit word advances that counter; odd rows swap its two
   * 32-bit halves. Rendering uses a separate descriptor with a row stride. */
  loadBlock(high: number, low: number, ram: DataView): void {
    const index = (low >>> 24) & 7,
      tile = this.tiles[index]!;
    const sl = (high >>> 12) & 4095,
      tl = high & 4095,
      sh = (low >>> 12) & 4095,
      dxt = low & 4095;
    if (this.image.size < 1 || this.image.format === 1) {
      this.unsupported(
        'rdp-texture-load',
        'LoadBlock supports 8/16/32-bit source images without YUV banking.',
      );
    }
    if (sh < sl) {
      this.unsupported('rdp-texture-load', 'LoadBlock has a reversed texel range.');
    }
    if (this.image.address % 8 !== 0) {
      this.unsupported(
        'rdp-texture-load',
        'LoadBlock requires an eight-byte-aligned source image.',
      );
    }
    // The source image's texel size governs the copy; the load tile's own
    // size field is not used. 32-bit texels move as 16-bit pairs, four per
    // TMEM word in each half.
    const texelBytes = 2 ** (this.image.size - 1);
    const source = this.image.address + (tl * this.image.width + sl) * texelBytes;
    const count = Math.ceil(((sh - sl + 1) * texelBytes) / 8) * 8;
    if (source + count > ram.byteLength) {
      this.unsupported('rdp-texture-range', 'Texture load exceeds installed RDRAM.');
    }
    if (texelBytes === 4) {
      for (let word = 0; word < count / 16; word++) {
        const row = Math.floor((word * dxt) / 2048),
          swap = (row & 1) * 4,
          target = tile.tmem * 8 + word * 8 + row * tile.line * 8;
        for (let texel = 0; texel < 4; texel++) {
          const from = source + word * 16 + texel * 4;
          if (from + 4 > source + count) {
            break;
          }
          for (let byte = 0; byte < 2; byte++) {
            const at = ((target + texel * 2 + byte) ^ swap) & 2047;
            this.bytes[at] = ram.getUint8(from + byte);
            this.bytes[2048 + at] = ram.getUint8(from + 2 + byte);
          }
        }
      }
    } else {
      for (let word = 0; word < count / 8; word++) {
        const row = Math.floor((word * dxt) / 2048);
        const target = tile.tmem * 8 + word * 8 + row * tile.line * 8;
        for (let byte = 0; byte < 8; byte++) {
          this.bytes[((target + byte) ^ ((row & 1) * 4)) & 4095] = ram.getUint8(
            source + word * 8 + byte,
          );
        }
      }
    }
    tile.sl = sl;
    tile.tl = tl;
    tile.sh = sh;
    tile.th = dxt;
    this.tmemGeneration++;
    this.loads.push({ tile: index, source, bytes: count, dxt });
  }

  /** LoadTLUT copies 16-bit palette entries from the image to the tile's
   * TMEM address, writing each entry to all four banks of one 64-bit word. */
  loadTlut(high: number, low: number, ram: DataView): void {
    const index = (low >>> 24) & 7,
      tile = this.tiles[index]!;
    const sl = ((high >>> 12) & 4095) >> 2,
      tl = (high & 4095) >> 2,
      sh = ((low >>> 12) & 4095) >> 2;
    if (this.image.size !== 2) {
      this.unsupported('rdp-texture-load', 'LoadTLUT requires a 16-bit source image.');
    }
    if (sh < sl) {
      this.unsupported('rdp-texture-load', 'LoadTLUT has a reversed entry range.');
    }
    const source = this.image.address + (tl * this.image.width + sl) * 2,
      count = sh - sl + 1;
    if (source + count * 2 > ram.byteLength) {
      this.unsupported('rdp-texture-range', 'Texture load exceeds installed RDRAM.');
    }
    for (let entry = 0; entry < count; entry++) {
      const value = ram.getUint16(source + entry * 2, false),
        target = tile.tmem * 8 + entry * 8;
      for (let bank = 0; bank < 4; bank++) {
        this.bytes[(target + bank * 2) & 4095] = value >>> 8;
        this.bytes[(target + bank * 2 + 1) & 4095] = value & 255;
      }
    }
    this.tmemGeneration++;
    this.loads.push({ tile: index, source, bytes: count * 2, dxt: 0 });
  }

  /** LoadTile copies a rectangle of 8/16/32-bit texels to TMEM rows of the
   * tile's line stride; odd rows swap their 32-bit halves. 32-bit texels are
   * split, red/green in the low half and blue/alpha 2 KiB above. */
  loadTile(high: number, low: number, ram: DataView): void {
    const index = (low >>> 24) & 7,
      tile = this.tiles[index]!;
    const sl = (high >>> 12) & 4095,
      tl = high & 4095,
      sh = (low >>> 12) & 4095,
      th = low & 4095;
    if (this.image.size < 1 || this.image.format === 1 || tile.size !== this.image.size) {
      this.unsupported(
        'rdp-texture-load',
        'LoadTile supports matching 8/16/32-bit image/load-tile sizes without YUV.',
      );
    }
    const texelBytes = 2 ** (this.image.size - 1),
      left = sl >> 2,
      top = tl >> 2,
      right = sh >> 2,
      bottom = th >> 2;
    if (right < left || bottom < top) {
      this.unsupported('rdp-texture-load', 'LoadTile has a reversed texel range.');
    }
    const last = this.image.address + (bottom * this.image.width + right + 1) * texelBytes;
    if (last > ram.byteLength) {
      this.unsupported('rdp-texture-range', 'Texture load exceeds installed RDRAM.');
    }
    for (let y = top; y <= bottom; y++) {
      const row = y - top,
        swap = (row & 1) * 4,
        rowSource = this.image.address + y * this.image.width * texelBytes;
      for (let x = left; x <= right; x++) {
        const source = rowSource + x * texelBytes;
        if (texelBytes === 4) {
          const base = (tile.tmem * 8 + row * tile.line * 8 + (x - left) * 2) ^ swap;
          this.bytes[base & 2047] = ram.getUint8(source);
          this.bytes[(base + 1) & 2047] = ram.getUint8(source + 1);
          this.bytes[2048 + (base & 2047)] = ram.getUint8(source + 2);
          this.bytes[2048 + ((base + 1) & 2047)] = ram.getUint8(source + 3);
        } else {
          const base = tile.tmem * 8 + row * tile.line * 8 + (x - left) * texelBytes;
          for (let byte = 0; byte < texelBytes; byte++) {
            this.bytes[((base + byte) ^ swap) & 4095] = ram.getUint8(source + byte);
          }
        }
      }
    }
    tile.sl = sl;
    tile.tl = tl;
    tile.sh = sh;
    tile.th = th;
    this.tmemGeneration++;
    this.loads.push({
      tile: index,
      source: this.image.address + (top * this.image.width + left) * texelBytes,
      bytes: (bottom - top + 1) * (right - left + 1) * texelBytes,
      dxt: 0,
    });
  }

  /** A palette entry from the upper half of TMEM, decoded by TLUT type. */
  private paletteColor(entry: number): number {
    const address = 2048 + (entry & 255) * 8,
      half = (this.bytes[address]! << 8) | this.bytes[address + 1]!;
    return this.tlut === 3 ? decodeIa16(half) : decodeRgba16(half);
  }

  private coordinate(
    value: number,
    shift: number,
    low: number,
    high: number,
    mask: number,
    mirror: boolean,
    clamp: boolean,
  ): number {
    const shifted = shift <= 10 ? Math.floor(value / 2 ** shift) : value * 2 ** (16 - shift);
    return tileCoordinate(
      Math.floor((shifted - low * 8) / 32),
      Math.max(0, (high - low) >> 2),
      mask,
      mirror,
      clamp,
    );
  }

  /** The RDP's 2×2 filter interpolates three corners, choosing the triangle
   * on either side of the texel square's diagonal (not a four-tap average).
   * Sampling offsets are applied after the descriptor's coordinate shift. */
  sampleFiltered(index: number, s: number, t: number): [number, number, number, number] {
    const tile = this.tiles[index]!;
    const shifted = (value: number, shift: number) =>
      shift <= 10 ? Math.floor(value / 2 ** shift) : value * 2 ** (16 - shift);
    const ss = shifted(s, tile.shiftS) - tile.sl * 8,
      tt = shifted(t, tile.shiftT) - tile.tl * 8;
    const fx = ((ss % 32) + 32) % 32,
      fy = ((tt % 32) + 32) % 32;
    const x = Math.floor(ss / 32),
      y = Math.floor(tt / 32),
      limitS = Math.max(0, (tile.sh - tile.sl) >> 2),
      limitT = Math.max(0, (tile.th - tile.tl) >> 2),
      x0 = tileCoordinate(x, limitS, tile.maskS, tile.mirrorS, tile.clampS),
      x1 = tileCoordinate(x + 1, limitS, tile.maskS, tile.mirrorS, tile.clampS),
      y0 = tileCoordinate(y, limitT, tile.maskT, tile.mirrorT, tile.clampT),
      y1 = tileCoordinate(y + 1, limitT, tile.maskT, tile.mirrorT, tile.clampT);
    const lower = fx + fy < 32;
    const a = this.texel(tile, lower ? x0 : x1, lower ? y0 : y1),
      b = this.texel(tile, x1, y0),
      c = this.texel(tile, x0, y1),
      weightB = lower ? fx : 32 - fy,
      weightC = lower ? fy : 32 - fx,
      result: [number, number, number, number] = [0, 0, 0, 0];
    for (let component = 0; component < 4; component++) {
      const shift = 24 - component * 8,
        base = (a >>> shift) & 255;
      result[component] = Math.max(
        0,
        Math.min(
          255,
          Math.floor(
            base +
              ((((b >>> shift) & 255) - base) * weightB +
                (((c >>> shift) & 255) - base) * weightC +
                16) /
                32,
          ),
        ),
      );
    }
    return result;
  }

  /** Point sampling in signed S/T 10.5 units. Byte layout is independent of
   * host endianness; the same odd-row bank permutation applies on fetch. */
  sample(index: number, s: number, t: number): [number, number, number, number] {
    const tile = this.tiles[index]!;
    const x = this.coordinate(
      s,
      tile.shiftS,
      tile.sl,
      tile.sh,
      tile.maskS,
      tile.mirrorS,
      tile.clampS,
    );
    const y = this.coordinate(
      t,
      tile.shiftT,
      tile.tl,
      tile.th,
      tile.maskT,
      tile.mirrorT,
      tile.clampT,
    );
    return unpack(this.texel(tile, x, y));
  }

  /** Packed RGBA is local to sampling: three filter taps avoid allocating
   * three temporary color arrays. Public samples still return owned tuples. */
  private texel(tile: N64Tile, x: number, y: number): number {
    const bits = 4 * 2 ** tile.size;
    const address = ((tile.tmem + y * tile.line) * 8 + Math.floor((x * bits) / 8)) ^ ((y & 1) * 4);
    const byte = this.bytes[address & 4095]!;
    if (this.tlut & 2 && tile.size <= 1) {
      const nibble = x & 1 ? byte & 15 : byte >>> 4;
      return this.paletteColor(tile.size ? byte : (tile.palette << 4) | nibble);
    }
    if (tile.size === 3) {
      return this.texel32(tile, x, y);
    }
    const half = (byte << 8) | this.bytes[(address + 1) & 4095]!;
    if (tile.format === 0 && tile.size === 2) {
      const expand = (v: number) => (v << 3) | (v >>> 2);
      return rgba(
        expand(half >>> 11),
        expand((half >>> 6) & 31),
        expand((half >>> 1) & 31),
        (half & 1) * 255,
      );
    }
    if (tile.format === 3 && tile.size === 2) {
      return rgba(byte, byte, byte, half & 255);
    }
    if (tile.format === 3 && tile.size === 1) {
      const i = (byte >>> 4) * 17;
      return rgba(i, i, i, (byte & 15) * 17);
    }
    const nibble = x & 1 ? byte & 15 : byte >>> 4;
    if (tile.format === 3 && tile.size === 0) {
      const i = nibble >>> 1,
        intensity = (i << 5) | (i << 2) | (i >>> 1);
      return rgba(intensity, intensity, intensity, (nibble & 1) * 255);
    }
    if (tile.format === 4 && tile.size <= 1) {
      const i = tile.size ? byte : nibble * 17;
      return rgba(i, i, i, i);
    }
    if (tile.format === 2 && tile.size <= 1) {
      // Colour index without TLUT: the index itself, CI4 under the tile's
      // palette nibble, is every component.
      const i = tile.size ? byte : (tile.palette << 4) | nibble;
      return rgba(i, i, i, i);
    }
    return this.unsupported(
      'rdp-texture-format',
      `Texture format ${tile.format}, size ${tile.size} is not implemented.`,
    );
  }

  /** RGBA32 texels: red/green in the low half of TMEM, blue/alpha 2 KiB up. */
  private texel32(tile: N64Tile, x: number, y: number): number {
    if (tile.format !== 0) {
      this.unsupported(
        'rdp-texture-format',
        `Texture format ${tile.format}, size 3 is not implemented.`,
      );
    }
    const address = ((tile.tmem + y * tile.line) * 8 + x * 2) ^ ((y & 1) * 4);
    return rgba(
      this.bytes[address & 2047]!,
      this.bytes[(address + 1) & 2047]!,
      this.bytes[2048 + (address & 2047)]!,
      this.bytes[2048 + ((address + 1) & 2047)]!,
    );
  }

  /** Command-local packed sampler. Descriptors cannot change during a
   * synchronous draw; TMEM bytes are still read on every fetch. Choosing the
   * format and powers of two here removes that decoding from every tap.
   * The tuple APIs above remain the scalar reference and own their outputs. */
  prepare(index: number, filtered: boolean): (s: number, t: number) => number {
    const tile = { ...this.tiles[index]! },
      bytes = this.bytes,
      limitS = Math.max(0, (tile.sh - tile.sl) >> 2),
      limitT = Math.max(0, (tile.th - tile.tl) >> 2),
      scaleS = 2 ** (tile.shiftS <= 10 ? -tile.shiftS : 16 - tile.shiftS),
      scaleT = 2 ** (tile.shiftT <= 10 ? -tile.shiftT : 16 - tile.shiftT);
    const tmem = tile.tmem,
      line = tile.line;
    let fetch: (x: number, y: number) => number;
    if (this.tlut & 2 && tile.size <= 1) {
      const palette = tile.palette << 4,
        wide = tile.size === 1,
        count = wide ? 256 : 16,
        lut = new Int32Array(count),
        ia = this.tlut === 3;
      for (let entry = 0; entry < count; entry++) {
        const at = 2048 + (((wide ? entry : palette | entry) & 255) << 3),
          half = (bytes[at]! << 8) | bytes[at + 1]!;
        lut[entry] = ia ? decodeIa16(half) : rgba16Table[half]!;
      }
      fetch = wide
        ? (x, y) => lut[bytes[(((tmem + y * line) * 8 + x) ^ ((y & 1) * 4)) & 4095]!]!
        : (x, y) => {
            const byte = bytes[(((tmem + y * line) * 8 + (x >> 1)) ^ ((y & 1) * 4)) & 4095]!;
            return lut[x & 1 ? byte & 15 : byte >>> 4]!;
          };
    } else if (tile.size === 3) {
      fetch = (x, y) => this.texel32(tile, x, y);
    } else if (tile.format === 0 && tile.size === 2) {
      fetch = (x, y) => {
        const a = ((tmem + y * line) * 8 + x * 2) ^ ((y & 1) * 4);
        return rgba16Table[(bytes[a & 4095]! << 8) | bytes[(a + 1) & 4095]!]!;
      };
    } else if (tile.format === 3 && tile.size === 2) {
      fetch = (x, y) => {
        const a = ((tmem + y * line) * 8 + x * 2) ^ ((y & 1) * 4),
          i = bytes[a & 4095]!;
        return rgba(i, i, i, bytes[(a + 1) & 4095]!);
      };
    } else if (tile.format === 3 && tile.size === 1) {
      fetch = (x, y) => {
        const byte = bytes[(((tmem + y * line) * 8 + x) ^ ((y & 1) * 4)) & 4095]!,
          i = (byte >>> 4) * 17;
        return rgba(i, i, i, (byte & 15) * 17);
      };
    } else if (tile.format === 3 && tile.size === 0) {
      fetch = (x, y) => {
        const byte = bytes[(((tmem + y * line) * 8 + (x >> 1)) ^ ((y & 1) * 4)) & 4095]!,
          n = x & 1 ? byte & 15 : byte >>> 4,
          i = n >>> 1,
          intensity = (i << 5) | (i << 2) | (i >>> 1);
        return rgba(intensity, intensity, intensity, (n & 1) * 255);
      };
    } else if (tile.format === 4 && tile.size <= 1) {
      fetch = tile.size
        ? (x, y) => {
            const i = bytes[(((tmem + y * line) * 8 + x) ^ ((y & 1) * 4)) & 4095]!;
            return rgba(i, i, i, i);
          }
        : (x, y) => {
            const byte = bytes[(((tmem + y * line) * 8 + (x >> 1)) ^ ((y & 1) * 4)) & 4095]!,
              i = (x & 1 ? byte & 15 : byte >>> 4) * 17;
            return rgba(i, i, i, i);
          };
    } else if (tile.format === 2 && tile.size <= 1) {
      const palette = (tile.palette << 4) & 255;
      fetch = tile.size
        ? (x, y) => {
            const i = bytes[(((tmem + y * line) * 8 + x) ^ ((y & 1) * 4)) & 4095]!;
            return rgba(i, i, i, i);
          }
        : (x, y) => {
            const byte = bytes[(((tmem + y * line) * 8 + (x >> 1)) ^ ((y & 1) * 4)) & 4095]!,
              i = palette | (x & 1 ? byte & 15 : byte >>> 4);
            return rgba(i, i, i, i);
          };
    } else {
      fetch = () =>
        this.unsupported(
          'rdp-texture-format',
          `Texture format ${tile.format}, size ${tile.size} is not implemented.`,
        );
    }
    const sl = tile.sl * 8,
      tl = tile.tl * 8,
      floorS = tile.shiftS <= 10,
      floorT = tile.shiftT <= 10,
      maskS = tile.maskS,
      maskT = tile.maskT,
      mirrorS = tile.mirrorS,
      mirrorT = tile.mirrorT,
      clampS = tile.clampS,
      clampT = tile.clampT,
      wrapS = makeCoordinateWrapper(limitS, maskS, mirrorS, clampS),
      wrapT = makeCoordinateWrapper(limitT, maskT, mirrorT, clampT);
    if (!filtered) {
      return (s, t) => {
        const ss = floorS ? Math.floor(s * scaleS) : s * scaleS,
          tt = floorT ? Math.floor(t * scaleT) : t * scaleT;
        if (!Number.isFinite(ss) || !Number.isFinite(tt)) {
          return fetch(
            tileCoordinate(Math.floor((ss - sl) / 32), limitS, maskS, mirrorS, clampS),
            tileCoordinate(Math.floor((tt - tl) / 32), limitT, maskT, mirrorT, clampT),
          );
        }
        return fetch(wrapS(Math.floor((ss - sl) / 32)), wrapT(Math.floor((tt - tl) / 32)));
      };
    }
    // Coordinates are integers here: callers floor S and T, and a shift above
    // ten scales by a whole power of two. The three-tap weights sum to at most
    // 32, so each channel is a convex combination of bytes and the integer
    // form floor((32a + (b-a)wb + (c-a)wc + 16) / 32) never leaves 0..255.
    const generic = (s: number, t: number): number => {
      const ss = (floorS ? Math.floor(s * scaleS) : s * scaleS) - sl,
        tt = (floorT ? Math.floor(t * scaleT) : t * scaleT) - tl,
        x = Math.floor(ss / 32),
        y = Math.floor(tt / 32),
        fx = ss - x * 32,
        fy = tt - y * 32,
        x0 = tileCoordinate(x, limitS, maskS, mirrorS, clampS),
        x1 = tileCoordinate(x + 1, limitS, maskS, mirrorS, clampS),
        y0 = tileCoordinate(y, limitT, maskT, mirrorT, clampT),
        y1 = tileCoordinate(y + 1, limitT, maskT, mirrorT, clampT),
        lower = fx + fy < 32,
        a = fetch(lower ? x0 : x1, lower ? y0 : y1),
        b = fetch(x1, y0),
        c = fetch(x0, y1),
        wb = lower ? fx : 32 - fy,
        wc = lower ? fy : 32 - fx;
      return blendThree(a, b, c, wb, wc);
    };
    return (s, t) => {
      const ss = (floorS ? Math.floor(s * scaleS) : s * scaleS) - sl,
        tt = (floorT ? Math.floor(t * scaleT) : t * scaleT) - tl;
      if (!Number.isFinite(ss) || !Number.isFinite(tt)) {
        return generic(s, t);
      }
      const x = Math.floor(ss / 32),
        y = Math.floor(tt / 32),
        fx = ss - x * 32,
        fy = tt - y * 32,
        x0 = wrapS(x),
        x1 = wrapS(x + 1),
        y0 = wrapT(y),
        y1 = wrapT(y + 1),
        lower = fx + fy < 32,
        a = fetch(lower ? x0 : x1, lower ? y0 : y1),
        b = fetch(x1, y0),
        c = fetch(x0, y1),
        wb = lower ? fx : 32 - fy,
        wc = lower ? fy : 32 - fx;
      return blendThree(a, b, c, wb, wc);
    };
  }

  /** Play tier (GPU): decodes all reachable texels of tile `index` into an
   * RGBA8 pixel buffer plus its logical texel dimensions for WebGL2 upload.
   * Uses the exact same format/TLUT/odd-row bank decoding as the reference RDP. */
  decodeTileRgba(index: number): { width: number; height: number; pixels: Uint8Array } {
    const tile = this.tiles[index & 7]!;
    const limitS = Math.max(0, (tile.sh - tile.sl) >> 2);
    const limitT = Math.max(0, (tile.th - tile.tl) >> 2);
    const width = tile.maskS
      ? Math.max(1, Math.min(1024, 1 << tile.maskS))
      : Math.max(1, Math.min(1024, limitS + 1));
    const height = tile.maskT
      ? Math.max(1, Math.min(1024, 1 << tile.maskT))
      : Math.max(1, Math.min(1024, limitT + 1));
    const pixels = new Uint8Array(width * height * 4);
    let offset = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const packed = this.texel(tile, x, y);
        pixels[offset++] = (packed >>> 24) & 255;
        pixels[offset++] = (packed >>> 16) & 255;
        pixels[offset++] = (packed >>> 8) & 255;
        pixels[offset++] = packed & 255;
      }
    }
    return { width, height, pixels };
  }

  snapshot() {
    return {
      bytes: [...this.bytes],
      tiles: this.tiles.map((tile) => ({ ...tile })),
      image: { ...this.image },
      tlut: this.tlut,
      loads: this.loads.map((load) => ({ ...load })),
    };
  }

  restore(state: ReturnType<N64Texture['snapshot']>): void {
    this.bytes.set(state.bytes);
    state.tiles.forEach((tile, index) => Object.assign(this.tiles[index]!, tile));
    this.image = { ...state.image };
    this.tlut = state.tlut ?? 0;
    this.loads.length = 0;
    for (const load of state.loads) {
      this.loads.push({ ...load });
    }
  }
}
