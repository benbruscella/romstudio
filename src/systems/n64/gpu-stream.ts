import type { N64Display } from './display.js';
import type { RdpSink } from './fast3d.js';
import type { RdpTriangle } from './rdp-triangle.js';

/**
 * Play tier (GPU): compact transferable representation of one graphics task's
 * RDP commands, sub-pixel floating-point triangle vertices, and RDRAM texture
 * snapshots for the WebGL2 "RT64-lite" renderer on the page thread.
 *
 * Each vertex has 10 float32 attributes:
 *   [px, py, pz, invW, r, g, b, a, s, t]
 * where (px, py) are floating-point N64 screen coordinates (not quantized to
 * 320x240 quarter-pixels), pz is in [0, 32768], invW = 1 / w (or 1 for affine),
 * (r, g, b, a) are in [0, 255], and (s, t) are in N64 10.5 fixed-point units.
 */
export interface GpuFrame {
  /** Stream of tagged int32 records (GPU_OP_COMMAND, GPU_OP_TRIANGLES, GPU_OP_LOAD). */
  commands: Int32Array;
  /** Packed float32 vertices (10 floats per vertex, 3 vertices per triangle). */
  vertices: Float32Array;
  /** Snapshot of RDRAM bytes referenced by texture loads in this task. */
  bytes: Uint8Array;
  /** True when the task contains an RDP FullSync (frame boundary). */
  fullSync: boolean;
}

export const GPU_OP_COMMAND = 1;
export const GPU_OP_TRIANGLES = 2;
export const GPU_OP_LOAD = 3;
export const GPU_VERTEX_FLOATS = 10;

/** Bit flags attached to each GPU triangle batch. */
export const GPU_TRI_SHADE = 1;
export const GPU_TRI_TEXTURE = 2;
export const GPU_TRI_DEPTH = 4;
export const GPU_TRI_PERSPECTIVE = 8;
/** True when the active projection matrix is 3D perspective (eligible for true 16:9 widescreen). */
export const GPU_TRI_PROJECTION_3D = 16;

export interface GpuTriangleVertex {
  readonly px: number;
  readonly py: number;
  readonly pz: number;
  readonly invW: number;
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
  readonly s: number;
  readonly t: number;
}

/** Captures Fast3D/F3DEX/F3DEX2 output directly as GPU vertices + RDP state commands
 * for zero-stall WebGL2 rendering without intermediate CPU scanline conversion. */
export class GpuStreamSink implements RdpSink {
  private commands = new Int32Array(1 << 14);
  private commandCount = 0;
  private vertices = new Float32Array(1 << 16);
  private vertexCount = 0;
  private bytes = new Uint8Array(1 << 16);
  private byteCount = 0;
  private fullSync = false;
  /** Active batch header index in `this.commands` if consecutive triangles share state. */
  private openBatchIndex = -1;
  private openBatchTile = -1;
  private openBatchFlags = -1;
  /** Drawn color images tracked so RDRAM texture snapshots skip GPU-owned targets. */
  private readonly drawn: { address: number; row: number; rows: number }[] = [];
  private current: { address: number; row: number; rows: number } | undefined;

  constructor(
    private readonly ram: Uint8Array,
    private readonly display: N64Display,
    private readonly send: (frame: GpuFrame) => void,
  ) {}

  private reserveCommands(count: number): void {
    if (this.commandCount + count > this.commands.length) {
      const grown = new Int32Array(Math.max(this.commands.length * 2, this.commandCount + count));
      grown.set(this.commands.subarray(0, this.commandCount));
      this.commands = grown;
    }
  }

  private reserveVertices(floats: number): void {
    if (this.vertexCount + floats > this.vertices.length) {
      const grown = new Float32Array(Math.max(this.vertices.length * 2, this.vertexCount + floats));
      grown.set(this.vertices.subarray(0, this.vertexCount));
      this.vertices = grown;
    }
  }

  private closeBatch(): void {
    this.openBatchIndex = -1;
  }

  command(high: number, low: number, secondHigh: number, secondLow: number): void {
    this.closeBatch();
    const opcode = (high >>> 24) & 63;
    if (opcode === 0x3f) {
      const address = low & 0xffffff,
        row = (((high & 0x3ff) + 1) * (1 << ((high >>> 19) & 3))) / 2;
      this.current = this.drawn.find((image) => image.address === address && image.row === row);
      if (!this.current) {
        this.current = { address, row, rows: 0 };
        this.drawn.push(this.current);
      }
    } else if (opcode === 0x2d && this.current) {
      this.current.rows = Math.max(this.current.rows, Math.ceil((low & 0xfff) / 4));
    }
    this.reserveCommands(5);
    const c = this.commands;
    c[this.commandCount++] = GPU_OP_COMMAND;
    c[this.commandCount++] = high | 0;
    c[this.commandCount++] = low | 0;
    c[this.commandCount++] = secondHigh | 0;
    c[this.commandCount++] = secondLow | 0;
    if (opcode === 0x29) {
      this.fullSync = true;
      this.display.submit(high, low, 0, 0);
    }
  }

  /** Unused when `gpuTriangle` is provided; kept to satisfy `RdpSink`. */
  triangle(_triangle: RdpTriangle): void {}

  /** Appends one sub-pixel GPU triangle, coalescing consecutive triangles that
   * share the same tile and geometry flags into one draw batch. */
  gpuTriangle(
    tile: number,
    flags: number,
    v0: GpuTriangleVertex,
    v1: GpuTriangleVertex,
    v2: GpuTriangleVertex,
  ): void {
    if (this.openBatchIndex >= 0 && this.openBatchTile === tile && this.openBatchFlags === flags) {
      // Increment vertex count in open batch header: [OP, tile, flags, firstVertex, vertexCount].
      this.commands[this.openBatchIndex + 4] = (this.commands[this.openBatchIndex + 4] ?? 0) + 3;
    } else {
      this.reserveCommands(5);
      this.openBatchIndex = this.commandCount;
      this.openBatchTile = tile;
      this.openBatchFlags = flags;
      const c = this.commands;
      c[this.commandCount++] = GPU_OP_TRIANGLES;
      c[this.commandCount++] = tile;
      c[this.commandCount++] = flags;
      c[this.commandCount++] = this.vertexCount / GPU_VERTEX_FLOATS;
      c[this.commandCount++] = 3;
    }
    this.reserveVertices(GPU_VERTEX_FLOATS * 3);
    const out = this.vertices;
    let o = this.vertexCount;
    for (const v of [v0, v1, v2]) {
      out[o++] = v.px;
      out[o++] = v.py;
      out[o++] = v.pz;
      out[o++] = v.invW;
      out[o++] = v.r;
      out[o++] = v.g;
      out[o++] = v.b;
      out[o++] = v.a;
      out[o++] = v.s;
      out[o++] = v.t;
    }
    this.vertexCount = o;
  }

  load(address: number, bytes: number): void {
    this.closeBatch();
    for (const image of this.drawn) {
      const start = image.address,
        end = start + image.row * image.rows;
      if (address < end && address + bytes > start) {
        if (address < start) {
          this.load(address, start - address);
        }
        if (address + bytes > end) {
          this.load(end, address + bytes - end);
        }
        return;
      }
    }
    if (this.byteCount + bytes > this.bytes.length) {
      const grown = new Uint8Array(Math.max(this.bytes.length * 2, this.byteCount + bytes));
      grown.set(this.bytes.subarray(0, this.byteCount));
      this.bytes = grown;
    }
    this.bytes.set(this.ram.subarray(address, address + bytes), this.byteCount);
    this.reserveCommands(4);
    const c = this.commands;
    c[this.commandCount++] = GPU_OP_LOAD;
    c[this.commandCount++] = address;
    c[this.commandCount++] = bytes;
    c[this.commandCount++] = this.byteCount;
    this.byteCount += bytes;
  }

  finish(): void {
    this.closeBatch();
    if (this.commandCount === 0) {
      return;
    }
    const frame: GpuFrame = {
      commands: this.commands.slice(0, this.commandCount),
      vertices: this.vertices.slice(0, this.vertexCount),
      bytes: this.bytes.slice(0, this.byteCount),
      fullSync: this.fullSync,
    };
    this.commandCount = 0;
    this.vertexCount = 0;
    this.byteCount = 0;
    this.fullSync = false;
    this.send(frame);
  }
}
