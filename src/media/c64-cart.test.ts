import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readC64Cartridge, tryReadC64Cartridge } from './c64-cart.js';

function syntheticCart16k(): Uint8Array {
  const rom = new Uint8Array(16384);
  rom.set([0x09, 0x80, 0x20, 0x80, 0xc3, 0xc2, 0xcd, 0x38, 0x30], 0);
  rom[0x2000] = 0x42;
  return rom;
}

test('readC64Cartridge parses raw 8 KiB and 16 KiB CBM80 cartridges', () => {
  const rom16 = syntheticCart16k();
  const cart16 = readC64Cartridge(rom16);
  assert.equal(cart16.format, 'raw-80');
  assert.equal(cart16.exrom, false);
  assert.equal(cart16.game, false);
  assert.equal(cart16.coldStart, 0x8009);
  assert.equal(cart16.warmStart, 0x8020);
  assert.equal(cart16.romL.length, 8192);
  assert.equal(cart16.romH?.length, 8192);
  assert.equal(cart16.romH?.[0], 0x42);

  const rom8 = rom16.slice(0, 8192);
  const cart8 = readC64Cartridge(rom8);
  assert.equal(cart8.exrom, false);
  assert.equal(cart8.game, true);
  assert.equal(cart8.romH, undefined);

  assert.equal(tryReadC64Cartridge(new Uint8Array(16384)), undefined);
});

test('readC64Cartridge parses standard type-0 CRT containers', () => {
  const rom = syntheticCart16k();
  const crt = new Uint8Array(64 + 16 + rom.length);
  crt.set(Buffer.from('C64 CARTRIDGE   ', 'ascii'), 0);
  const view = new DataView(crt.buffer);
  view.setUint32(16, 64, false);
  view.setUint16(20, 0x0100, false);
  view.setUint16(22, 0, false);
  crt[24] = 0; // EXROM
  crt[25] = 0; // GAME
  crt.set(Buffer.from('TEST CART', 'ascii'), 32);
  crt.set(Buffer.from('CHIP', 'ascii'), 64);
  view.setUint32(68, 16 + rom.length, false);
  view.setUint16(72, 0, false);
  view.setUint16(74, 0, false);
  view.setUint16(76, 0x8000, false);
  view.setUint16(78, rom.length, false);
  crt.set(rom, 80);

  const parsed = readC64Cartridge(crt);
  assert.equal(parsed.format, 'crt');
  assert.equal(parsed.name, 'TEST CART');
  assert.equal(parsed.coldStart, 0x8009);
  assert.equal(parsed.romH?.[0], 0x42);
});
