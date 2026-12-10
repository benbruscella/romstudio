import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NesAudio } from './apu-audio.js';
import { isNesTimingId, nesTiming } from './hardware.js';
import { NesSystemBus, type NesLaunch } from './system.js';

function syntheticLaunch(timing: 'pal-2a07' | 'ntsc-2a03'): NesLaunch {
  const prg = new Uint8Array(16384);
  prg[0x3ffc] = 0x00;
  prg[0x3ffd] = 0x80;
  return {
    version: 1,
    system: 'nes',
    timing,
    ramFill: 0,
    cartridge: { mapper: 0, mirroring: 'horizontal', prg, chr: new Uint8Array(8192) },
  };
}

test('NES timing profiles distinguish PAL 2A07 and NTSC 2A03 without guessing', () => {
  assert.equal(isNesTimingId('pal-2a07'), true);
  assert.equal(isNesTimingId('ntsc-2a03'), true);
  assert.equal(isNesTimingId('dendy'), false);
  const pal = nesTiming('pal-2a07'),
    ntsc = nesTiming('ntsc-2a03');
  assert.equal(pal.linesPerFrame, 312);
  assert.equal(ntsc.linesPerFrame, 262);
  assert.equal(pal.ppuDotsNum / pal.ppuDotsDen, 3.2);
  assert.equal(ntsc.ppuDotsNum / ntsc.ppuDotsDen, 3);
  assert.throws(() => nesTiming('dendy' as 'pal-2a07'), /Unsupported NES timing/);
});

test('NTSC 2A03 bus runs 3 PPU dots per CPU cycle, 262 scanlines and NTSC APU frame steps', () => {
  const bus = new NesSystemBus(syntheticLaunch('ntsc-2a03'), false);
  // One full NTSC frame = 341 * 262 / 3 = 29780.666... CPU cycles.
  bus.advanceTo(29780);
  assert.equal(bus.ppu.frames, 0);
  bus.advanceTo(29781);
  assert.equal(bus.ppu.frames, 1);
  assert.equal(bus.ppu.line, 0);
  assert.equal(bus.ppu.dot, 1);
  // NTSC 4-step frame counter fires Q1..Q4 at 7457, 14913, 22371, 29829.
  assert.equal(bus.apu.frame.quarterClocks, 3);
  assert.equal(bus.apu.frame.halfClocks, 1);
  assert.equal(bus.apu.frame.irq, false);
  bus.advanceTo(29829);
  assert.equal(bus.apu.frame.quarterClocks, 4);
  assert.equal(bus.apu.frame.halfClocks, 2);
  assert.equal(bus.apu.frame.irq, true);
  // NTSC audio sample rate uses NTSC CPU clock.
  const audio = new NesAudio(bus.apu, 48000);
  bus.apu.onClock = audio.tick;
  bus.advanceTo(29829 + bus.timing.cpuHz);
  assert.equal(audio.take().length, 48000);
});
