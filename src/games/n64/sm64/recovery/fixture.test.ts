import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { repositoryRoot } from '../../../../paths.js';
import { n64BootFacts } from '../../../../systems/n64/startup.js';
import { sm64BootFacts } from './fixture.js';

test('SM64 boot facts are the ones its recipe declares', async () => {
  const recipe = JSON.parse(
    await readFile(join(repositoryRoot, 'src/games/n64/sm64/recipe.json'), 'utf8'),
  ) as Parameters<typeof n64BootFacts>[0];
  assert.deepEqual(n64BootFacts(recipe), sm64BootFacts);
});
