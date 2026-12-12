import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSnesRom, tryReadSnesRom } from './snes.js';

function syntheticLoRom(title = 'TEST SNES ROM'): Uint8Array {
  const rom = new Uint8Array(0x10000);
  const hdr = 0x7fc0;
  const padded = title.padEnd(21, ' ');
  for (let i = 0; i < 21; i++) {
    rom[hdr + i] = padded.charCodeAt(i);
  }
  rom[hdr + 0x15] = 0x20; // LoROM SlowROM
  rom[hdr + 0x16] = 0x02; // ROM + RAM + Battery
  rom[hdr + 0x17] = 0x09; // 512 KiB
  rom[hdr + 0x18] = 0x01; // 2 KiB SRAM
  rom[hdr + 0x19] = 0x02; // PAL Europe
  rom[hdr + 0x1b] = 0x01; // Rev 1
  rom[hdr + 0x1c] = 0xc9;
  rom[hdr + 0x1d] = 0x3a;
  rom[hdr + 0x1e] = 0x36;
  rom[hdr + 0x1f] = 0xc5;
  rom[hdr + 0x2a] = 0x6a;
  rom[hdr + 0x2b] = 0x81; // NMI $816A
  rom[hdr + 0x2e] = 0x74;
  rom[hdr + 0x2f] = 0x83; // IRQ $8374
  rom[hdr + 0x3c] = 0x00;
  rom[hdr + 0x3d] = 0x80; // RESET $8000
  return rom;
}

test('readSnesRom parses LoROM headers and strips 512-byte copier headers', () => {
  const rom = syntheticLoRom('SUPER MARIOWORLD');
  const direct = readSnesRom(rom);
  assert.equal(direct.header.title, 'SUPER MARIOWORLD');
  assert.equal(direct.header.mapping, 'lorom');
  assert.equal(direct.header.region, 'PAL');
  assert.equal(direct.header.sramBytes, 2048);
  assert.equal(direct.header.resetVector, 0x8000);
  assert.equal(direct.header.nmiVector, 0x816a);
  assert.equal(direct.header.irqVector, 0x8374);
  assert.equal(direct.header.checksumValid, true);
  assert.equal(direct.header.hasCopierHeader, false);

  const smc = new Uint8Array(512 + rom.length);
  smc.set(rom, 512);
  const withHeader = readSnesRom(smc);
  assert.equal(withHeader.header.hasCopierHeader, true);
  assert.equal(withHeader.canonicalSha256, direct.canonicalSha256);
  assert.notEqual(withHeader.rawSha256, direct.rawSha256);
});

test('tryReadSnesRom rejects non-SNES payloads cleanly', () => {
  assert.equal(tryReadSnesRom(new Uint8Array(1024)), undefined);
  assert.equal(tryReadSnesRom(new Uint8Array(0x8000)), undefined);
});
