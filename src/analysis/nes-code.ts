import type { Instruction } from '../transpiler/mos6502.js';
import { knownMemoryInstructions } from '../transpiler/program.js';
import { NesSystemBus, type NesLaunch } from '../systems/nes/system.js';

export interface Mmc3CodeWindows {
  readonly bank8000?: readonly number[];
  readonly bankA000?: readonly number[];
  readonly bankC000?: readonly number[];
}

/** Enumerate the immutable PRG bytes that can appear at each CPU address.
 * MMC1 switches 16 KiB windows; MMC3 switches 8 KiB windows ($8000, $A000,
 * $C000) with $E000 fixed to the last 8 KiB bank. Optional `mmc3Windows`
 * restricts conservative lifting to the banks actually mapped into each window
 * (observed instructions are always lifted separately). Operands are read from
 * the actual mapper at execution, including instructions crossing window edges. */
export function nesProgramInstructions(
  launch: NesLaunch,
  mmc3Windows?: Mmc3CodeWindows,
): Instruction[] {
  const bus = new NesSystemBus(launch);
  if (launch.cartridge.mapper === 0) {
    return knownMemoryInstructions(bus.memoryImage(), { start: 0x8000, end: 0x10000 });
  }
  const seen = new Set<number>();
  const instructions: Instruction[] = [];
  const collect = (start: number, end: number) => {
    for (const inst of knownMemoryInstructions(bus.memoryImage(), { start, end })) {
      const key = (inst.address << 8) | inst.opcode;
      if (!seen.has(key)) {
        seen.add(key);
        instructions.push(inst);
      }
    }
  };
  if (launch.cartridge.mapper === 4) {
    const banks8k = bus.cartridge.prg.length >>> 13;
    const all = Array.from({ length: banks8k }, (_, i) => i);
    const w8000 = mmc3Windows?.bank8000 ?? all;
    const wA000 = mmc3Windows?.bankA000 ?? all;
    const wC000 = mmc3Windows?.bankC000 ?? all;
    // Fixed last 8 KiB bank at $E000-$FFFF.
    collect(0xe000, 0x10000);
    for (const bank of w8000) {
      bus.cartridge.setMmc3Prg(0, bank, 0);
      collect(0x8000, 0xa000);
    }
    for (const bank of wA000) {
      bus.cartridge.setMmc3Prg(0, 0, bank);
      collect(0xa000, 0xc000);
    }
    for (const bank of wC000) {
      bus.cartridge.setMmc3Prg(1, bank, 0);
      collect(0xc000, 0xe000);
    }
    return instructions;
  }
  for (let bank = 0; bank < bus.cartridge.prg.length / 16384; bank++) {
    bus.cartridge.registers.prg = bank;
    bus.cartridge.registers.control = 0x0c;
    collect(0x8000, 0xc000);
    bus.cartridge.registers.control = 0x08;
    collect(0xc000, 0x10000);
  }
  return instructions;
}
