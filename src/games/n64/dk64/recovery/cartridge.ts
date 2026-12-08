import { join } from 'node:path';
import { Diagnostic, sha256 } from '../../../../core.js';
import { readBounded } from '../../../../files.js';
import { repositoryRoot } from '../../../../paths.js';
import { readN64Rom } from '../../../../media/n64.js';
import { n64BootFacts, type N64BootFacts } from '../../../../systems/n64/startup.js';
import { readN64BootImem } from '../../../../systems/n64/console-media.js';
import type { N64Hardware } from '../../../../systems/n64/hardware.js';
import type { StartupOptions } from '../../../../startup.js';

interface Dk64Recipe {
  media: { name: string; sha256: string }[];
  cartridge: { canonicalSha256: string; cic: string; bootCodeCrc32: string };
  hardware: { rdramBytes: number; tvType: string; eepromBytes: number };
  launch: { entryPoint: number };
}

export async function loadDk64Cartridge(options: StartupOptions = {}) {
  const recipe = JSON.parse(
    (
      await readBounded(
        options.recipePath ?? join(repositoryRoot, 'src/games/n64/dk64/recipe.json'),
        65536,
      )
    ).toString(),
  ) as Dk64Recipe;
  const medium = recipe.media[0]!;
  const raw = await readBounded(
    join(options.mediaDirectory ?? join(repositoryRoot, 'roms/n64/dk64'), medium.name),
    67108864,
  );
  const rawSha256 = sha256(raw);
  if (rawSha256 !== medium.sha256) {
    throw new Diagnostic('MEDIA_HASH', 'DK64 raw cartridge identity does not match its recipe.');
  }
  const cartridge = readN64Rom(raw),
    canonicalSha256 = sha256(cartridge.rom);
  if (
    canonicalSha256 !== recipe.cartridge.canonicalSha256 ||
    cartridge.header.entryPoint !== recipe.launch.entryPoint ||
    cartridge.header.cic !== recipe.cartridge.cic
  ) {
    throw new Diagnostic('DK64_CARTRIDGE', 'Expected the pinned USA revision-0 DK64 cartridge.');
  }
  const bootImem = await readN64BootImem(repositoryRoot);
  if (!bootImem) {
    throw new Diagnostic(
      'N64_BOOT_IMEM',
      'DK64 IPL3 requires roms/n64/console/pif-boot-imem.bin (docs/ROMS.md#console-inputs).',
    );
  }
  const facts: N64BootFacts = n64BootFacts(recipe);
  const hardware: N64Hardware = {
    ramBytes: facts.ramBytes,
    tvType: facts.tvType,
    eepromBytes: facts.eepromBytes,
  };
  return {
    ...cartridge,
    facts,
    hardware,
    bootImem,
    identity: { rawSha256, canonicalSha256, byteOrder: cartridge.byteOrder },
  };
}
