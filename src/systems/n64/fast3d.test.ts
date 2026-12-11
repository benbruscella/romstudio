import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Fast3dTasks,
  f3dexNonMicrocode,
  f3dlpRejMicrocode,
  f3dex2Microcode,
  fnv1a,
  type GraphicsMicrocode,
  type RdpSink,
} from './fast3d.js';
import { RdpStreamSink, replayRdpFrame, type RdpFrame } from './rdp-stream.js';
import type { N64Display } from './display.js';
import type { RdpPlane, RdpTriangle } from './rdp-triangle.js';

/** Synthetic display lists in a small RDRAM; no cartridge bytes. */
class Builder {
  readonly ram = new Uint8Array(0x10000);
  readonly view = new DataView(this.ram.buffer);
  private list = 0x1000;
  command(w0: number, w1: number): this {
    this.view.setUint32(this.list, w0 >>> 0, false);
    this.view.setUint32(this.list + 4, w1 >>> 0, false);
    this.list += 8;
    return this;
  }
  /** Loads a fixed-point matrix (row vectors) at address and issues G_MTX. */
  matrix(address: number, values: readonly number[], parameters: number): this {
    values.forEach((value, i) => {
      const fixed = Math.round(value * 65536);
      this.view.setInt16(address + i * 2, fixed >> 16, false);
      this.view.setUint16(address + 32 + i * 2, fixed & 0xffff, false);
    });
    return this.command(0x01000040 | (parameters << 16), address);
  }
  viewport(address: number): this {
    [640, 480, 511, 0, 640, 480, 511, 0].forEach((value, i) =>
      this.view.setInt16(address + i * 2, value, false),
    );
    return this.command(0x03800010, address);
  }
  vertices(address: number, list: readonly (readonly number[])[]): this {
    list.forEach(([x, y, z, r, g, b], i) => {
      const o = address + i * 16;
      this.view.setInt16(o, x!, false);
      this.view.setInt16(o + 2, y!, false);
      this.view.setInt16(o + 4, z!, false);
      this.ram.set([r!, g!, b!, 255], o + 12);
    });
    return this.command(0x04000000 | ((list.length - 1) << 20) | (list.length * 16), address);
  }
  triangle(a: number, b: number, c: number): this {
    return this.command(0xbf000000, ((a * 10) << 16) | ((b * 10) << 8) | (c * 10));
  }
}

const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

class RecordingSink implements RdpSink {
  readonly commands: number[][] = [];
  readonly triangles: RdpTriangle[] = [];
  readonly loads: number[][] = [];
  finished = 0;
  command(high: number, low: number, secondHigh: number, secondLow: number): void {
    this.commands.push([high, low, secondHigh, secondLow]);
  }
  triangle(triangle: RdpTriangle): void {
    this.triangles.push(triangle);
  }
  load(address: number, bytes: number): void {
    this.loads.push([address, bytes]);
  }
  finish(): void {
    this.finished++;
  }
}

function evaluate(plane: RdpPlane, t: RdpTriangle, lane: number, x: number, y: number): number {
  return (
    plane.value[lane]! + plane.dx[lane]! * (x - t.xh) + plane.dy[lane]! * (y - Math.floor(t.yh))
  );
}

function scene(): Builder {
  return new Builder()
    .matrix(0x2000, identity, 1 | 2)
    .matrix(0x2040, identity, 2)
    .viewport(0x2080)
    .command(0xb7000000, 0x4 | 0x200); // G_SHADE | G_SHADING_SMOOTH
}

test('Fast3D projects vertices and builds RDP planes that reproduce vertex colors', () => {
  const b = scene()
    .vertices(0x3000, [
      [0, 0, 0, 255, 0, 0],
      [1, 0, 0, 0, 255, 0],
      [0, 1, 0, 0, 0, 255],
    ])
    .triangle(0, 1, 2)
    .command(0xb8000000, 0);
  const sink = new RecordingSink();
  assert.equal(new Fast3dTasks(b.ram, sink).runList(0x1000), true);
  assert.equal(sink.triangles.length, 1);
  assert.equal(sink.finished, 1);
  const t = sink.triangles[0]!;
  assert.equal(t.opcode, 0x0c); // Shaded, untextured, no depth.
  assert.equal(t.yh, 0);
  assert.equal(t.yl, 120);
  // Viewport: x = 160 + 160·x, y = 120 − 120·y (Fast3D flips Y).
  const corners = [
    [160, 120, [255, 0, 0]],
    [320, 120, [0, 255, 0]],
    [160, 0, [0, 0, 255]],
  ] as const;
  for (const [x, y, color] of corners) {
    for (let lane = 0; lane < 3; lane++) {
      assert.ok(Math.abs(evaluate(t.shade!, t, lane, x, y) - color[lane]!) < 1e-6);
    }
  }
});

test('Fast3D culls back faces and clips triangles that cross the near plane', () => {
  const winding = (order: [number, number, number]) => {
    const b = scene()
      .command(0xb7000000, 0x2000) // G_CULL_BACK
      .vertices(0x3000, [
        [0, 0, 0, 255, 255, 255],
        [1, 0, 0, 255, 255, 255],
        [0, 1, 0, 255, 255, 255],
      ])
      .triangle(...order)
      .command(0xb8000000, 0);
    const sink = new RecordingSink();
    new Fast3dTasks(b.ram, sink).runList(0x1000);
    return sink.triangles.length;
  };
  assert.deepEqual([winding([0, 1, 2]), winding([0, 2, 1])].sort(), [0, 1]);

  // Projection with w = z and z' = z - 4: the near plane (z' = -w) is at
  // z = 2, so one vertex behind it turns the triangle into a clipped
  // quadrilateral (two triangles) inside the X and Y planes.
  const perspective = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, -4, 0];
  const b = new Builder()
    .matrix(0x2000, perspective, 1 | 2)
    .matrix(0x2040, identity, 2)
    .viewport(0x2080)
    .vertices(0x3000, [
      [-1, -1, 8, 0, 0, 0],
      [1, -1, 8, 0, 0, 0],
      [0, 3, -8, 0, 0, 0],
    ])
    .triangle(0, 1, 2)
    .command(0xb8000000, 0);
  const sink = new RecordingSink();
  new Fast3dTasks(b.ram, sink).runList(0x1000);
  assert.equal(sink.triangles.length, 2);
});

test('an unimplemented Fast3D command falls back before any output', () => {
  const b = scene()
    .vertices(0x3000, [
      [0, 0, 0, 0, 0, 0],
      [1, 0, 0, 0, 0, 0],
      [0, 1, 0, 0, 0, 0],
    ])
    .triangle(0, 1, 2)
    .command(0xb5000000, 0) // G_LINE3D is not implemented.
    .command(0xb8000000, 0);
  const sink = new RecordingSink();
  const tasks = new Fast3dTasks(b.ram, sink);
  assert.equal(tasks.runList(0x1000), false);
  assert.deepEqual([sink.triangles.length, sink.commands.length, sink.finished], [0, 0, 0]);
  assert.equal(tasks.stats.fallbacks, 1);
  assert.match(tasks.stats.lastFallback, /\$b5/);
});

test('Fast3D records the RDRAM bytes a LoadBlock reads from segmented texture images', () => {
  const b = scene()
    .command(0xbc000006 | ((5 * 4) << 8), 0x8000) // Segment 5 → $8000.
    .command(0xfd100000 | 31, 0x05000100) // 16-bit image, width 32, segment 5 + $100.
    .command(0xf3000000, 0x0707f000 | (0x800 >> 1)) // LoadBlock texels 0..127.
    .command(0xb8000000, 0);
  const sink = new RecordingSink();
  assert.equal(new Fast3dTasks(b.ram, sink).runList(0x1000), true);
  assert.deepEqual(sink.loads, [[0x8100, 256]]);
  assert.equal(sink.commands[0]![1], 0x8100); // The image address is translated.
});

test('the RDP stream replays the same commands, triangles and texture snapshots', () => {
  const ram = new Uint8Array(64);
  ram.set([1, 2, 3, 4, 5, 6, 7, 8], 16);
  const local: number[][] = [];
  const remote: { commands: number[][]; triangles: RdpTriangle[] } = {
    commands: [],
    triangles: [],
  };
  const display = (log: number[][], triangles?: RdpTriangle[]) =>
    ({
      submit: (...words: number[]) => log.push(words),
      submitTriangle: (t: RdpTriangle) => triangles?.push(t),
    }) as unknown as N64Display;
  let frame: RdpFrame | undefined;
  const sink = new RdpStreamSink(ram, display(local), (f) => (frame = f));
  const triangle: RdpTriangle = {
    opcode: 0x0f,
    tile: 2,
    level: 0,
    leftMajor: true,
    yh: 1.25,
    ym: 4,
    yl: 9.5,
    xh: 3,
    xm: 3.5,
    xl: 7,
    dxh: 0.5,
    dxm: -1,
    dxl: 2,
    shade: { value: [1, 2, 3, 4], dx: [5, 6, 7, 8], de: [9, 10, 11, 12], dy: [13, 14, 15, 16] },
    texture: { value: [1, 2, 3, 0], dx: [4, 5, 6, 0], de: [7, 8, 9, 0], dy: [1, 1, 1, 0] },
    depth: { value: [100], dx: [1], de: [2], dy: [3] },
  };
  sink.load(16, 8);
  sink.command(0xf3000000, 0x0700f000, 0, 0);
  sink.triangle(triangle);
  sink.command(0xe9000000, 0, 0, 0); // FullSync
  sink.finish();
  assert.ok(frame?.fullSync);
  assert.deepEqual(local, [[0xe9000000, 0, 0, 0]]); // The machine sees FullSync now.
  ram.fill(0); // Later CPU writes must not change the snapshot.
  const mirror = new Uint8Array(64);
  replayRdpFrame(frame, display(remote.commands, remote.triangles), mirror);
  assert.deepEqual([...mirror.subarray(16, 24)], [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(remote.commands, [
    [0xf3000000, 0x0700f000, 0, 0],
    [0xe9000000, 0, 0, 0],
  ]);
  assert.deepEqual(remote.triangles, [triangle]);
});

test('microcode identity uses FNV-1a over the exact bytes', () => {
  assert.equal(fnv1a(new Uint8Array(0), 0, 0), 0x811c9dc5);
  assert.equal(fnv1a(Uint8Array.from([0x61]), 0, 1), 0xe40c292c);
});

test('Fast3D clips against the X and Y planes and orders each pass from its entering edge', () => {
  // Observed in SM64's Fast3D on the reference tier: a pass that cuts the
  // polygon outputs the entering intersection, the inside vertices in order,
  // then the exiting intersection; the fan starts at the first vertex.
  const tasks = new Fast3dTasks(new Uint8Array(0x100), new RecordingSink()) as unknown as {
    polygon: Float64Array;
    clippedSource: Float64Array;
    clip(count: number): number;
  };
  const vertex = (x: number, y: number) => [x, y, 0, 1, 0, 0, 0, 0, 0, 0];
  [vertex(0, 0), vertex(0.5, 0), vertex(0, 2)].forEach((v, i) => tasks.polygon.set(v, i * 10));
  const count = tasks.clip(3),
    xy = Array.from({ length: count }, (_, i) =>
      Array.from(tasks.clippedSource.subarray(i * 10, i * 10 + 2)),
    );
  // +Y cuts at y = w = 1: entering edge (0,2)→(0,0), exiting edge (0.5,0)→(0,2).
  assert.deepEqual(xy, [
    [0, 1],
    [0, 0],
    [0.5, 0],
    [0.25, 1],
  ]);
});

/** F3DEX2 encodings of the same scene: G_MTX $DA (push bit inverted),
 * G_MOVEMEM $DC viewport, G_GEOMETRYMODE $D9, G_VTX $01, G_TRI1 $05. */
function f3dex2Scene(): Builder {
  const b = new Builder();
  const matrix = (address: number, parameters: number) => {
    identity.forEach((value, i) => {
      b.view.setInt16(address + i * 2, value, false);
      b.view.setUint16(address + 32 + i * 2, 0, false);
    });
    b.command(0xda380000 | (parameters ^ 1), address);
  };
  matrix(0x2000, 4 | 2); // Projection, load.
  matrix(0x2040, 2); // Modelview, load.
  [640, 480, 511, 0, 640, 480, 511, 0].forEach((value, i) =>
    b.view.setInt16(0x2080 + i * 2, value, false),
  );
  b.command(0xdc080008, 0x2080);
  b.command(0xd9000000, 0x200004); // G_SHADE | G_SHADING_SMOOTH.
  [
    [0, 0, 0, 255, 0, 0],
    [1, 0, 0, 0, 255, 0],
    [0, 1, 0, 0, 0, 255],
  ].forEach(([x, y, z, r, g, bl], i) => {
    const o = 0x3000 + i * 16;
    b.view.setInt16(o, x!, false);
    b.view.setInt16(o + 2, y!, false);
    b.view.setInt16(o + 4, z!, false);
    b.ram.set([r!, g!, bl!, 255], o + 12);
  });
  return b
    .command(0x01003006, 0x3000) // Three vertices into slots 0-2.
    .command(0x05000204, 0) // Triangle 0, 1, 2.
    .command(0xdf000000, 0);
}

test('F3DEX2 decodes its own encodings into the same planes as Fast3D', () => {
  const b = f3dex2Scene();
  const sink = new RecordingSink();
  const tasks = new Fast3dTasks(b.ram, sink, f3dex2Microcode);
  assert.equal(tasks.runList(0x1000), true, tasks.stats.lastFallback);
  assert.equal(sink.triangles.length, 1);
  const t = sink.triangles[0]!;
  assert.equal(t.opcode, 0x0c);
  for (const [x, y, color] of [
    [160, 120, [255, 0, 0]],
    [320, 120, [0, 255, 0]],
    [160, 0, [0, 0, 255]],
  ] as const) {
    for (let lane = 0; lane < 3; lane++) {
      assert.ok(Math.abs(evaluate(t.shade!, t, lane, x, y) - color[lane]!) < 1e-6);
    }
  }
  assert.deepEqual(tasks.work, { commands: 7, vertices: 3, requested: 1, drawn: 1 });
});

test('a started F3DEX2 task holds its output until complete() and reports its modelled time', () => {
  const b = f3dex2Scene();
  // A stand-in microcode image whose fingerprints match this RDRAM.
  const microcode: GraphicsMicrocode = {
    ...f3dex2Microcode,
    text: fnv1a(b.ram, 0x8000, 0x1000),
    data: fnv1a(b.ram, 0x9000, 0x800),
  };
  const dmem = new DataView(new ArrayBuffer(0x1000));
  dmem.setUint32(0xfc0, 1, false);
  dmem.setUint32(0xfd0, 0x8000, false);
  dmem.setUint32(0xfd4, 0x1000, false);
  dmem.setUint32(0xfd8, 0x9000, false);
  dmem.setUint32(0xfdc, 0x800, false);
  dmem.setUint32(0xff0, 0x1000, false);
  const sink = new RecordingSink();
  const task = new Fast3dTasks(b.ram, sink, microcode).start(dmem);
  assert.ok(task);
  const [base, command, vertex, drawn] = f3dex2Microcode.cost!;
  assert.equal(task.ticks, Math.ceil((base + command * 7 + vertex * 3 + drawn) * 1.5));
  assert.equal(sink.triangles.length, 0);
  task.complete();
  assert.equal(sink.triangles.length, 1);
  assert.equal(sink.finished, 1);
});

test('F3DEX2 G_MODIFYVTX moves a vertex on screen and recolors it', () => {
  const b = f3dex2Scene();
  // Replace TRI1 and ENDDL (after the vertex load at $1020): move vertex 2
  // to (40, 30) and color it white, then draw.
  b.view.setUint32(0x1028, 0x02180004, false); // XYSCREEN, vertex 2.
  b.view.setUint32(0x102c, ((40 * 4) << 16) | (30 * 4), false);
  b.view.setUint32(0x1030, 0x02100004, false); // RGBA, vertex 2.
  b.view.setUint32(0x1034, 0xffffffff, false);
  b.command(0x05000204, 0).command(0xdf000000, 0);
  const sink = new RecordingSink();
  const tasks = new Fast3dTasks(b.ram, sink, f3dex2Microcode);
  assert.equal(tasks.runList(0x1000), true, tasks.stats.lastFallback);
  const t = sink.triangles[0]!;
  assert.equal(t.yh, 30);
  for (let lane = 0; lane < 3; lane++) {
    assert.ok(Math.abs(evaluate(t.shade!, t, lane, 40, 30) - 255) < 1e-3);
  }
});

test('streamed texture loads leave bytes inside a drawn image to the mirror', () => {
  const ram = Uint8Array.from({ length: 0x200 }, (_, i) => i & 255);
  const display = { submit() {}, submitTriangle() {} } as unknown as N64Display;
  let frame: RdpFrame | undefined;
  const sink = new RdpStreamSink(ram, display, (f) => (frame = f));
  // A 4-pixel-wide RGBA16 image at $100 (8 bytes a row), scissored to 2 rows.
  sink.command(0xff100003, 0x100, 0, 0);
  sink.command(0xed000000, 0x00010008, 0, 0);
  sink.load(0xf8, 0x20); // $F8-$117: only $F8-$FF and $110-$117 are sent.
  sink.finish();
  const mirror = new Uint8Array(0x200).fill(0xee);
  replayRdpFrame(frame!, display, mirror);
  assert.deepEqual(
    [...mirror.subarray(0xf8, 0x100)],
    [0xf8, 0xf9, 0xfa, 0xfb, 0xfc, 0xfd, 0xfe, 0xff],
  );
  assert.ok(
    mirror.subarray(0x100, 0x110).every((byte) => byte === 0xee),
    'drawn bytes untouched',
  );
  assert.deepEqual(
    [...mirror.subarray(0x110, 0x118)],
    [0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17],
  );
});

test('F3DEX.NoN decodes 32-slot vertex loads, TRI1/TRI2/QUAD indices × 2, and skips near clipping', () => {
  const b = scene();
  // Write 4 vertices at $3000 (one behind the near plane: z = -2, w = 1).
  [
    [0, 0, -2, 255, 0, 0],
    [1, 0, 0, 0, 255, 0],
    [0, 1, 0, 0, 0, 255],
    [1, 1, 0, 255, 255, 0],
  ].forEach(([x, y, z, r, g, bl], i) => {
    const o = 0x3000 + i * 16;
    b.view.setInt16(o, x!, false);
    b.view.setInt16(o + 2, y!, false);
    b.view.setInt16(o + 4, z!, false);
    b.ram.set([r!, g!, bl!, 255], o + 12);
  });
  // F3DEX G_VTX: load 4 vertices into slot 20 (v0 * 2 = 40 = 0x28, count = 4 << 10).
  b.command(0x0428103f, 0x3000)
    // F3DEX G_TRI2: two triangles (20,21,22) and (21,23,22), indices × 2 = 40,42,44,46.
    .command(0xb1282a2c, 0x002a2e2c)
    .command(0xb8000000, 0);
  const sink = new RecordingSink();
  const tasks = new Fast3dTasks(b.ram, sink, f3dexNonMicrocode);
  assert.equal(tasks.runList(0x1000), true, tasks.stats.lastFallback);
  // Both triangles survive unclipped despite vertex 20 having z = -2 < -w.
  assert.equal(sink.triangles.length, 2);
});

test('F3DLP.Rej supports 80 vertex slots, rejects out-of-box triangles, and omits perspective', () => {
  const b = scene();
  // Enable texture and G_TP_PERSP in otherHigh; F3DLP.Rej still outputs affine W = 32768.
  b.command(0xbb000001, 0x80008000).command(0xba001301, 0x00080000);
  // Perspective-like projection matrix that sets W = 2 + z (so W differs across vertices).
  b.matrix(0x2000, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 2], 1 | 2);
  // 4 vertices at $3000: (0,0,0), (1,0,1), (0,1,0) inside box, and (5,0,0) outside r=1 box.
  [
    [0, 0, 0, 255, 0, 0],
    [1, 0, 1, 0, 255, 0],
    [0, 1, 0, 0, 0, 255],
    [5, 0, 0, 255, 255, 255],
  ].forEach(([x, y, z, r, g, bl], i) => {
    const o = 0x3000 + i * 16;
    b.view.setInt16(o, x!, false);
    b.view.setInt16(o + 2, y!, false);
    b.view.setInt16(o + 4, z!, false);
    b.view.setInt16(o + 8, i * 64, false);
    b.view.setInt16(o + 10, i * 32, false);
    b.ram.set([r!, g!, bl!, 255], o + 12);
  });
  // Load 4 vertices into slot 70 (v0 * 2 = 140 = 0x8c, count = 4 << 10).
  b.command(0x048c103f, 0x3000)
    // Draw triangle (70,71,72) [accepted] and (70,73,72) [rejected: x=5 > r*w=2].
    .command(0xb18c8e90, 0x008c9290)
    .command(0xb8000000, 0);
  const sink = new RecordingSink();
  const tasks = new Fast3dTasks(b.ram, sink, f3dlpRejMicrocode);
  assert.equal(tasks.runList(0x1000), true, tasks.stats.lastFallback);
  assert.equal(sink.triangles.length, 1);
  // Non-perspective: W plane is constant 32768 with zero gradients.
  const tex = sink.triangles[0]!.texture!;
  assert.ok(Math.abs(tex.value[2]! - 32768) < 1e-6);
  assert.ok(Math.abs(tex.dx[2]!) < 1e-6);
  assert.ok(Math.abs(tex.dy[2]!) < 1e-6);
});
