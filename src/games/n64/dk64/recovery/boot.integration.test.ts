import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256 } from '../../../../core.js';
import { repositoryRoot } from '../../../../paths.js';
import { readN64Rom } from '../../../../media/n64.js';
import { Diagnostic } from '../../../../contracts.js';
import { N64Recovery } from '../../../../transpiler/n64-recovery.js';
import { n64BootFacts, prepareN64Startup, runN64Ipl3 } from '../../../../systems/n64/startup.js';
import { readN64BootImem } from '../../../../systems/n64/console-media.js';
import { compileVr4300, decodeVr4300 } from '../../../../transpiler/vr4300.js';
import type { Vr4300Machine } from '../../../../runtime/vr4300.js';

/** Records how far the shared N64 machine runs Donkey Kong 64 from its
 * recipe's boot facts alone. Update the boundary as the machine grows. */
test('DK64 USA boots from recipe facts through its own IPL3 and draws the opening logo', async (t) => {
  const recipe = JSON.parse(
    await readFile(join(repositoryRoot, 'src/games/n64/dk64/recipe.json'), 'utf8'),
  ) as {
    mediaDirectory: string;
    media: { name: string; sha256: string }[];
    cartridge: { canonicalSha256: string; gameCode: string; cic: string; bootCodeCrc32: string };
    launch: { entryPoint: number };
    hardware: { rdramBytes: number; tvType: string };
  };
  const path = join(repositoryRoot, recipe.mediaDirectory, recipe.media[0]!.name);
  try {
    await access(path);
  } catch {
    t.skip('The pinned DK64 cartridge is not installed (docs/ROMS.md).');
    return;
  }
  const raw = await readFile(path);
  assert.equal(sha256(raw), recipe.media[0]!.sha256);
  const cartridge = readN64Rom(raw);
  assert.equal(sha256(cartridge.rom), recipe.cartridge.canonicalSha256);
  assert.equal(cartridge.header.entryPoint, recipe.launch.entryPoint);
  assert.equal(cartridge.header.bootCodeCrc32.toString(16), recipe.cartridge.bootCodeCrc32);
  assert.equal(cartridge.header.cic, recipe.cartridge.cic);

  const facts = n64BootFacts(recipe);
  assert.deepEqual(facts, {
    entry: 0x80000400,
    ramBytes: 0x800000,
    tvType: 'NTSC',
    eepromBytes: 512,
    cic: '6105',
  });
  // Running its own IPL3 needs the IMEM words the console boot ROM leaves,
  // supplied locally and never committed (docs/ROMS.md).
  const recovery = new N64Recovery(),
    steps = { cpuStep: recovery.stepCpu, rspStep: recovery.stepRsp };
  assert.throws(
    () => runN64Ipl3(cartridge.rom, facts, steps),
    (error: Diagnostic) => error.code === 'N64_BOOT_IMEM',
  );

  const system = prepareN64Startup(cartridge.rom, facts);
  assert.equal(system.memory.ram.bytes.length, 0x800000);
  assert.equal(system.memory.read32(0x80000318), 0x800000); // osMemSize
  assert.equal(system.memory.read32(0x80000300), 1); // osTvType: NTSC

  // Original instructions, decoded as they are reached.
  const operations = new Map<string, (cpu: Vr4300Machine) => void>();
  const step = (cpu: Vr4300Machine) => {
    const word = cpu.bus.read32(cpu.pc),
      key = `${cpu.pc}:${word}`;
    let operation = operations.get(key);
    if (!operation) {
      operation = compileVr4300(decodeVr4300(word, cpu.pc));
      operations.set(key, operation);
    }
    operation(cpu);
  };
  while (system.cpu.pc !== 0x80000a04 && system.ticks < 100000) {
    system.step(step);
  }
  // The declared start-up stops here: DK64 reads RDRAM 0x002FE1C0 and,
  // unless it holds the word its CIC-6105 IPL3 leaves there (0xAD170014),
  // branches to itself forever.
  assert.equal(system.cpu.pc, 0x80000a04);
  assert.equal(system.cpu.instructions, 16025);
  assert.equal(system.memory.read32(0xa02fe1c0), 0);

  const bootImem = await readN64BootImem(repositoryRoot);
  if (!bootImem) {
    t.diagnostic('PIF boot IMEM not installed; skipping DK64 IPL3 (docs/ROMS.md).');
    return;
  }
  const booted = runN64Ipl3(cartridge.rom, facts, { ...steps, bootImem });
  assert.equal(booted.cpu.pc >>> 0, 0x80000400);
  assert.equal(booted.cpu.instructions, 7765320);
  assert.equal(booted.memory.read32(0xa02fe1c0) >>> 0, 0xad170014);
  // From its own IPL3, DK64 inflates its code, probes for a Rumble Pak
  // (none), reads the EEPROM status, and runs its own F3DEX2 microcode
  // (fifo 2.07) through the Nintendo logo into the spinning 3D coin.
  // Thirty RDP frames land at this exact instruction; every graphics
  // feature it uses on the way (palettes, LoadTile, packed vertex loads,
  // yielded tasks) runs without a gap.
  while (booted.memory.display.fullSyncs < 30 && booted.cpu.instructions < 450_000_000) {
    booted.step(recovery.stepCpu);
  }
  assert.equal(booted.memory.display.fullSyncs, 30);
  assert.equal(booted.cpu.instructions, 371969271);
  assert.equal(booted.memory.signal.starts, 120);
});
