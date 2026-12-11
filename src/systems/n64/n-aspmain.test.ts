import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NAspMainTasks, nAspMainMicrocode } from './n-aspmain.js';

/**
 * Synthetic N_AUDIO (ABI 3) command lists, no cartridge bytes. The data image
 * holds the jump table at $000-$01F and a synthetic 64-phase RESAMPLE filter
 * table at $0B0 whose phases select the newest tap with gain $7FFF.
 */
const handlers = [
  0x10e8, 0x138c, 0x1190, 0x1a28, 0x11bc, 0x17c0, 0x11fc, 0x1c58, 0x1c58, 0x126c, 0x1338, 0x123c,
  0x1c58, 0x12c4, 0x02b0, 0x1374,
];

function dataImage(): Uint8Array {
  const image = new Uint8Array(0x2b0),
    view = new DataView(image.buffer);
  handlers.forEach((handler, i) => view.setUint16(i * 2, handler, false));
  for (let phase = 0; phase < 64; phase++) {
    view.setInt16(0xb0 + phase * 8 + 6, 0x7fff, false);
  }
  return image;
}

const LIST = 0x1000,
  BUFFER = 0x4f0,
  DRY_LEFT = 0x9d0,
  DRY_RIGHT = 0xb40,
  AUX_LEFT = 0xcb0,
  AUX_RIGHT = 0xe20;

class NTask {
  readonly ram = new Uint8Array(0x10000);
  readonly view = new DataView(this.ram.buffer);
  readonly dmem = new Uint8Array(4096);
  readonly dmemView = new DataView(this.dmem.buffer);
  readonly vector = { carry: 0 };
  readonly tasks = new NAspMainTasks(this.ram, this.vector);
  private readonly commands: number[][] = [];
  command(w0: number, w1: number): this {
    this.commands.push([w0 >>> 0, w1 >>> 0]);
    return this;
  }
  samples(address: number, values: readonly number[]): this {
    values.forEach((value, i) => this.dmemView.setInt16(address + i * 2, value, false));
    return this;
  }
  read(address: number, count: number): number[] {
    return Array.from({ length: count }, (_, i) => this.dmemView.getInt16(address + i * 2, false));
  }
  readRam(address: number, count: number): number[] {
    return Array.from({ length: count }, (_, i) => this.view.getInt16(address + i * 2, false));
  }
  run(): boolean {
    this.commands.forEach(([w0, w1], i) => {
      this.view.setUint32(LIST + i * 8, w0!, false);
      this.view.setUint32(LIST + i * 8 + 4, w1!, false);
    });
    return this.tasks.runTask(this.dmem, dataImage(), LIST, this.commands.length * 8);
  }
}

test('N_AUDIO CLEARBUFF and DMEMMOVE use do-while 16-byte groups', () => {
  const task = new NTask();
  task.dmem.fill(0xaa, BUFFER, BUFFER + 0x90);
  task.command(0x02000000 | 0x10, 0); // count 0 still clears one 16-byte group
  task.command(0x02000000 | 0x20, 17); // 17 bytes -> two groups
  task.dmem.fill(0x22, BUFFER + 0x50, BUFFER + 0x60);
  task.command(0x0a000000 | 0x50, (0x70 << 16) | 0); // count 0 still copies one group
  assert.equal(task.run(), true);
  assert.deepEqual([...task.dmem.subarray(BUFFER, BUFFER + 0x10)], new Array(16).fill(0xaa));
  assert.deepEqual([...task.dmem.subarray(BUFFER + 0x10, BUFFER + 0x40)], new Array(48).fill(0));
  assert.equal(task.dmem[BUFFER + 0x40], 0xaa);
  assert.deepEqual([...task.dmem.subarray(BUFFER + 0x70, BUFFER + 0x80)], new Array(16).fill(0x22));
  assert.equal(task.dmem[BUFFER + 0x80], 0xaa);
});

test('N_AUDIO LOADBUFF and SAVEBUFF round counts up to 8 bytes and skip count 0', () => {
  const task = new NTask();
  task.ram.set([1, 2, 3, 4, 5, 6, 7, 8, 9], 0x4000);
  task.command(0x04000000 | (5 << 12) | 0x20, 0x4000); // load 8 bytes to $510
  task.command(0x06000000 | (5 << 12) | 0x20, 0x5000); // save 8 bytes to $5000
  task.command(0x06000000 | 0x20, 0x6000); // count 0 is a no-op
  assert.equal(task.run(), true);
  assert.deepEqual(
    [...task.dmem.subarray(BUFFER + 0x20, BUFFER + 0x29)],
    [1, 2, 3, 4, 5, 6, 7, 8, 0],
  );
  assert.deepEqual([...task.ram.subarray(0x5000, 0x5009)], [1, 2, 3, 4, 5, 6, 7, 8, 0]);
  assert.equal(task.ram[0x6000], 0);
});

test('N_AUDIO MIXER mixes fixed 368-byte buffers and INTERLEAVE interleaves $9D0/$B40 to $4F0', () => {
  const task = new NTask();
  task.samples(DRY_LEFT, [1000, 30000, -30000, 0, -1, 1, 32767, -32768]);
  task.samples(DRY_RIGHT, [2000, 30000, -30000, 0, 0, 0, 32767, -32768]);
  task.command(0x0c004000, ((DRY_RIGHT - BUFFER) << 16) | (DRY_LEFT - BUFFER));
  task.command(0x0d000000, 0);
  assert.equal(task.run(), true);
  assert.deepEqual(task.read(DRY_LEFT, 8), [2000, 32767, -32768, 0, -1, 1, 32767, -32768]);
  assert.deepEqual(task.read(BUFFER, 6), [2000, 2000, 32767, 30000, -32768, -30000]);
});

test('N_AUDIO ADPCM decodes frames with INIT, state writeback, and SETLOOP', () => {
  const task = new NTask();
  // Codebook entry 0: all zeros -> output samples equal shifted residuals.
  task.command(0x0b000020, 0x2000);
  // 1 frame (9 bytes): scale=12 (shift 0), predictor=0, residuals = 1,2,3,4...
  task.ram.set([0xc0, 0x12, 0x34, 0x56, 0x70, 0xf0, 0x00, 0x00, 0x00], 0x2100);
  task.command(0x04000000 | (16 << 12) | 0, 0x2100);
  // INIT (flag 1), count=32, inOffset=0, outOffset=0x100
  task.command(0x01000000 | 0x3000, (1 << 28) | (32 << 16) | (0 << 12) | 0x100);
  // SETLOOP to $3100, then LOOP (flag 2), count=0 -> copies loop state to out and writes to $3200
  task.ram.set([0x12, 0x34], 0x3100);
  task.command(0x0f000000, 0x3100);
  task.command(0x01000000 | 0x3200, (2 << 28) | (0 << 16) | 0x200);
  assert.equal(task.run(), true);
  assert.deepEqual(
    task.read(BUFFER + 0x120, 9),
    [0x1000, 0x2000, 0x3000, 0x4000, 0x5000, 0x6000, 0x7000, 0, -0x1000],
  );
  assert.deepEqual(task.readRam(0x3000, 4), [0x1000, 0x2000, 0x3000, 0x4000]);
  assert.equal(task.ram[0x3200], 0x12);
  assert.equal(task.ram[0x3201], 0x34);
});

test('N_AUDIO RESAMPLE interpolates 184 samples, writes 16-byte state, and consumes VCO', () => {
  const task = new NTask();
  task.samples(
    BUFFER + 0x40,
    Array.from({ length: 200 }, (_, i) => (i + 1) * 100),
  );
  // pitch = 0x8000 (1.0x), init = 1, inOffset = 0x40, outSelect = 0 ($4F0)
  task.command(0x05000000 | 0x4000, (1 << 30) | (0x8000 << 14) | (0x40 << 2) | 0);
  assert.equal(task.run(), true);
  // History is 4 zeros at inBase; filter selects tap 3 (inBase + 6 = 0, then input[0..]).
  assert.deepEqual(task.read(BUFFER, 4), [0, 100, 200, 300]);
  // Saved 16-byte state holds next 4 history samples starting at sampleAddress[0] and fraction 0.
  assert.deepEqual(task.readRam(0x4000, 5), [18100, 18200, 18300, 18400, 0]);
});

test('N_AUDIO SETVOL and ENVMIXER apply linear ramp, signed clamp, and phase-invert XOR', () => {
  const task = new NTask();
  task.samples(BUFFER, [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000]);
  // Left target=0x4000, rate=0x00000000
  task.command(0x09004000, 0);
  // Right target=0x4000, rate=0x00000000
  task.command(0x09044000, 0);
  // Left init=0x4000, dry=0x7ffe (bit 0 = 0), wet=0x7fff (bit 0 = 1 -> right phase inverted!)
  task.command(0x09064000, (0x7ffe << 16) | 0x7fff);
  // ENVMIXER init=1, rightInit=0x4000, state=$5000
  task.command(0x03014000, 0x5000);
  assert.equal(task.run(), true);
  // Left mixes +1000 * 0x4000 * 0x7ffe -> +500; right sees ~1000 (-1001), rounded -> -500.
  assert.equal(task.read(DRY_LEFT, 1)[0], 500);
  assert.equal(task.read(AUX_LEFT, 1)[0], 500);
  assert.equal(task.read(DRY_RIGHT, 1)[0], -500);
  assert.equal(task.read(AUX_RIGHT, 1)[0], -500);
  // Saved 80-byte state preserves volumes at $5000 and parameters at $5040.
  assert.equal(task.view.getUint16(0x5000, false), 0x4000);
  assert.equal(task.view.getUint16(0x5040, false), 0x4000);
});

test('N_AUDIO rolls back RDRAM and DMEM cleanly when a command is unsupported', () => {
  const task = new NTask();
  task.ram.set([0xde, 0xad, 0xbe, 0xef, 1, 2, 3, 4], 0x4000);
  task.dmem.fill(0x55, BUFFER, BUFFER + 0x20);
  // First command writes to RDRAM $5000, second hits unsupported opcode 0x00.
  task.command(0x04000000 | (8 << 12) | 0, 0x4000);
  task.command(0x06000000 | (8 << 12) | 0, 0x5000);
  task.command(0x00000000, 0);
  assert.equal(task.run(), false);
  assert.equal(task.tasks.stats.fallbacks, 1);
  assert.equal(task.ram[0x5000], 0);
  assert.equal(task.dmem[BUFFER], 0x55);
});

test('N_AUDIO recognizes only matching code/data hashes and rejects bad metadata', () => {
  const ram = new Uint8Array(0x4000),
    dmem = new Uint8Array(4096),
    view = new DataView(dmem.buffer),
    tasks = new NAspMainTasks(ram);
  view.setUint32(0xfc0, 2, false);
  view.setUint32(0xfd0, 0x1000, false);
  view.setUint32(0xfd8, 0x2000, false);
  view.setUint32(0xfdc, nAspMainMicrocode.dataBytes, false);
  assert.equal(tasks.recognizes(view), false);
});
