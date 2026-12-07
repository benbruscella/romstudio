# Donkey Kong 64 — USA

The second N64 cartridge, added under #11 so N64 machine code can be separated from SM64's own facts ([Systems and cartridges](../../../../docs/ARCHITECTURE.md#systems-and-cartridges)).

| Fact      | Value                                                                         | Evidence                                                                                                                      |
| --------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Release   | USA, game code NDOE, revision 0                                               | cartridge header                                                                                                              |
| Image     | 32 MiB, big-endian (`.z64`), SHA-256 `b6347d9f…16ce3`, SHA-1 `cf806ff2…f4a50` | [recipe](recipe.json)                                                                                                         |
| Boot chip | CIC 6105                                                                      | CRC32 of the boot code (ROM 0x40–0xFFF) is `98bc2c86`. The same method gives 6102 for SM64 and reproduces SM64's pinned SHA-1 |
| RDRAM     | 8 MiB (Expansion Pak)                                                         | the release's documented requirement; its IPL3 stores the size at `0x800003F0`                                                |
| Video     | NTSC                                                                          | release region                                                                                                                |
| Entry     | `0x80000400`                                                                  | cartridge header                                                                                                              |
| Save      | 4 Kbit EEPROM                                                                 | the release's documented save type; the game sends an EEPROM status request on joybus channel 4 during boot                   |
| Microcode | F3DEX2, "F3DEX fifo 2.07" (Yasumoto 1998), plus L3DEX                         | version strings in RDRAM after the game inflates its code; its graphics tasks write RDP commands to a FIFO in RDRAM           |

**Delivery: local.** The recipe pins the image and the tests run where it is installed (`roms/n64/dk64/`). It is not sealed into the CI media bundle or published with the site, because shipping it is the owner's decision ([ROMS.md](../../../../docs/ROMS.md#local-studies)).

## How far it runs

[`boot.integration.test.ts`](recovery/boot.integration.test.ts) checks two starts: where the declared start-up stops, and how far its own IPL3 gets.

- **The declared start-up** ([`prepareN64Startup`](../../../systems/n64/startup.ts)) stops after 16,025 instructions. DK64 reads RDRAM `0x002FE1C0` and, unless it holds `0xAD170014`, which the CIC-6105 boot program leaves there, branches to itself forever. Writing that word in would be guessing another program's effect.
- **Its own IPL3** ([`runN64Ipl3`](../../../systems/n64/startup.ts)) needs the PIF boot IMEM, a local [console input](../../../../docs/ROMS.md#console-inputs); without it the run refuses with `N64_BOOT_IMEM` and that part of the test is skipped. With it:
  - IPL3 decrypts its RSP routine, loads the game and reaches the entry after 7,765,320 instructions, leaving `0xAD170014` at `0x002FE1C0`.
  - The game inflates its code and probes for a Rumble Pak. With no accessory the controller returns inverted data CRCs, which libultra reads as "no pak".
  - It reads the EEPROM status and runs its own RSP microcode through the Nintendo logo into the spinning 3D Rare coin. The test asserts the 30th RDP frame at instruction 371,969,271, after 120 RSP tasks.
  - Getting there needed shared-machine work that SM64 never exercised: LoadTLUT and colour-indexed textures, LoadTile, 32-bit texture loads, one-/two-cycle fill rectangles, `LPV`/`LUV`/`SPV`/`SUV` at any element and alignment, `VMULU`/`VMACU`, an SP DMA fix (a finishing transfer no longer overwrites addresses already written for the next one, which broke yielded display lists), and the VR4300's FS flush rule (the underflow and inexact enables, not overflow and invalid, decide whether a denormal result traps).
  - Mipmapped textures sample their base level only (LOD fraction reads zero), an approximation noted in [display.ts](../../../systems/n64/display.ts). The coin's emblem texture is not drawn yet.
  - Past the logo it plays the DK Rap intro: on a local run it reached 3.2 billion instructions and 929 RDP frames without a gap; two-cycle combiners read the second texture (TEXEL1, tile + 1).
