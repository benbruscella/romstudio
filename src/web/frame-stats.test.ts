import { test } from 'node:test';
import assert from 'node:assert/strict';
import { percentile, summarizeIntervals } from './frame-stats.js';

test('nearest-rank percentiles', () => {
  const values = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  assert.equal(percentile(values, 0.5), 5);
  assert.equal(percentile(values, 0.95), 10);
  assert.equal(percentile(values, 0), 1);
  assert.equal(percentile([], 0.5), 0);
});

test('a steady 25 Hz stream has no long frames and 25 frames in every second', () => {
  const times = Array.from({ length: 101 }, (_, n) => 1000 + n * 40);
  const summary = summarizeIntervals(times, 40);
  assert.equal(summary.fps, 25);
  assert.equal(summary.p99, 40);
  assert.equal(summary.long, 0);
  assert.equal(summary.worstSecond, 25);
  assert.equal(summary.bestSecond, 25);
});

test('one hitch shows in max, long frames and the worst second, not in the median', () => {
  const times: number[] = [];
  let at = 0;
  for (let n = 0; n < 100; n++) {
    times.push(at);
    at += n === 50 ? 200 : 40;
  }
  const summary = summarizeIntervals(times, 40);
  assert.equal(summary.p50, 40);
  assert.equal(summary.max, 200);
  assert.equal(summary.long, 1);
  assert.ok(summary.worstSecond < 25);
});
