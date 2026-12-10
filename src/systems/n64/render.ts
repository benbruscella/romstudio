import { Vr4300Gap } from '../../runtime/vr4300.js';

/** Precomputed RGBA16 (5551) -> host-endian opaque RGBA32 lookup table. */
const rgba16Opaque = (() => {
  const table = new Uint32Array(65536),
    bytes = new Uint8Array(table.buffer);
  for (let packed = 0; packed < 65536; packed++) {
    const r = (packed >>> 11) & 31,
      g = (packed >>> 6) & 31,
      b = (packed >>> 1) & 31,
      base = packed * 4;
    bytes[base] = (r << 3) | (r >>> 2);
    bytes[base + 1] = (g << 3) | (g >>> 2);
    bytes[base + 2] = (b << 3) | (b >>> 2);
    bytes[base + 3] = 255;
  }
  return table;
})();

/** Inspect an RDP color image as opaque RGBA pixels. This is a buffer capture,
 * separate from VI cropping, scaling, interlace and analog display filtering. */
export function renderN64ColorImage(
  ram: Uint8Array,
  image: { format: number; size: number; width: number; address: number },
  height: number,
  /** Rows [top, bottom) only, for a play tier band worker. */
  top = 0,
  bottom = height,
): Uint8Array {
  if (image.format !== 0 || (image.size !== 2 && image.size !== 3)) {
    throw new Vr4300Gap(
      'n64-color-image',
      0,
      image.address,
      'Expected an RGBA16/RGBA32 color image.',
    );
  }
  const bytes = image.size === 2 ? 2 : 4;
  if (
    !Number.isInteger(height) ||
    height < 1 ||
    image.width < 1 ||
    image.address + image.width * height * bytes > ram.byteLength
  ) {
    throw new Vr4300Gap(
      'n64-color-image-range',
      0,
      image.address,
      'The color image exceeds installed RDRAM.',
    );
  }
  const first = top * image.width,
    count = image.width * (bottom - top),
    rgba = new Uint8Array(count * 4);
  if (bytes === 2) {
    const out32 = new Uint32Array(rgba.buffer);
    let source = image.address + first * 2;
    for (let i = 0; i < count; i++, source += 2) {
      out32[i] = rgba16Opaque[(ram[source]! << 8) | ram[source + 1]!]!;
    }
  } else {
    let source = image.address + first * 4,
      target = 0;
    for (let i = 0; i < count; i++, source += 4, target += 4) {
      rgba[target] = ram[source]!;
      rgba[target + 1] = ram[source + 1]!;
      rgba[target + 2] = ram[source + 2]!;
      rgba[target + 3] = 255; // Framebuffer alpha bits contain coverage, not canvas transparency.
    }
  }
  return rgba;
}
