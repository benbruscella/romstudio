import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { repositoryRoot } from '../../../../paths.js';
import { bootC64Cartridge } from '../../../../systems/c64/boot.js';
import { c64ConsoleMedia } from '../../../../systems/c64/console-media.js';

test('Jumpman Junior cartridge cold-boots to the title screen with sprites and SID audio', async (t) => {
  for (const rel of [
    'roms/c64/jmpmanjr/jmpmanjr.80',
    c64ConsoleMedia.chargen.path,
    c64ConsoleMedia.basic.path,
    c64ConsoleMedia.kernal.path,
  ]) {
    try {
      await access(join(repositoryRoot, rel));
    } catch {
      t.skip(`Required local C64 media not installed: ${rel}`);
      return;
    }
  }
  const boot = await bootC64Cartridge({
    recipePath: join(repositoryRoot, 'src/games/c64/jmpmanjr/recipe.json'),
    frames: 120,
  });
  assert.equal(boot.frames, 120);
  assert.ok(boot.sidWrites > 20);
  let nonBlack = 0;
  for (let i = 0; i < boot.pixels.length; i += 4) {
    if (boot.pixels[i]! + boot.pixels[i + 1]! + boot.pixels[i + 2]! > 0) {
      nonBlack++;
    }
  }
  assert.ok(nonBlack > 10000);
});
