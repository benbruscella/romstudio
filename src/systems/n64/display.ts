import { Vr4300Gap } from '../../runtime/vr4300.js';
import { N64Texture } from './texture.js';
import { decodeRdpTriangle, rasterizeRdpSpans, RdpSpan, type RdpTriangle } from './rdp-triangle.js';
import { N64PixelPipeline } from './rdp-pixels.js';

/** RDP packets contain 64-bit words. Triangles add optional shade, texture
 * and depth coefficients; texture rectangles contain a second word. */
export function rdpCommandBytes(opcode: number): number {
  if (opcode >= 8 && opcode <= 15) {
    return 32 + (opcode & 4 ? 64 : 0) + (opcode & 2 ? 64 : 0) + (opcode & 1 ? 16 : 0);
  }
  return opcode === 0x24 || opcode === 0x25 ? 16 : 8;
}

/** Functional Display Processor FIFO and software rasterizer. Pixel-pipeline
 * precision has documented approximations; there is no hardware timing or
 * bit-exact whole-scene parity claim. */
export class N64Display {
  start = 0;
  end = 0;
  current = 0;
  status = 0x80; // Declared idle fixture, command buffer ready.
  private startPending = false;
  /** Words of a packet the RDP had already fetched when START was reloaded.
   * A producer may wrap its FIFO in the middle of a multiword packet (SM64's
   * Fast3D flushes 8 bytes at a time, so a texture rectangle can end at the
   * FIFO's last word); the RDP finishes that packet from the new START. */
  private carried: number[] = [];
  private carriedAddress = 0;
  private readonly ramView: DataView;
  readonly stateWords = new Uint32Array(128);
  readonly texture = new N64Texture((kind, message) => this.gap(kind, message));
  readonly pixels: N64PixelPipeline;
  private readonly span = new RdpSpan();
  /** Debugger hook: runs at a complete draw packet before any pixel writes.
   * Hooks are execution controls, separate from serialized hardware state. */
  beforeDraw: ((command: { address: number; opcode: number; bytes: number }) => void) | undefined;
  readonly triangles: {
    address: number;
    opcode: number;
    tile: number;
    fragments: number;
    written: number;
  }[] = [];
  readonly commands: { address: number; high: number; low: number }[] = [];
  readonly fills: {
    format: number;
    address: number;
    width: number;
    size: number;
    left: number;
    top: number;
    right: number;
    bottom: number;
    color: number;
  }[] = [];
  colorImage = { format: 0, size: 0, width: 1, address: 0 };
  scissor = { left: 0, top: 0, right: 0, bottom: 0 };
  /** Play tier band workers: this display draws only rows in [top, bottom).
   * Every RDP operation reads and writes only its own pixel, so bands drawn
   * separately and joined by row equal one full drawing. */
  private band = { top: 0, bottom: Infinity };
  /** The guest scissor intersected with the band; all drawing uses this. */
  private clip = { left: 0, top: 0, right: 0, bottom: 0 };
  modeHigh = 0;
  modeLow = 0;
  fillColor = 0;
  fullSyncs = 0;
  /** Play-tier submissions held while the RDP is frozen. */
  private held: (readonly number[] | RdpTriangle)[] = [];

  constructor(
    ram: Uint8Array,
    private readonly signalByte: (address: number) => number,
    private readonly interrupt: () => void,
  ) {
    this.ramView = new DataView(ram.buffer, ram.byteOffset, ram.byteLength);
    this.pixels = new N64PixelPipeline(
      this.ramView,
      this.texture,
      this.stateWords,
      (kind, message) => this.gap(kind, message),
    );
  }

  read(offset: number): number {
    switch (offset) {
      case 0:
        return this.start;
      case 4:
        return this.end;
      case 8:
        return this.current;
      case 12:
        return this.status | (this.startPending ? 0x400 : 0);
      default:
        throw new Vr4300Gap(
          'rdp-register',
          0,
          0x04100000 + offset,
          'RDP counters are not implemented.',
        );
    }
  }

  write(offset: number, value: number): void {
    if (offset === 0) {
      this.start = value & 0xfffff8;
      this.startPending = true;
    } else if (offset === 4) {
      const previousEnd = this.end;
      this.end = value & 0xfffff8;
      if (this.startPending) {
        if (this.current < previousEnd) {
          this.carriedAddress = this.current;
          for (let address = this.current; address < previousEnd; address += 4) {
            this.carried.push(this.fifoWord(address));
          }
        }
        this.current = this.start;
        this.startPending = false;
      }
      this.consume();
    } else if (offset === 12) {
      for (const [clear, set, flag] of [
        [1, 2, 1],
        [4, 8, 2],
        [16, 32, 4],
      ]) {
        if (value & clear!) {
          this.status &= ~flag!;
        }
        if (value & set!) {
          this.status |= flag!;
        }
      }
      this.consume();
    } else {
      throw new Vr4300Gap(
        'rdp-register',
        0,
        0x04100000 + offset,
        'This RDP register is read-only or unimplemented.',
      );
    }
  }

  private gap(kind: string, detail: string): never {
    throw new Vr4300Gap(kind, 0, this.current, detail);
  }

  private consume(): void {
    if ((this.status & 2) !== 0) {
      return;
    }
    if (this.held.length) {
      this.drainHeld();
    }
    if (this.current !== this.end && (this.status & 4) !== 0) {
      this.gap('rdp-flush', 'Flushing an active command range is not implemented.');
    }
    if (this.current > this.end) {
      this.gap('rdp-range', 'The RDP command range runs backwards; reset START before wrapping.');
    }
    while (this.current < this.end) {
      // Packet word `index`: first any words carried across a START reload,
      // then the FIFO from CURRENT.
      const carried = this.carried.length,
        word = (index: number) =>
          index < carried
            ? this.carried[index]!
            : this.fifoWord(this.current + (index - carried) * 4);
      const high = word(0),
        low = word(1);
      const opcode = (high >>> 24) & 63,
        bytes = rdpCommandBytes(opcode),
        fetched = bytes - carried * 4;
      // END can publish only part of a multiword packet. Keep CURRENT at
      // its header until the producer supplies the remaining words.
      if (this.end - this.current < fetched) {
        return;
      }
      for (let index = 2; index < bytes / 4; index++) {
        word(index);
      }
      const address = carried ? this.carriedAddress : this.current;
      if (opcode >= 8 && opcode <= 15) {
        this.beforeDraw?.({ address, opcode, bytes });
        this.drawTriangle(Array.from({ length: bytes / 4 }, (_, index) => word(index)));
      } else {
        if (opcode === 0x24 || opcode === 0x25) {
          this.beforeDraw?.({ address, opcode, bytes });
        }
        this.execute(high, low, bytes > 8 ? word(2) : 0, bytes > 8 ? word(3) : 0);
      }
      this.commands.push({ address, high, low });
      this.carried = [];
      this.current += fetched;
    }
  }

  private fifoWord(address: number): number {
    if (this.status & 1) {
      let value = 0;
      for (let i = 0; i < 4; i++) {
        value = (value << 8) | this.signalByte((address + i) & 0xfff);
      }
      return value >>> 0;
    }
    if (address + 4 > this.ramView.byteLength) {
      this.gap('rdp-range', 'RDP command bytes exceed installed RDRAM.');
    }
    return this.ramView.getUint32(address, false);
  }

  private execute(high: number, low: number, secondHigh = 0, secondLow = 0): void {
    const opcode = (high >>> 24) & 63;
    switch (opcode) {
      case 0: // RDP no-op.
      case 0x26: // Load, pipe and tile synchronization in the functional model.
      case 0x27:
      case 0x28:
        break;
      case 0x29: // FullSync is the DP completion event seen by the guest OS.
        this.fullSyncs++;
        this.interrupt();
        break;
      case 0x2f:
        this.modeHigh = high & 0xffffff;
        this.modeLow = low;
        this.texture.tlut = (high >>> 14) & 3;
        break;
      case 0x2d:
        if ((low & 0x02000000) !== 0) {
          this.gap('rdp-scissor', 'Interlaced (field) scissoring is not implemented.');
        }
        // Bounds are 10.2 fixed point. A pixel is inside when its left edge
        // and top line are at or past the lower bound and before the upper
        // one, so fractional bounds round up to whole pixels.
        this.scissor = {
          left: Math.ceil(((high >>> 12) & 4095) / 4),
          top: Math.ceil((high & 4095) / 4),
          right: Math.ceil(((low >>> 12) & 4095) / 4),
          bottom: Math.ceil((low & 4095) / 4),
        };
        this.updateClip();
        break;
      case 0x3f:
        this.colorImage = {
          format: (high >>> 21) & 7,
          size: (high >>> 19) & 3,
          width: (high & 1023) + 1,
          address: low & 0x3ffffff,
        };
        break;
      case 0x3d:
        this.texture.setImage(high, low);
        break;
      case 0x35:
        this.texture.setTile(high, low);
        break;
      case 0x32:
        this.texture.setSize(high, low);
        break;
      case 0x33:
        this.texture.loadBlock(high, low, this.ramView);
        break;
      case 0x30:
        this.texture.loadTlut(high, low, this.ramView);
        break;
      case 0x34:
        this.texture.loadTile(high, low, this.ramView);
        break;
      case 0x37:
        this.fillColor = low;
        break;
      case 0x36:
        this.fillRectangle(high, low);
        break;
      case 0x24:
      case 0x25:
        this.drawTextureRectangle(high, low, secondHigh, secondLow);
        break;
      case 0x3c: // Combine and depth-image state are retained for later drawing.
      case 0x3e:
      case 0x38: // Fog, blend, primitive/environment colors and primitive depth.
      case 0x39:
      case 0x3a:
      case 0x3b:
      case 0x2e:
        break;
      default:
        this.gap('rdp-command', `RDP command $${opcode.toString(16)} is not implemented.`);
    }
    this.stateWords[opcode * 2] = high;
    this.stateWords[opcode * 2 + 1] = low;
  }

  private drawTextureRectangle(
    high: number,
    low: number,
    coordinates: number,
    derivatives: number,
  ): void {
    const cycle = (this.modeHigh >>> 20) & 3;
    if (cycle === 3) {
      this.gap('rdp-texture-rectangle', 'A textured rectangle cannot use fill cycle.');
    }
    const left = ((low >>> 12) & 4095) / 4,
      top = (low & 4095) / 4;
    const right = ((high >>> 12) & 4095) / 4 + (cycle === 2 ? 1 : 0),
      bottom = (high & 4095) / 4 + (cycle === 2 ? 1 : 0);
    const tile = (low >>> 24) & 7,
      s = coordinates >> 16,
      t = (coordinates << 16) >> 16,
      ds = derivatives >> 16,
      dt = (derivatives << 16) >> 16;
    const flip = ((high >>> 24) & 63) === 0x25,
      span = this.span,
      writer = this.pixels.prepare(this, tile, cycle === 2);
    span.textured = true;
    span.depth = false;
    span.dz = 0;
    span.left = Math.max(this.clip.left, Math.ceil(left));
    span.right = Math.min(this.colorImage.width, this.clip.right, Math.ceil(right));
    for (
      let y = Math.max(this.clip.top, Math.ceil(top));
      y < Math.min(this.clip.bottom, Math.ceil(bottom));
      y++
    ) {
      span.y = y;
      for (let x = span.left; x < span.right; x++) {
        const offset = x * 8;
        span.coverage[x] = 8;
        span.values[offset] =
          span.values[offset + 1] =
          span.values[offset + 2] =
          span.values[offset + 3] =
            0;
        span.values[offset + 4] = s + ((flip ? y - top : x - left) * ds) / (cycle === 2 ? 128 : 32);
        span.values[offset + 5] = t + ((flip ? x - left : y - top) * dt) / 32;
        span.values[offset + 6] = 32768;
      }
      writer.write(span);
    }
  }

  /** Play tier: executes one non-triangle RDP command supplied directly by a
   * high-level microcode implementation, without an RDRAM command buffer. */
  submit(high: number, low: number, secondHigh = 0, secondLow = 0): void {
    if (this.status & 2 || this.held.length) {
      this.held.push([high, low, secondHigh, secondLow]);
      return;
    }
    this.execute(high, low, secondHigh, secondLow);
  }

  /** Play tier: draws a triangle whose coefficients a high-level microcode
   * implementation computed, through the same rasterizer and pixel pipeline. */
  submitTriangle(triangle: RdpTriangle): void {
    if (this.status & 2 || this.held.length) {
      this.held.push(triangle);
      return;
    }
    this.drawDecodedTriangle(triangle);
  }

  /** High-level submissions wait while the RDP is frozen (DPC status), as
   * FIFO commands do; they run in order when it thaws. */
  private drainHeld(): void {
    while (this.held.length && (this.status & 2) === 0) {
      const operation = this.held.shift()!;
      if (Array.isArray(operation)) {
        this.execute(operation[0]!, operation[1]!, operation[2]!, operation[3]!);
      } else {
        this.drawDecodedTriangle(operation as RdpTriangle);
      }
    }
  }

  private drawTriangle(words: number[]): void {
    this.drawDecodedTriangle(decodeRdpTriangle(words));
  }

  private drawDecodedTriangle(triangle: RdpTriangle): void {
    const cycle = (this.modeHigh >>> 20) & 3;
    if (cycle > 1) {
      this.gap('rdp-triangle-cycle', 'Triangles require a one- or two-cycle pixel pipeline.');
    }
    // Approximation: with texture LOD enabled (mipmap, detail or sharpen)
    // every pixel samples the triangle's base tile with an LOD fraction of
    // zero, which is exact only where the texture is magnified. Per-pixel
    // level selection from texel derivatives is not implemented.
    if (triangle.yh > triangle.ym || triangle.ym > triangle.yl) {
      this.gap('rdp-triangle-edges', 'Triangle Y edges are not ordered.');
    }
    const previous = this.pixels.written;
    const writer = this.pixels.prepare(this, triangle.tile);
    const fragments = rasterizeRdpSpans(
      triangle,
      this.clip,
      this.colorImage.width,
      (this.modeLow & 8) !== 0,
      this.span,
      (span) => writer.write(span),
    );
    this.triangles.push({
      address: this.current,
      opcode: triangle.opcode,
      tile: triangle.tile,
      fragments,
      written: this.pixels.written - previous,
    });
  }

  /** One- and two-cycle FillRectangle: an untextured rectangle through the
   * combiner and blender, with exclusive 10.2 lower-right edges like a
   * textured rectangle and no shade (shade inputs are zero). */
  private combinedRectangle(high: number, low: number): void {
    const left = ((low >>> 12) & 4095) / 4,
      top = (low & 4095) / 4,
      right = ((high >>> 12) & 4095) / 4,
      bottom = (high & 4095) / 4,
      span = this.span,
      writer = this.pixels.prepare(this, 0);
    span.textured = false;
    span.depth = false;
    span.dz = 0;
    span.left = Math.max(this.clip.left, Math.ceil(left));
    span.right = Math.min(this.colorImage.width, this.clip.right, Math.ceil(right));
    for (
      let y = Math.max(this.clip.top, Math.ceil(top));
      y < Math.min(this.clip.bottom, Math.ceil(bottom));
      y++
    ) {
      span.y = y;
      for (let x = span.left; x < span.right; x++) {
        span.coverage[x] = 8;
        span.values.fill(0, x * 8, x * 8 + 8);
      }
      writer.write(span);
    }
  }

  private fillRectangle(high: number, low: number): void {
    if (((this.modeHigh >>> 20) & 3) < 2) {
      this.combinedRectangle(high, low);
      return;
    }
    if (((this.modeHigh >>> 20) & 3) !== 3 || high & 0x3003 || low & 0x3003) {
      this.gap('rdp-fill-cycle', 'Only integer rectangles in fill cycle are implemented.');
    }
    const image = this.colorImage,
      scissor = this.clip;
    if (image.format !== 0 || image.size < 2) {
      this.gap('rdp-color-format', 'Fill output currently requires RGBA16 or RGBA32.');
    }
    const bytes = image.size === 2 ? 2 : 4;
    // Fill-cycle rectangle endpoints are inclusive; scissor endpoints are exclusive.
    const left = Math.max((low >>> 14) & 1023, scissor.left),
      top = Math.max((low >>> 2) & 1023, scissor.top),
      right = Math.min(((high >>> 14) & 1023) + 1, scissor.right, image.width),
      bottom = Math.min(((high >>> 2) & 1023) + 1, scissor.bottom);
    if (left >= right || top >= bottom) {
      return;
    }
    if (
      image.address % bytes !== 0 ||
      image.address + ((bottom - 1) * image.width + right) * bytes > this.ramView.byteLength
    ) {
      this.gap('rdp-framebuffer', 'The fill rectangle exceeds or misaligns its RDRAM color image.');
    }
    // Fill words alternate halves of the 32-bit fill color in 16-bit images.
    // Hidden coverage bits follow each written word's low bit.
    const ram = this.ramView,
      hidden = this.pixels.hidden,
      color = this.fillColor,
      even = color >>> 16,
      odd = color & 65535,
      evenHidden = even & 1 ? 3 : 0,
      oddHidden = odd & 1 ? 3 : 0,
      wideHidden = color & 1 ? 3 : 0;
    for (let y = top; y < bottom; y++) {
      const row = image.address + y * image.width * bytes;
      for (let x = left; x < right; x++) {
        const address = row + x * bytes;
        if (bytes === 2) {
          const second = (address & 2) !== 0;
          ram.setUint16(address, second ? odd : even, false);
          hidden[address >>> 1] = second ? oddHidden : evenHidden;
        } else {
          ram.setUint32(address, color, false);
          hidden[address >>> 1] = wideHidden;
          hidden[(address >>> 1) + 1] = wideHidden;
        }
      }
    }
    this.fills.push({
      format: image.format,
      size: image.size,
      width: image.width,
      address: image.address,
      left,
      top,
      right,
      bottom,
      color,
    });
  }

  /** Play tier: restrict drawing to rows [top, bottom). */
  setBand(top: number, bottom: number): void {
    this.band = { top, bottom };
    this.updateClip();
  }

  private updateClip(): void {
    this.clip = {
      left: this.scissor.left,
      top: Math.max(this.scissor.top, this.band.top),
      right: this.scissor.right,
      bottom: Math.min(this.scissor.bottom, this.band.bottom),
    };
  }

  snapshot() {
    return {
      start: this.start,
      end: this.end,
      current: this.current,
      status: this.status,
      startPending: this.startPending,
      carried: [...this.carried],
      carriedAddress: this.carriedAddress,
      stateWords: [...this.stateWords],
      commands: this.commands.map((command) => ({ ...command })),
      fills: this.fills.map((fill) => ({ ...fill })),
      colorImage: { ...this.colorImage },
      scissor: { ...this.scissor },
      modeHigh: this.modeHigh,
      modeLow: this.modeLow,
      fillColor: this.fillColor,
      fullSyncs: this.fullSyncs,
      texture: this.texture.snapshot(),
      pixels: this.pixels.snapshot(),
      triangles: this.triangles.map((triangle) => ({ ...triangle })),
      held: [...this.held],
    };
  }

  restore(state: ReturnType<N64Display['snapshot']>): void {
    this.start = state.start;
    this.end = state.end;
    this.current = state.current;
    this.status = state.status;
    this.startPending = state.startPending;
    this.carried = [...(state.carried ?? [])];
    this.carriedAddress = state.carriedAddress ?? 0;
    this.stateWords.set(state.stateWords);
    this.commands.length = 0;
    for (const command of state.commands) {
      this.commands.push({ ...command });
    }
    this.fills.length = 0;
    for (const fill of state.fills) {
      this.fills.push({ ...fill });
    }
    this.colorImage = { ...state.colorImage };
    this.scissor = { ...state.scissor };
    this.updateClip();
    this.modeHigh = state.modeHigh;
    this.modeLow = state.modeLow;
    this.fillColor = state.fillColor;
    this.fullSyncs = state.fullSyncs;
    this.texture.restore(state.texture);
    this.pixels.restore(state.pixels);
    this.triangles.length = 0;
    for (const triangle of state.triangles) {
      this.triangles.push({ ...triangle });
    }
    this.held = [...(state.held ?? [])];
  }
}
