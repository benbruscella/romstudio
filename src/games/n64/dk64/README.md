# Donkey Kong 64 — USA

The second N64 cartridge, added under #11 so N64 machine code can be separated from SM64's own facts ([Systems and cartridges](../../../../docs/ARCHITECTURE.md#systems-and-cartridges)).

| Fact                 | Value                                                                         | Evidence                                                                                                                      |
| -------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Release              | USA, game code NDOE, revision 0                                               | cartridge header                                                                                                              |
| Image                | 32 MiB, big-endian (`.z64`), SHA-256 `b6347d9f…16ce3`, SHA-1 `cf806ff2…f4a50` | [recipe](recipe.json)                                                                                                         |
| Boot chip            | CIC 6105                                                                      | CRC32 of the boot code (ROM 0x40–0xFFF) is `98bc2c86`. The same method gives 6102 for SM64 and reproduces SM64's pinned SHA-1 |
| RDRAM                | 8 MiB (Expansion Pak)                                                         | the release's documented requirement; not yet observed in execution                                                           |
| Video                | NTSC                                                                          | release region                                                                                                                |
| Entry                | `0x80000400`                                                                  | cartridge header                                                                                                              |
| Save type, microcode | not yet verified                                                              |                                                                                                                               |

**Delivery: local.** The recipe pins the image and the tests run where it is installed (`roms/n64/dk64/`). It is not sealed into the CI media bundle or published with the site, because shipping it is the owner's decision ([ROMS.md](../../../../docs/ROMS.md#local-studies)).

## How far it runs

[`boot.integration.test.ts`](recovery/boot.integration.test.ts) starts the shared N64 machine from the recipe's boot facts ([`startup.ts`](../../../systems/n64/startup.ts)) and runs the original instructions. After 16,025 instructions, DK64 reads RDRAM `0x002FE1C0`. Unless that word is `0xAD170014`, which the CIC-6105 boot program leaves behind, it branches to itself forever. The shared start-up declares what IPL3 does rather than running it, so the word is missing.

Writing the expected word into RDRAM would be guessing another program's effect. The next step for the shared machine is to execute each cartridge's own IPL3, which also replaces the declared fixture SM64 uses today.
