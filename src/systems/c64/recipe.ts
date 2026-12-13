import { basename, join, resolve } from 'node:path';
import { Diagnostic, sha256 } from '../../core.js';
import { readBounded } from '../../files.js';
import { repositoryRoot } from '../../paths.js';
import type { StartupOptions } from '../../startup.js';
import { c64Timing, isC64TimingId, type C64TimingId, type C64TimingSpec } from './hardware.js';
import type { C64SystemBus } from './system.js';

export interface C64RecipeMedium {
  name: string;
  sha256: string;
  role?: string;
  boot?: boolean;
}

export interface C64Recipe {
  id: string;
  title: string;
  system: 'c64';
  timing: C64TimingId;
  joystickPort?: 1 | 2;
  mediaDirectory: string;
  media: C64RecipeMedium[];
  delivery?: 'site' | 'local';
  status?: string;
}

export interface LoadedC64Recipe<R extends C64Recipe = C64Recipe> {
  recipe: R;
  recipeBytes: Buffer;
  mediaDirectory: string;
  timing: C64TimingSpec;
  media: ReadonlyMap<string, Uint8Array>;
}

const MAX_MEDIA_BYTES = 16 * 1024 * 1024;

/** Shared recipe-driven C64 media loader. Validates timing, filenames and
 * pinned SHA-256 hashes without game-specific assumptions. */
export async function loadC64Recipe<R extends C64Recipe = C64Recipe>(
  defaultRecipePath: string,
  options: StartupOptions = {},
): Promise<LoadedC64Recipe<R>> {
  const recipeBytes = await readBounded(options.recipePath ?? defaultRecipePath, 65536);
  const recipe = JSON.parse(recipeBytes.toString()) as R;
  if (
    !recipe ||
    recipe.system !== 'c64' ||
    typeof recipe.title !== 'string' ||
    !isC64TimingId(recipe.timing) ||
    !Array.isArray(recipe.media) ||
    recipe.media.length === 0
  ) {
    throw new Diagnostic(
      'C64_RECIPE',
      'Expected a valid C64 recipe with explicit timing and media.',
    );
  }
  const timing = c64Timing(recipe.timing);
  const mediaDirectory = resolve(
    options.mediaDirectory ?? join(repositoryRoot, recipe.mediaDirectory),
  );
  const media = new Map<string, Uint8Array>();
  for (const item of recipe.media) {
    if (
      !item ||
      typeof item.name !== 'string' ||
      basename(item.name) !== item.name ||
      item.name === '.' ||
      item.name === '..' ||
      !/^[a-f0-9]{64}$/.test(item.sha256)
    ) {
      throw new Diagnostic('C64_RECIPE', `Invalid pinned media entry in ${recipe.id}.`);
    }
    const bytes = await readBounded(join(mediaDirectory, item.name), MAX_MEDIA_BYTES);
    if (sha256(bytes) !== item.sha256) {
      throw new Diagnostic(
        'MEDIA_HASH',
        `SHA-256 mismatch for ${item.name}. Original media were not changed.`,
      );
    }
    media.set(item.name, bytes);
  }
  return { recipe, recipeBytes, mediaDirectory, timing, media };
}

/** Explicit post-LOAD workspace fixture shared by PRG-launched C64 titles:
 * seeds zero-page/workspace ($0002–$0101, $0200–$03FF), end-of-LOAD pointer
 * ($AE/$AF) and stock KERNAL LOAD vector ($0330/$0331 -> $F4A5). */
export function seedPostBasicWorkspace(bus: C64SystemBus, loadEnd: number, fill = 0): void {
  if (!Number.isInteger(fill) || fill < 0 || fill > 255) {
    throw new Diagnostic('LAUNCH_FIXTURE', 'Workspace fixture must be a byte.');
  }
  bus.seed(0xae, loadEnd & 0xff);
  bus.seed(0xaf, (loadEnd >>> 8) & 0xff);
  bus.seed(0x330, 0xa5);
  bus.seed(0x331, 0xf4);
  for (const [start, end] of [
    [0x0002, 0x0102],
    [0x0200, 0x0400],
  ] as const) {
    for (let address = start; address < end; address++) {
      bus.seed(address, fill);
    }
  }
}
