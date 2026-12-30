import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gameSources } from './game-library.js';
import { gameKey } from './game-id.js';
import { titles, resolveTitleId } from './titles.js';
import { pinnedMedia } from './media/library.js';
import { n64AcceptedKeys, n64StandardLegend } from './systems/n64/web/protocol.js';
import type { BrowserTitle, KeyLegendRow } from './web/shell-types.js';

test('discovery keeps games with the same name on different systems separate', async () => {
  const root = await mkdtemp(join(tmpdir(), 'romstudio-game-versions-'));
  try {
    for (const system of ['nes', 'c64']) {
      const directory = join(root, system, 'tetris');
      await mkdir(directory, { recursive: true });
      await writeFile(
        join(directory, 'recipe.json'),
        JSON.stringify({ system, title: 'Tetris', media: [] }),
      );
    }
    const sources = await gameSources(root);
    assert.deepEqual(
      sources.map((source) => source.key),
      ['c64/tetris', 'nes/tetris'],
    );
    assert.notEqual(sources[0]!.directory, sources[1]!.directory);
    await writeFile(
      join(root, 'c64/tetris/recipe.json'),
      JSON.stringify({ system: 'nes', media: [] }),
    );
    await assert.rejects(gameSources(root), /c64\/tetris.*system 'c64'/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('registered titles, recipe discovery and pinned media share qualified identities', async () => {
  const sources = await gameSources();
  // Local studies have a recipe but no site title until the owner ships them.
  assert.deepEqual(
    sources
      .filter((source) => source.recipe.delivery !== 'local')
      .map((source) => source.key)
      .sort(),
    Object.keys(titles).sort(),
  );
  for (const [key, title] of Object.entries(titles)) {
    assert.equal(key, gameKey(title.system, title.id));
    assert.equal(resolveTitleId(title.id), key);
  }
  const media = await pinnedMedia();
  assert.equal(new Set(media.map((medium) => medium.id)).size, media.length);
  assert.ok(
    media.every(
      (medium) =>
        medium.game.startsWith(medium.system + '/') && medium.id.startsWith(medium.game + '/'),
    ),
  );
});

test('every browser title maps only Mac-friendly keys and documents every mapped key in keyLegend', async () => {
  const forbidden = new Set([
    'Space',
    'F1',
    'F2',
    'F3',
    'F4',
    'F5',
    'F6',
    'F7',
    'F8',
    'F9',
    'F10',
    'F11',
    'F12',
  ]);
  const checkLegend = (
    label: string,
    mapped: readonly string[],
    legend: readonly KeyLegendRow[],
  ) => {
    const mappedSet = new Set(mapped);
    const shownSet = new Set(legend.flatMap((row) => row.codes));
    for (const code of [...mappedSet, ...shownSet]) {
      assert.ok(!forbidden.has(code), `${label}: forbidden key ${code}`);
    }
    const unshown = [...mappedSet].filter((code) => !shownSet.has(code));
    const unmapped = [...shownSet].filter((code) => !mappedSet.has(code));
    assert.deepEqual(unshown, [], `${label}: mapped keys missing from keyLegend`);
    assert.deepEqual(unmapped, [], `${label}: keyLegend codes missing from mapped keys`);
  };

  for (const [key, entry] of Object.entries(titles)) {
    const mod = (await import(`./games/${entry.system}/${entry.id}/web/title.js`)) as Record<
      string,
      unknown
    >;
    const adapter = (mod.title ?? Object.values(mod)[0]) as Partial<BrowserTitle>;
    if (entry.system === 'n64') {
      checkLegend(key, n64AcceptedKeys, adapter.keyLegend ?? n64StandardLegend);
    } else {
      assert.ok(adapter.keys?.length, `${key}: missing keys list`);
      assert.ok(adapter.keyLegend?.length, `${key}: missing keyLegend`);
      checkLegend(key, adapter.keys, adapter.keyLegend);
    }
  }
});
