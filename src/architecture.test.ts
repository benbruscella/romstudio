import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { repositoryRoot } from './paths.js';

/** Machine and compiler code serve every cartridge of a system, so it must
 * not depend on any one game (docs/ARCHITECTURE.md#systems-and-cartridges).
 * Game facts reach it through recipes and launch data, never imports. */
test('system, runtime and transpiler code import no game code', async () => {
  const offenders: string[] = [];
  for (const area of ['src/systems', 'src/runtime', 'src/transpiler']) {
    const root = join(repositoryRoot, area);
    for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.ts')) {
        continue;
      }
      const path = join(entry.parentPath, entry.name),
        source = await readFile(path, 'utf8');
      for (const match of source.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
        if (/(^|\/)games\//.test(match[1]!)) {
          offenders.push(`${relative(repositoryRoot, path)} imports ${match[1]}`);
        }
      }
    }
  }
  assert.deepEqual(offenders, []);
});
