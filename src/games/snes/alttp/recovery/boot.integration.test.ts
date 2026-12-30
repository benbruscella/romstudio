import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256 } from '../../../../core.js';
import { repositoryRoot } from '../../../../paths.js';
import { readSnesRom } from '../../../../media/snes.js';
import { SnesSystem } from '../../../../systems/snes/system.js';
import { executeWdc65816 } from '../../../../transpiler/wdc65816.js';

test('The Legend of Zelda: A Link to the Past PAL boots, uploads N-SPC audio, and renders Triforce intro', async (t) => {
  const recipe = JSON.parse(
    await readFile(join(repositoryRoot, 'src/games/snes/alttp/recipe.json'), 'utf8'),
  ) as {
    mediaDirectory: string;
    media: { name: string; sha256: string }[];
    cartridge: { canonicalSha256: string; mapping: 'lorom' | 'hirom'; sramBytes: number };
  };
  const path = join(repositoryRoot, recipe.mediaDirectory, recipe.media[0]!.name);
  try {
    await access(path);
  } catch {
    t.skip('The pinned Zelda: A Link to the Past ROM is not installed (docs/ROMS.md).');
    return;
  }
  const raw = new Uint8Array(await readFile(path));
  assert.equal(sha256(raw), recipe.media[0]!.sha256);
  const parsed = readSnesRom(raw);
  assert.equal(parsed.canonicalSha256, recipe.cartridge.canonicalSha256);
  assert.equal(parsed.header.mapping, 'lorom');
  assert.equal(parsed.header.region, 'PAL');
  assert.equal(parsed.header.sramBytes, 8192);

  const sys = new SnesSystem({
    rom: parsed.rom,
    mapping: parsed.header.mapping,
    pal: true,
    sramBytes: parsed.header.sramBytes,
  });
  let nonZeroAudio = 0;
  sys.bus.apu.onSample = (l, r) => {
    if (Math.abs(l) > 0.001 || Math.abs(r) > 0.001) {
      nonZeroAudio++;
    }
  };
  for (let f = 0; f < 450; f++) {
    sys.stepFrame(executeWdc65816);
  }
  assert.ok(sys.bus.apu.spc.pc < 0xffc0);
  assert.ok(nonZeroAudio > 10000);
  assert.equal(sys.bus.ppu.bgMode & 7, 1);
  assert.ok((sys.bus.ppu.inidisp & 0x80) === 0);
  let nonBlack = 0;
  for (let i = 0; i < sys.bus.ppu.rgba.length; i += 4) {
    if (sys.bus.ppu.rgba[i]! + sys.bus.ppu.rgba[i + 1]! + sys.bus.ppu.rgba[i + 2]! > 0) {
      nonBlack++;
    }
  }
  assert.ok(nonBlack > 2000);
});
