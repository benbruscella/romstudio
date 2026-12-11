import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256 } from '../../../../core.js';
import { repositoryRoot } from '../../../../paths.js';
import { readN64Rom } from '../../../../media/n64.js';
import { N64Recovery } from '../../../../transpiler/n64-recovery.js';
import { n64BootFacts, runN64Ipl3 } from '../../../../systems/n64/startup.js';

/** Records how far the shared N64 machine runs Quake 64 from its recipe's boot
 * facts alone. */
test('Quake 64 USA boots from recipe facts through CIC-6102 IPL3 and draws opening frames', async (t) => {
  const recipe = JSON.parse(
    await readFile(join(repositoryRoot, 'src/games/n64/quake64/recipe.json'), 'utf8'),
  ) as {
    mediaDirectory: string;
    media: { name: string; sha256: string }[];
    cartridge: { canonicalSha256: string; gameCode: string; cic: string; bootCodeCrc32: string };
    launch: { entryPoint: number };
    hardware: { rdramBytes: number; tvType: string; eepromBytes: number };
  };
  const path = join(repositoryRoot, recipe.mediaDirectory, recipe.media[0]!.name);
  try {
    await access(path);
  } catch {
    t.skip('The pinned Quake 64 cartridge is not installed (docs/ROMS.md).');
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
    ramBytes: 0x400000,
    tvType: 'NTSC',
    eepromBytes: 0,
    cic: '6102',
  });

  const recovery = new N64Recovery();
  const booted = runN64Ipl3(cartridge.rom, facts, {
    cpuStep: recovery.stepCpu,
    rspStep: recovery.stepRsp,
  });
  assert.equal(booted.cpu.pc >>> 0, 0x80000400);
  assert.equal(booted.cpu.instructions, 6351262);

  while (booted.memory.display.fullSyncs < 5 && booted.cpu.instructions < 120_000_000) {
    if (!booted.advanceIdle(100000)) {
      booted.step(recovery.stepCpu);
    }
  }
  assert.equal(booted.memory.display.fullSyncs, 5);
  assert.equal(booted.cpu.instructions, 80247885);
  assert.equal(booted.memory.signal.starts, 19);
});
