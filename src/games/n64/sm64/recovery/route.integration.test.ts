import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gameBuildDirectory, repositoryRoot } from '../../../../paths.js';
import type { N64RouteEvent } from '../../../../systems/n64/input.js';
import { N64Display } from '../../../../systems/n64/display.js';
import { replayRdpFrame } from '../../../../systems/n64/rdp-stream.js';
import { renderN64ColorImage } from '../../../../systems/n64/render.js';
import { compareSm64Tiers, loadSm64Package, sm64Player } from './route.js';

test('SM64 play and reference tiers agree along the start of the recorded route', async (t) => {
  const directory = gameBuildDirectory('n64/sm64');
  try {
    await access(join(directory, 'checkpoint.json'));
  } catch {
    t.skip('Build the SM64 package first (roms build-game n64/sm64).');
    return;
  }
  const route = JSON.parse(
    await readFile(
      join(repositoryRoot, 'src/games/n64/sm64/routes/title-to-bob-omb.route.json'),
      'utf8',
    ),
  ) as N64RouteEvent[];
  // Title, language menu and file select: 130 polls.
  const result = await compareSm64Tiers(await loadSm64Package(directory), route, 130, {
    pictureEvery: 40,
  });
  assert.equal(result.firstMismatch, undefined, JSON.stringify(result.firstMismatch));
  assert.ok(result.statesCompared >= 129);
  assert.ok(result.pictures.length >= 2);
  assert.ok(result.picturesWithin, JSON.stringify(result.pictures));
});

test('SM64 pictures drawn in three bands equal pictures drawn whole', async (t) => {
  const directory = gameBuildDirectory('n64/sm64');
  try {
    await access(join(directory, 'checkpoint.json'));
  } catch {
    t.skip('Build the SM64 package first (roms build-game n64/sm64).');
    return;
  }
  const pkg = await loadSm64Package(directory);
  const route = JSON.parse(
    await readFile(
      join(repositoryRoot, 'src/games/n64/sm64/routes/title-to-bob-omb.route.json'),
      'utf8',
    ),
  ) as N64RouteEvent[];
  const { player } = sm64Player(pkg, 'play');
  player.controls.setRoute(route);
  const height = pkg.launch.height,
    rows = Math.ceil(height / 3);
  // One whole drawing, and three band drawings as the play tier's workers make.
  const drawings = [0, 1, 2, 3].map((index) => {
    const ram = player.system.memory.ram.bytes.slice(),
      display = new N64Display(
        ram,
        () => 0,
        () => {},
      );
    display.restore(player.system.memory.display.snapshot());
    const top = index ? (index - 1) * rows : 0,
      bottom = index === 0 || index === 3 ? 4096 : index * rows;
    display.setBand(top, bottom);
    return { ram, display, top, bottom: Math.min(bottom, height) };
  });
  let compared = 0;
  player.enablePlayTier((frame) => {
    for (const { ram, display } of drawings) {
      replayRdpFrame(frame, display, ram);
      display.commands.length = 0;
      display.fills.length = 0;
      display.triangles.length = 0;
      display.texture.loads.length = 0;
    }
    if (!frame.fullSync || player.system.memory.display.fullSyncs % 10) {
      return;
    }
    const [whole, ...bands] = drawings;
    const expected = renderN64ColorImage(whole!.ram, whole!.display.colorImage, height);
    for (const band of bands) {
      const rowsDrawn = renderN64ColorImage(
        band.ram,
        band.display.colorImage,
        height,
        band.top,
        band.bottom,
      );
      const width = band.display.colorImage.width * 4;
      assert.deepEqual(
        rowsDrawn,
        expected.subarray(band.top * width, band.bottom * width),
        `rows ${band.top}–${band.bottom} at FullSync ${player.system.memory.display.fullSyncs}`,
      );
    }
    compared++;
  });
  while (player.controls.polls < 130 && !player.gap) {
    player.advance(50);
  }
  assert.ok(compared >= 10, `compared ${compared} pictures`);
  // Each band drew only its own share of the pixels.
  const [whole, ...bands] = drawings;
  for (const band of bands) {
    assert.ok(band.display.pixels.written < whole!.display.pixels.written * 0.8);
  }
});
