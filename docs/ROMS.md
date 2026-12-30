# Original game media

| Game                                        | Local directory         | Required input                                           | Recipe                                             |
| ------------------------------------------- | ----------------------- | -------------------------------------------------------- | -------------------------------------------------- |
| Lemmings, Alpha Flight                      | `roms/c64/lemmings/`    | `LEMMING0.D64`, `LEMMING1.D64`, `LEMMING2.D64`           | [recipe](../src/games/c64/lemmings/recipe.json)    |
| Nebulus / Tower Toppler, NFI US             | `roms/c64/nebulus/`     | `TOWERTOP.D64`                                           | [recipe](../src/games/c64/nebulus/recipe.json)     |
| Elite                                       | `roms/c64/elite/`       | `ELITE-E.D64`                                            | [recipe](../src/games/c64/elite/recipe.json)       |
| BC's Quest for Tires                        | `roms/c64/bcquest/`     | `bcquest.80`                                             | [recipe](../src/games/c64/bcquest/recipe.json)     |
| Jumpman Junior                              | `roms/c64/jmpmanjr/`    | `jmpmanjr.80`                                            | [recipe](../src/games/c64/jmpmanjr/recipe.json)    |
| Uridium                                     | `roms/c64/uridium/`     | `Uridium.tap`                                            | [recipe](../src/games/c64/uridium/recipe.json)     |
| Impossible Mission                          | `roms/c64/impmiss/`     | `Impossible_Mission.tap`                                 | [recipe](../src/games/c64/impmiss/recipe.json)     |
| Beach-Head                                  | `roms/c64/beachhead/`   | `Beach-Head.tap`                                         | [recipe](../src/games/c64/beachhead/recipe.json)   |
| The Goonies                                 | `roms/c64/goonies/`     | `Goonies.tap`                                            | [recipe](../src/games/c64/goonies/recipe.json)     |
| Boulder Dash                                | `roms/c64/boulderdash/` | `Pack_of_Aces_Side_A.tap`                                | [recipe](../src/games/c64/boulderdash/recipe.json) |
| California Games                            | `roms/c64/caligame/`    | `California_Games_Side_1.tap`                            | [recipe](../src/games/c64/caligame/recipe.json)    |
| Super Mario Bros.                           | `roms/nes/smb/`         | `pal-sm-0 prg`, `hvc-sm-0 chr`                           | [recipe](../src/games/nes/smb/recipe.json)         |
| Super Mario Bros. 3                         | `roms/nes/smb3/`        | `pal-um-0 prg`, `pal-um-0 chr`                           | [recipe](../src/games/nes/smb3/recipe.json)        |
| Tetris                                      | `roms/nes/testris/`     | `pal-ei-0 prg`, `nes-ei-0 chr`                           | [recipe](../src/games/nes/tetris/recipe.json)      |
| Super Mario World, Europe rev 1             | `roms/snes/smw/`        | `spal-mw-1.u1`                                           | [recipe](../src/games/snes/smw/recipe.json)        |
| The Legend of Zelda: A Link to the Past, EU | `roms/snes/alttp/`      | `legend of zelda, the - a link to the past (europe).sfc` | [recipe](../src/games/snes/alttp/recipe.json)      |
| Donkey Kong Country, Europe rev 1           | `roms/snes/dkc/`        | `spal-adnp-1.u1`                                         | [recipe](../src/games/snes/dkc/recipe.json)        |
| Super Mario 64, Europe revision 0           | `roms/n64/sm64/`        | `nus-nsmp-0.u1`                                          | [recipe](../src/games/n64/sm64/recipe.json)        |
| Donkey Kong 64, USA revision 0              | `roms/n64/dk64/`        | `nus-ndoe-0.u1`                                          | [recipe](../src/games/n64/dk64/recipe.json)        |
| Quake 64, USA revision 0                    | `roms/n64/quake64/`     | `nus-nqke-0.u1`                                          | [recipe](../src/games/n64/quake64/recipe.json)     |

The supplied `testris` directory spelling is retained. Raw PRG and CHR chips have no cartridge header; their recipe explicitly declares board wiring and timing. A different release stops a pinned build even if renamed. Retain supplied release notes as evidence.

A **ROM** is read-only memory. A ROM image is a binary dump of that memory, often cartridge program or graphics chips. A D64 is a binary disk image rather than a ROM chip. ROM Studio accepts both kinds of source media; identifying a file does not establish that the entire game is supported.

Start with `npm run cli -- identify roms`. This hashes and inspects the inputs without executing them. Source media remain under ignored `roms/`; game recipes and implementations live under `src/games/`. Generated data live under `dist/`.

The static build includes required media at `assets/roms/<sha256>.<role>.bin` and records their identity in its manifest. Identical media have stable identities. `dist/site/` is the deployment unit; `dist/work/` contains local traces and scratch evidence and is not deployed. Building does not publish a site.

## Super Nintendo targets

[Super Mario World — Europe](../src/games/snes/smw/README.md) uses `roms/snes/smw/spal-mw-1.u1`, the 512 KiB PAL Rev 1 LoROM cartridge (`SNSP-MW-0`, 2 KiB battery SRAM). [The Legend of Zelda: A Link to the Past — Europe](../src/games/snes/alttp/README.md) uses `roms/snes/alttp/legend of zelda, the - a link to the past (europe).sfc`, the 1 MiB PAL LoROM cartridge (`THE LEGEND OF ZELDA`, 8 KiB battery SRAM). [Donkey Kong Country — Europe](../src/games/snes/dkc/README.md) uses `roms/snes/dkc/spal-adnp-1.u1`, the 4 MiB PAL Rev 1 HiROM cartridge (`DONKEY KONG COUNTRY`, 2 KiB battery SRAM). Both CLI and browser `/desk` identification support raw `.sfc`/`.u1` and 512-byte copier-headered `.smc` dumps via canonical headerless SHA-256.

## Nintendo 64 target

[Super Mario 64 — Europe](../src/games/n64/sm64/README.md) uses `roms/n64/sm64/nus-nsmp-0.u1`. Its recipe pins the raw 8 MiB, 16-bit byte-swapped image and records the normalized big-endian hashes separately. The original file is never rewritten to change byte order. See [N64 architecture work](systems/n64/README.md).

[Donkey Kong 64 — USA](../src/games/n64/dk64/README.md) uses `roms/n64/dk64/nus-ndoe-0.u1`, a 32 MiB 16-bit byte-swapped image needing CIC 6105, NTSC and 8 MiB RDRAM. It is the second N64 cartridge delivered on the site.

[Quake 64 — USA](../src/games/n64/quake64/README.md) uses `roms/n64/quake64/nus-nqke-0.u1`, a 12 MiB 16-bit byte-swapped image needing CIC 6102, NTSC and 4 MiB RDRAM. Both CLI and browser `/desk` identification match N64 cartridges by canonical big-endian SHA-256 across `.z64`, `.v64` and `.n64` byte orders.

## Console inputs

Some boots depend on bytes the console itself supplies, not the cartridge. They are supplied the same way as media, under ignored `roms/`, and never committed ([BUILD.md](BUILD.md)). Shared system code pins only their size and SHA-256 and refuses a file that does not match.

| Input             | Local path                           | Needed by                                                                                                                              | Pinned in                                                 |
| ----------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| N64 PIF boot IMEM | `roms/n64/console/pif-boot-imem.bin` | CIC-6105 IPL3 (DK64), which decrypts an RSP routine with them. 32 bytes: the eight big-endian words the PIF boot ROM leaves in SP IMEM | [`console-media.ts`](../src/systems/n64/console-media.ts) |
| C64 Character ROM | `roms/c64/console/chargen.rom`       | C64 cartridge and TAP studies that display stock character glyphs (`901225-01`, 4 KiB)                                                 | [`console-media.ts`](../src/systems/c64/console-media.ts) |
| C64 BASIC V2 ROM  | `roms/c64/console/basic.rom`         | C64 cartridge and TAP cold boots (`901226-01`, 8 KiB)                                                                                  | [`console-media.ts`](../src/systems/c64/console-media.ts) |
| C64 KERNAL Rev 3  | `roms/c64/console/kernal.rom`        | C64 cartridge `CBM80` and TAP cassette cold boots (`901227-03`, 8 KiB)                                                                 | [`console-media.ts`](../src/systems/c64/console-media.ts) |

Without it, running a 6105 IPL3 stops with `N64_BOOT_IMEM`, and tests that need it skip that part.

## Adding a cartridge or disk

Each system needs at least three games, so machine code can be separated from cartridge facts ([Systems and cartridges](ARCHITECTURE.md#systems-and-cartridges)). To add one:

1. Put the media in `roms/<system>/<game>/` and run `npm run cli -- identify roms/<system>/<game>`.
2. Write `src/games/<system>/<game>/recipe.json`:
   - the raw and canonical hashes and the release identity;
   - for N64, the boot chip under `cartridge`: `cic` and `bootCodeCrc32`, as `identify` reports them;
   - every hardware fact the machine needs, under `hardware` (for N64: `rdramBytes`, `tvType`, `eepromBytes`), with launch facts under `launch`;
   - leave out what has not been verified, rather than guessing.
3. Check what the new game contradicts. If a value is hard-coded in `src/systems/<system>/` and differs for this game, move it into the recipes first, with the existing games' tests still passing.
4. Add a README with the facts and their evidence, and a boot integration test that skips without the media and asserts how far the shared machine runs the game. When it stops, assert the stop exactly, so progress shows as a test change.
5. Start it as a local study (`"delivery": "local"`) and add a row to the table above.

## Local studies

A recipe with `"delivery": "local"` is pinned, identified and tested wherever its media is installed. It is not sealed into the CI media bundle (`roms media bundle`) and is not published with the site. CI skips its media-dependent tests. Moving a study to site delivery means sealing its media for CI and publishing it on the site. That is the owner's decision, made per game.
