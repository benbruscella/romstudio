import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AddressSpace } from '../../memory.js';
import { Machine } from '../../runtime/mos6502.js';
import { readTapImage } from '../../media/tap.js';
import { C64Datasette } from './datasette.js';
import { C64SystemBus } from './system.js';
import { renderC64, type VideoSnapshot } from './render.js';
import { captureC64, restoreC64 } from './snapshot.js';

test('Datasette feeds TAP pulse falling edges into CIA1 FLAG1 when play and motor are active', () => {
  const payload = [0x10, 0x20, 0x10]; // 128, 256, 128 cycles
  const raw = new Uint8Array(20 + payload.length);
  raw.set(Buffer.from('C64-TAPE-RAW', 'ascii'), 0);
  raw[12] = 1;
  new DataView(raw.buffer).setUint32(16, payload.length, true);
  raw.set(payload, 20);

  const datasette = new C64Datasette(readTapImage(raw));
  const bus = new C64SystemBus(new AddressSpace(), { datasette });
  // Play not pressed -> sense bit 4 is high (1).
  assert.equal(bus.read(1) & 0x10, 0x10);
  datasette.pressPlay();
  assert.equal(bus.read(1) & 0x10, 0);

  // Motor off (bit 5 = 1) -> no pulses delivered.
  bus.write(1, 0x37);
  bus.advanceTo(200);
  assert.equal(bus.cia1.read(13) & 0x10, 0);

  // Motor on (bit 5 = 0) -> first pulse at +128 cycles latches FLAG1.
  bus.write(1, 0x17);
  bus.advanceTo(327);
  assert.equal(bus.cia1.read(13) & 0x10, 0);
  bus.advanceTo(328);
  assert.equal(bus.cia1.read(13) & 0x10, 0x10);
  assert.equal(datasette.pulsesDelivered, 1);

  // Second pulse at +256 cycles.
  bus.advanceTo(328 + 256);
  assert.equal(bus.cia1.read(13) & 0x10, 0x10);
  assert.equal(datasette.pulsesDelivered, 2);
});

test('C64SystemBus maps cartridge ROML/ROMH, SID Voice 3 RNG, VIC collisions, and CIA2 NMI', () => {
  const romL = new Uint8Array(8192).fill(0xea);
  const romH = new Uint8Array(8192).fill(0x60);
  romL[0] = 0xa9;
  romH[0] = 0x4c;
  const chargen = new Uint8Array(4096);
  chargen[8] = 0xaa;
  const bus = new C64SystemBus(new AddressSpace(), {
    chargen,
    cartridge: { exrom: false, game: false, romL, romH },
  });
  assert.equal(bus.read(0x8000), 0xa9);
  assert.equal(bus.read(0xa000), 0x4c);
  // Writes go to underlying RAM, visible once cartridge is banked out.
  bus.write(0x8000, 0x77);
  assert.equal(bus.read(0x8000), 0xa9);
  bus.write(1, 0x30);
  assert.equal(bus.read(0x8000), 0x77);
  bus.write(1, 0x37);

  // SID Voice 3 noise readback at $D41B advances deterministically with cycles.
  bus.write(0xd40e, 0xff);
  bus.write(0xd40f, 0xff);
  bus.write(0xd412, 0x80); // Noise waveform
  bus.advanceTo(5000);
  const sample1 = bus.read(0xd41b);
  bus.advanceTo(10000);
  const sample2 = bus.read(0xd41b);
  assert.notEqual(sample1, sample2);

  // VIC-II sprite-sprite and sprite-background collisions latch and clear on read.
  const video: VideoSnapshot = {
    ram: new Uint8Array(65536),
    known: new Uint8Array(65536).fill(1),
    colour: new Uint8Array(1024).fill(1),
    registers: new Uint8Array(64),
    bank: 0,
    chargen,
  };
  video.registers[0x11] = 0x1b;
  video.registers[0x16] = 8;
  video.registers[0x18] = 0x14; // Screen $0400, chargen at $1000
  video.ram[0x400] = 1; // Glyph 1 in chargen has 0xAA at row 0
  video.registers[0x15] = 0x03; // Sprites 0 and 1 enabled
  video.registers[0] = 24;
  video.registers[1] = 50;
  video.registers[2] = 24;
  video.registers[3] = 50;
  video.ram[0x7f8] = 0x30;
  video.ram[0x7f9] = 0x30;
  video.ram[0xc00] = 0x80;
  const collisions = { sprite: 0, background: 0 };
  renderC64(video, {
    start: 0,
    end: 1,
    pixels: new Uint8Array(320 * 200 * 4),
    foreground: new Uint8Array(320 * 200),
    collisions,
  });
  assert.equal(collisions.sprite, 0x03);
  assert.equal(collisions.background, 0x03);
  bus.vic.recordCollisions(collisions.sprite, collisions.background);
  assert.equal(bus.read(0xd01e), 0x03);
  assert.equal(bus.read(0xd01e), 0x00);
  assert.equal(bus.read(0xd01f), 0x03);
  assert.equal(bus.read(0xd01f), 0x00);

  // Checkpoint preserves cartridge, chargen, and Voice 3 state.
  const machine = new Machine(bus);
  machine.pc = 0x8000;
  machine.cycles = bus.clock;
  const restored = restoreC64(captureC64(bus, machine));
  assert.equal(restored.bus.read(0x8000), 0xa9);
  assert.equal(restored.bus.chargen?.[8], 0xaa);

  // CIA2 NMI triggers edge-triggered jump to $0318 (or $FFFA when KERNAL unmapped).
  bus.write(0x318, 0x00);
  bus.write(0x319, 0x90);
  bus.cia2.write(4, 2);
  bus.cia2.write(5, 0);
  bus.cia2.write(13, 0x81);
  bus.cia2.write(14, 0x11);
  machine.cycles = bus.clock + 5;
  assert.equal(bus.boundary(machine), true);
  assert.equal(machine.pc, 0x9000);
});
