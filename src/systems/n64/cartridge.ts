import { join } from 'node:path';
import { Diagnostic, sha256 } from '../../core.js';
import { readBounded } from '../../files.js';
import { repositoryRoot } from '../../paths.js';
import { readN64Rom } from '../../media/n64.js';
import type { StartupOptions } from '../../startup.js';
import { readN64BootImem } from './console-media.js';
import type { N64Hardware } from './hardware.js';
import { hardwareOf, n64BootFacts, type N64BootFacts } from './startup.js';

export interface N64Recipe {
  mediaDirectory?: string;
  media: { name: string; sha256: string }[];
  cartridge: { canonicalSha256: string; cic?: string; bootCodeCrc32?: string };
  hardware: { rdramBytes: number; tvType: string; eepromBytes: number };
  launch: { entryPoint: number };
}

export interface LoadedN64Cartridge extends ReturnType<typeof readN64Rom> {
  facts: N64BootFacts;
  hardware: N64Hardware;
  bootImem: Uint32Array | undefined;
  identity: {
    rawSha256: string;
    canonicalSha256: string;
    byteOrder: ReturnType<typeof readN64Rom>['byteOrder'];
  };
}

/** Shared recipe-driven N64 cartridge loader. Validates the pinned raw and
 * canonical hashes, entry point and CIC, derives declared hardware/boot facts,
 * and loads the local PIF boot IMEM when required (CIC 6105). */
export async function loadN64Cartridge(
  defaultRecipePath: string,
  defaultMediaDirectory: string,
  options: StartupOptions & {
    diagnosticCode?: string;
    requireBootImem?: boolean;
  } = {},
): Promise<LoadedN64Cartridge> {
  const code = options.diagnosticCode ?? 'N64_CARTRIDGE';
  const recipe = JSON.parse(
    (await readBounded(options.recipePath ?? defaultRecipePath, 65536)).toString(),
  ) as N64Recipe;
  const medium = recipe.media[0]!;
  const mediaRoot =
    options.mediaDirectory ??
    (recipe.mediaDirectory ? join(repositoryRoot, recipe.mediaDirectory) : defaultMediaDirectory);
  const raw = await readBounded(join(mediaRoot, medium.name), 67108864);
  const rawSha256 = sha256(raw);
  if (rawSha256 !== medium.sha256) {
    throw new Diagnostic(
      'MEDIA_HASH',
      `Raw cartridge identity does not match recipe for ${medium.name}.`,
    );
  }
  const cartridge = readN64Rom(raw),
    canonicalSha256 = sha256(cartridge.rom);
  if (
    canonicalSha256 !== recipe.cartridge.canonicalSha256 ||
    cartridge.header.entryPoint !== recipe.launch.entryPoint ||
    (recipe.cartridge.cic !== undefined && cartridge.header.cic !== recipe.cartridge.cic)
  ) {
    throw new Diagnostic(
      code,
      `Cartridge header or canonical hash does not match its recipe (${medium.name}).`,
    );
  }
  const facts = n64BootFacts(recipe),
    hardware = hardwareOf(facts);
  const bootImem = await readN64BootImem(repositoryRoot);
  if (options.requireBootImem && !bootImem) {
    throw new Diagnostic(
      'N64_BOOT_IMEM',
      `CIC-${facts.cic} IPL3 requires roms/n64/console/pif-boot-imem.bin (docs/ROMS.md#console-inputs).`,
    );
  }
  return {
    ...cartridge,
    facts,
    hardware,
    bootImem,
    identity: { rawSha256, canonicalSha256, byteOrder: cartridge.byteOrder },
  };
}
