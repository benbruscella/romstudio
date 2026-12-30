import type { NesCartridge } from './cartridge.js';
import { nesTiming, type NesTimingSpec } from './hardware.js';

// Digital preview colours. Composite decoding and PAL/NTSC emphasis are unverified.
const COLOURS = [
  0x666666, 0x002a88, 0x1412a7, 0x3b00a4, 0x5c007e, 0x6e0040, 0x6c0600, 0x561d00, 0x333500,
  0x0b4800, 0x005200, 0x004f08, 0x00404d, 0x000000, 0x000000, 0x000000, 0xadadad, 0x155fd9,
  0x4240ff, 0x7527fe, 0xa01acc, 0xb71e7b, 0xb53120, 0x994e00, 0x6b6d00, 0x388700, 0x0c9300,
  0x008f32, 0x007c8d, 0x000000, 0x000000, 0x000000, 0xfffeff, 0x64b0ff, 0x9290ff, 0xc676ff,
  0xf36aff, 0xfe6ecc, 0xfe8170, 0xea9e22, 0xbcbe00, 0x88d800, 0x5ce430, 0x45e082, 0x48cdde,
  0x4f4f4f, 0x000000, 0x000000, 0xfffeff, 0xc0dfff, 0xd3d2ff, 0xe8c8ff, 0xfbc2ff, 0xfec4ea,
  0xfeccc5, 0xf7d8a5, 0xe4e594, 0xcfef96, 0xbdf4ab, 0xb3f3cc, 0xb5ebf2, 0xb8b8b8, 0x000000,
  0x000000,
];

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const COLOURS_32 = Uint32Array.from(COLOURS, (rgb) => {
  const r = rgb >>> 16,
    g = (rgb >>> 8) & 255,
    b = rgb & 255;
  return LITTLE_ENDIAN
    ? ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0
    : ((r << 24) | (g << 16) | (b << 8) | 255) >>> 0;
});

/** PPU address/scroll latches, PAL/NTSC beam and tile/sprite composition. Pattern
 * bytes come from cartridge wiring; names/palettes/OAM are separate memories.
 * Fetches are grouped at pixel/tile boundaries rather than electrical phases. */
export class NesPpu {
  readonly pixels = new Uint8Array(256 * 240 * 4);
  private readonly pixels32 = new Uint32Array(this.pixels.buffer);
  readonly nametables = new Uint8Array(2048);
  readonly palette = new Uint8Array(32);
  readonly oam = new Uint8Array(256).fill(255);
  readonly linesPerFrame: number;
  readonly preRenderLine: number;
  ctrl = 0;
  mask = 0;
  status = 0;
  oamAddress = 0;
  v = 0;
  t = 0;
  fineX = 0;
  secondWrite = false;
  readBuffer = 0;
  latch = 0;
  line = 0;
  dot = 0;
  frames = 0;
  nmiPending = false;
  private lineBase = 0;
  private readonly spriteColour = new Uint8Array(256);
  private readonly spriteBehind = new Uint8Array(256);
  private readonly spriteZero = new Uint8Array(256);
  constructor(
    readonly cartridge: NesCartridge,
    readonly captureDisplay = true,
    readonly timing: NesTimingSpec = nesTiming('pal-2a07'),
  ) {
    this.linesPerFrame = timing.linesPerFrame;
    this.preRenderLine = timing.preRenderLine;
  }
  private paletteOffset(address: number): number {
    let offset = address & 31;
    if ((offset & 19) === 16) {
      offset -= 16;
    }
    return offset;
  }
  readMemory(address: number): number {
    address &= 0x3fff;
    if (address < 0x2000) {
      return this.cartridge.readChr(address);
    }
    if (address < 0x3f00) {
      return this.nametables[this.cartridge.nametableOffset(address)]!;
    }
    return this.palette[this.paletteOffset(address)]!;
  }
  writeMemory(address: number, value: number): void {
    address &= 0x3fff;
    if (address < 0x2000) {
      this.cartridge.writeChr(address, value);
    } else if (address < 0x3f00) {
      this.nametables[this.cartridge.nametableOffset(address)] = value;
    } else {
      this.palette[this.paletteOffset(address)] = value & 63;
    }
  }
  readRegister(register: number): number {
    let value = this.latch;
    if (register === 2) {
      value = (this.status & 0xe0) | (this.latch & 31);
      this.status &= 0x7f;
      this.secondWrite = false;
    } else if (register === 4) {
      value = this.oam[this.oamAddress]!;
    } else if (register === 7) {
      const address = this.v & 0x3fff;
      value = address >= 0x3f00 ? this.readMemory(address) : this.readBuffer;
      this.readBuffer = this.readMemory(address >= 0x3f00 ? address - 0x1000 : address);
      this.v = (this.v + (this.ctrl & 4 ? 32 : 1)) & 0x7fff;
    }
    this.latch = value;
    return value;
  }
  writeRegister(register: number, value: number): void {
    this.latch = value;
    switch (register) {
      case 0:
        if (!(this.ctrl & 128) && value & 128 && this.status & 128) {
          this.nmiPending = true;
        }
        this.ctrl = value;
        this.t = (this.t & ~0xc00) | ((value & 3) << 10);
        break;
      case 1:
        this.mask = value;
        break;
      case 3:
        this.oamAddress = value;
        break;
      case 4:
        this.oam[this.oamAddress] = value;
        this.oamAddress = (this.oamAddress + 1) & 255;
        break;
      case 5:
        if (!this.secondWrite) {
          this.t = (this.t & ~31) | (value >>> 3);
          this.fineX = value & 7;
        } else {
          this.t = (this.t & ~0x73e0) | ((value & 7) << 12) | ((value & 0xf8) << 2);
        }
        this.secondWrite = !this.secondWrite;
        break;
      case 6:
        if (!this.secondWrite) {
          this.t = (this.t & 255) | ((value & 63) << 8);
        } else {
          this.t = (this.t & 0x7f00) | value;
          this.v = this.t;
        }
        this.secondWrite = !this.secondWrite;
        break;
      case 7:
        this.writeMemory(this.v, value);
        this.v = (this.v + (this.ctrl & 4 ? 32 : 1)) & 0x7fff;
        break;
    }
  }
  private incrementX(): void {
    if ((this.v & 31) === 31) {
      this.v = (this.v & ~31) ^ 0x400;
    } else {
      this.v++;
    }
  }
  private incrementY(): void {
    if ((this.v & 0x7000) !== 0x7000) {
      this.v += 0x1000;
      return;
    }
    this.v &= ~0x7000;
    let row = (this.v >>> 5) & 31;
    if (row === 29) {
      row = 0;
      this.v ^= 0x800;
    } else {
      row = row === 31 ? 0 : row + 1;
    }
    this.v = (this.v & ~0x3e0) | (row << 5);
  }
  private prepareSprites(): void {
    const spriteColour = this.spriteColour,
      spriteBehind = this.spriteBehind,
      spriteZero = this.spriteZero,
      oam = this.oam,
      line = this.line,
      height = this.ctrl & 32 ? 16 : 8,
      spriteTable = this.ctrl & 8 ? 4096 : 0,
      cartridge = this.cartridge;
    spriteColour.fill(0);
    spriteBehind.fill(0);
    spriteZero.fill(0);
    let count = 0;
    for (let sprite = 0; sprite < 64; sprite++) {
      const at = sprite << 2,
        top = oam[at]! + 1;
      if (line < top || line >= top + height) {
        continue;
      }
      if (++count > 8) {
        this.status |= 32;
        break;
      }
      const tile = oam[at + 1]!,
        attributes = oam[at + 2]!,
        left = oam[at + 3]!;
      let row = line - top;
      if (attributes & 128) {
        row = height - 1 - row;
      }
      const address =
        height === 16
          ? (tile & 1) * 4096 + ((tile & 0xfe) + (row >>> 3)) * 16 + (row & 7)
          : spriteTable + tile * 16 + row;
      const low = cartridge.readChr(address),
        high = cartridge.readChr(address + 8),
        flipX = (attributes & 64) !== 0,
        palBase = 16 + ((attributes & 3) << 2),
        behind = attributes & 32,
        isZero = sprite === 0 ? 1 : 0;
      const limit = left + 8 < 256 ? 8 : 256 - left;
      for (let column = 0; column < limit; column++) {
        const bit = flipX ? column : 7 - column,
          pattern = ((low >>> bit) & 1) | (((high >>> bit) & 1) << 1),
          x = left + column;
        if (!pattern || spriteColour[x]) {
          continue;
        }
        spriteColour[x] = palBase + pattern;
        spriteBehind[x] = behind;
        spriteZero[x] = isZero;
      }
    }
  }
  private renderVisibleSpan(startDot: number, endDot: number): void {
    const mask = this.mask,
      render = (mask & 24) !== 0,
      bgOn = (mask & 8) !== 0,
      bgLeft = (mask & 2) !== 0,
      sprOn = (mask & 16) !== 0,
      sprLeft = (mask & 4) !== 0,
      capture = this.captureDisplay,
      grayMask = mask & 1 ? 0x30 : 0x3f,
      lineBase = this.lineBase,
      fineY = (lineBase >>> 12) & 7,
      row = (lineBase >>> 5) & 31,
      rowShift = row << 5,
      attrRowBase = 0x3c0 + ((row >>> 2) << 3),
      rowAttrBit = (row & 2) << 1,
      baseNt = (lineBase >>> 10) & 2,
      scrollXBase = ((lineBase & 31) << 3) + (lineBase & 0x400 ? 256 : 0) + 496 + this.fineX,
      nametables = this.nametables,
      ntBase = this.cartridge.ntBase,
      chr = this.cartridge.chr,
      chrBases = this.cartridge.chrBases,
      bgTable = this.ctrl & 16 ? 0x1000 : 0,
      palette = this.palette,
      pixels32 = this.pixels32,
      rowPixelBase = this.line << 8,
      spriteColour = this.spriteColour,
      spriteBehind = this.spriteBehind,
      spriteZero = this.spriteZero;
    let lastTileKey = -1,
      tileLow = 0,
      tileHigh = 0,
      tileAttr = 0;
    for (let d = startDot; d <= endDot; d++) {
      const x = d - 1;
      let background = 0;
      if (bgOn && (x >= 8 || bgLeft)) {
        const sourceX = (scrollXBase + x) & 511,
          tileKey = sourceX >>> 3;
        if (tileKey !== lastTileKey) {
          lastTileKey = tileKey;
          const column = tileKey & 31,
            ntOffset = ntBase[(tileKey >>> 5) | baseNt]!,
            tile = nametables[ntOffset + rowShift + column]!,
            attributes = nametables[ntOffset + attrRowBase + (column >>> 2)]!,
            shift = rowAttrBit | (column & 2),
            patternAddr = bgTable + (tile << 4) + fineY,
            chrOffset = chrBases[patternAddr >>> 10]! + (patternAddr & 0x3ff);
          tileAttr = ((attributes >>> shift) & 3) << 2;
          tileLow = chr[chrOffset]!;
          tileHigh = chr[chrOffset + 8]!;
        }
        const bit = 7 - (sourceX & 7),
          pattern = ((tileLow >>> bit) & 1) | (((tileHigh >>> bit) & 1) << 1);
        if (pattern) {
          background = tileAttr + pattern;
        }
      }
      const sprite = sprOn && (x >= 8 || sprLeft) ? spriteColour[x]! : 0;
      if (sprite && background && spriteZero[x] && x !== 255) {
        this.status |= 64;
      }
      if (capture) {
        const index = sprite && (!background || !spriteBehind[x]) ? sprite : background;
        pixels32[rowPixelBase + x] = COLOURS_32[palette[index]! & grayMask]!;
      }
      if (render) {
        if ((d & 7) === 0) {
          this.incrementX();
        }
        if (d === 256) {
          this.incrementY();
        }
      }
    }
  }
  tick(dots: number): void {
    let remaining = dots;
    const preRender = this.preRenderLine,
      linesPerFrame = this.linesPerFrame;
    while (remaining > 0) {
      const line = this.line;
      // Visible scanlines 0..239.
      if (line < 240) {
        if (this.dot < 256) {
          const startDot = this.dot + 1,
            endDot = Math.min(256, this.dot + remaining);
          if (startDot === 1) {
            this.lineBase = this.v;
            this.prepareSprites();
          }
          this.renderVisibleSpan(startDot, endDot);
          this.dot = endDot;
          remaining -= endDot - startDot + 1;
          continue;
        }
        // Horizontal blank dots 257..340 on visible lines.
        if (this.dot < 340) {
          if (!(this.mask & 24)) {
            const skip = Math.min(remaining, 340 - this.dot);
            this.dot += skip;
            remaining -= skip;
            continue;
          }
          const next =
            this.dot < 257
              ? 257
              : this.dot < 260
                ? 260
                : this.dot < 328
                  ? 328
                  : this.dot < 336
                    ? 336
                    : 340;
          const advance = Math.min(remaining, next - this.dot);
          this.dot += advance;
          remaining -= advance;
          if (this.dot === 257) {
            this.v = (this.v & ~0x41f) | (this.t & 0x41f);
          } else if (this.dot === 260) {
            this.cartridge.clockIrq();
          } else if (this.dot === 328 || this.dot === 336) {
            this.incrementX();
          }
          continue;
        }
        // Wrap dot 340 -> next line dot 0.
        this.dot = 0;
        this.line = line + 1;
        remaining--;
        continue;
      }
      // Post-render line 240: completely idle.
      if (line === 240) {
        const total = this.dot + remaining;
        if (total >= 341) {
          remaining -= 341 - this.dot;
          this.dot = 0;
          this.line = 241;
          continue;
        }
        this.dot = total;
        return;
      }
      // VBlank start line 241: NMI flag at dot 1, idle afterwards.
      if (line === 241) {
        if (this.dot === 0) {
          this.dot = 1;
          remaining--;
          this.status |= 128;
          if (this.ctrl & 128) {
            this.nmiPending = true;
          }
          continue;
        }
        const total = this.dot + remaining;
        if (total >= 341) {
          remaining -= 341 - this.dot;
          this.dot = 0;
          this.line = 242;
          continue;
        }
        this.dot = total;
        return;
      }
      // Idle VBlank lines 242..(preRender - 1).
      if (line < preRender) {
        const total = this.dot + remaining,
          wholeLines = Math.min(preRender - line, (total / 341) | 0);
        if (wholeLines > 0) {
          remaining -= wholeLines * 341 - this.dot;
          this.line = line + wholeLines;
          this.dot = 0;
          continue;
        }
        this.dot = total;
        return;
      }
      // Pre-render line (311 PAL / 261 NTSC): step dot-by-dot.
      if (++this.dot === 341) {
        this.dot = 0;
        if (++this.line === linesPerFrame) {
          this.line = 0;
          this.frames++;
        }
      }
      remaining--;
      if (this.line !== preRender) {
        continue;
      }
      if (this.dot === 1) {
        this.status &= 31;
      }
      if (!(this.mask & 24)) {
        continue;
      }
      if (
        (this.dot >= 8 && this.dot <= 256 && (this.dot & 7) === 0) ||
        this.dot === 328 ||
        this.dot === 336
      ) {
        this.incrementX();
      }
      if (this.dot === 256) {
        this.incrementY();
      }
      if (this.dot === 257) {
        this.v = (this.v & ~0x41f) | (this.t & 0x41f);
      }
      if (this.dot === 260) {
        this.cartridge.clockIrq();
      }
      if (this.dot >= 280 && this.dot <= 304) {
        this.v = (this.v & ~0x7be0) | (this.t & 0x7be0);
      }
    }
  }
  snapshot() {
    return {
      ctrl: this.ctrl,
      mask: this.mask,
      status: this.status,
      oamAddress: this.oamAddress,
      v: this.v,
      t: this.t,
      fineX: this.fineX,
      secondWrite: this.secondWrite,
      readBuffer: this.readBuffer,
      latch: this.latch,
      line: this.line,
      dot: this.dot,
      frames: this.frames,
      nmiPending: this.nmiPending,
      lineBase: this.lineBase,
      nametables: [...this.nametables],
      palette: [...this.palette],
      oam: [...this.oam],
      spriteColour: [...this.spriteColour],
      spriteBehind: [...this.spriteBehind],
      spriteZero: [...this.spriteZero],
    };
  }
  restore(state: ReturnType<NesPpu['snapshot']>): void {
    this.ctrl = state.ctrl;
    this.mask = state.mask;
    this.status = state.status;
    this.oamAddress = state.oamAddress;
    this.v = state.v;
    this.t = state.t;
    this.fineX = state.fineX;
    this.secondWrite = state.secondWrite;
    this.readBuffer = state.readBuffer;
    this.latch = state.latch;
    this.line = state.line;
    this.dot = state.dot;
    this.frames = state.frames;
    this.nmiPending = state.nmiPending;
    this.lineBase = state.lineBase;
    this.nametables.set(state.nametables);
    this.palette.set(state.palette);
    this.oam.set(state.oam);
    this.spriteColour.set(state.spriteColour);
    this.spriteBehind.set(state.spriteBehind);
    this.spriteZero.set(state.spriteZero);
  }
}
