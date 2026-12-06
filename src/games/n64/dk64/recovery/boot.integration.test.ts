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
import { compileVr4300, decodeVr4300 } from '../../../../transpiler/vr4300.js';
import type { Vr4300Machine } from '../../../../runtime/vr4300.js';

/** Records how far the shared N64 machine runs Donkey Kong 64 from its
 * recipe's boot facts alone. Update the boundary as the machine grows. */
test('DK64 USA boots from recipe facts to its CIC-6105 check on the shared machine', async (t) => {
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
    eepromBytes: 0,
    cic: '6105',
  });
  // Running its own IPL3 needs the IMEM words the console boot ROM leaves,
  // which this project does not carry (see runN64Ipl3).
  const recovery = new N64Recovery();
  assert.throws(
    () =>
      runN64Ipl3(cartridge.rom, facts, { cpuStep: recovery.stepCpu, rspStep: recovery.stepRsp }),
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
  // Current boundary from the declared start-up: DK64 reads RDRAM 0x002FE1C0
  // and, unless it holds the word its CIC-6105 IPL3 leaves there
  // (0xAD170014), branches to itself forever. Running that IPL3 with the
  // boot ROM's IMEM words produces it (checked outside the repository, since
  // the words are console bytes); the declared start-up does not.
  assert.equal(system.cpu.pc, 0x80000a04);
  assert.equal(system.cpu.instructions, 16025);
  assert.equal(system.memory.read32(0xa02fe1c0), 0);
});
