import { N64System } from './system.js';
import { n64BaseRamBytes, n64ExpandedRamBytes, type N64RamBytes } from './memory.js';

/** Cartridge facts the post-boot state depends on, declared by each game's
 * recipe (docs/ARCHITECTURE.md#systems-and-cartridges). */
export interface N64BootFacts {
  /** CPU entry from the cartridge header. */
  entry: number;
  ramBytes: N64RamBytes;
  tvType: 'PAL' | 'NTSC' | 'MPAL';
  eepromBytes: 0 | 512 | 2048;
}

/** What every retail IPL3 does before jumping to the game: copy the first
 * megabyte after the 4 KiB header and boot code to the entry address, and
 * record the TV type, ROM base and memory size in low RDRAM for libultra
 * (`osTvType` 0x80000300, `osRomBase` 0x80000308, `osMemSize` 0x80000318).
 * Declared, not executed: the PIF/CIC handshake, the boot program itself and
 * physical RDRAM initialization are not run or verified, and CIC-specific
 * differences (such as 6105's) are not modelled. */
export const n64Ipl3 = {
  cartridgeOffset: 0x1000,
  loadedBytes: 0x100000,
  romBase: 0xb0000000,
} as const;

const tvTypes = { PAL: 0, NTSC: 1, MPAL: 2 } as const;

export function prepareN64Startup(cartridge: Uint8Array, facts: N64BootFacts): N64System {
  const system = new N64System(cartridge, facts.entry, facts.eepromBytes, false, facts.ramBytes);
  system.memory.ram.bytes.set(
    cartridge.subarray(n64Ipl3.cartridgeOffset, n64Ipl3.cartridgeOffset + n64Ipl3.loadedBytes),
    facts.entry & 0x1fffffff,
  );
  system.memory.write32(0x80000300, tvTypes[facts.tvType]);
  system.memory.write32(0x80000308, n64Ipl3.romBase);
  system.memory.write32(0x80000318, facts.ramBytes);
  return system;
}

/** Boot facts from a recipe's `hardware` and `launch` sections; absent
 * hardware facts mean the base console (4 MiB). */
export function n64BootFacts(recipe: {
  launch: { entryPoint: number };
  hardware?: { rdramBytes?: number; tvType?: string; eepromBytes?: number };
  timing?: string;
}): N64BootFacts {
  const ramBytes = recipe.hardware?.rdramBytes ?? n64BaseRamBytes;
  if (ramBytes !== n64BaseRamBytes && ramBytes !== n64ExpandedRamBytes) {
    throw new Error('Recipe RDRAM must be 4 MiB or 8 MiB.');
  }
  const tvType = recipe.hardware?.tvType ?? (recipe.timing === 'n64-pal' ? 'PAL' : 'NTSC');
  if (tvType !== 'PAL' && tvType !== 'NTSC' && tvType !== 'MPAL') {
    throw new Error(`Unknown N64 TV type ${tvType}.`);
  }
  const eepromBytes = recipe.hardware?.eepromBytes ?? 0;
  if (eepromBytes !== 0 && eepromBytes !== 512 && eepromBytes !== 2048) {
    throw new Error('Recipe EEPROM must be 0, 512 or 2048 bytes.');
  }
  return { entry: recipe.launch.entryPoint, ramBytes, tvType, eepromBytes };
}
