import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { repositoryRoot } from '../../../../paths.js';
import { bootC64Tap } from '../../../../systems/c64/boot.js';
import { c64ConsoleMedia } from '../../../../systems/c64/console-media.js';

test('The Goonies TAP loads via C64Datasette to the Datasoft title screen', async (t) => {
  for (const rel of [
    'roms/c64/goonies/Goonies.tap',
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
  const boot = await bootC64Tap({
    recipePath: join(repositoryRoot, 'src/games/c64/goonies/recipe.json'),
    minPulsesLoaded: 350_000,
    motorOffCycles: 3_000_000,
    settleFrames: 120,
  });
  assert.equal(boot.frames, 120);
  let nonBlack = 0;
  for (let i = 0; i < boot.pixels.length; i += 4) {
    if (boot.pixels[i]! + boot.pixels[i + 1]! + boot.pixels[i + 2]! > 0) {
      nonBlack++;
    }
  }
  assert.ok(nonBlack > 5000);
});
