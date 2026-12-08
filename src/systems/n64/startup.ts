import { Diagnostic } from '../../contracts.js';
import type { N64Cic } from '../../media/n64.js';
import type { Vr4300Machine } from '../../runtime/vr4300.js';
import type { RspMachine } from '../../runtime/rsp.js';
import { N64System } from './system.js';
import { checkN64Hardware, n64BaseRamBytes, type N64Hardware } from './hardware.js';

/** Cartridge facts the post-boot state depends on, declared by each game's
 * recipe (docs/ARCHITECTURE.md#systems-and-cartridges). */
export interface N64BootFacts extends N64Hardware {
  /** CPU entry from the cartridge header. */
  entry: number;
  /** The cartridge's lockout chip, from its recipe; needed to run its IPL3. */
  cic?: N64Cic;
}

export function hardwareOf(facts: N64BootFacts): N64Hardware {
  return { ramBytes: facts.ramBytes, tvType: facts.tvType, eepromBytes: facts.eepromBytes };
}

/** The seed the PIF hands IPL3 in s6 for each CIC; IPL3 folds it into the
 * boot checksum it compares with the cartridge header. */
export const n64CicSeeds: Readonly<Record<N64Cic, number>> = {
  '6101': 0x3f,
  '6102': 0x3f,
  '6103': 0x78,
  '6105': 0x91,
  '6106': 0x85,
};

export interface N64Ipl3Run {
  /** Executes one original CPU instruction (the reference interpreter). */
  cpuStep: (cpu: Vr4300Machine) => void;
  /** Executes one original RSP instruction; CIC-6105 IPL3 runs RSP code. */
  rspStep: (rsp: RspMachine) => void;
  /** CIC-6105 only: the words the console's boot ROM leaves in IMEM. Its
   * IPL3 decrypts an RSP routine with them. They are console bytes, supplied
   * locally (readN64BootImem in console-media.ts), never committed. */
  bootImem?: Uint32Array;
  maxInstructions?: number;
}

/** Runs the cartridge's own IPL3 from SP DMEM, starting from the state the
 * PIF boot ROM leaves (not executed here: the PIF ROM is console code):
 * header and boot code in DMEM, RDRAM already configured (RI_SELECT set, so
 * IPL3 skips RDRAM initialization), the memory size where IPL3 reads it, and
 * the PIF's register hand-off (s3 ROM type, s4 TV type, s5 reset type, s6
 * CIC seed, s7 version, sp at the top of IMEM). IPL3 then loads the game,
 * verifies its boot checksum, and jumps to the entry, where this returns.
 * A failed checksum hangs IPL3, which reports here as the budget running out. */
export function runN64Ipl3(cartridge: Uint8Array, facts: N64BootFacts, run: N64Ipl3Run): N64System {
  if (!facts.cic) {
    throw new Diagnostic('N64_CIC', 'Running IPL3 needs the cartridge CIC from its recipe.');
  }
  if (facts.cic === '6105' && !run.bootImem) {
    throw new Diagnostic(
      'N64_BOOT_IMEM',
      'CIC-6105 IPL3 decrypts its RSP routine with the words the console boot ROM leaves in IMEM. Supply them locally at roms/n64/console/pif-boot-imem.bin (docs/ROMS.md).',
    );
  }
  const system = new N64System(cartridge, n64Ipl3.dmemEntry, hardwareOf(facts)),
    signal = system.memory.signal,
    registers = system.cpu.registers,
    signed = (value: number) => BigInt(value | 0);
  signal.memory.set(cartridge.subarray(0, 0x1000), 0);
  run.bootImem?.forEach((word, index) => signal.view.setUint32(0x1000 + index * 4, word, false));
  system.memory.rdramInterface[3] = 0x14; // RI_SELECT
  system.memory.write32(facts.cic === '6105' ? 0x800003f0 : 0x80000318, facts.ramBytes);
  registers[19] = 0n; // s3: cartridge, not 64DD
  registers[20] = signed(tvTypes[facts.tvType]);
  registers[21] = 0n; // s5: cold reset
  registers[22] = signed(n64CicSeeds[facts.cic]);
  registers[23] = 0n; // s7: PIF version
  registers[29] = signed(0xa4001ff0); // sp
  registers[11] = signed(n64Ipl3.dmemEntry); // t3
  registers[31] = signed(0xa4001550); // ra
  system.enableRsp(run.rspStep);
  const limit = run.maxInstructions ?? 20_000_000,
    entry = facts.entry >>> 0;
  while (system.cpu.pc >>> 0 !== entry) {
    if (system.cpu.instructions >= limit) {
      throw new Diagnostic(
        'N64_IPL3',
        `IPL3 did not reach the entry within ${limit} instructions (pc 0x${(system.cpu.pc >>> 0).toString(16)}); a failed boot checksum hangs here.`,
      );
    }
    system.step(run.cpuStep);
  }
  return system;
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
  /** Where the PIF starts IPL3: the boot code's address in SP DMEM. */
  dmemEntry: 0xa4000040,
} as const;

const tvTypes = { PAL: 0, NTSC: 1, MPAL: 2 } as const;

export function prepareN64Startup(cartridge: Uint8Array, facts: N64BootFacts): N64System {
  const system = new N64System(cartridge, facts.entry, hardwareOf(facts));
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
  cartridge?: { cic?: string };
}): N64BootFacts {
  const hardware = checkN64Hardware({
    ramBytes: (recipe.hardware?.rdramBytes ?? n64BaseRamBytes) as N64Hardware['ramBytes'],
    tvType: (recipe.hardware?.tvType ??
      (recipe.timing === 'n64-pal' ? 'PAL' : 'NTSC')) as N64Hardware['tvType'],
    eepromBytes: (recipe.hardware?.eepromBytes ?? 0) as N64Hardware['eepromBytes'],
  });
  const cic = recipe.cartridge?.cic;
  if (cic !== undefined && !(cic in n64CicSeeds)) {
    throw new Diagnostic('N64_CIC', `Unknown CIC ${cic}.`);
  }
  return { entry: recipe.launch.entryPoint, ...hardware, ...(cic ? { cic: cic as N64Cic } : {}) };
}
