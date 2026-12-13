import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { repositoryRoot } from '../../../../paths.js';
import { bootC64Tap } from '../../../../systems/c64/boot.js';
import { c64ConsoleMedia } from '../../../../systems/c64/console-media.js';

test('Boulder Dash TAP loads via C64Datasette to the First Star title screen with SID music', async (t) => {
  for (const rel of [
    'roms/c64/boulderdash/Pack_of_Aces_Side_A.tap',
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
    recipePath: join(repositoryRoot, 'src/games/c64/boulderdash/recipe.json'),
    startPulse: 1_225_536,
    minPulsesLoaded: 100_000,
    motorOffCycles: 6_000_000,
    settleFrames: 120,
    undocumentedOpcodes: [
      0x1a, 0x3a, 0x5a, 0x7a, 0xda, 0xfa, 0x80, 0x82, 0x89, 0xc2, 0xe2, 0x04, 0x44, 0x64, 0x14,
      0x34, 0x54, 0x74, 0xd4, 0xf4, 0x0c, 0x1c, 0x3c, 0x5c, 0x7c, 0xdc, 0xfc, 0xc7, 0xd7, 0xcf,
      0xdf, 0xdb, 0xc3, 0xd3,
    ],
  });
  assert.equal(boot.frames, 120);
  assert.ok(boot.sidWrites > 500);
});
