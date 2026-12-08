import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { repositoryRoot } from '../../../../paths.js';
import { readN64Rom } from '../../../../media/n64.js';
import { prepareN64Startup, runN64Ipl3 } from '../../../../systems/n64/startup.js';
import { N64Recovery } from '../../../../transpiler/n64-recovery.js';
import { sm64BootFacts } from './fixture.js';

/** The declared start-up (prepareN64Startup) stands in for IPL3 in every SM64
 * build. Running the cartridge's own CIC-6102 IPL3 checks that stand-in. */
test('SM64 EU runs its own IPL3 to the entry, matching the declared start-up', async (t) => {
  const path = join(repositoryRoot, 'roms/n64/sm64/nus-nsmp-0.u1');
  try {
    await access(path);
  } catch {
    t.skip('The pinned SM64 cartridge is not installed.');
    return;
  }
  const { rom, header } = readN64Rom(await readFile(path));
  assert.equal(header.cic, sm64BootFacts.cic);
  const recovery = new N64Recovery(),
    booted = runN64Ipl3(rom, sm64BootFacts, {
      cpuStep: recovery.stepCpu,
      rspStep: recovery.stepRsp,
    }),
    declared = prepareN64Startup(rom, sm64BootFacts);
  // IPL3 verified the boot checksum (a mismatch hangs before the entry).
  assert.equal(booted.cpu.pc >>> 0, sm64BootFacts.entry >>> 0);
  assert.equal(booted.cpu.instructions, 6277570);
  const start = sm64BootFacts.entry & 0x1fffffff,
    loaded = (system: typeof booted) => system.memory.ram.bytes.subarray(start, start + 0x100000);
  assert.ok(Buffer.from(loaded(booted)).equals(Buffer.from(loaded(declared))));
  for (const address of [0x80000300, 0x80000308, 0x80000318]) {
    assert.equal(booted.memory.read32(address), declared.memory.read32(address));
  }
});
