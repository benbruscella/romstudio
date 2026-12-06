/** Console facts that differ between cartridges and regions, declared by each
 * game's recipe (docs/ARCHITECTURE.md#systems-and-cartridges). Machine code
 * receives them; it never assumes one game's values. */
export interface N64Hardware {
  /** Installed RDRAM: the base 4 MiB, or 8 MiB with the Expansion Pak. */
  ramBytes: N64RamBytes;
  /** Region; selects the video and audio DAC clock. */
  tvType: N64TvType;
  /** Cartridge EEPROM on the joybus: none, 4 Kbit or 16 Kbit. */
  eepromBytes: 0 | 512 | 2048;
}
export type N64TvType = 'PAL' | 'NTSC' | 'MPAL';
export const n64BaseRamBytes = 0x400000,
  n64ExpandedRamBytes = 0x800000;
export type N64RamBytes = typeof n64BaseRamBytes | typeof n64ExpandedRamBytes;

/** Video Interface clock in Hz, which also clocks the audio DAC. */
export const n64VideoClockHz: Record<N64TvType, number> = {
  PAL: 49656530,
  NTSC: 48681812,
  MPAL: 48628316,
};

/** Fixed hardware for synthetic machine tests, not any game's facts. */
export const syntheticN64Hardware: N64Hardware = {
  ramBytes: n64BaseRamBytes,
  tvType: 'PAL',
  eepromBytes: 0,
};

export function checkN64Hardware(hardware: N64Hardware): N64Hardware {
  if (hardware.ramBytes !== n64BaseRamBytes && hardware.ramBytes !== n64ExpandedRamBytes) {
    throw new Error('N64 RDRAM is 4 MiB, or 8 MiB with the Expansion Pak.');
  }
  if (!(hardware.tvType in n64VideoClockHz)) {
    throw new Error(`Unknown N64 TV type ${String(hardware.tvType)}.`);
  }
  if (![0, 512, 2048].includes(hardware.eepromBytes)) {
    throw new Error('N64 EEPROM is 0, 512 or 2048 bytes.');
  }
  return hardware;
}
