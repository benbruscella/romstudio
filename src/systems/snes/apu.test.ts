import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SnesApu } from './apu.js';

test('SPC700 clean-room IPL boots to $AA/$BB, uploads a block into ARAM, and jumps to entry', () => {
  const apu = new SnesApu(3546895);
  // Step until IPL signals ready ($AA on port 0, $BB on port 1).
  let guard = 0;
  while ((apu.cpuRead(0) !== 0xaa || apu.cpuRead(1) !== 0xbb) && guard++ < 5000) {
    apu.advance(8);
  }
  assert.equal(apu.cpuRead(0), 0xaa);
  assert.equal(apu.cpuRead(1), 0xbb);

  // Upload a tiny SPC700 program at $0200 that writes $42 to port 0 and loops:
  // $0200: 8F 42 F4  MOV $F4, #$42
  // $0203: 2F FE     BRA $0203
  const payload = [0x8f, 0x42, 0xf4, 0x2f, 0xfe];
  apu.cpuWrite(2, 0x00); // dest low
  apu.cpuWrite(3, 0x02); // dest high ($0200)
  apu.cpuWrite(1, 0x01); // non-zero -> transfer
  apu.cpuWrite(0, 0xcc); // start handshake
  guard = 0;
  while (apu.cpuRead(0) !== 0xcc && guard++ < 5000) {
    apu.advance(8);
  }
  assert.equal(apu.cpuRead(0), 0xcc);

  for (let i = 0; i < payload.length; i++) {
    apu.cpuWrite(1, payload[i]!);
    apu.cpuWrite(0, i);
    guard = 0;
    while (apu.cpuRead(0) !== i && guard++ < 5000) {
      apu.advance(8);
    }
    assert.equal(apu.cpuRead(0), i);
  }

  // End transfer and jump to $0200 (port 1 = 0, port 0 = i + 2).
  apu.cpuWrite(2, 0x00);
  apu.cpuWrite(3, 0x02);
  apu.cpuWrite(1, 0x00);
  apu.cpuWrite(0, payload.length + 2);
  guard = 0;
  while (apu.cpuRead(0) !== 0x42 && guard++ < 5000) {
    apu.advance(8);
  }
  assert.equal(apu.cpuRead(0), 0x42);
  assert.deepEqual([...apu.spc.ram.subarray(0x0200, 0x0205)], payload);
});
