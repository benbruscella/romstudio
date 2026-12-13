import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { repositoryRoot } from '../../../../paths.js';
import { bootC64Tap } from '../../../../systems/c64/boot.js';
import { c64ConsoleMedia } from '../../../../systems/c64/console-media.js';

test('California Games Side 1 TAP loads via C64Datasette to the title screen with SID music', async (t) => {
  for (const rel of [
    'roms/c64/caligame/California_Games_Side_1.tap',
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
    recipePath: join(repositoryRoot, 'src/games/c64/caligame/recipe.json'),
    minPulsesLoaded: 300_000,
    motorOffCycles: 3_000_000,
    settleFrames: 120,
  });
  assert.equal(boot.frames, 120);
  assert.ok(boot.sidWrites > 10000);
});
