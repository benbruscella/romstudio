import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareFrameBuffers } from './check-play-tier.js';

test('compareFrameBuffers measures identical and differing RGBA pixels accurately', () => {
  const ref = new Uint8Array([
    10, 20, 30, 255, 100, 110, 120, 255, 200, 210, 220, 255, 50, 60, 70, 255,
  ]);
  const identical = compareFrameBuffers(ref, new Uint8Array(ref));
  assert.equal(identical.pixels, 4);
  assert.equal(identical.differingPixels, 0);
  assert.equal(identical.differingPercent, 0);
  assert.equal(identical.meanAbsoluteError, 0);
  assert.equal(identical.maxChannelError, 0);

  const shifted = new Uint8Array(ref);
  // Pixel 0: within threshold (10 <= 24); Pixel 2: exceeds threshold (60 > 24).
  shifted[0] = 20;
  shifted[8] = 140;
  const diff = compareFrameBuffers(ref, shifted, 24);
  assert.equal(diff.pixels, 4);
  assert.equal(diff.differingPixels, 1);
  assert.equal(diff.differingPercent, 25);
  assert.equal(diff.maxChannelError, 60);
  assert.ok(Math.abs(diff.meanAbsoluteError - 70 / 12) < 1e-6);
});

test('compareFrameBuffers rejects mismatched framebuffer sizes', () => {
  assert.throws(
    () => compareFrameBuffers(new Uint8Array(8), new Uint8Array(12)),
    /Framebuffer length mismatch/,
  );
});
