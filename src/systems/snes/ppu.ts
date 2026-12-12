/** Super NES S-PPU scanline renderer (256×224 RGBA).
 * Supports BG Modes 0–7 (including Mode 1 BG3 priority and Mode 7 affine),
 * 8×8/16×16 tiles, 128 OAM sprites with all 8 size pairs, hardware 16×8 signed
 * multiply ($2134-$2136), dual windows with logic ops, and main/sub color math. */

const SPRITE_SIZES: readonly (readonly [number, number, number, number])[] = [
  [8, 8, 16, 16],
  [8, 8, 32, 32],
  [8, 8, 64, 64],
  [16, 16, 32, 32],
  [16, 16, 64, 64],
  [32, 32, 64, 64],
  [16, 32, 32, 64],
  [16, 32, 32, 32],
];

// Layer IDs for color math mask (CGADSUB bits 0..5): 0=BG1, 1=BG2, 2=BG3, 3=BG4, 4=OBJ, 5=Backdrop
const LAYER_BG1 = 0;
const LAYER_BG2 = 1;
const LAYER_BG3 = 2;
const LAYER_BG4 = 3;
const LAYER_OBJ = 4;
const LAYER_BACK = 5;

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 4096) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 4096));
  }
  return btoa(binary);
}

function fromBase64(encoded: string, target: Uint8Array): void {
  const decoded = atob(encoded);
  for (let i = 0; i < target.length && i < decoded.length; i++) {
    target[i] = decoded.charCodeAt(i);
  }
}

function sign13(v: number): number {
  return (v << 19) >> 19;
}

function sign16(v: number): number {
  return (v << 16) >> 16;
}

export interface SnesPpuSnapshot {
  vram: string;
  cgram: string;
  oam: string;
  inidisp: number;
  obsel: number;
  oamAddr: number;
  oamReload: number;
  oamLatch: number;
  bgMode: number;
  mosaic: number;
  bgSc: number[];
  bgNba: number[];
  bgHofs: number[];
  bgVofs: number[];
  bgOfsLatch: number;
  vmain: number;
  vmAddr: number;
  vramPrefetch: number;
  m7sel: number;
  m7a: number;
  m7b: number;
  m7c: number;
  m7d: number;
  m7x: number;
  m7y: number;
  m7hofs: number;
  m7vofs: number;
  m7Latch: number;
  cgAddr: number;
  cgLatch: number;
  cgFlip: boolean;
  w12sel: number;
  w34sel: number;
  wobjsel: number;
  wh: number[];
  wbglog: number;
  wobjlog: number;
  tm: number;
  ts: number;
  tmw: number;
  tsw: number;
  cgwsel: number;
  cgadsub: number;
  fixedR: number;
  fixedG: number;
  fixedB: number;
  setini: number;
  hLatch: number;
  vLatch: number;
  hFlip: boolean;
  vFlip: boolean;
  latched: boolean;
  frames: number;
}

export class SnesPpu {
  readonly width = 256;
  readonly height = 224;
  readonly rgba = new Uint8Array(256 * 224 * 4);
  readonly vram = new Uint8Array(65536);
  readonly cgram = new Uint8Array(512);
  readonly oam = new Uint8Array(544);

  inidisp = 0x80; // Forced blank on reset
  obsel = 0;
  oamAddr = 0;
  oamReload = 0;
  oamLatch = 0;
  bgMode = 0;
  mosaic = 0;
  readonly bgSc = new Uint8Array(4);
  readonly bgNba = new Uint8Array(4);
  readonly bgHofs = new Uint16Array(4);
  readonly bgVofs = new Uint16Array(4);
  bgOfsLatch = 0;

  vmain = 0;
  vmAddr = 0;
  vramPrefetch = 0;

  m7sel = 0;
  m7a = 0;
  m7b = 0;
  m7c = 0;
  m7d = 0;
  m7x = 0;
  m7y = 0;
  m7hofs = 0;
  m7vofs = 0;
  m7Latch = 0;

  cgAddr = 0;
  cgLatch = 0;
  cgFlip = false;

  w12sel = 0;
  w34sel = 0;
  wobjsel = 0;
  readonly wh = new Uint8Array(4);
  wbglog = 0;
  wobjlog = 0;
  tm = 0;
  ts = 0;
  tmw = 0;
  tsw = 0;
  cgwsel = 0;
  cgadsub = 0;
  fixedR = 0;
  fixedG = 0;
  fixedB = 0;
  setini = 0;

  hLatch = 0;
  vLatch = 0;
  hFlip = false;
  vFlip = false;
  latched = false;
  frames = 0;
  currentLine = 0;
  readonly pal: boolean;

  // Per-scanline scratch buffers (reused across lines, zero per-line allocations)
  private readonly mainColor = new Uint16Array(256);
  private readonly mainLayer = new Uint8Array(256);
  private readonly mainMath = new Uint8Array(256);
  private readonly subColor = new Uint16Array(256);
  private readonly subLayer = new Uint8Array(256);
  private readonly objColor = new Uint16Array(256);
  private readonly objPrio = new Uint8Array(256);
  private readonly objMath = new Uint8Array(256);
  private readonly objFilled = new Uint8Array(256);

  constructor(pal = true) {
    this.pal = pal;
    this.reset();
  }

  reset(): void {
    this.vram.fill(0);
    this.cgram.fill(0);
    this.oam.fill(0);
    this.rgba.fill(0);
    for (let i = 3; i < this.rgba.length; i += 4) {
      this.rgba[i] = 255;
    }
    this.inidisp = 0x80;
    this.obsel = 0;
    this.oamAddr = 0;
    this.oamReload = 0;
    this.oamLatch = 0;
    this.bgMode = 0;
    this.mosaic = 0;
    this.bgSc.fill(0);
    this.bgNba.fill(0);
    this.bgHofs.fill(0);
    this.bgVofs.fill(0);
    this.bgOfsLatch = 0;
    this.vmain = 0;
    this.vmAddr = 0;
    this.vramPrefetch = 0;
    this.m7sel = 0;
    this.m7a = 0;
    this.m7b = 0;
    this.m7c = 0;
    this.m7d = 0;
    this.m7x = 0;
    this.m7y = 0;
    this.m7hofs = 0;
    this.m7vofs = 0;
    this.m7Latch = 0;
    this.cgAddr = 0;
    this.cgLatch = 0;
    this.cgFlip = false;
    this.w12sel = 0;
    this.w34sel = 0;
    this.wobjsel = 0;
    this.wh.fill(0);
    this.wbglog = 0;
    this.wobjlog = 0;
    this.tm = 0;
    this.ts = 0;
    this.tmw = 0;
    this.tsw = 0;
    this.cgwsel = 0;
    this.cgadsub = 0;
    this.fixedR = 0;
    this.fixedG = 0;
    this.fixedB = 0;
    this.setini = 0;
    this.hLatch = 0;
    this.vLatch = 0;
    this.hFlip = false;
    this.vFlip = false;
    this.latched = false;
    this.frames = 0;
    this.currentLine = 0;
  }

  private translateVramAddr(addr: number): number {
    const a = addr & 0x7fff;
    switch ((this.vmain >>> 2) & 3) {
      case 1: // 8-bit remap
        return (a & 0xff00) | ((a & 0x00e0) >>> 5) | ((a & 0x001f) << 3);
      case 2: // 9-bit remap
        return (a & 0xfe00) | ((a & 0x01c0) >>> 6) | ((a & 0x003f) << 3);
      case 3: // 10-bit remap
        return (a & 0xfc00) | ((a & 0x0380) >>> 7) | ((a & 0x007f) << 3);
      default:
        return a;
    }
  }

  private vramStep(): number {
    switch (this.vmain & 3) {
      case 1:
        return 32;
      case 2:
      case 3:
        return 128;
      default:
        return 1;
    }
  }

  private readVramWord(wordAddr: number): number {
    const b = (this.translateVramAddr(wordAddr) << 1) & 0xfffe;
    return this.vram[b]! | (this.vram[b + 1]! << 8);
  }

  writeRegister(reg: number, value: number): void {
    const v = value & 0xff;
    switch (reg) {
      case 0x2100:
        this.inidisp = v;
        break;
      case 0x2101:
        this.obsel = v;
        break;
      case 0x2102:
        this.oamReload = (this.oamReload & 0x0100) | v;
        this.oamAddr = (this.oamReload << 1) & 0x3ff;
        break;
      case 0x2103:
        this.oamReload = (this.oamReload & 0x00ff) | ((v & 1) << 8);
        this.oamAddr = (this.oamReload << 1) & 0x3ff;
        break;
      case 0x2104: {
        if (this.oamAddr >= 512) {
          this.oam[512 + (this.oamAddr & 31)] = v;
        } else if ((this.oamAddr & 1) === 0) {
          this.oamLatch = v;
        } else {
          this.oam[this.oamAddr - 1] = this.oamLatch;
          this.oam[this.oamAddr] = v;
        }
        this.oamAddr = (this.oamAddr + 1) & 0x3ff;
        break;
      }
      case 0x2105:
        this.bgMode = v;
        break;
      case 0x2106:
        this.mosaic = v;
        break;
      case 0x2107:
      case 0x2108:
      case 0x2109:
      case 0x210a:
        this.bgSc[reg - 0x2107] = v;
        break;
      case 0x210b:
        this.bgNba[0] = v & 0x0f;
        this.bgNba[1] = v >>> 4;
        break;
      case 0x210c:
        this.bgNba[2] = v & 0x0f;
        this.bgNba[3] = v >>> 4;
        break;
      case 0x210d:
      case 0x210f:
      case 0x2111:
      case 0x2113: {
        const bg = (reg - 0x210d) >>> 1;
        this.bgHofs[bg] =
          ((v << 8) | (this.bgOfsLatch & ~7) | ((this.bgHofs[bg]! >>> 8) & 7)) & 0x3ff;
        this.bgOfsLatch = v;
        if (reg === 0x210d) {
          this.m7hofs = sign13((v << 8) | this.m7Latch);
          this.m7Latch = v;
        }
        break;
      }
      case 0x210e:
      case 0x2110:
      case 0x2112:
      case 0x2114: {
        const bg = (reg - 0x210e) >>> 1;
        this.bgVofs[bg] = ((v << 8) | this.bgOfsLatch) & 0x3ff;
        this.bgOfsLatch = v;
        if (reg === 0x210e) {
          this.m7vofs = sign13((v << 8) | this.m7Latch);
          this.m7Latch = v;
        }
        break;
      }
      case 0x2115:
        this.vmain = v;
        break;
      case 0x2116:
        this.vmAddr = (this.vmAddr & 0xff00) | v;
        this.vramPrefetch = this.readVramWord(this.vmAddr);
        break;
      case 0x2117:
        this.vmAddr = (this.vmAddr & 0x00ff) | ((v & 0x7f) << 8);
        this.vramPrefetch = this.readVramWord(this.vmAddr);
        break;
      case 0x2118: {
        const b = (this.translateVramAddr(this.vmAddr) << 1) & 0xfffe;
        this.vram[b] = v;
        if ((this.vmain & 0x80) === 0) {
          this.vmAddr = (this.vmAddr + this.vramStep()) & 0x7fff;
        }
        break;
      }
      case 0x2119: {
        const b = (this.translateVramAddr(this.vmAddr) << 1) & 0xfffe;
        this.vram[b + 1] = v;
        if ((this.vmain & 0x80) !== 0) {
          this.vmAddr = (this.vmAddr + this.vramStep()) & 0x7fff;
        }
        break;
      }
      case 0x211a:
        this.m7sel = v;
        break;
      case 0x211b:
        this.m7a = sign16((v << 8) | this.m7Latch);
        this.m7Latch = v;
        break;
      case 0x211c:
        this.m7b = sign16((v << 8) | this.m7Latch);
        this.m7Latch = v;
        break;
      case 0x211d:
        this.m7c = sign16((v << 8) | this.m7Latch);
        this.m7Latch = v;
        break;
      case 0x211e:
        this.m7d = sign16((v << 8) | this.m7Latch);
        this.m7Latch = v;
        break;
      case 0x211f:
        this.m7x = sign13((v << 8) | this.m7Latch);
        this.m7Latch = v;
        break;
      case 0x2120:
        this.m7y = sign13((v << 8) | this.m7Latch);
        this.m7Latch = v;
        break;
      case 0x2121:
        this.cgAddr = v;
        this.cgFlip = false;
        break;
      case 0x2122:
        if (!this.cgFlip) {
          this.cgLatch = v;
          this.cgFlip = true;
        } else {
          const offset = (this.cgAddr << 1) & 0x1fe;
          this.cgram[offset] = this.cgLatch;
          this.cgram[offset + 1] = v & 0x7f;
          this.cgAddr = (this.cgAddr + 1) & 0xff;
          this.cgFlip = false;
        }
        break;
      case 0x2123:
        this.w12sel = v;
        break;
      case 0x2124:
        this.w34sel = v;
        break;
      case 0x2125:
        this.wobjsel = v;
        break;
      case 0x2126:
      case 0x2127:
      case 0x2128:
      case 0x2129:
        this.wh[reg - 0x2126] = v;
        break;
      case 0x212a:
        this.wbglog = v;
        break;
      case 0x212b:
        this.wobjlog = v;
        break;
      case 0x212c:
        this.tm = v;
        break;
      case 0x212d:
        this.ts = v;
        break;
      case 0x212e:
        this.tmw = v;
        break;
      case 0x212f:
        this.tsw = v;
        break;
      case 0x2130:
        this.cgwsel = v;
        break;
      case 0x2131:
        this.cgadsub = v;
        break;
      case 0x2132: {
        const intensity = v & 0x1f;
        if (v & 0x20) {
          this.fixedR = intensity;
        }
        if (v & 0x40) {
          this.fixedG = intensity;
        }
        if (v & 0x80) {
          this.fixedB = intensity;
        }
        break;
      }
      case 0x2133:
        this.setini = v;
        break;
    }
  }

  readRegister(reg: number): number {
    switch (reg) {
      case 0x2134:
        return (this.m7a * (this.m7b >> 8)) & 0xff;
      case 0x2135:
        return ((this.m7a * (this.m7b >> 8)) >>> 8) & 0xff;
      case 0x2136:
        return ((this.m7a * (this.m7b >> 8)) >>> 16) & 0xff;
      case 0x2137:
        // SLHV: latch H/V counters
        this.hLatch = 0;
        this.vLatch = this.currentLine;
        this.latched = true;
        return 0;
      case 0x2138: {
        const v =
          this.oamAddr >= 512 ? this.oam[512 + (this.oamAddr & 31)]! : this.oam[this.oamAddr]!;
        this.oamAddr = (this.oamAddr + 1) & 0x3ff;
        return v;
      }
      case 0x2139: {
        const v = this.vramPrefetch & 0xff;
        if ((this.vmain & 0x80) === 0) {
          this.vramPrefetch = this.readVramWord(this.vmAddr);
          this.vmAddr = (this.vmAddr + this.vramStep()) & 0x7fff;
        }
        return v;
      }
      case 0x213a: {
        const v = (this.vramPrefetch >>> 8) & 0xff;
        if ((this.vmain & 0x80) !== 0) {
          this.vramPrefetch = this.readVramWord(this.vmAddr);
          this.vmAddr = (this.vmAddr + this.vramStep()) & 0x7fff;
        }
        return v;
      }
      case 0x213b: {
        const offset = (this.cgAddr << 1) & 0x1fe;
        if (!this.cgFlip) {
          this.cgFlip = true;
          return this.cgram[offset]!;
        }
        this.cgFlip = false;
        this.cgAddr = (this.cgAddr + 1) & 0xff;
        return this.cgram[offset + 1]! & 0x7f;
      }
      case 0x213c: {
        const v = this.hFlip ? (this.hLatch >>> 8) & 1 : this.hLatch & 0xff;
        this.hFlip = !this.hFlip;
        return v;
      }
      case 0x213d: {
        const v = this.vFlip ? (this.vLatch >>> 8) & 1 : this.vLatch & 0xff;
        this.vFlip = !this.vFlip;
        return v;
      }
      case 0x213e:
        return 0x01; // PPU1 version 1
      case 0x213f: {
        const v = (this.latched ? 0x40 : 0) | (this.pal ? 0x10 : 0x00) | 0x03;
        this.latched = false;
        this.hFlip = false;
        this.vFlip = false;
        return v;
      }
      default:
        return 0;
    }
  }

  onVBlankStart(): void {
    if ((this.inidisp & 0x80) === 0) {
      this.oamAddr = (this.oamReload << 1) & 0x3ff;
    }
    this.frames++;
  }

  private paletteColor(index: number): number {
    const o = (index & 0xff) << 1;
    return this.cgram[o]! | (this.cgram[o + 1]! << 8);
  }

  /** Evaluates whether pixel `x` is inside the combined Window 1/2 region for `layer`. */
  private inWindow(layer: number, x: number): boolean {
    let sel: number;
    let logic: number;
    if (layer === LAYER_BG1) {
      sel = this.w12sel & 0x0f;
      logic = this.wbglog & 3;
    } else if (layer === LAYER_BG2) {
      sel = this.w12sel >>> 4;
      logic = (this.wbglog >>> 2) & 3;
    } else if (layer === LAYER_BG3) {
      sel = this.w34sel & 0x0f;
      logic = (this.wbglog >>> 4) & 3;
    } else if (layer === LAYER_BG4) {
      sel = this.w34sel >>> 4;
      logic = (this.wbglog >>> 6) & 3;
    } else if (layer === LAYER_OBJ) {
      sel = this.wobjsel & 0x0f;
      logic = this.wobjlog & 3;
    } else {
      sel = this.wobjsel >>> 4;
      logic = (this.wobjlog >>> 2) & 3;
    }
    const w1En = (sel & 0x02) !== 0;
    const w2En = (sel & 0x08) !== 0;
    if (!w1En && !w2En) {
      return false;
    }
    let in1 = x >= this.wh[0]! && x <= this.wh[1]!;
    if (sel & 0x01) {
      in1 = !in1;
    }
    let in2 = x >= this.wh[2]! && x <= this.wh[3]!;
    if (sel & 0x04) {
      in2 = !in2;
    }
    if (w1En && !w2En) {
      return in1;
    }
    if (!w1En && w2En) {
      return in2;
    }
    switch (logic) {
      case 0:
        return in1 || in2;
      case 1:
        return in1 && in2;
      case 2:
        return in1 !== in2;
      default:
        return in1 === in2;
    }
  }

  private renderSpritesLine(y: number): void {
    this.objFilled.fill(0);
    const sizeMode = (this.obsel >>> 5) & 7;
    const [sw0, sh0, sw1, sh1] = SPRITE_SIZES[sizeMode]!;
    const baseWord = (this.obsel & 7) << 13;
    const gapWords = (((this.obsel >>> 3) & 3) + 1) << 12;

    // Collect up to 32 visible sprites on scanline `y` (front-to-back priority: lowest OAM index wins).
    let count = 0;
    for (let i = 0; i < 128 && count < 32; i++) {
      const o = i * 4;
      const hi = this.oam[512 + (i >>> 2)]!;
      const shift = (i & 3) * 2;
      const xHigh = (hi >>> shift) & 1;
      const large = ((hi >>> (shift + 1)) & 1) !== 0;
      const w = large ? sw1 : sw0;
      const h = large ? sh1 : sh0;
      let sx = this.oam[o]! | (xHigh << 8);
      if (sx >= 256) {
        sx -= 512;
      }
      if (sx + w <= 0 || sx >= 256) {
        continue;
      }

      const sy = (this.oam[o + 1]! + 1) & 0xff;
      let dy = (y - sy) & 0xff;
      if (dy >= h) {
        continue;
      }
      count++;

      const tile0 = this.oam[o + 2]!;
      const attr = this.oam[o + 3]!;
      const nameTable = attr & 1;
      const palette = ((attr >>> 1) & 7) + 8;
      const prio = (attr >>> 4) & 3;
      const hFlip = (attr & 0x40) !== 0;
      const vFlip = (attr & 0x80) !== 0;

      if (vFlip) {
        dy = h - 1 - dy;
      }
      const tileRow = dy >>> 3;
      const fineY = dy & 7;

      for (let px = 0; px < w; px++) {
        const screenX = sx + px;
        if (screenX < 0 || screenX >= 256 || this.objFilled[screenX]) {
          continue;
        }
        const dx = hFlip ? w - 1 - px : px;
        const tileCol = dx >>> 3;
        const fineX = 7 - (dx & 7);
        const tileNum =
          (((tile0 & 0xf0) + (tileRow << 4)) & 0xf0) | (((tile0 & 0x0f) + tileCol) & 0x0f);
        const tileWord = (baseWord + (nameTable ? gapWords : 0) + tileNum * 16) & 0x7fff;
        const byteAddr = ((tileWord + fineY) << 1) & 0xfffe;
        const p0 = (this.vram[byteAddr]! >>> fineX) & 1;
        const p1 = (this.vram[byteAddr + 1]! >>> fineX) & 1;
        const p2 = (this.vram[(byteAddr + 16) & 0xffff]! >>> fineX) & 1;
        const p3 = (this.vram[(byteAddr + 17) & 0xffff]! >>> fineX) & 1;
        const colorIdx = p0 | (p1 << 1) | (p2 << 2) | (p3 << 3);
        if (colorIdx === 0) {
          continue;
        }

        this.objFilled[screenX] = 1;
        this.objColor[screenX] = this.paletteColor(palette * 16 + colorIdx);
        this.objPrio[screenX] = prio;
        this.objMath[screenX] = palette >= 12 ? 1 : 0;
      }
    }
  }

  private sampleBgPixel(
    bg: number,
    bpp: number,
    screenX: number,
    screenY: number,
    wantedPrio: number,
  ): number {
    const mode = this.bgMode & 7;
    const sc = this.bgSc[bg]!;
    const tile16 = (this.bgMode & (0x10 << bg)) !== 0;
    const mapBase = (sc & 0xfc) << 8; // word address
    const mapW = sc & 1 ? 64 : 32;
    const mapH = sc & 2 ? 64 : 32;
    const charBase = this.bgNba[bg]! << 12; // word address

    const scrollX = (screenX + this.bgHofs[bg]!) & (tile16 ? mapW * 16 - 1 : mapW * 8 - 1);
    const scrollY = (screenY + this.bgVofs[bg]!) & (tile16 ? mapH * 16 - 1 : mapH * 8 - 1);
    const tx = scrollX >>> (tile16 ? 4 : 3);
    const ty = scrollY >>> (tile16 ? 4 : 3);
    let mapOffset = (ty & 31) * 32 + (tx & 31);
    if (tx >= 32) {
      mapOffset += 0x400;
    }
    if (ty >= 32) {
      mapOffset += sc & 1 ? 0x800 : 0x400;
    }

    const entryAddr = ((mapBase + mapOffset) << 1) & 0xfffe;
    const entry = this.vram[entryAddr]! | (this.vram[entryAddr + 1]! << 8);
    const prio = (entry >>> 13) & 1;
    if (prio !== wantedPrio) {
      return -1;
    }

    let tileNum = entry & 0x3ff;
    const palette = (entry >>> 10) & 7;
    const hFlip = (entry & 0x4000) !== 0;
    const vFlip = (entry & 0x8000) !== 0;

    let fx = scrollX & (tile16 ? 15 : 7);
    let fy = scrollY & (tile16 ? 15 : 7);
    if (hFlip) {
      fx = (tile16 ? 15 : 7) - fx;
    }
    if (vFlip) {
      fy = (tile16 ? 15 : 7) - fy;
    }
    if (tile16) {
      if (fx >= 8) {
        tileNum = (tileNum + 1) & 0x3ff;
        fx -= 8;
      }
      if (fy >= 8) {
        tileNum = (tileNum + 16) & 0x3ff;
        fy -= 8;
      }
    }

    const bit = 7 - fx;
    const wordsPerTile = bpp * 4;
    const tileAddr = ((charBase + tileNum * wordsPerTile + fy) << 1) & 0xfffe;
    let colorIdx =
      ((this.vram[tileAddr]! >>> bit) & 1) | (((this.vram[tileAddr + 1]! >>> bit) & 1) << 1);
    if (bpp >= 4) {
      colorIdx |=
        (((this.vram[(tileAddr + 16) & 0xffff]! >>> bit) & 1) << 2) |
        (((this.vram[(tileAddr + 17) & 0xffff]! >>> bit) & 1) << 3);
    }
    if (bpp === 8) {
      colorIdx |=
        (((this.vram[(tileAddr + 32) & 0xffff]! >>> bit) & 1) << 4) |
        (((this.vram[(tileAddr + 33) & 0xffff]! >>> bit) & 1) << 5) |
        (((this.vram[(tileAddr + 48) & 0xffff]! >>> bit) & 1) << 6) |
        (((this.vram[(tileAddr + 49) & 0xffff]! >>> bit) & 1) << 7);
    }
    if (colorIdx === 0) {
      return -1;
    }
    if (bpp === 2) {
      const base = mode === 0 ? bg * 32 : 0;
      return this.paletteColor(base + palette * 4 + colorIdx);
    }
    if (bpp === 4) {
      return this.paletteColor(palette * 16 + colorIdx);
    }
    return this.paletteColor(colorIdx);
  }

  private sampleMode7Pixel(screenX: number, screenY: number): number {
    const sx = this.m7sel & 1 ? 255 - screenX : screenX;
    const sy = this.m7sel & 2 ? 255 - screenY : screenY;
    const clip = (v: number) => (v & 0x2000 ? v | ~0x3ff : v & 0x3ff);
    const orgX = clip(this.m7hofs - this.m7x);
    const orgY = clip(this.m7vofs - this.m7y);
    const px =
      ((this.m7a * orgX) & ~63) +
      ((this.m7b * orgY) & ~63) +
      ((this.m7b * sy) & ~63) +
      this.m7a * sx +
      (this.m7x << 8);
    const py =
      ((this.m7c * orgX) & ~63) +
      ((this.m7d * orgY) & ~63) +
      ((this.m7d * sy) & ~63) +
      this.m7c * sx +
      (this.m7y << 8);
    let vx = px >> 8;
    let vy = py >> 8;
    if (vx < 0 || vx >= 1024 || vy < 0 || vy >= 1024) {
      const oob = this.m7sel >>> 6;
      if (oob === 2) {
        return -1;
      }
      if (oob === 3) {
        vx &= 7;
        vy &= 7;
      } else {
        vx &= 1023;
        vy &= 1023;
      }
    }
    const tile = this.vram[(((vy >>> 3) << 7) | (vx >>> 3)) << 1]!;
    const colorIdx = this.vram[(((tile << 6) | ((vy & 7) << 3) | (vx & 7)) << 1) + 1]!;
    if (colorIdx === 0) {
      return -1;
    }
    return this.paletteColor(colorIdx);
  }

  /** Renders visible scanline `y` (0..223) into `this.rgba`. */
  renderScanline(y: number): void {
    this.currentLine = y;
    if (y < 0 || y >= this.height) {
      return;
    }
    const rowOffset = y * 256 * 4;
    if ((this.inidisp & 0x80) !== 0 || (this.inidisp & 0x0f) === 0) {
      for (let x = 0; x < 256; x++) {
        const o = rowOffset + x * 4;
        this.rgba[o] = 0;
        this.rgba[o + 1] = 0;
        this.rgba[o + 2] = 0;
        this.rgba[o + 3] = 255;
      }
      return;
    }

    const backdrop = this.paletteColor(0);
    const fixedColor = this.fixedR | (this.fixedG << 5) | (this.fixedB << 10);
    this.mainColor.fill(backdrop);
    this.mainLayer.fill(LAYER_BACK);
    this.mainMath.fill(1);
    this.subColor.fill(fixedColor);
    this.subLayer.fill(LAYER_BACK);

    const objEnabled = ((this.tm | this.ts) & 0x10) !== 0;
    if (objEnabled) {
      this.renderSpritesLine(y);
    }

    const mode = this.bgMode & 7;
    const bg3High = mode === 1 && (this.bgMode & 8) !== 0;

    // Layer drawing helper (back-to-front painter's order so highest priority wins cleanly).
    const paintBg = (bg: number, bpp: number, prio: number) => {
      const bit = 1 << bg;
      const onMain = (this.tm & bit) !== 0;
      const onSub = (this.ts & bit) !== 0;
      if (!onMain && !onSub) {
        return;
      }
      const winMain = (this.tmw & bit) !== 0;
      const winSub = (this.tsw & bit) !== 0;
      for (let x = 0; x < 256; x++) {
        const color =
          mode === 7 ? this.sampleMode7Pixel(x, y) : this.sampleBgPixel(bg, bpp, x, y, prio);
        if (color < 0) {
          continue;
        }
        if (onMain && !(winMain && this.inWindow(bg, x))) {
          this.mainColor[x] = color;
          this.mainLayer[x] = bg;
          this.mainMath[x] = 1;
        }
        if (onSub && !(winSub && this.inWindow(bg, x))) {
          this.subColor[x] = color;
          this.subLayer[x] = bg;
        }
      }
    };

    const paintObj = (prio: number) => {
      if (!objEnabled) {
        return;
      }
      const onMain = (this.tm & 0x10) !== 0;
      const onSub = (this.ts & 0x10) !== 0;
      const winMain = (this.tmw & 0x10) !== 0;
      const winSub = (this.tsw & 0x10) !== 0;
      for (let x = 0; x < 256; x++) {
        if (!this.objFilled[x] || this.objPrio[x] !== prio) {
          continue;
        }
        if (onMain && !(winMain && this.inWindow(LAYER_OBJ, x))) {
          this.mainColor[x] = this.objColor[x]!;
          this.mainLayer[x] = LAYER_OBJ;
          this.mainMath[x] = this.objMath[x]!;
        }
        if (onSub && !(winSub && this.inWindow(LAYER_OBJ, x))) {
          this.subColor[x] = this.objColor[x]!;
          this.subLayer[x] = LAYER_OBJ;
        }
      }
    };

    // Exact S-PPU back-to-front layer priority order per mode.
    if (mode === 0) {
      paintBg(3, 2, 0);
      paintBg(2, 2, 0);
      paintObj(0);
      paintBg(3, 2, 1);
      paintBg(2, 2, 1);
      paintObj(1);
      paintBg(1, 2, 0);
      paintBg(0, 2, 0);
      paintObj(2);
      paintBg(1, 2, 1);
      paintBg(0, 2, 1);
      paintObj(3);
    } else if (mode === 1) {
      paintBg(2, 2, 0);
      paintObj(0);
      if (!bg3High) {
        paintBg(2, 2, 1);
      }
      paintObj(1);
      paintBg(1, 4, 0);
      paintBg(0, 4, 0);
      paintObj(2);
      paintBg(1, 4, 1);
      paintBg(0, 4, 1);
      paintObj(3);
      if (bg3High) {
        paintBg(2, 2, 1);
      }
    } else if (mode === 2 || mode === 5) {
      paintBg(1, mode === 5 ? 2 : 4, 0);
      paintObj(0);
      paintBg(0, 4, 0);
      paintObj(1);
      paintBg(1, mode === 5 ? 2 : 4, 1);
      paintObj(2);
      paintBg(0, 4, 1);
      paintObj(3);
    } else if (mode === 3 || mode === 4) {
      paintBg(1, mode === 3 ? 4 : 2, 0);
      paintObj(0);
      paintBg(0, 8, 0);
      paintObj(1);
      paintBg(1, mode === 3 ? 4 : 2, 1);
      paintObj(2);
      paintBg(0, 8, 1);
      paintObj(3);
    } else if (mode === 6) {
      paintObj(0);
      paintBg(0, 4, 0);
      paintObj(1);
      paintObj(2);
      paintBg(0, 4, 1);
      paintObj(3);
    } else {
      // Mode 7
      paintObj(0);
      paintBg(0, 8, 0);
      paintObj(1);
      paintObj(2);
      paintObj(3);
    }

    // Color math + master brightness -> RGBA8888
    const brightness = this.inidisp & 0x0f;
    const clipMode = (this.cgwsel >>> 6) & 3;
    const preventMode = (this.cgwsel >>> 4) & 3;
    const useSub = (this.cgwsel & 0x02) !== 0;
    const subtract = (this.cgadsub & 0x80) !== 0;
    const half = (this.cgadsub & 0x40) !== 0;
    const mathMask = this.cgadsub & 0x3f;

    for (let x = 0; x < 256; x++) {
      let cMain = this.mainColor[x]!;
      const layer = this.mainLayer[x]!;
      const inColorWin = this.inWindow(5, x);

      const clipped =
        clipMode === 3 || (clipMode === 1 && !inColorWin) || (clipMode === 2 && inColorWin);
      if (clipped) {
        cMain = 0;
      }

      let r = cMain & 31;
      let g = (cMain >>> 5) & 31;
      let b = (cMain >>> 10) & 31;

      const prevented =
        preventMode === 3 ||
        (preventMode === 1 && !inColorWin) ||
        (preventMode === 2 && inColorWin);

      if (!prevented && this.mainMath[x] && (mathMask & (1 << layer)) !== 0) {
        const cSub = useSub ? this.subColor[x]! : fixedColor;
        const sr = cSub & 31;
        const sg = (cSub >>> 5) & 31;
        const sb = (cSub >>> 10) & 31;
        const doHalf = half && !clipped && (!useSub || this.subLayer[x] !== LAYER_BACK);
        if (subtract) {
          r -= sr;
          g -= sg;
          b -= sb;
        } else {
          r += sr;
          g += sg;
          b += sb;
        }
        if (doHalf) {
          r >>= 1;
          g >>= 1;
          b >>= 1;
        }
        r = r < 0 ? 0 : r > 31 ? 31 : r;
        g = g < 0 ? 0 : g > 31 ? 31 : g;
        b = b < 0 ? 0 : b > 31 ? 31 : b;
      }

      const o = rowOffset + x * 4;
      this.rgba[o] = Math.floor(((r * 255) / 31) * (brightness / 15));
      this.rgba[o + 1] = Math.floor(((g * 255) / 31) * (brightness / 15));
      this.rgba[o + 2] = Math.floor(((b * 255) / 31) * (brightness / 15));
      this.rgba[o + 3] = 255;
    }
  }

  snapshot(): SnesPpuSnapshot {
    return {
      vram: toBase64(this.vram),
      cgram: toBase64(this.cgram),
      oam: toBase64(this.oam),
      inidisp: this.inidisp,
      obsel: this.obsel,
      oamAddr: this.oamAddr,
      oamReload: this.oamReload,
      oamLatch: this.oamLatch,
      bgMode: this.bgMode,
      mosaic: this.mosaic,
      bgSc: [...this.bgSc],
      bgNba: [...this.bgNba],
      bgHofs: [...this.bgHofs],
      bgVofs: [...this.bgVofs],
      bgOfsLatch: this.bgOfsLatch,
      vmain: this.vmain,
      vmAddr: this.vmAddr,
      vramPrefetch: this.vramPrefetch,
      m7sel: this.m7sel,
      m7a: this.m7a,
      m7b: this.m7b,
      m7c: this.m7c,
      m7d: this.m7d,
      m7x: this.m7x,
      m7y: this.m7y,
      m7hofs: this.m7hofs,
      m7vofs: this.m7vofs,
      m7Latch: this.m7Latch,
      cgAddr: this.cgAddr,
      cgLatch: this.cgLatch,
      cgFlip: this.cgFlip,
      w12sel: this.w12sel,
      w34sel: this.w34sel,
      wobjsel: this.wobjsel,
      wh: [...this.wh],
      wbglog: this.wbglog,
      wobjlog: this.wobjlog,
      tm: this.tm,
      ts: this.ts,
      tmw: this.tmw,
      tsw: this.tsw,
      cgwsel: this.cgwsel,
      cgadsub: this.cgadsub,
      fixedR: this.fixedR,
      fixedG: this.fixedG,
      fixedB: this.fixedB,
      setini: this.setini,
      hLatch: this.hLatch,
      vLatch: this.vLatch,
      hFlip: this.hFlip,
      vFlip: this.vFlip,
      latched: this.latched,
      frames: this.frames,
    };
  }

  restore(s: SnesPpuSnapshot): void {
    fromBase64(s.vram, this.vram);
    fromBase64(s.cgram, this.cgram);
    fromBase64(s.oam, this.oam);
    this.inidisp = s.inidisp;
    this.obsel = s.obsel;
    this.oamAddr = s.oamAddr;
    this.oamReload = s.oamReload;
    this.oamLatch = s.oamLatch;
    this.bgMode = s.bgMode;
    this.mosaic = s.mosaic;
    this.bgSc.set(s.bgSc);
    this.bgNba.set(s.bgNba);
    this.bgHofs.set(s.bgHofs);
    this.bgVofs.set(s.bgVofs);
    this.bgOfsLatch = s.bgOfsLatch;
    this.vmain = s.vmain;
    this.vmAddr = s.vmAddr;
    this.vramPrefetch = s.vramPrefetch;
    this.m7sel = s.m7sel;
    this.m7a = s.m7a;
    this.m7b = s.m7b;
    this.m7c = s.m7c;
    this.m7d = s.m7d;
    this.m7x = s.m7x;
    this.m7y = s.m7y;
    this.m7hofs = s.m7hofs;
    this.m7vofs = s.m7vofs;
    this.m7Latch = s.m7Latch;
    this.cgAddr = s.cgAddr;
    this.cgLatch = s.cgLatch;
    this.cgFlip = s.cgFlip;
    this.w12sel = s.w12sel;
    this.w34sel = s.w34sel;
    this.wobjsel = s.wobjsel;
    this.wh.set(s.wh);
    this.wbglog = s.wbglog;
    this.wobjlog = s.wobjlog;
    this.tm = s.tm;
    this.ts = s.ts;
    this.tmw = s.tmw;
    this.tsw = s.tsw;
    this.cgwsel = s.cgwsel;
    this.cgadsub = s.cgadsub;
    this.fixedR = s.fixedR;
    this.fixedG = s.fixedG;
    this.fixedB = s.fixedB;
    this.setini = s.setini;
    this.hLatch = s.hLatch;
    this.vLatch = s.vLatch;
    this.hFlip = s.hFlip;
    this.vFlip = s.vFlip;
    this.latched = s.latched;
    this.frames = s.frames;
  }
}
