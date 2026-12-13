import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  C64_DISPLAY_HEIGHT,
  C64_DISPLAY_WIDTH,
  C64_PAL_FRAME_CYCLES,
  c64Timing,
  isC64TimingId,
  type C64TimingId,
} from './hardware.js';

test('c64Timing resolves PAL 6569 and NTSC 6567 specs and rejects unknown ids', () => {
  assert.equal(C64_DISPLAY_WIDTH, 320);
  assert.equal(C64_DISPLAY_HEIGHT, 200);
  assert.equal(isC64TimingId('pal-6569'), true);
  assert.equal(isC64TimingId('ntsc-6567'), true);
  assert.equal(isC64TimingId('secam'), false);

  const pal = c64Timing('pal-6569');
  assert.equal(pal.region, 'PAL');
  assert.equal(pal.cyclesPerLine, 63);
  assert.equal(pal.linesPerFrame, 312);
  assert.equal(pal.frameCycles, C64_PAL_FRAME_CYCLES);
  assert.equal(pal.ciaTimerALatch, 0x4025);

  const ntsc = c64Timing('ntsc-6567');
  assert.equal(ntsc.region, 'NTSC');
  assert.equal(ntsc.cyclesPerLine, 65);
  assert.equal(ntsc.linesPerFrame, 263);
  assert.equal(ntsc.frameCycles, 17095);

  assert.throws(() => c64Timing('bad' as C64TimingId), /Unsupported C64 timing/);
});
