import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guestPeriod, summarizeLateness } from './measure.js';

const tick = 93750; // guest ticks per millisecond
/** Frames every 40 guest ms, produced at `start + 40n + extra[n]` wall ms. */
const frames = (count: number, extra: Record<number, number> = {}) =>
  Array.from({ length: count }, (_, n) => ({
    at: 1000 + n * 40 + (extra[n] ?? 0),
    ticks: n * 40 * tick,
  }));

test('the frame period comes from guest time', () => {
  assert.equal(guestPeriod(frames(30)), 40);
});

test('a steady stream is never late; one late frame shows once', () => {
  assert.deepEqual(summarizeLateness(frames(100), 40), {
    p50: 0,
    p95: 0,
    p99: 0,
    max: 0,
    overPeriod: 0,
    hitches: 0,
  });
  const late = summarizeLateness(frames(100, { 60: 55 }), 40);
  assert.equal(late.max, 55);
  assert.equal(late.overPeriod, 1);
  assert.equal(late.hitches, 0);
});

test('falling 120 ms behind is one hitch, measured from the new start after it', () => {
  const extra: Record<number, number> = {};
  for (let n = 50; n < 100; n++) {
    extra[n] = 200; // pacing restarted 200 ms later
  }
  const result = summarizeLateness(frames(100, extra), 40);
  assert.equal(result.hitches, 1);
  assert.equal(result.overPeriod, 1);
});

test('a frame produced early from time banked during a load is not late and not the reference', () => {
  const result = summarizeLateness(frames(100, { 70: -250 }), 40);
  assert.equal(result.max, 0);
  assert.equal(result.hitches, 0);
});
