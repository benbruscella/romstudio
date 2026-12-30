import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NesCartridge } from './cartridge.js';
const board = (mapper = 0) => {
  const prg = new Uint8Array(32768),
    chr = new Uint8Array(16384);
  prg.fill(1, 0, 16384);
  prg.fill(2, 16384);
  for (let i = 0; i < 4; i++) {
    chr.fill(10 + i, i * 4096, (i + 1) * 4096);
  }
  return new NesCartridge({
    mapper,
    mirroring: 'vertical',
    prg,
    chr: mapper ? chr : chr.slice(0, 8192),
  });
};
test('NROM maps chips and physical vertical nametable wiring', () => {
  const c = board();
  assert.equal(c.readCpu(0x8000), 1);
  assert.equal(c.readCpu(0xffff), 2);
  assert.equal(c.readChr(0x1000), 11);
  assert.deepEqual(
    [0x2000, 0x2400, 0x2800, 0x2c00].map((a) => c.nametableOffset(a)),
    [0, 1024, 0, 1024],
  );
  c.writeCpu(0x8000, 3, 0);
  assert.equal(c.readCpu(0x8000), 1);
});
test('MMC1 commits five serial bits, switches PRG/CHR and ignores consecutive RMW data writes', () => {
  const c = board(1);
  let cycle = 0;
  const write = (address: number, value: number) => {
    for (let bit = 0; bit < 5; bit++) {
      c.writeCpu(address, (value >>> bit) & 1, cycle);
      cycle += 3;
    }
  };
  write(0xe000, 1);
  assert.equal(c.readCpu(0x8000), 2);
  write(0x8000, 0x1e);
  write(0xa000, 2);
  write(0xc000, 3);
  assert.equal(c.readChr(0), 12);
  assert.equal(c.readChr(0x1000), 13);
  c.writeCpu(0x8000, 128, 100);
  c.writeCpu(0x8000, 1, 104);
  const shifted = c.registers.shift;
  c.writeCpu(0x8000, 0, 105);
  assert.equal(c.registers.shift, shifted);
  c.writeCpu(0x8000, 128, 106);
  assert.equal(c.registers.shift, 16);
});
test('MMC3 switches 8 KiB PRG and 1/2 KiB CHR windows, mirroring, RAM protect and scanline IRQs', () => {
  const prg = new Uint8Array(65536); // 8 x 8 KiB banks
  for (let b = 0; b < 8; b++) {
    prg.fill(0x10 + b, b * 8192, (b + 1) * 8192);
  }
  const chr = new Uint8Array(16384); // 16 x 1 KiB banks
  for (let b = 0; b < 16; b++) {
    chr.fill(0x40 + b, b * 1024, (b + 1) * 1024);
  }
  const c = new NesCartridge({ mapper: 4, mirroring: 'vertical', prg, chr });
  // Default mode 0: $C000 = second-last (6), $E000 = last (7).
  assert.equal(c.readCpu(0xc000), 0x16);
  assert.equal(c.readCpu(0xe000), 0x17);
  // Select R6 = 3 ($8000), R7 = 5 ($A000).
  c.writeCpu(0x8000, 6, 0);
  c.writeCpu(0x8001, 3, 1);
  c.writeCpu(0x8000, 7, 2);
  c.writeCpu(0x8001, 5, 3);
  assert.equal(c.readCpu(0x8000), 0x13);
  assert.equal(c.readCpu(0xa000), 0x15);
  // Mode 1 swaps $8000 and $C000.
  c.writeCpu(0x8000, 0x46, 4);
  assert.equal(c.readCpu(0x8000), 0x16);
  assert.equal(c.readCpu(0xc000), 0x13);
  // CHR banks: R0=4 (2 KiB -> 4,5), R2=9 (1 KiB) with A12 inversion off then on.
  c.writeCpu(0x8000, 0, 5);
  c.writeCpu(0x8001, 5, 6); // odd masked to 4
  c.writeCpu(0x8000, 2, 7);
  c.writeCpu(0x8001, 9, 8);
  assert.equal(c.readChr(0x0000), 0x44);
  assert.equal(c.readChr(0x0400), 0x45);
  assert.equal(c.readChr(0x1000), 0x49);
  c.writeCpu(0x8000, 0x80, 9);
  assert.equal(c.readChr(0x0000), 0x49);
  assert.equal(c.readChr(0x1000), 0x44);
  // Mirroring toggle ($A000) and PRG RAM write protect ($A001).
  c.writeCpu(0xa000, 1, 10);
  assert.deepEqual(
    [0x2000, 0x2400, 0x2800, 0x2c00].map((a) => c.nametableOffset(a)),
    [0, 0, 1024, 1024],
  );
  c.writeCpu(0x6000, 0xaa, 11);
  assert.equal(c.readCpu(0x6000), 0xaa);
  c.writeCpu(0xa001, 0xc0, 12); // enabled + write protected
  c.writeCpu(0x6000, 0x55, 13);
  assert.equal(c.readCpu(0x6000), 0xaa);
  // Scanline IRQ latch=2, reload, enable -> fires after 3 clocks (reload 2, 1, 0).
  c.writeCpu(0xc000, 2, 14);
  c.writeCpu(0xc001, 0, 15);
  c.writeCpu(0xe001, 0, 16);
  c.clockIrq();
  assert.equal(c.irq, false);
  c.clockIrq();
  assert.equal(c.irq, false);
  c.clockIrq();
  assert.equal(c.irq, true);
  const snap = c.snapshot();
  c.writeCpu(0xe000, 0, 17); // disable + ack
  assert.equal(c.irq, false);
  c.restore(snap);
  assert.equal(c.irq, true);
});
