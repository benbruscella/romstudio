import type { N64System } from '../../../../systems/n64/system.js';
import {
  hardwareOf,
  n64Ipl3,
  prepareN64Startup,
  type N64BootFacts,
} from '../../../../systems/n64/startup.js';
import { sm64Entry } from '../code/startup.js';

/** SM64 EU's boot facts (see recipe.json): base 4 MiB RDRAM, PAL, 4 Kbit
 * EEPROM. The shared post-IPL3 fixture is declared, not executed. */
export const sm64BootFacts: N64BootFacts = {
  entry: sm64Entry.address,
  ramBytes: 0x400000,
  tvType: 'PAL',
  eepromBytes: 512,
  cic: '6102',
};

/** SM64's console facts, for every machine its recovery builds. */
export const sm64Hardware = hardwareOf(sm64BootFacts);

/** Recorded in reports; unchanged from the fixture SM64's evidence used. */
export const sm64StartupFixture = {
  entry: sm64BootFacts.entry,
  cartridgeOffset: n64Ipl3.cartridgeOffset,
  loadedBytes: n64Ipl3.loadedBytes,
  ramBytes: sm64BootFacts.ramBytes,
  ramFill: 0,
  initialRegisters: 'zero',
  tvType: sm64BootFacts.tvType,
  romBase: n64Ipl3.romBase,
  eepromBytes: sm64BootFacts.eepromBytes,
  consoleReset: 'unverified',
} as const;

export function prepareSm64Startup(cartridge: Uint8Array): N64System {
  return prepareN64Startup(cartridge, sm64BootFacts);
}
