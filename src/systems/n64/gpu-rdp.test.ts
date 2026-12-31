import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeGpuViewport,
  decodeBlenderState,
  decodeCombinerMux,
  isFullScreenRect,
  MUX_COMBINED,
  MUX_ENV,
  MUX_NOISE,
  MUX_ONE,
  MUX_PRIM,
  MUX_SHADE,
  MUX_TEXEL0,
  MUX_TEXEL1,
  MUX_ZERO,
  unpackFillColor16,
  unpackRgba32,
} from './gpu-rdp-state.js';
import {
  GPU_OP_COMMAND,
  GPU_OP_LOAD,
  GPU_OP_TRIANGLES,
  GPU_TRI_DEPTH,
  GPU_TRI_PERSPECTIVE,
  GPU_TRI_PROJECTION_3D,
  GPU_TRI_SHADE,
  GPU_TRI_TEXTURE,
  GPU_VERTEX_FLOATS,
  GpuStreamSink,
  type GpuFrame,
} from './gpu-stream.js';
import { N64Texture } from './texture.js';
import { N64Display } from './display.js';
import { Fast3dTasks, fast3dMicrocode } from './fast3d.js';

test('decodeCombinerMux matches N64 1-cycle and 2-cycle combiner equations', () => {
  // 1-cycle modulate: TEXEL0 * SHADE (cycle 1: a=1, b=7(zero), c=4(shade), d=7(zero); alpha: aa=1, ab=7, ac=4, ad=7)
  const high1 = ((1 << 5) | 4) >>> 0;
  const low1 = ((7 << 24) | (7 << 6) | (1 << 21) | (7 << 3) | (4 << 18) | 7) >>> 0;
  const c1 = decodeCombinerMux(high1, low1, 0);
  assert.deepEqual(c1.rgb1, [MUX_TEXEL0, MUX_ZERO, MUX_SHADE, MUX_ZERO]);
  assert.deepEqual(c1.alpha1, [MUX_TEXEL0, MUX_ZERO, MUX_SHADE, MUX_ZERO]);
  assert.equal(c1.usesTex0, true);
  assert.equal(c1.usesTex1, false);
  assert.equal(c1.usesNoise, false);

  // 2-cycle combining TEXEL0 + TEXEL1 + NOISE in cycle 0 -> COMBINED * PRIM + ENV in cycle 1
  const high2 = ((7 << 20) | (1 << 15) | (2 << 12) | (6 << 9) | (0 << 5) | 3) >>> 0;
  const low2 =
    ((2 << 28) |
      (5 << 15) |
      (7 << 12) |
      (7 << 9) |
      (7 << 24) |
      (5 << 6) |
      (0 << 21) |
      (7 << 18) |
      7) >>>
    0;
  const c2 = decodeCombinerMux(high2, low2, 1);
  assert.deepEqual(c2.rgb0, [MUX_NOISE, MUX_TEXEL1, MUX_TEXEL0, MUX_ENV]);
  assert.deepEqual(c2.rgb1, [MUX_COMBINED, MUX_ZERO, MUX_PRIM, MUX_ENV]);
  assert.equal(c2.usesTex0, true);
  assert.equal(c2.usesTex1, true);
  assert.equal(c2.usesNoise, true);
  assert.equal(c2.alpha0[2], MUX_ONE - 6 + 9); // PRIM_LOD_FRAC (slot 6 -> 9)
});

test('decodeBlenderState resolves fog, cutout, decal, depth and translucency modes', () => {
  // 2-cycle fogged opaque Z-buffered surface: cycle0=(FOG*SHADE_A + IN*(1-A)), Z_CMP | Z_UPD
  const modeHigh = ((1 << 20) | 0x2000 | 0x0c00) >>> 0;
  const modeLowFog = ((3 << 30) | (2 << 26) | (0 << 22) | (0 << 18) | 0x10 | 0x20) >>> 0;
  const fog = decodeBlenderState(modeHigh, modeLowFog);
  assert.equal(fog.cycleType, 1);
  assert.equal(fog.bilerp, true);
  assert.equal(fog.fogEnabled, true);
  assert.equal(fog.zCompare, true);
  assert.equal(fog.zUpdate, true);
  assert.equal(fog.decal, false);
  assert.equal(fog.blendMode, 'none');

  // 1-cycle translucent decal with alpha compare: forceBlend + Z_MODE_DEC (3 << 10) + alphaCompare
  const modeLowXlu = ((0 << 30) | (0 << 26) | (1 << 22) | (0 << 18) | 0x4000 | (3 << 10) | 1) >>> 0;
  const xlu = decodeBlenderState(0, modeLowXlu);
  assert.equal(xlu.decal, true);
  assert.equal(xlu.alphaCompare, true);
  assert.equal(xlu.blendMode, 'alpha');

  // Cutout foliage (TEX_EDGE): cvg_x_alpha (0x1000) + alpha_cvg_sel (0x2000), no forceBlend
  const cutout = decodeBlenderState(0, 0x1000 | 0x2000 | 0x10 | 0x20);
  assert.equal(cutout.alphaCutout, true);
  assert.equal(cutout.blendMode, 'none');
});

test('computeGpuViewport and isFullScreenRect handle 4:3 and 16:9 HD scaling', () => {
  assert.deepEqual(computeGpuViewport(320, 240, 3, false), { width: 960, height: 720 });
  assert.deepEqual(computeGpuViewport(320, 240, 3, true), { width: 1280, height: 720 });
  assert.deepEqual(computeGpuViewport(320, 240, 4, true), { width: 1707, height: 960 });
  assert.equal(isFullScreenRect(0, 0, 320, 240, 320, 240), true);
  assert.equal(isFullScreenRect(40, 40, 200, 120, 320, 240), false);
  assert.deepEqual(unpackRgba32(0xff8000ff), [1, 128 / 255, 0, 1]);
  assert.deepEqual(unpackFillColor16(0xf801f801), [1, 0, 0, 1]);
});

test('N64Texture.decodeTileRgba decodes RGBA16 tile texels cleanly for WebGL2 upload', () => {
  const ram = new Uint8Array(64);
  const view = new DataView(ram.buffer);
  // 2x2 RGBA16: red (0xf801), green (0x07c1), blue (0x003f), transparent black (0x0000).
  view.setUint16(0, 0xf801, false);
  view.setUint16(2, 0x07c1, false);
  view.setUint16(4, 0x003f, false);
  view.setUint16(6, 0x0000, false);

  const tex = new N64Texture((kind, msg) => {
    throw new Error(`${kind}: ${msg}`);
  });
  // SetTextureImage: RGBA(0), 16-bit(2), width=2 (encoded 1), addr=0
  tex.setImage(((0 << 21) | (2 << 19) | 1) >>> 0, 0);
  // SetTile 0: RGBA(0), 16-bit(2), line=1 (8 bytes), tmem=0, maskS=1 (2px), maskT=1 (2px)
  tex.setTile(((0 << 21) | (2 << 19) | (1 << 9) | 0) >>> 0, ((1 << 14) | (1 << 4)) >>> 0);
  // LoadTile 0: 0..1 x 0..1 (10.2 fixed point: sh=4, th=4)
  tex.loadTile(0, ((4 << 12) | 4) >>> 0, view);
  tex.setSize(0, ((4 << 12) | 4) >>> 0);

  const decoded = tex.decodeTileRgba(0);
  assert.equal(decoded.width, 2);
  assert.equal(decoded.height, 2);
  assert.deepEqual(
    [...decoded.pixels.subarray(0, 16)],
    [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 0, 0, 0, 0],
  );
});

test('GpuStreamSink batches consecutive triangles and preserves Fast3D 3D widescreen projection', () => {
  const ram = new Uint8Array(0x4000);
  const view = new DataView(ram.buffer);
  const display = new N64Display(
    ram,
    () => 0,
    () => {},
  );
  const frames: GpuFrame[] = [];
  const sink = new GpuStreamSink(ram, display, (f) => frames.push(f));

  // Write a viewport at 0x100: scale=(640, 480, 511), translate=(640, 480, 511) -> 320x240 screen
  view.setInt16(0x100, 640, false);
  view.setInt16(0x102, 480, false);
  view.setInt16(0x104, 511, false);
  view.setInt16(0x108, 640, false);
  view.setInt16(0x10a, 480, false);
  view.setInt16(0x10c, 511, false);

  // Write a perspective projection matrix at 0x200: diag(1, 1, -1, 0) with m[11] = -1, m[14] = -2
  const writeMtx = (addr: number, values: number[]) => {
    for (let i = 0; i < 16; i++) {
      const fixed = Math.round(values[i]! * 65536);
      view.setInt16(addr + i * 2, fixed >> 16, false);
      view.setUint16(addr + 32 + i * 2, fixed & 0xffff, false);
    }
  };
  writeMtx(0x200, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, -2, 0]);
  writeMtx(0x240, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

  // Write 3 vertices at 0x300 at z = -4 (so w = 4): x = -4, +4, 0; y = -2, -2, +2
  const writeVtx = (addr: number, x: number, y: number, z: number) => {
    view.setInt16(addr, x, false);
    view.setInt16(addr + 2, y, false);
    view.setInt16(addr + 4, z, false);
    view.setUint8(addr + 12, 255);
    view.setUint8(addr + 13, 128);
    view.setUint8(addr + 14, 64);
    view.setUint8(addr + 15, 255);
  };
  writeVtx(0x300, -4, -2, -4);
  writeVtx(0x310, 4, -2, -4);
  writeVtx(0x320, 0, 2, -4);

  // Build Fast3D display list at 0x400: viewport, proj, modelview, geometry(shade|z), vtx(3), tri, FullSync, EndDL
  let dl = 0x400;
  const emit = (w0: number, w1: number) => {
    view.setUint32(dl, w0 >>> 0, false);
    view.setUint32(dl + 4, w1 >>> 0, false);
    dl += 8;
  };
  emit(0x03800010, 0x00000100); // G_MOVEMEM viewport
  emit(0x01030040, 0x00000200); // G_MTX projection | load
  emit(0x01020040, 0x00000240); // G_MTX modelview | load
  emit(0xb7000000, 0x00000205); // G_SETGEOMETRYMODE shade | smooth | zbuffer
  emit(0x04200030, 0x00000300); // G_VTX 3 verts
  emit(0xbf000000, 0x00000a14); // G_TRI1 (0, 1, 2)
  emit(0xe9000000, 0x00000000); // FullSync
  emit(0xb8000000, 0x00000000); // G_ENDDL

  // Run once with widescreen=false, once with widescreen=true.
  const opts = { widescreen: false };
  const tasks = new Fast3dTasks(ram, sink, fast3dMicrocode, opts);
  assert.equal(tasks.runList(0x400), true);
  assert.equal(frames.length, 1);
  const f43 = frames[0]!;
  assert.equal(f43.fullSync, true);
  assert.equal(f43.commands[0], GPU_OP_TRIANGLES);
  const flags43 = f43.commands[2]!;
  assert.ok((flags43 & GPU_TRI_SHADE) !== 0);
  assert.ok((flags43 & GPU_TRI_DEPTH) !== 0);
  assert.ok((flags43 & GPU_TRI_PROJECTION_3D) !== 0);
  assert.equal(flags43 & GPU_TRI_TEXTURE, 0);
  assert.ok((flags43 & GPU_TRI_PERSPECTIVE) !== 0);
  // Vertex 0 at x=-4, w=4 -> ndc=-1 -> px = (640 + 640*(-1))/4 = 0
  // Vertex 1 at x=+4, w=4 -> ndc=+1 -> px = (640 + 640*(+1))/4 = 320
  assert.equal(f43.vertices[0], 0);
  assert.equal(f43.vertices[GPU_VERTEX_FLOATS], 320);

  opts.widescreen = true;
  assert.equal(tasks.runList(0x400), true);
  const f169 = frames[1]!;
  // In widescreen mode, 3D X is compressed by 0.75 before viewport: ndc=-0.75 -> px=40, ndc=+0.75 -> px=280.
  assert.equal(f169.vertices[0], 40);
  assert.equal(f169.vertices[GPU_VERTEX_FLOATS], 280);

  // Verify GpuStreamSink command & load records work cleanly.
  sink.load(0x100, 16);
  sink.command(0xe9000000, 0, 0, 0);
  sink.finish();
  assert.equal(frames.length, 3);
  assert.equal(frames[2]!.commands[0], GPU_OP_LOAD);
  assert.equal(frames[2]!.commands[4], GPU_OP_COMMAND);
});
