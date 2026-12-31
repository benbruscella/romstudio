import type { N64Display } from './display.js';
import type { RdpPlane, RdpTriangle } from './rdp-triangle.js';
import {
  GPU_TRI_DEPTH,
  GPU_TRI_PERSPECTIVE,
  GPU_TRI_PROJECTION_3D,
  GPU_TRI_SHADE,
  GPU_TRI_TEXTURE,
  type GpuTriangleVertex,
} from './gpu-stream.js';

/**
 * Play tier: a high-level implementation of the Fast3D graphics microcode.
 *
 * The reference tier runs the cartridge's original RSP instructions. This
 * file is ROM Studio's own TypeScript account of the documented Fast3D
 * display-list commands, used only by Play and only for the exact microcode
 * identified below. It transforms vertices, lights them, clips against the
 * near plane and sends triangles to the same software RDP. It encodes no game
 * rules. Any command it does not implement makes the whole task fall back to
 * the original microcode before any output is drawn.
 *
 * References: original command fields in n64decomp/sm64 include/PR/gbi.h;
 * SGI RDP Command Summary (triangle coefficients); SGI N64 programming
 * manual (matrices, lights, fog and texture generation).
 */

/** A graphics microcode this file implements, identified by FNV-1a hashes
 * of the exact text (IMEM) and data (DMEM) images that a task loads.
 * `dialect` selects the display-list encoding: Fast3D, or F3DEX2 (gbi.h
 * with F3DEX_GBI_2). */
export interface GraphicsMicrocode {
  readonly name: string;
  readonly dialect: 'fast3d' | 'f3dex' | 'f3dex2';
  /** F3DEX.NoN omits near-plane clipping (clamping behind-near Z instead). */
  readonly noNearClip?: boolean;
  /** F3DLP.Rej / F3DLX.Rej reject triangles outside the guard box instead of clipping. */
  readonly reject?: boolean;
  /** F3DLP.Rej omits perspective-corrected texture interpolation. */
  readonly noPerspective?: boolean;
  /** Vertex buffer capacity (defaults to 16 for Fast3D, 32 for F3DEX/F3DEX2). */
  readonly slots?: number;
  readonly textBytes: number;
  readonly text: number;
  readonly dataBytes: number;
  readonly data: number;
  /** RSP instructions a task takes on the original microcode, estimated
   * from its work: constant + per command + per vertex + per drawn triangle.
   * Absent: the task completes when it starts. */
  readonly cost?: readonly [number, number, number, number];
}

/** Fast3D "RSP SW Version: 2.0D, 04-01-96" (Super Mario 64). */
export const fast3dMicrocode: GraphicsMicrocode = {
  name: 'Fast3D 2.0D',
  dialect: 'fast3d',
  textBytes: 0x1000,
  text: 0xe8812872,
  dataBytes: 0x800,
  data: 0xc5a5d5a5,
};

/** "RSP Gfx ucode F3DEX.NoN     1.21 Yoshitaka Yasumoto Nintendo." (Quake 64). */
export const f3dexNonMicrocode: GraphicsMicrocode = {
  name: 'F3DEX.NoN 1.21',
  dialect: 'f3dex',
  noNearClip: true,
  textBytes: 0x1000,
  text: 0x8ea38ce6,
  dataBytes: 0x800,
  data: 0xd733f953,
};

/** "RSP Gfx ucode F3DLP.Rej     1.21 Yoshitaka Yasumoto Nintendo." (Quake 64). */
export const f3dlpRejMicrocode: GraphicsMicrocode = {
  name: 'F3DLP.Rej 1.21',
  dialect: 'f3dex',
  slots: 80,
  reject: true,
  noPerspective: true,
  textBytes: 0x1000,
  text: 0xfee6bf7e,
  dataBytes: 0x800,
  data: 0xa1200a56,
};

/** "RSP Gfx ucode F3DEX fifo 2.07 Yoshitaka Yasumoto 1998" (Donkey Kong 64). */
export const f3dex2Microcode: GraphicsMicrocode = {
  name: 'F3DEX2 fifo 2.07',
  dialect: 'f3dex2',
  textBytes: 0x1000,
  text: 0xde704b14,
  dataBytes: 0x800,
  data: 0x786c0384,
  // Fitted to 533 unyielded DK64 intro tasks run on the microcode
  // (median error 10%, p90 17%, total within 0.1%).
  cost: [12604, 39, 160, 31],
};

export function fnv1a(bytes: Uint8Array, offset: number, length: number): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < length; i++) {
    hash ^= bytes[offset + i]!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

class Fast3dUnsupported extends Error {}

const geometryZBuffer = 0x1,
  geometryShade = 0x4,
  geometrySmooth = 0x200,
  geometryCullFront = 0x1000,
  geometryCullBack = 0x2000,
  geometryFog = 0x10000,
  geometryLighting = 0x20000,
  geometryTextureGen = 0x40000,
  geometryTextureGenLinear = 0x80000;

// Vertex attributes: clip-space position, then color and texture coordinates.
const X = 0,
  Y = 1,
  Z = 2,
  W = 3,
  R = 4,
  G = 5,
  B = 6,
  A = 7,
  S = 8,
  T = 9,
  attributes = 10;

// Projected polygon attributes for triangle setup.
const PX = 0,
  PY = 1,
  PZ = 2,
  PR = 3,
  PG = 4,
  PB = 5,
  PA = 6,
  PS = 7,
  PT = 8,
  PW = 9,
  projected = 10;

// Fast3D keeps ten display-list returns and ten matrices; F3DEX/F3DEX2 eighteen
// returns, and F3DEX2 keeps a matrix stack in RDRAM bounded here at 32.
const displayListDepth = 10,
  f3dex2DisplayListDepth = 18;

/** F3DEX2 geometry-mode bits as the Fast3D bits this file tests. LOD and
 * clipping flags change nothing here; clipping always runs. */
function fromF3dex2Geometry(bits: number): number {
  return (
    (bits & (geometryZBuffer | geometryShade)) |
    (bits & 0x200 ? geometryCullFront : 0) |
    (bits & 0x400 ? geometryCullBack : 0) |
    (bits & (geometryFog | geometryLighting | geometryTextureGen | geometryTextureGenLinear)) |
    (bits & 0x200000 ? geometrySmooth : 0)
  );
}

/** Where a completed task's RDP work goes: the same thread's display, or a
 * stream for a parallel RDP worker. `load` names the RDRAM bytes that the
 * following texture-load command reads, so a stream can carry a snapshot. */
export interface RdpSink {
  command(high: number, low: number, secondHigh: number, secondLow: number): void;
  triangle(triangle: RdpTriangle): void;
  /** Optional GPU fast path: receives sub-pixel floating-point triangle vertices directly. */
  gpuTriangle?(
    tile: number,
    flags: number,
    v0: GpuTriangleVertex,
    v1: GpuTriangleVertex,
    v2: GpuTriangleVertex,
  ): void;
  load(address: number, bytes: number): void;
  finish(): void;
}

/** Dynamic Play-tier GPU options shared across microcode interpreters. */
export interface Fast3dGpuOptions {
  /** When true, widen 3D perspective projections to true 16:9 (4/3 wider horizontal FOV). */
  widescreen: boolean;
}

/** Draws synchronously on the display that shares the machine's RDRAM. */
export class DisplaySink implements RdpSink {
  constructor(private readonly display: N64Display) {}
  command(high: number, low: number, secondHigh: number, secondLow: number): void {
    this.display.submit(high, low, secondHigh, secondLow);
  }
  triangle(triangle: RdpTriangle): void {
    this.display.submitTriangle(triangle);
  }
  load(): void {}
  finish(): void {}
}

class TextureLoad {
  constructor(
    readonly address: number,
    readonly bytes: number,
  ) {}
}

class GpuTriangleOp {
  constructor(
    readonly tile: number,
    readonly flags: number,
    readonly v0: GpuTriangleVertex,
    readonly v1: GpuTriangleVertex,
    readonly v2: GpuTriangleVertex,
  ) {}
}

type RdpOperation = RdpTriangle | GpuTriangleOp | TextureLoad | readonly number[];

const texelBits = [4, 8, 16, 32];

export class Fast3dTasks {
  /** Host observations; excluded from architectural checkpoints. */
  readonly stats = { tasks: 0, fallbacks: 0, triangles: 0, lastFallback: '' };
  /** The last task's work, for a duration estimate: display-list commands,
   * vertices loaded, triangles requested and triangles drawn. */
  readonly work = { commands: 0, vertices: 0, requested: 0, drawn: 0 };
  private readonly view: DataView;
  private readonly segments = new Uint32Array(16);
  private readonly modelview = new Float64Array(16);
  private readonly stack = new Float64Array(16 * 32);
  private stackDepth = 0;
  private readonly projection = new Float64Array(16);
  private readonly combined = new Float64Array(16);
  private combinedDirty = true;
  private readonly loaded = new Float64Array(16);
  private readonly product = new Float64Array(16);
  private readonly viewportScale = new Float64Array(3);
  private readonly viewportTranslate = new Float64Array(3);
  private geometry = 0;
  private otherHigh = 0x080cff;
  private otherLow = 0;
  private textureOn = false;
  private textureTile = 0;
  private textureLevel = 0;
  private textureScaleS = 0;
  private textureScaleT = 0;
  private lightCount = 0;
  private readonly lightColor = new Float64Array(8 * 3);
  private readonly lightDirection = new Float64Array(8 * 3);
  private readonly lookAt = new Float64Array(6);
  private readonly modelLight = new Float64Array(8 * 3);
  private readonly modelLookAt = new Float64Array(6);
  private lightsDirty = true;
  private fogMultiplier = 0;
  private fogOffset = 0;
  private readonly vertices: Float64Array;
  /** F3DEX2: the geometry word in its own encoding, and RDPHALF_1. */
  private geometryRaw = 0;
  private rdpHalf1 = 0;
  private readonly polygon = new Float64Array(10 * attributes);
  private readonly clipped = new Float64Array(10 * attributes);
  private readonly screen = new Float64Array(10 * projected);
  /** G_MW_CLIP guard-band ratio applied to the X and Y planes. */
  private clipRatio = 1;
  /** The polygon buffer that holds the last clipping result. */
  private clippedSource = this.polygon;
  private readonly operations: RdpOperation[] = [];
  private imageSize = 0;
  private imageWidth = 1;
  private imageAddress = 0;

  private readonly slots: number;
  private readonly matrixDepth: number;
  private perspective3D = false;

  constructor(
    private readonly ram: Uint8Array,
    private readonly sink: RdpSink,
    private readonly microcode: GraphicsMicrocode = fast3dMicrocode,
    private readonly gpuOptions?: Fast3dGpuOptions,
  ) {
    this.view = new DataView(ram.buffer, ram.byteOffset, ram.byteLength);
    this.slots = microcode.slots ?? (microcode.dialect === 'fast3d' ? 16 : 32);
    this.vertices = new Float64Array(this.slots * attributes);
    this.matrixDepth = microcode.dialect === 'f3dex2' ? 32 : 10;
  }

  /** True when the OSTask in DMEM is a fresh graphics task for the
   * recognized microcode's text and data images. Resumed (yielded) tasks keep
   * their saved microcode state, so they stay on the original instructions. */
  recognizes(dmem: DataView): boolean {
    const type = dmem.getUint32(0xfc0, false),
      flags = dmem.getUint32(0xfc4, false),
      text = dmem.getUint32(0xfd0, false) & 0x1fffffff,
      textBytes = dmem.getUint32(0xfd4, false),
      data = dmem.getUint32(0xfd8, false) & 0x1fffffff,
      dataBytes = dmem.getUint32(0xfdc, false);
    if (type !== 1 || (flags & 1) !== 0) {
      return false;
    }
    const microcode = this.microcode;
    if (textBytes !== microcode.textBytes || dataBytes !== microcode.dataBytes) {
      return false;
    }
    if (text + textBytes > this.ram.length || data + dataBytes > this.ram.length) {
      return false;
    }
    return (
      fnv1a(this.ram, text, textBytes) === microcode.text &&
      fnv1a(this.ram, data, dataBytes) === microcode.data
    );
  }

  /** Runs a whole recognized graphics task. Returns false, having drawn
   * nothing, when the task must run on the original microcode instead. */
  run(dmem: DataView): boolean {
    return this.recognizes(dmem) && this.runList(dmem.getUint32(0xff0, false) & 0xffffff);
  }

  /** Interprets a recognized task now and returns its RDP output for later,
   * with the CPU ticks the microcode would take (RSP at 2/3 of the CPU clock).
   * The caller commits the output when that time has passed. */
  start(dmem: DataView): { ticks: number; complete: () => void } | false {
    if (!this.recognizes(dmem) || !this.prepare(dmem.getUint32(0xff0, false) & 0xffffff)) {
      return false;
    }
    const cost = this.microcode.cost,
      w = this.work,
      instructions = cost
        ? cost[0] + cost[1] * w.commands + cost[2] * w.vertices + cost[3] * w.drawn
        : 0;
    return { ticks: Math.ceil(instructions * 1.5), complete: () => this.commit() };
  }

  /** Interprets one task's display list from its RDRAM address. Output
   * reaches the sink only when the whole list succeeds. */
  runList(start: number): boolean {
    if (!this.prepare(start)) {
      return false;
    }
    this.commit();
    return true;
  }

  private prepare(start: number): boolean {
    this.reset();
    this.operations.length = 0;
    try {
      this.interpret(start);
    } catch (error) {
      this.operations.length = 0;
      if (error instanceof Fast3dUnsupported) {
        this.stats.fallbacks++;
        this.stats.lastFallback = error.message;
        return false;
      }
      throw error;
    }
    return true;
  }

  private commit(): void {
    const sink = this.sink;
    for (const operation of this.operations) {
      if (operation instanceof TextureLoad) {
        sink.load(operation.address, operation.bytes);
      } else if (operation instanceof GpuTriangleOp) {
        sink.gpuTriangle?.(
          operation.tile,
          operation.flags,
          operation.v0,
          operation.v1,
          operation.v2,
        );
      } else if ('opcode' in operation) {
        sink.triangle(operation);
      } else {
        sink.command(operation[0]!, operation[1]!, operation[2] ?? 0, operation[3] ?? 0);
      }
    }
    this.operations.length = 0;
    sink.finish();
    this.stats.tasks++;
  }

  /** Each task reloads the microcode's DMEM image, so its state starts from
   * the data image defaults: other modes $EF080CFF/$00000000, empty segments. */
  private reset(): void {
    this.work.commands = this.work.vertices = this.work.requested = this.work.drawn = 0;
    this.segments.fill(0);
    identity(this.modelview);
    identity(this.projection);
    this.stackDepth = 0;
    this.combinedDirty = true;
    this.perspective3D = false;
    this.viewportScale.fill(0);
    this.viewportTranslate.fill(0);
    this.geometry = 0;
    this.geometryRaw = 0;
    this.rdpHalf1 = 0;
    this.clipRatio = 1;
    this.otherHigh = 0x080cff;
    this.otherLow = 0;
    this.textureOn = false;
    this.textureTile = 0;
    this.textureLevel = 0;
    this.textureScaleS = 0;
    this.textureScaleT = 0;
    this.lightCount = 0;
    this.lightColor.fill(0);
    this.lightDirection.fill(0);
    this.lookAt.fill(0);
    this.lightsDirty = true;
    this.fogMultiplier = 0;
    this.fogOffset = 0;
    this.vertices.fill(0);
  }

  private unsupported(detail: string): never {
    throw new Fast3dUnsupported(detail);
  }

  private address(segmented: number): number {
    return (this.segments[(segmented >>> 24) & 15]! + (segmented & 0xffffff)) & 0xffffff;
  }

  private checkRange(address: number, bytes: number): void {
    if (address + bytes > this.ram.length) {
      this.unsupported('A display-list address exceeds installed RDRAM.');
    }
  }

  private interpret(start: number): void {
    if (this.microcode.dialect === 'f3dex2') {
      this.interpretF3dex2(start);
      return;
    }
    const view = this.view,
      f3dex = this.microcode.dialect === 'f3dex',
      stackLimit = f3dex ? f3dex2DisplayListDepth : displayListDepth,
      returns = new Uint32Array(stackLimit);
    let depth = 0,
      pc = start,
      budget = 4000000;
    for (;;) {
      if (--budget < 0) {
        this.unsupported('The display list did not end.');
      }
      this.checkRange(pc, 8);
      const w0 = view.getUint32(pc, false),
        w1 = view.getUint32(pc + 4, false),
        opcode = w0 >>> 24;
      pc += 8;
      this.work.commands++;
      switch (opcode) {
        case 0x00: // G_SPNOOP
          break;
        case 0x01: // G_MTX
          this.matrix((w0 >>> 16) & 0xff, w1);
          break;
        case 0x03: // G_MOVEMEM
          this.moveMemory(w0, w1);
          break;
        case 0x04: // G_VTX
          if (f3dex) {
            this.loadVertices((w0 >>> 10) & 0x3f, ((w0 >>> 16) & 0xff) / 2, w1);
          } else {
            this.loadVertices(((w0 >>> 20) & 15) + 1, (w0 >>> 16) & 15, w1);
          }
          break;
        case 0x06: {
          // G_DL: push unless the branch flag is set.
          const target = this.address(w1);
          if (((w0 >>> 16) & 0xff) === 0) {
            if (depth >= stackLimit) {
              this.unsupported('Display-list nesting exceeds the microcode stack.');
            }
            returns[depth++] = pc;
          }
          pc = target;
          break;
        }
        case 0xb0: // F3DEX G_BRANCH_Z
          if (!f3dex) {
            this.unsupported('Fast3D command $b0 is not implemented.');
          }
          if (this.nearerThan((w0 & 0xfff) / 2, w1 | 0)) {
            pc = this.address(this.rdpHalf1);
          }
          break;
        case 0xb1: // F3DEX G_TRI2
          if (!f3dex) {
            this.unsupported('Fast3D command $b1 is not implemented.');
          }
          this.triangle(((w0 >>> 16) & 0xff) / 2, ((w0 >>> 8) & 0xff) / 2, (w0 & 0xff) / 2, 0);
          this.triangle(((w1 >>> 16) & 0xff) / 2, ((w1 >>> 8) & 0xff) / 2, (w1 & 0xff) / 2, 0);
          break;
        case 0xb2: // F3DEX G_MODIFYVTX
          if (!f3dex) {
            this.unsupported('Fast3D command $b2 is not implemented.');
          }
          this.modifyVertex((w0 >>> 16) & 0xff, (w0 & 0xffff) / 2, w1);
          break;
        case 0xb3: // G_RDPHALF_2
          break;
        case 0xb4: // G_RDPHALF_1 (texture-rectangle words and F3DEX G_BRANCH_Z target)
          this.rdpHalf1 = w1;
          break;
        case 0xb5: {
          // F3DEX G_QUAD
          if (!f3dex) {
            this.unsupported('Fast3D command $b5 is not implemented.');
          }
          const v0 = (w1 >>> 24) / 2,
            v1 = ((w1 >>> 16) & 0xff) / 2,
            v2 = ((w1 >>> 8) & 0xff) / 2,
            v3 = (w1 & 0xff) / 2;
          this.triangle(v0, v1, v2, 0);
          this.triangle(v0, v2, v3, 0);
          break;
        }
        case 0xb6: // G_CLEARGEOMETRYMODE
          this.geometry &= ~w1;
          break;
        case 0xb7: // G_SETGEOMETRYMODE
          this.geometry |= w1;
          break;
        case 0xb8: // G_ENDDL
          if (depth === 0) {
            return;
          }
          pc = returns[--depth]!;
          break;
        case 0xb9: // G_SETOTHERMODE_L
        case 0xba: // G_SETOTHERMODE_H
          this.otherMode(opcode, w0, w1);
          break;
        case 0xbb: // G_TEXTURE
          this.textureScaleS = (w1 >>> 16) / 65536;
          this.textureScaleT = (w1 & 0xffff) / 65536;
          this.textureLevel = (w0 >>> 11) & 7;
          this.textureTile = (w0 >>> 8) & 7;
          this.textureOn = (w0 & 0xff) !== 0;
          break;
        case 0xbc: // G_MOVEWORD
          this.moveWord(w0, w1);
          break;
        case 0xbd: // G_POPMTX (modelview)
          if (this.stackDepth > 0) {
            this.stackDepth--;
            this.modelview.set(
              this.stack.subarray(this.stackDepth * 16, this.stackDepth * 16 + 16),
            );
            this.combinedDirty = true;
            this.lightsDirty = true;
          }
          break;
        case 0xbe: {
          // G_CULLDL
          const first = f3dex ? (w0 & 0xffff) / 2 : (w0 & 0xffff) / 40,
            last = f3dex ? (w1 & 0xffff) / 2 : w1 / 40;
          if (this.culled(first, last)) {
            if (depth === 0) {
              return;
            }
            pc = returns[--depth]!;
          }
          break;
        }
        case 0xbf: {
          // G_TRI1: Fast3D uses indices × 10 + flat index; F3DEX uses indices × 2.
          const scale = f3dex ? 2 : 10,
            a = ((w1 >>> 16) & 0xff) / scale,
            b = ((w1 >>> 8) & 0xff) / scale,
            c = (w1 & 0xff) / scale;
          this.triangle(a, b, c, f3dex ? 0 : w1 >>> 24);
          break;
        }
        case 0xe4: // G_TEXRECT and G_TEXRECTFLIP, followed by RDPHALF_1/2.
        case 0xe5: {
          this.checkRange(pc, 16);
          if (view.getUint8(pc) !== 0xb4 || view.getUint8(pc + 8) !== 0xb3) {
            this.unsupported('A texture rectangle lacks its RDPHALF words.');
          }
          this.operations.push([
            w0,
            w1,
            view.getUint32(pc + 4, false),
            view.getUint32(pc + 12, false),
          ]);
          pc += 16;
          break;
        }
        case 0xef: // RDP SetOtherMode updates the microcode's copy too.
          this.otherHigh = w0 & 0xffffff;
          this.otherLow = w1;
          this.operations.push([w0, w1]);
          break;
        case 0xfd: // SetTextureImage, SetDepthImage, SetColorImage use segments.
        case 0xfe:
        case 0xff: {
          const address = this.address(w1);
          if (opcode === 0xfd) {
            this.imageSize = (w0 >>> 19) & 3;
            this.imageWidth = (w0 & 1023) + 1;
            this.imageAddress = address;
          }
          this.operations.push([w0, address]);
          break;
        }
        case 0xf0: // LoadTLUT, LoadBlock and LoadTile read the texture image.
        case 0xf3:
        case 0xf4:
          this.textureLoad(opcode, w0, w1);
          this.operations.push([w0, w1]);
          break;
        default:
          if (opcode >= 0xe6) {
            this.operations.push([w0, w1]);
            break;
          }
          this.unsupported(`Fast3D command $${opcode.toString(16)} is not implemented.`);
      }
    }
  }

  /** The F3DEX2 display-list encoding (gbi.h with F3DEX_GBI_2). */
  private interpretF3dex2(start: number): void {
    const view = this.view,
      returns = new Uint32Array(f3dex2DisplayListDepth);
    let depth = 0,
      pc = start,
      budget = 4000000;
    const triangle = (word: number) =>
      this.triangle(((word >>> 16) & 0xff) / 2, ((word >>> 8) & 0xff) / 2, (word & 0xff) / 2, 0);
    const end = (): boolean => {
      if (depth === 0) {
        return true;
      }
      pc = returns[--depth]!;
      return false;
    };
    for (;;) {
      if (--budget < 0) {
        this.unsupported('The display list did not end.');
      }
      this.checkRange(pc, 8);
      const w0 = view.getUint32(pc, false),
        w1 = view.getUint32(pc + 4, false),
        opcode = w0 >>> 24;
      pc += 8;
      this.work.commands++;
      switch (opcode) {
        case 0x00: // G_SPNOOP
          break;
        case 0x01: {
          // G_VTX: count in bits 12-19, (first + count) × 2 in bits 1-7.
          const count = (w0 >>> 12) & 0xff,
            last = (w0 >>> 1) & 0x7f;
          this.loadVertices(count, last - count, w1);
          break;
        }
        case 0x02: // G_MODIFYVTX: where, vertex index × 2; w1 the value.
          this.modifyVertex((w0 >>> 16) & 0xff, (w0 & 0xffff) / 2, w1);
          break;
        case 0x03: // G_CULLDL: vertex indices × 2.
          if (this.culled((w0 & 0xffff) / 2, (w1 & 0xffff) / 2) && end()) {
            return;
          }
          break;
        case 0x04: // G_BRANCH_Z: branch to RDPHALF_1 when the vertex is nearer.
          if (this.nearerThan((w0 & 0xfff) / 2, w1 | 0)) {
            pc = this.address(this.rdpHalf1);
          }
          break;
        case 0x05: // G_TRI1
          triangle(w0);
          break;
        case 0x06: // G_TRI2
        case 0x07: // G_QUAD, sent as two triangles
          triangle(w0);
          triangle(w1);
          break;
        case 0xd7: // G_TEXTURE
          this.textureScaleS = (w1 >>> 16) / 65536;
          this.textureScaleT = (w1 & 0xffff) / 65536;
          this.textureLevel = (w0 >>> 11) & 7;
          this.textureTile = (w0 >>> 8) & 7;
          this.textureOn = ((w0 >>> 1) & 0x7f) !== 0;
          break;
        case 0xd8: // G_POPMTX: w1 bytes of 64-byte matrices.
          for (let count = w1 >>> 6; count > 0 && this.stackDepth > 0; count--) {
            this.stackDepth--;
            this.modelview.set(
              this.stack.subarray(this.stackDepth * 16, this.stackDepth * 16 + 16),
            );
            this.combinedDirty = true;
            this.lightsDirty = true;
          }
          break;
        case 0xd9: // G_GEOMETRYMODE: keep the bits in w0, then set w1.
          this.geometryRaw = ((this.geometryRaw & (w0 | 0xff000000)) | w1) >>> 0;
          this.geometry = fromF3dex2Geometry(this.geometryRaw);
          break;
        case 0xda: {
          // G_MTX: parameters XOR G_MTX_PUSH; push 1, load 2, projection 4.
          const p = (w0 & 0xff) ^ 1;
          this.matrix((p & 4 ? 1 : 0) | (p & 2) | (p & 1 ? 4 : 0), w1);
          break;
        }
        case 0xdb: // G_MOVEWORD
          this.moveWordF3dex2((w0 >>> 16) & 0xff, w0 & 0xffff, w1);
          break;
        case 0xdc: // G_MOVEMEM
          this.moveMemoryF3dex2(w0, w1);
          break;
        case 0xde: {
          // G_DL: push unless the branch flag is set.
          const target = this.address(w1);
          if (((w0 >>> 16) & 0xff) === 0) {
            if (depth >= f3dex2DisplayListDepth) {
              this.unsupported('Display-list nesting exceeds the microcode stack.');
            }
            returns[depth++] = pc;
          }
          pc = target;
          break;
        }
        case 0xdf: // G_ENDDL
          if (end()) {
            return;
          }
          break;
        case 0xe1: // G_RDPHALF_1: G_BRANCH_Z's target.
          this.rdpHalf1 = w1;
          break;
        case 0xf1: // G_RDPHALF_2
          break;
        case 0xe2: // G_SETOTHERMODE_L
        case 0xe3: {
          // G_SETOTHERMODE_H: w0 holds 32 - shift - length and length - 1.
          const length = (w0 & 0xff) + 1,
            shift = 32 - ((w0 >>> 8) & 0xff) - length;
          this.setOtherMode(opcode === 0xe3, shift, length, w1);
          break;
        }
        case 0xe4: // G_TEXRECT and G_TEXRECTFLIP, followed by RDPHALF_1/2.
        case 0xe5: {
          this.checkRange(pc, 16);
          if (view.getUint8(pc) !== 0xe1 || view.getUint8(pc + 8) !== 0xf1) {
            this.unsupported('A texture rectangle lacks its RDPHALF words.');
          }
          this.operations.push([
            w0,
            w1,
            view.getUint32(pc + 4, false),
            view.getUint32(pc + 12, false),
          ]);
          pc += 16;
          break;
        }
        case 0xef: // RDP SetOtherMode updates the microcode's copy too.
          this.otherHigh = w0 & 0xffffff;
          this.otherLow = w1;
          this.operations.push([w0, w1]);
          break;
        case 0xfd: // SetTextureImage, SetDepthImage, SetColorImage use segments.
        case 0xfe:
        case 0xff: {
          const address = this.address(w1);
          if (opcode === 0xfd) {
            this.imageSize = (w0 >>> 19) & 3;
            this.imageWidth = (w0 & 1023) + 1;
            this.imageAddress = address;
          }
          this.operations.push([w0, address]);
          break;
        }
        case 0xf0: // LoadTLUT, LoadBlock and LoadTile read the texture image.
        case 0xf3:
        case 0xf4:
          this.textureLoad(opcode, w0, w1);
          this.operations.push([w0, w1]);
          break;
        default:
          if (opcode >= 0xe6) {
            this.operations.push([w0, w1]);
            break;
          }
          this.unsupported(`F3DEX2 command $${opcode.toString(16)} is not implemented.`);
      }
    }
  }

  /** G_MODIFYVTX replaces one field of a loaded vertex: its color, its
   * (already scaled) texture coordinates, or its screen position in quarter
   * pixels and 16.16 depth. Screen values are stored back as the clip-space
   * coordinates that project to them, so clipping and setup are unchanged. */
  private modifyVertex(where: number, index: number, w1: number): void {
    if (!Number.isInteger(index) || index >= this.slots) {
      this.unsupported('G_MODIFYVTX names an invalid vertex.');
    }
    const o = index * attributes,
      v = this.vertices,
      high = (w1 >> 16) as number,
      low = (w1 << 16) >> 16,
      w = Math.max(v[o + W]!, 1e-6),
      scale = this.viewportScale,
      translate = this.viewportTranslate;
    switch (where) {
      case 0x10: // G_MWO_POINT_RGBA
        v[o + R] = w1 >>> 24;
        v[o + G] = (w1 >>> 16) & 255;
        v[o + B] = (w1 >>> 8) & 255;
        v[o + A] = w1 & 255;
        return;
      case 0x14: // G_MWO_POINT_ST
        v[o + S] = high;
        v[o + T] = low;
        return;
      case 0x18: // G_MWO_POINT_XYSCREEN
        if (scale[0] === 0 || scale[1] === 0) {
          this.unsupported('G_MODIFYVTX screen position with an empty viewport.');
        }
        // A quarter of a quarter pixel inward, so truncation lands on the value.
        v[o + X] = ((high + 1 / 16 - translate[0]!) * w) / scale[0]!;
        v[o + Y] = ((translate[1]! - low - 1 / 16) * w) / scale[1]!;
        return;
      case 0x1c: // G_MWO_POINT_ZSCREEN
        if (scale[2] === 0) {
          this.unsupported('G_MODIFYVTX screen depth with an empty viewport.');
        }
        v[o + Z] = ((w1 / 65536 - translate[2]!) * w) / scale[2]!;
        return;
      default:
        this.unsupported(`G_MODIFYVTX field $${where.toString(16)} is not implemented.`);
    }
  }

  /** G_BRANCH_Z compares the vertex's screen depth, in the 16.16 units of
   * G_DEPTOZ, with the command's value. */
  private nearerThan(index: number, value: number): boolean {
    if (!Number.isInteger(index) || index >= this.slots) {
      this.unsupported('G_BRANCH_Z names an invalid vertex.');
    }
    const o = index * attributes,
      w = Math.max(this.vertices[o + W]!, 1e-6),
      z = this.viewportTranslate[2]! + (this.viewportScale[2]! * this.vertices[o + Z]!) / w;
    return z * 65536 < value;
  }

  private moveWordF3dex2(index: number, offset: number, w1: number): void {
    switch (index) {
      case 0x02: // G_MW_NUMLIGHT: n × 24
        this.lightCount = Math.max(0, Math.min(7, Math.floor(w1 / 24)));
        this.lightsDirty = true;
        return;
      case 0x04: // G_MW_CLIP
        if (offset === 0x04) {
          this.clipRatio = Math.abs((w1 << 16) >> 16) || 1;
        }
        return;
      case 0x06: // G_MW_SEGMENT
        this.segments[(offset >>> 2) & 15] = w1 & 0xffffff;
        return;
      case 0x08: // G_MW_FOG
        this.fogMultiplier = w1 >> 16;
        this.fogOffset = (w1 << 16) >> 16;
        return;
      case 0x0a: {
        // G_MW_LIGHTCOL: lights sit 24 bytes apart.
        const light = Math.floor(offset / 24);
        if (offset % 24 === 0 && light < 8) {
          this.lightColor[light * 3] = w1 >>> 24;
          this.lightColor[light * 3 + 1] = (w1 >>> 16) & 255;
          this.lightColor[light * 3 + 2] = (w1 >>> 8) & 255;
        }
        return;
      }
      case 0x0e: // G_MW_PERSPNORM: W is normalized per triangle here.
        return;
      default:
        this.unsupported(`F3DEX2 G_MOVEWORD index $${index.toString(16)} is not implemented.`);
    }
  }

  /** G_MOVEMEM: index, offset / 8 and (length - 1) / 8 in w0. Lights: look-at
   * X at 0, look-at Y at 24, then light n at (n + 2) × 24. */
  private moveMemoryF3dex2(w0: number, w1: number): void {
    const index = w0 & 0xff,
      offset = ((w0 >>> 8) & 0xff) * 8,
      length = ((w0 >>> 19) & 0x1f) * 8 + 8,
      address = this.address(w1),
      view = this.view;
    this.checkRange(address, length);
    if (index === 0x08) {
      for (let i = 0; i < 3; i++) {
        this.viewportScale[i] = view.getInt16(address + i * 2, false);
        this.viewportTranslate[i] = view.getInt16(address + 8 + i * 2, false);
      }
      return;
    }
    if (index === 0x0a && length <= 16 && offset % 24 === 0) {
      const slot = offset / 24;
      if (slot < 2) {
        for (let i = 0; i < 3; i++) {
          this.lookAt[slot * 3 + i] = view.getInt8(address + 8 + i);
        }
      } else if (slot - 2 < 8) {
        const light = slot - 2;
        for (let i = 0; i < 3; i++) {
          this.lightColor[light * 3 + i] = view.getUint8(address + i);
          this.lightDirection[light * 3 + i] = view.getInt8(address + 8 + i);
        }
      }
      this.lightsDirty = true;
      return;
    }
    this.unsupported(
      `F3DEX2 G_MOVEMEM index $${index.toString(16)} offset ${offset} length ${length} is not implemented.`,
    );
  }

  /** Records the RDRAM range a texture load will read from the current
   * texture image, so a parallel RDP can receive a snapshot taken now. The
   * image state persists across tasks, as it does in the RDP. */
  private textureLoad(opcode: number, w0: number, w1: number): void {
    const bits = texelBits[this.imageSize]!,
      width = this.imageWidth;
    let first: number, bytes: number;
    if (opcode === 0xf3) {
      // LoadBlock: S/T origin and last texel are whole texels.
      const sl = (w0 >>> 12) & 4095,
        tl = w0 & 4095,
        sh = (w1 >>> 12) & 4095;
      first = Math.floor(((tl * width + sl) * bits) / 8);
      bytes = Math.max(0, Math.ceil(((sh - sl + 1) * bits) / 64) * 8);
    } else {
      // LoadTile and LoadTLUT use 10.2 coordinates; cover whole rows.
      const sl = ((w0 >>> 12) & 4095) >>> 2,
        tl = (w0 & 4095) >>> 2,
        sh = ((w1 >>> 12) & 4095) >>> 2,
        th = (w1 & 4095) >>> 2,
        rows = Math.max(1, th - tl + 1);
      first = Math.floor(((tl * width + sl) * bits) / 8);
      bytes =
        (rows - 1) * Math.ceil((width * bits) / 8) +
        Math.max(0, Math.ceil(((sh - sl + 1) * bits) / 8)) +
        8;
    }
    const address = this.imageAddress + first;
    if (address < this.ram.length && bytes > 0) {
      this.operations.push(new TextureLoad(address, Math.min(bytes, this.ram.length - address)));
    }
  }

  /** Fast3D parameter bits: projection 1, load 2, push 4. */
  private matrix(parameters: number, w1: number): void {
    const address = this.address(w1);
    this.checkRange(address, 64);
    const loaded = this.loaded;
    for (let i = 0; i < 16; i++) {
      loaded[i] =
        this.view.getInt16(address + i * 2, false) +
        this.view.getUint16(address + 32 + i * 2, false) / 65536;
    }
    // Row vectors: a new matrix applies before the current one.
    if (parameters & 1) {
      if (parameters & 2) {
        this.projection.set(loaded);
      } else {
        multiply(loaded, this.projection, this.product);
        this.projection.set(this.product);
      }
    } else {
      if (parameters & 4) {
        if (this.stackDepth >= this.matrixDepth) {
          this.unsupported('The modelview matrix stack overflowed.');
        }
        this.stack.set(this.modelview, this.stackDepth * 16);
        this.stackDepth++;
      }
      if (parameters & 2) {
        this.modelview.set(loaded);
      } else {
        multiply(loaded, this.modelview, this.product);
        this.modelview.set(this.product);
      }
      this.lightsDirty = true;
    }
    this.combinedDirty = true;
  }

  private moveMemory(w0: number, w1: number): void {
    const index = (w0 >>> 16) & 0xff,
      address = this.address(w1),
      view = this.view;
    this.checkRange(address, 16);
    if (index === 0x80) {
      for (let i = 0; i < 3; i++) {
        this.viewportScale[i] = view.getInt16(address + i * 2, false);
        this.viewportTranslate[i] = view.getInt16(address + 8 + i * 2, false);
      }
      return;
    }
    if (index === 0x82 || index === 0x84) {
      const base = index === 0x84 ? 0 : 3;
      for (let i = 0; i < 3; i++) {
        this.lookAt[base + i] = view.getInt8(address + 8 + i);
      }
      this.lightsDirty = true;
      return;
    }
    if (index >= 0x86 && index <= 0x94 && (index & 1) === 0) {
      const light = (index - 0x86) >>> 1;
      for (let i = 0; i < 3; i++) {
        this.lightColor[light * 3 + i] = view.getUint8(address + i);
        this.lightDirection[light * 3 + i] = view.getInt8(address + 8 + i);
      }
      this.lightsDirty = true;
      return;
    }
    this.unsupported(`G_MOVEMEM index $${index.toString(16)} is not implemented.`);
  }

  private moveWord(w0: number, w1: number): void {
    const index = w0 & 0xff,
      offset = (w0 >>> 8) & 0xffff;
    switch (index) {
      case 0x02: // G_MW_NUMLIGHT: ((n + 1) * 32) | $80000000
        this.lightCount = Math.max(0, Math.min(7, ((w1 & 0x7fffffff) >>> 5) - 1));
        this.lightsDirty = true;
        return;
      case 0x04: // G_MW_CLIP: guard-band ratio for the X and Y planes.
        if (offset === 0x04) {
          this.clipRatio = Math.abs((w1 << 16) >> 16) || 1;
        }
        return;
      case 0x06: // G_MW_SEGMENT
        this.segments[(offset >>> 2) & 15] = w1 & 0xffffff;
        return;
      case 0x08: // G_MW_FOG: multiplier and offset
        this.fogMultiplier = w1 >> 16;
        this.fogOffset = (w1 << 16) >> 16;
        return;
      case 0x0a: {
        // G_MW_LIGHTCOL: offset selects the light and its color copy.
        const light = offset >>> 5;
        if ((offset & 7) === 0 && light < 8) {
          this.lightColor[light * 3] = w1 >>> 24;
          this.lightColor[light * 3 + 1] = (w1 >>> 16) & 255;
          this.lightColor[light * 3 + 2] = (w1 >>> 8) & 255;
        }
        return;
      }
      case 0x0e: // G_MW_PERSPNORM: W is normalized per triangle here.
        return;
      default:
        this.unsupported(`G_MOVEWORD index $${index.toString(16)} is not implemented.`);
    }
  }

  private otherMode(opcode: number, w0: number, w1: number): void {
    this.setOtherMode(opcode === 0xba, (w0 >>> 8) & 0xff, w0 & 0xff, w1);
  }

  private setOtherMode(high: boolean, shift: number, length: number, w1: number): void {
    const mask = length >= 32 ? 0xffffffff : ((2 ** length - 1) * 2 ** shift) >>> 0;
    if (high) {
      this.otherHigh = ((this.otherHigh & ~mask) | (w1 & mask)) & 0xffffff;
    } else {
      this.otherLow = ((this.otherLow & ~mask) | (w1 & mask)) >>> 0;
    }
    this.operations.push([(0xef000000 | this.otherHigh) >>> 0, this.otherLow]);
  }

  private updateCombined(): void {
    if (this.combinedDirty) {
      multiply(this.modelview, this.projection, this.combined);
      // Perspective projections have non-zero W-from-XYZ coefficients (column 3 rows 0..2),
      // even after multiplying a LookAt matrix into G_MTX_PROJECTION (as SM64 does).
      const p = this.projection;
      this.perspective3D = Math.abs(p[3]!) + Math.abs(p[7]!) + Math.abs(p[11]!) > 1e-4;
      if (this.gpuOptions?.widescreen && this.perspective3D) {
        // Compress clip-space X by 3/4 so the full 16:9 FOV fits inside [-w, +w]
        // for G_CULLDL and clipping; the GPU maps [-1, +1] across the 16:9 canvas.
        const c = this.combined;
        c[0] = c[0]! * 0.75;
        c[4] = c[4]! * 0.75;
        c[8] = c[8]! * 0.75;
        c[12] = c[12]! * 0.75;
      }
      this.combinedDirty = false;
    }
  }

  /** Express light and look-at directions in model space, so they can be
   * compared with untransformed vertex normals. */
  private updateLights(): void {
    if (!this.lightsDirty) {
      return;
    }
    const m = this.modelview;
    const transform = (source: Float64Array, from: number, target: Float64Array, to: number) => {
      const x = source[from]!,
        y = source[from + 1]!,
        z = source[from + 2]!;
      let tx = m[0]! * x + m[1]! * y + m[2]! * z,
        ty = m[4]! * x + m[5]! * y + m[6]! * z,
        tz = m[8]! * x + m[9]! * y + m[10]! * z;
      const length = Math.hypot(tx, ty, tz);
      if (length > 0) {
        tx /= length;
        ty /= length;
        tz /= length;
      }
      target[to] = tx;
      target[to + 1] = ty;
      target[to + 2] = tz;
    };
    for (let light = 0; light < 8; light++) {
      transform(this.lightDirection, light * 3, this.modelLight, light * 3);
    }
    transform(this.lookAt, 0, this.modelLookAt, 0);
    transform(this.lookAt, 3, this.modelLookAt, 3);
    this.lightsDirty = false;
  }

  private loadVertices(count: number, first: number, w1: number): void {
    this.work.vertices += count;
    const address = this.address(w1),
      view = this.view;
    if (first < 0 || first + count > this.slots) {
      this.unsupported(`A vertex load exceeds the ${this.slots}-entry buffer.`);
    }
    this.checkRange(address, count * 16);
    this.updateCombined();
    const geometry = this.geometry,
      lighting = (geometry & geometryLighting) !== 0,
      textureGen = (geometry & geometryTextureGen) !== 0,
      fog = (geometry & geometryFog) !== 0;
    if (lighting || textureGen) {
      this.updateLights();
    }
    const m = this.combined,
      out = this.vertices;
    for (let i = 0; i < count; i++) {
      const base = address + i * 16,
        o = (first + i) * attributes;
      const x = view.getInt16(base, false),
        y = view.getInt16(base + 2, false),
        z = view.getInt16(base + 4, false);
      const cx = x * m[0]! + y * m[4]! + z * m[8]! + m[12]!,
        cy = x * m[1]! + y * m[5]! + z * m[9]! + m[13]!,
        cz = x * m[2]! + y * m[6]! + z * m[10]! + m[14]!,
        cw = x * m[3]! + y * m[7]! + z * m[11]! + m[15]!;
      out[o + X] = cx;
      out[o + Y] = cy;
      out[o + Z] = cz;
      out[o + W] = cw;
      let s = view.getInt16(base + 8, false),
        t = view.getInt16(base + 10, false);
      out[o + A] = view.getUint8(base + 15);
      let nx = 0,
        ny = 0,
        nz = 0;
      if (lighting || textureGen) {
        nx = view.getInt8(base + 12);
        ny = view.getInt8(base + 13);
        nz = view.getInt8(base + 14);
        const length = Math.hypot(nx, ny, nz);
        if (length > 0) {
          nx /= length;
          ny /= length;
          nz /= length;
        }
      }
      if (lighting) {
        // The light after the directional lights is ambient.
        const ambient = this.lightCount * 3,
          color = this.lightColor,
          direction = this.modelLight;
        let r = color[ambient]!,
          g = color[ambient + 1]!,
          b = color[ambient + 2]!;
        for (let light = 0; light < this.lightCount; light++) {
          const l = light * 3,
            intensity = nx * direction[l]! + ny * direction[l + 1]! + nz * direction[l + 2]!;
          if (intensity > 0) {
            r += color[l]! * intensity;
            g += color[l + 1]! * intensity;
            b += color[l + 2]! * intensity;
          }
        }
        out[o + R] = Math.min(255, r);
        out[o + G] = Math.min(255, g);
        out[o + B] = Math.min(255, b);
      } else {
        out[o + R] = view.getUint8(base + 12);
        out[o + G] = view.getUint8(base + 13);
        out[o + B] = view.getUint8(base + 14);
      }
      if (textureGen) {
        const look = this.modelLookAt,
          dx = Math.max(-1, Math.min(1, nx * look[0]! + ny * look[1]! + nz * look[2]!)),
          dy = Math.max(-1, Math.min(1, nx * look[3]! + ny * look[4]! + nz * look[5]!));
        if (geometry & geometryTextureGenLinear) {
          s = Math.acos(dx) * (32768 / Math.PI);
          t = Math.acos(dy) * (32768 / Math.PI);
        } else {
          s = (dx + 1) * 16384;
          t = (dy + 1) * 16384;
        }
      }
      out[o + S] = s * this.textureScaleS;
      out[o + T] = t * this.textureScaleT;
      if (fog) {
        out[o + A] = this.fogAlpha(cz, cw);
      }
    }
  }

  private fogAlpha(cz: number, cw: number): number {
    const ndc = cw > 0 ? cz / cw : cz >= 0 ? 1 : -1;
    return Math.max(0, Math.min(255, ndc * this.fogMultiplier + this.fogOffset));
  }

  /** G_CULLDL ends the list when every listed vertex lies outside the same
   * side of the view volume. */
  private culled(first: number, last: number): boolean {
    if (!Number.isInteger(first) || !Number.isInteger(last) || first > last || last >= this.slots) {
      this.unsupported('G_CULLDL names an invalid vertex range.');
    }
    let outside = 0x3f;
    for (let i = first; i <= last; i++) {
      const o = i * attributes,
        x = this.vertices[o + X]!,
        y = this.vertices[o + Y]!,
        z = this.vertices[o + Z]!,
        w = this.vertices[o + W]!;
      outside &=
        (x < -w ? 1 : 0) |
        (x > w ? 2 : 0) |
        (y < -w ? 4 : 0) |
        (y > w ? 8 : 0) |
        (z < -w ? 16 : 0) |
        (z > w ? 32 : 0);
      if (!outside) {
        return false;
      }
    }
    return outside !== 0;
  }

  /** One triangle by vertex-buffer index; `flat` names the vertex whose
   * color flat shading uses. */
  private triangle(a: number, b: number, c: number, flat: number): void {
    this.work.requested++;
    const slots = this.slots;
    if (
      !Number.isInteger(a) ||
      !Number.isInteger(b) ||
      !Number.isInteger(c) ||
      a >= slots ||
      b >= slots ||
      c >= slots
    ) {
      this.unsupported('A triangle names an invalid vertex.');
    }
    const geometry = this.geometry;
    if (
      (geometry & (geometryCullFront | geometryCullBack)) ===
      (geometryCullFront | geometryCullBack)
    ) {
      return;
    }
    const polygon = this.polygon,
      vertices = this.vertices,
      indices = [a, b, c];
    for (let i = 0; i < 3; i++) {
      polygon.set(
        vertices.subarray(indices[i]! * attributes, indices[i]! * attributes + attributes),
        i * attributes,
      );
    }
    if (!(geometry & geometrySmooth)) {
      const source = indices[flat > 2 ? 0 : flat]! * attributes;
      for (let i = 0; i < 3; i++) {
        for (let k = R; k <= A; k++) {
          polygon[i * attributes + k] = vertices[source + k]!;
        }
      }
    }
    if (this.microcode.reject) {
      if (this.rejected(3)) {
        return;
      }
      this.project(polygon, 3);
      this.setup(0, 1, 2);
      return;
    }
    const count = this.clip(3);
    if (count < 3) {
      return;
    }
    this.project(this.clippedSource, count);
    for (let i = 1; i + 1 < count; i++) {
      this.setup(0, i, i + 1);
    }
  }

  /** Rejection microcodes (F3DLP.Rej / F3DLX.Rej) drop any triangle with a
   * vertex behind the eye, past the far plane, or outside the guard box. */
  private rejected(count: number): boolean {
    const r = this.clipRatio,
      v = this.polygon;
    for (let i = 0; i < count; i++) {
      const o = i * attributes,
        x = v[o + X]!,
        y = v[o + Y]!,
        z = v[o + Z]!,
        w = v[o + W]!;
      if (w <= 0 || z < -w || z > w || x < -r * w || x > r * w || y < -r * w || y > r * w) {
        return true;
      }
    }
    return false;
  }

  /** Fast3D's clipper: the polygon is clipped against six planes in the
   * microcode's order (near, far, +Y, +X, -Y, -X; X and Y scaled by the
   * guard-band ratio), then drawn as a fan from its first vertex. Every
   * plane changes the result: the RDP interpolates shade and depth linearly
   * in screen space within each triangle, so a different split of the same
   * polygon gives different colors inside it. Attributes interpolate
   * linearly in clip space. */
  private clip(count: number): number {
    const r = this.clipRatio,
      planes: ((v: Float64Array, o: number) => number)[] = [
        this.microcode.noNearClip ? (v, o) => v[o + W]! - 1e-4 : (v, o) => v[o + Z]! + v[o + W]!,
        (v, o) => v[o + W]! - v[o + Z]!,
        (v, o) => r * v[o + W]! - v[o + Y]!,
        (v, o) => r * v[o + W]! - v[o + X]!,
        (v, o) => v[o + Y]! + r * v[o + W]!,
        (v, o) => v[o + X]! + r * v[o + W]!,
      ];
    let input = this.polygon,
      output = this.clipped;
    for (const distance of planes) {
      let inside = 0;
      for (let i = 0; i < count; i++) {
        if (distance(input, i * attributes) > 0) {
          inside++;
        }
      }
      if (inside === count) {
        continue;
      }
      if (inside === 0) {
        return 0;
      }
      count = this.clipPlane(input, output, count, distance);
      [input, output] = [output, input];
    }
    this.clippedSource = input;
    return count;
  }

  /** One clipping pass, ordered as Fast3D orders it: the entering
   * intersection (edge from an outside vertex to an inside one) first, then
   * the inside vertices in order, then the exiting intersection. The fan
   * that draws the result starts at the first vertex, so this order decides
   * how the polygon is split. Returns the output vertex count. */
  private clipPlane(
    input: Float64Array,
    output: Float64Array,
    count: number,
    distance: (v: Float64Array, o: number) => number,
  ): number {
    const inside = (index: number) => distance(input, (index % count) * attributes) > 0;
    let enter = 0;
    while (inside(enter + count - 1) || !inside(enter)) {
      enter++;
    }
    let produced = 0;
    const intersect = (from: number, to: number) => {
      const a = (from % count) * attributes,
        b = (to % count) * attributes,
        da = distance(input, a),
        db = distance(input, b),
        t = da / (da - db),
        o = produced++ * attributes;
      for (let k = 0; k < attributes; k++) {
        output[o + k] = input[a + k]! + (input[b + k]! - input[a + k]!) * t;
      }
      // Fast3D finishes a new vertex with its ordinary vertex code, which
      // computes fog from the vertex's own depth rather than interpolating.
      if (this.geometry & geometryFog && this.geometry & geometrySmooth) {
        output[o + A] = this.fogAlpha(output[o + Z]!, output[o + W]!);
      }
    };
    intersect(enter + count - 1, enter);
    let index = enter;
    while (inside(index)) {
      const o = (index % count) * attributes;
      output.set(input.subarray(o, o + attributes), produced++ * attributes);
      index++;
    }
    intersect(index - 1, index);
    return produced;
  }

  /** Viewport transform to quarter-pixel screen coordinates. Fast3D flips Y.
   * Truncating toward negative infinity matched reference-tier edges best on
   * the castle fixture (1.7% of pixels differ by more than 24, versus 4.4%
   * when rounding to nearest). */
  private project(source: Float64Array, count: number): void {
    const scale = this.viewportScale,
      translate = this.viewportTranslate,
      out = this.screen,
      gpu = this.sink.gpuTriangle !== undefined;
    for (let i = 0; i < count; i++) {
      const v = i * attributes,
        p = i * projected,
        w = Math.max(source[v + W]!, 1e-6),
        inverse = 1 / w;
      if (gpu) {
        // Preserve full sub-pixel precision for HD GPU rasterization.
        out[p + PX] = (translate[0]! + scale[0]! * source[v + X]! * inverse) / 4;
        out[p + PY] = (translate[1]! - scale[1]! * source[v + Y]! * inverse) / 4;
      } else {
        out[p + PX] = Math.floor(translate[0]! + scale[0]! * source[v + X]! * inverse) / 4;
        out[p + PY] = Math.floor(translate[1]! - scale[1]! * source[v + Y]! * inverse) / 4;
      }
      out[p + PZ] = (translate[2]! + scale[2]! * source[v + Z]! * inverse) * 32;
      out[p + PR] = source[v + R]!;
      out[p + PG] = source[v + G]!;
      out[p + PB] = source[v + B]!;
      out[p + PA] = source[v + A]!;
      out[p + PS] = source[v + S]!;
      out[p + PT] = source[v + T]!;
      out[p + PW] = w;
    }
  }

  /** Builds RDP edge and attribute coefficients for one screen triangle. */
  private setup(i0: number, i1: number, i2: number): void {
    const p = this.screen;
    const x0 = p[i0 * projected + PX]!,
      y0 = p[i0 * projected + PY]!,
      x1 = p[i1 * projected + PX]!,
      y1 = p[i1 * projected + PY]!,
      x2 = p[i2 * projected + PX]!,
      y2 = p[i2 * projected + PY]!;
    const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
    if (area === 0) {
      return;
    }
    // Screen Y grows downward, so a counter-clockwise front face has a
    // negative area here.
    const geometry = this.geometry;
    if ((geometry & geometryCullBack && area > 0) || (geometry & geometryCullFront && area < 0)) {
      return;
    }
    if (this.sink.gpuTriangle) {
      const shade = (geometry & geometryShade) !== 0,
        texture = this.textureOn,
        depth = (geometry & geometryZBuffer) !== 0,
        perspective = !this.microcode.noPerspective && (this.otherHigh & 0x80000) !== 0;
      const flags =
        (shade ? GPU_TRI_SHADE : 0) |
        (texture ? GPU_TRI_TEXTURE : 0) |
        (depth ? GPU_TRI_DEPTH : 0) |
        (perspective ? GPU_TRI_PERSPECTIVE : 0) |
        (this.perspective3D ? GPU_TRI_PROJECTION_3D : 0);
      const vertex = (idx: number): GpuTriangleVertex => {
        const o = idx * projected;
        return {
          px: p[o + PX]!,
          py: p[o + PY]!,
          pz: p[o + PZ]!,
          invW: perspective ? 1 / p[o + PW]! : 1,
          r: p[o + PR]!,
          g: p[o + PG]!,
          b: p[o + PB]!,
          a: p[o + PA]!,
          s: p[o + PS]!,
          t: p[o + PT]!,
        };
      };
      this.operations.push(
        new GpuTriangleOp(this.textureTile, flags, vertex(i0), vertex(i1), vertex(i2)),
      );
      this.stats.triangles++;
      this.work.drawn++;
      return;
    }
    // Sort by Y: top (H), middle (M), bottom (L).
    let top = i0,
      middle = i1,
      bottom = i2;
    if (p[middle * projected + PY]! < p[top * projected + PY]!) {
      [top, middle] = [middle, top];
    }
    if (p[bottom * projected + PY]! < p[middle * projected + PY]!) {
      [middle, bottom] = [bottom, middle];
    }
    if (p[middle * projected + PY]! < p[top * projected + PY]!) {
      [top, middle] = [middle, top];
    }
    const ht = top * projected,
      mt = middle * projected,
      lt = bottom * projected;
    const xh = p[ht + PX]!,
      yh = p[ht + PY]!,
      xm = p[mt + PX]!,
      ym = p[mt + PY]!,
      xl = p[lt + PX]!,
      yl = p[lt + PY]!;
    if (yl === yh) {
      return;
    }
    const dxh = (xl - xh) / (yl - yh),
      dxm = ym === yh ? 0 : (xm - xh) / (ym - yh),
      dxl = yl === ym ? 0 : (xl - xm) / (yl - ym),
      originY = Math.floor(yh),
      majorX = xh + dxh * (originY - yh);
    const shade = (geometry & geometryShade) !== 0,
      texture = this.textureOn,
      depth = (geometry & geometryZBuffer) !== 0;
    const triangle: RdpTriangle = {
      opcode: 8 | (shade ? 4 : 0) | (texture ? 2 : 0) | (depth ? 1 : 0),
      tile: this.textureTile,
      level: this.textureLevel,
      leftMajor: (xm - xh) * (yl - yh) - (xl - xh) * (ym - yh) > 0,
      yh,
      ym,
      yl,
      xh: majorX,
      xm: xh + dxm * (originY - yh),
      xl: xm,
      dxh,
      dxm,
      dxl,
    };
    // Plane through three (x, y, value) points, expressed at the major edge
    // on the first scanline: value + dx·(X − xh) + dy·(Y − y0), de = dy + dx·dxh.
    const det = (xm - xh) * (yl - yh) - (xl - xh) * (ym - yh);
    const plane = (values: readonly number[][]): RdpPlane => {
      const lanes = values[0]!.length,
        result: RdpPlane = { value: [], dx: [], de: [], dy: [] };
      for (let lane = 0; lane < lanes; lane++) {
        const vh = values[0]![lane]!,
          vm = values[1]![lane]!,
          vl = values[2]![lane]!;
        const ax = ((vm - vh) * (yl - yh) - (vl - vh) * (ym - yh)) / det,
          ay = ((vl - vh) * (xm - xh) - (vm - vh) * (xl - xh)) / det;
        result.value.push(vh + ax * (majorX - xh) + ay * (originY - yh));
        result.dx.push(ax);
        result.dy.push(ay);
        result.de.push(ay + ax * dxh);
      }
      return result;
    };
    if (shade) {
      triangle.shade = plane(
        [ht, mt, lt].map((v) => [p[v + PR]!, p[v + PG]!, p[v + PB]!, p[v + PA]!]),
      );
    }
    if (texture) {
      const perspective = !this.microcode.noPerspective && (this.otherHigh & 0x80000) !== 0,
        nearest = Math.min(p[ht + PW]!, p[mt + PW]!, p[lt + PW]!);
      triangle.texture = plane(
        [ht, mt, lt].map((v) => {
          // The RDP divides S/W and T/W by W; normalize W to the nearest vertex.
          const k = perspective ? nearest / p[v + PW]! : 1;
          return [p[v + PS]! * k, p[v + PT]! * k, 32768 * k, 0];
        }),
      );
    }
    if (depth) {
      triangle.depth = plane([[p[ht + PZ]!], [p[mt + PZ]!], [p[lt + PZ]!]]);
    }
    this.operations.push(triangle);
    this.stats.triangles++;
    this.work.drawn++;
  }
}

function identity(matrix: Float64Array): void {
  matrix.fill(0);
  matrix[0] = matrix[5] = matrix[10] = matrix[15] = 1;
}

function multiply(a: Float64Array, b: Float64Array, out: Float64Array): void {
  for (let row = 0; row < 4; row++) {
    for (let column = 0; column < 4; column++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        sum += a[row * 4 + k]! * b[k * 4 + column]!;
      }
      out[row * 4 + column] = sum;
    }
  }
}
