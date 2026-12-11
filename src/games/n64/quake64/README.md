# Quake 64 — USA

The third Nintendo 64 cartridge, added so the shared N64 machine serves three distinct cartridges and microcode generations ([Systems and cartridges](../../../../docs/ARCHITECTURE.md#systems-and-cartridges)).

| Fact      | Value                                                                                           | Evidence                                                                                                                |
| --------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Release   | USA, game code NQKE, revision 0                                                                 | cartridge header                                                                                                        |
| Image     | 12 MiB, 16-bit byte-swapped (`nus-nqke-0.u1`), SHA-256 `cdf5c6e8…37217`, SHA-1 `25a7fe03…9537a` | [recipe](recipe.json)                                                                                                   |
| Boot chip | CIC 6102                                                                                        | CRC32 of the boot code (ROM 0x40–0xFFF) is `90bb6cb5`, matching Super Mario 64; needs no separate console IMEM          |
| RDRAM     | 4 MiB (base console)                                                                            | released March 1998 prior to the Expansion Pak; IPL3 writes `0x00400000` to `osMemSize` (`0x80000318`)                  |
| Video     | NTSC                                                                                            | release region                                                                                                          |
| Entry     | `0x80000400`                                                                                    | cartridge header                                                                                                        |
| Save      | Controller Pak (no EEPROM)                                                                      | game prompts for Controller Pak / Rumble Pak; no EEPROM on joybus channel 4                                             |
| Microcode | F3DEX.NoN 1.21 and F3DLP.Rej 1.21 (graphics), `aspMain` ABI 1 (audio)                           | version strings and FNV-1a task hashes in RDRAM; audio microcode bytes match Super Mario 64 (`0xb649785b`/`0x6e78d7c8`) |

## Shared-machine work discovered by Quake 64

- **Odd-length PI DMA** ([`peripheral.ts`](../../../systems/n64/peripheral.ts)): Midway’s loader reads compressed lumps with odd byte lengths (485, 4,993, 24,265 bytes) into 8-byte-aligned RDRAM. Supporting real N64 odd-length PI transfers let Quake 64 boot straight through audio/video init into rendered frames.
- **PIF-NUS bit-7 command termination** ([`serial.ts`](../../../systems/n64/serial.ts)): libultra’s `osMotorInit` writes a trailing `0x98` byte before `0xfe` when probing for a Rumble Pak. Stopping PIF command parsing on any bit-7 control byte besides `0xff`/`0xfd` matches real PIF-NUS behavior and lets gameplay begin cleanly.

## Play tier

- **Graphics:** [`f3dexNonMicrocode`](../../../systems/n64/fast3d.ts) handles `F3DEX.NoN 1.21` tasks (32-slot vertex buffer, `G_TRI2`, `G_QUAD`, `G_MODIFYVTX`, `G_BRANCH_Z`, and no near-plane clipping); `F3DLP.Rej 1.21` stays on the original RSP microcode.
- **Audio:** [`AspMainTasks`](../../../systems/n64/aspmain.ts) recognizes the `0x800`-byte `ucode_data_size` task header and implements `POLEF` (`Handler.Filter`, `$70c`), verified byte-for-byte in RDRAM and DMEM against the original RSP microcode.
