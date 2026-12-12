import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Diagnostic, sha256 } from '../../core.js';
import { readSnesRom, type ParsedSnesRom } from '../../media/snes.js';
import { repositoryRoot } from '../../paths.js';
import type { StartupOptions } from '../../startup.js';
import type { SnesLaunch } from './system.js';

export interface SnesRecipe {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly title: string;
  readonly system: 'snes';
  readonly mediaDirectory: string;
  readonly media: readonly { readonly name: string; readonly sha256: string }[];
  readonly cartridge: {
    readonly canonicalSha256: string;
    readonly title: string;
    readonly mapping: 'lorom' | 'hirom';
    readonly region: 'PAL' | 'NTSC';
    readonly sramBytes: number;
  };
}

export async function loadSnesCartridge(
  recipePath: string,
  options: StartupOptions = {},
): Promise<{
  recipe: SnesRecipe;
  recipeBytes: Uint8Array;
  media: ParsedSnesRom;
  launch: SnesLaunch;
}> {
  const recipeBytes = await readFile(options.recipePath ?? recipePath);
  const recipe = JSON.parse(recipeBytes.toString('utf8')) as SnesRecipe;
  if (recipe.system !== 'snes' || recipe.media.length !== 1) {
    throw new Diagnostic('SNES_RECIPE', 'Invalid SNES recipe.');
  }
  const mediaDir = options.mediaDirectory ?? join(repositoryRoot, recipe.mediaDirectory);
  const file = recipe.media[0]!;
  const raw = new Uint8Array(await readFile(join(mediaDir, file.name)));
  const rawHash = sha256(raw);
  const media = readSnesRom(raw);
  if (rawHash !== file.sha256 && media.canonicalSha256 !== recipe.cartridge.canonicalSha256) {
    throw new Diagnostic(
      'SNES_MEDIA_HASH',
      `Pinned SNES ROM mismatch for ${file.name} (expected ${file.sha256}, got ${rawHash}).`,
    );
  }
  if (media.canonicalSha256 !== recipe.cartridge.canonicalSha256) {
    throw new Diagnostic('SNES_CANONICAL_HASH', 'Canonical SNES ROM hash mismatch.');
  }
  return {
    recipe,
    recipeBytes,
    media,
    launch: {
      mapping: media.header.mapping,
      pal: media.header.region === 'PAL',
      sramBytes: media.header.sramBytes,
      rom: media.rom,
    },
  };
}
