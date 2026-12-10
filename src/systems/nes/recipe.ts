import { join } from 'node:path';
import { Diagnostic, sha256 } from '../../core.js';
import { readBounded } from '../../files.js';
import { rawNesChips, readInes, type NesMedia } from '../../media/nes.js';
import { repositoryRoot } from '../../paths.js';
import type { StartupOptions } from '../../startup.js';
import type { Mirroring } from './cartridge.js';
import { isNesTimingId, nesTiming, type NesTimingId, type NesTimingSpec } from './hardware.js';
import type { NesLaunch } from './system.js';

export interface NesRecipe {
  id: string;
  title: string;
  system: 'nes';
  timing: NesTimingId;
  mapper: number;
  mirroring: Mirroring | 'mapper-controlled';
  mediaDirectory: string;
  media: { name: string; role: string; sha256: string }[];
}

export interface LoadedNesCartridge {
  recipe: NesRecipe;
  recipeBytes: Buffer;
  media: NesMedia;
  timing: NesTimingSpec;
  launch: NesLaunch;
}

/** Shared recipe-driven NES cartridge loader. Supports raw PRG/CHR chip pairs
 * and single-file iNES images, verifying pinned SHA-256 hashes and explicit
 * PAL/NTSC timing without game-specific assumptions. */
export async function loadNesCartridge(
  defaultRecipePath: string,
  options: StartupOptions = {},
): Promise<LoadedNesCartridge> {
  const recipeBytes = await readBounded(options.recipePath ?? defaultRecipePath, 65536);
  const recipe = JSON.parse(recipeBytes.toString()) as {
    id: string;
    title: string;
    system: string;
    timing: string;
    mapper: number;
    mirroring: string;
    mediaDirectory: string;
    media: { name: string; role: string; sha256: string }[];
  };
  if (recipe.system !== 'nes' || !isNesTimingId(recipe.timing)) {
    throw new Diagnostic('NES_RECIPE', 'Expected an explicit PAL or NTSC NES recipe.');
  }
  const timing = nesTiming(recipe.timing);
  const mediaRoot = options.mediaDirectory ?? join(repositoryRoot, recipe.mediaDirectory);
  const roles = new Map<string, Uint8Array>();
  for (const item of recipe.media) {
    if (
      item.name.includes('/') ||
      item.name.includes('\\') ||
      !['prg', 'chr', 'ines'].includes(item.role) ||
      roles.has(item.role)
    ) {
      throw new Diagnostic('NES_MEDIA', 'Invalid or repeated chip role.');
    }
    const bytes = await readBounded(join(mediaRoot, item.name), 1048576);
    if (sha256(bytes) !== item.sha256) {
      throw new Diagnostic('MEDIA_HASH', `SHA-256 mismatch for ${item.name}.`);
    }
    roles.set(item.role, bytes);
  }
  let media: NesMedia;
  if (roles.has('ines')) {
    if (roles.size !== 1) {
      throw new Diagnostic('NES_MEDIA', 'An iNES recipe cannot also declare raw PRG/CHR chips.');
    }
    media = readInes(roles.get('ines')!);
    if (media.cartridge.mapper !== recipe.mapper) {
      throw new Diagnostic(
        'NES_RECIPE',
        `iNES mapper ${media.cartridge.mapper} differs from recipe mapper ${recipe.mapper}.`,
      );
    }
  } else {
    if (!roles.has('prg') || !roles.has('chr')) {
      throw new Diagnostic('NES_MEDIA', 'This study requires pinned PRG and CHR chips.');
    }
    media = rawNesChips(roles.get('prg')!, roles.get('chr')!, {
      mapper: recipe.mapper,
      mirroring:
        recipe.mirroring === 'mapper-controlled' ? 'vertical' : (recipe.mirroring as Mirroring),
    });
  }
  const launch: NesLaunch = {
    version: 1,
    system: 'nes',
    timing: timing.id,
    ramFill: 0,
    cartridge: { ...media.cartridge, prg: [...media.cartridge.prg], chr: [...media.cartridge.chr] },
  };
  return {
    recipe: recipe as NesRecipe,
    recipeBytes,
    media,
    timing,
    launch,
  };
}
