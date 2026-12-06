import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Diagnostic } from '../../contracts.js';
import { N64Recovery } from '../../transpiler/n64-recovery.js';
import { syntheticN64Hardware } from './hardware.js';
import { n64ConsoleMedia, parseN64BootImem } from './console-media.js';
import { n64BootFacts, runN64Ipl3, type N64BootFacts } from './startup.js';

/** A stand-in boot program: records what the PIF handed it, then jumps to
 * the entry, as a retail IPL3 does after loading the game. */
function cartridgeWithBootCode(words: number[]): Uint8Array {
  const cartridge = new Uint8Array(0x2000),
    view = new DataView(cartridge.buffer);
  words.forEach((word, index) => view.setUint32(0x40 + index * 4, word, false));
  return cartridge;
}
const recordHandOff = [
  0x3c08a000, // lui   t0, 0xa000
  0xad140300, // sw    s4, 0x300(t0)   TV type
  0xad160304, // sw    s6, 0x304(t0)   CIC seed
  0x3c0aa470, // lui   t2, 0xa470
  0x8d49000c, // lw    t1, 0xc(t2)     RI_SELECT
  0xad090308, // sw    t1, 0x308(t0)
  0xafbd0000, // sw    sp, 0(sp)
  0x3c198000, // lui   t9, 0x8000
  0x37390400, // ori   t9, t9, 0x400
  0x03200008, // jr    t9
  0x00000000, // nop
];
const facts: N64BootFacts = { entry: 0x80000400, ...syntheticN64Hardware, cic: '6102' };

test('IPL3 runs from SP DMEM with the PIF hand-off and returns at the entry', () => {
  const recovery = new N64Recovery(),
    system = runN64Ipl3(cartridgeWithBootCode(recordHandOff), facts, {
      cpuStep: recovery.stepCpu,
      rspStep: recovery.stepRsp,
    });
  assert.equal(system.cpu.pc >>> 0, 0x80000400);
  assert.equal(system.memory.read32(0x80000300), 0); // PAL
  assert.equal(system.memory.read32(0x80000304), 0x3f); // CIC-6102 seed
  assert.equal(system.memory.read32(0x80000308), 0x14); // RDRAM configured
  assert.equal(system.memory.read32(0x80000318), syntheticN64Hardware.ramBytes);
  assert.equal(system.memory.read32(0xa4001ff0) >>> 0, 0xa4001ff0); // sp in IMEM
});

test('IPL3 refuses to run without the facts it depends on', () => {
  const recovery = new N64Recovery(),
    steps = { cpuStep: recovery.stepCpu, rspStep: recovery.stepRsp },
    cartridge = cartridgeWithBootCode(recordHandOff);
  assert.throws(
    () => runN64Ipl3(cartridge, { entry: facts.entry, ...syntheticN64Hardware }, steps),
    (error: Diagnostic) => error.code === 'N64_CIC',
  );
  assert.throws(
    () => runN64Ipl3(cartridge, { ...facts, cic: '6105' }, steps),
    (error: Diagnostic) => error.code === 'N64_BOOT_IMEM',
  );
  // A boot program that never reaches the entry (a failed checksum hangs).
  assert.throws(
    () =>
      runN64Ipl3(cartridgeWithBootCode([0x1000ffff, 0]), facts, {
        ...steps,
        maxInstructions: 1000,
      }),
    (error: Diagnostic) => error.code === 'N64_IPL3',
  );
  assert.throws(
    () => n64BootFacts({ launch: { entryPoint: 0x80000400 }, cartridge: { cic: '7101' } }),
    (error: Diagnostic) => error.code === 'N64_CIC',
  );
});

test('a local PIF boot IMEM file must match its pinned identity', () => {
  assert.throws(
    () => parseN64BootImem(new Uint8Array(n64ConsoleMedia.bootImem.bytes)),
    (error: Diagnostic) => error.code === 'N64_BOOT_IMEM',
  );
  assert.throws(
    () => parseN64BootImem(new Uint8Array(16)),
    (error: Diagnostic) => error.code === 'N64_BOOT_IMEM',
  );
});
