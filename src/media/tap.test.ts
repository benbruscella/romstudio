import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readTapImage, tryReadTapImage } from './tap.js';

test('readTapImage decodes TAP v1 short and 24-bit long pulses', () => {
  const payload = [0x30, 0x42, 0x00, 0x00, 0x10, 0x00, 0x56];
  const tap = new Uint8Array(20 + payload.length);
  tap.set(Buffer.from('C64-TAPE-RAW', 'ascii'), 0);
  tap[12] = 1;
  new DataView(tap.buffer).setUint32(16, payload.length, true);
  tap.set(payload, 20);

  const parsed = readTapImage(tap);
  assert.equal(parsed.version, 1);
  assert.deepEqual([...parsed.pulses], [0x30 * 8, 0x42 * 8, 0x1000, 0x56 * 8]);
  assert.equal(parsed.totalCycles, 0x30 * 8 + 0x42 * 8 + 0x1000 + 0x56 * 8);
  assert.equal(tryReadTapImage(new Uint8Array(32)), undefined);
});
