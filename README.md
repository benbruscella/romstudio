<p align="center"><img src="docs/assets/rom-studio-logo.png" alt="ROM Studio" width="900"></p>

# ROM Studio

Understand old games. Build for the web.

ROM Studio's mission is to make original games playable on the web and make their engineering understandable. Its path is **ROM → TypeScript → Web**: recover the original instructions, explain their behavior, and build a static browser game. TypeScript compiles to JavaScript for delivery; games run without Emscripten.

## Project goals

- **Recover understandable game code.** Connect original bytes and assembly to generated TypeScript, meaningful routine names, data structures and explanations people can learn from.
- **Connect Play, Learn and Desk.** Let people play, step through execution, inspect registers/memory and trace behavior to original code, graphics and sound.
- **Support multiple systems.** Share translation and tooling across computers, consoles and, eventually, arcade boards, while keeping each machine's hardware separate from game logic and web presentation.
- **Play at full speed, explain exactly.** Play may use a faster [play tier](docs/ARCHITECTURE.md#execution-tiers) for system work beneath the game. Learn and ROM Desk use the exact reference tier and may run slower. Recorded routes check the two tiers against each other.
- **Make results reproducible.** Pin media hashes, preserve source mappings and validate behavior with recorded inputs, state, picture and sound comparisons. Label partial coverage and unverified accuracy explicitly.

[INSPIRATION.md](docs/INSPIRATION.md) credits Contra, RetroRecomp, arcade-decomp, TMNT, MAMEKIT and related work, explains what we want to learn from them, and sets our educational standard. **MAMEKIT explains the machine; ROM Studio explains the game.** These goals describe the intended product; the current game studies remain incomplete.

**v0.2.0 ships 17 `release-ready` games across four systems (C64, NES, SNES and N64 — meeting the 3-game platform bar on every system), two additional C64 title studies, and the ROM Desk workbench.** [RELEASES.md](docs/RELEASES.md) records the committed scope and retained decisions. [ROM Desk](docs/DESK.md) pauses any game, steps it, rewinds through saved checkpoints, inspects individual pixels down to framebuffer/VRAM/RDRAM addresses, and shows the original instruction beside its generated TypeScript with registers, memory, breakpoints and a system diagram.

## Run locally

Uses the Node.js version pinned in `.nvmrc` (26.13.0).

```sh
npm ci
npm run cli -- identify roms
npm run dev
```

Open the URL printed by `dev`, choose a system, then a game. `identify` inspects files and folders without executing their code. Place your original media under `roms/`; see [media inputs](docs/ROMS.md). To choose another preview port: `npm run dev -- --port 4175`.

| Command                        | What it does                                                                                                               |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                  | Builds every game package with the current code, serves the library on port 4170 and rebuilds when source changes          |
| `npm run build`                | Builds the same packages and assembles the static site in **`dist/site/`**                                                 |
| `npm test`                     | Unit tests, plus original/static verification for games whose media are installed (`npm test -- unit` or `-- integration`) |
| `npm run check`, `npm run fix` | Format, lint and type checks; automatic fixes                                                                              |
| `npm run cli -- <command>`     | The `roms` tool: identification, one-game builds and verification, preview and recovery stages                             |

Building packages each game from its saved recovery capture; testing reruns recovery and checks the result. Deployment: [build and deployment](docs/BUILD.md).

The installed CLI is **`roms`**. From this checkout use `npm run cli -- <command>`; [CLI.md](docs/CLI.md) explains installation, identification and advanced analysis.

## Games and verification

All 17 `release-ready` games are verified against original-instruction replay and offer **Play Game**, **ROM Desk**, and **Learn** in the library. Two additional C64 tape studies (_The Goonies_ and _California Games_) ship as `partial-title` studies (**Try study** in local dev builds, Learn evidence on deploy), and [Impossible Mission](src/games/c64/impmiss/README.md) is pinned as a local study where its media is installed. Each game's README lists its verified routes and known limits. N64 titles run at high speed via the Play tier (Fast3D / F3DEX / F3DLP.Rej / F3DEX2 + aspMain / n_aspMain HLE, parallel RDP band workers, compiled CPU blocks, radial Gamepad support and IndexedDB EEPROM saves) and are checked against the exact reference tier via `roms check-play-tier`.

| System | Game                                                    | Current slice                                                                                             |
| ------ | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| C64    | [Lemmings](src/games/c64/lemmings/README.md)            | D64 first level, cursor controls, digger, checked 6/10 rescue                                             |
| C64    | [Nebulus](src/games/c64/nebulus/README.md)              | D64 original title/music, Space start, first-tower movement, tunnel/lift regressions                      |
| C64    | [Elite](src/games/c64/elite/README.md)                  | D64 new commander, docked status, launch, bounded flight and views                                        |
| C64    | [BC's Quest for Tires](src/games/c64/bcquest/README.md) | 16 KiB `CBM80` cartridge cold boot, opening course controls and sprite collisions                         |
| C64    | [Jumpman Junior](src/games/c64/jmpmanjr/README.md)      | 16 KiB `CBM80` cartridge cold boot, title screen and Level 1 controls                                     |
| C64    | [Uridium](src/games/c64/uridium/README.md)              | TAP Datasette turbo load, title screen and Dreadnought flight routes                                      |
| C64    | [Beach-Head](src/games/c64/beachhead/README.md)         | TAP Datasette turbo load, title screen and opening mission routes                                         |
| C64    | [Boulder Dash](src/games/c64/boulderdash/README.md)     | TAP Datasette Freeload turbo load, title screen and Cave A movement routes                                |
| C64    | [The Goonies](src/games/c64/goonies/README.md)          | TAP Datasette title & opening screen study (`partial-title`)                                              |
| C64    | [California Games](src/games/c64/caligame/README.md)    | TAP Datasette Side 1 title & soundtrack study (`partial-title`)                                           |
| NES    | [Super Mario Bros.](src/games/nes/smb/README.md)        | NROM original startup, first-world movement, run/jump and pause                                           |
| NES    | [Super Mario Bros. 3](src/games/nes/smb3/README.md)     | MMC3 8 KiB PRG / 1 KiB CHR banking, scanline IRQ status-bar split, World 1 map and World 1-1 gameplay     |
| NES    | [Tetris](src/games/nes/tetris/README.md)                | MMC1 original menus, piece movement/rotation/drop and pause; checked structured routines in Learn         |
| SNES   | [Super Mario World](src/games/snes/smw/README.md)       | PAL Rev 1 LoROM boot, 65C816 static pages, S-PPU Modes 0–7, N-SPC stereo audio, IndexedDB SRAM saves      |
| SNES   | [A Link to the Past](src/games/snes/alttp/README.md)    | PAL 1 MiB LoROM boot, HDMA iris windowing, color math, N-SPC stereo audio, 8 KiB IndexedDB SRAM saves     |
| SNES   | [Donkey Kong Country](src/games/snes/dkc/README.md)     | PAL Rev 1 4 MiB HiROM boot, Mode 5/HDMA gradients, Rare custom SPC700 stereo audio, 2 KiB SRAM saves      |
| N64    | [Super Mario 64](src/games/n64/sm64/README.md)          | Play-tier Fast3D + aspMain HLE, parallel RDP workers, radial Gamepad, EEPROM saves, CPU/RSP Learn studies |
| N64    | [Donkey Kong 64](src/games/n64/dk64/README.md)          | CIC-6105 IPL3 boot, 8 MiB RDRAM, F3DEX2 + n_aspMain Play-tier HLE, title-to-Adventure menu static replay  |
| N64    | [Quake 64](src/games/n64/quake64/README.md)             | CIC-6102 IPL3 boot, F3DEX.NoN + F3DLP.Rej 1.21 Play-tier HLE, Main menu into E1M1 3D static replay        |

Choose **Play Game** to play, **Desk** to step/rewind/inspect pixels and memory, or **Learn** for explanations and source. Games that are not yet accepted appear as **Try study**. The assembly → TypeScript explorer links observed instruction bytes to generated source-address functions. These observations are separate from checked, named interpretations such as the digger and Tetris input filter.

C64 supports D64 disks, 16 KiB `CBM80` cartridges and cycle-accurate TAP Datasette cassette loading; audio follows original SID register writes with approximate synthesis. NES supports NROM, MMC1 and MMC3 (with scanline IRQ) boards; audio follows original 2A07 register writes with per-frame original/static PCM checks and live browser playback. SNES supports LoROM and HiROM cartridges, S-PPU Modes 0–7/HDMA/color math, and executes original SPC700 drivers (Nintendo N-SPC and third-party drivers such as Rare's) driving S-DSP 8-voice BRR/Gaussian/ADSR/echo stereo synthesis. N64 games execute static VR4300 and RSP functions on the reference tier for verification, Learn and ROM Desk, and use verified high-level microcode implementations on the Play tier for full-speed browser play. Analogue output remains approximate and bounded routes do not establish complete game-wide hardware parity. [Current status](docs/PROJECT-STATUS.md) separates recorded evidence, work in progress and release gates.

## Find your way around

| Location                             | Purpose                                                                           |
| ------------------------------------ | --------------------------------------------------------------------------------- |
| [`src/games/`](src/games/)           | Each game's recipe, recovery, explanatory code, browser adapter and documentation |
| [`src/transpiler/`](src/transpiler/) | Build-time decoding, recovery and assembly translation                            |
| [`src/runtime/`](src/runtime/)       | CPU semantics and shared execution clock                                          |
| [`src/systems/`](src/systems/)       | C64, NES, SNES and N64 hardware, memory maps and input wiring                     |
| [`src/web/`](src/web/)               | Library navigation, browser controls, presentation and audio output               |
| [`docs/`](docs/README.md)            | Shared architecture, CLI, build, hardware references and status                   |
| `dist/tools/`                        | Compiled development tools                                                        |
| `dist/work/`                         | Recovery evidence, generated game packages and local checks                       |
| `dist/site/`                         | Complete static website for deployment                                            |

Tests live beside the source they test. `npm test -- unit` runs synthetic checks; `npm test` also runs integration tests, including game verification, that use locally supplied media. See [CONTRIBUTING.md](CONTRIBUTING.md) to add a game or system.

Project domain: **romstud.io**. Future explorations: [Blue sky](docs/BLUESKY.md).

Repository: [benbruscella/romstudio](https://github.com/benbruscella/romstudio). Pushing or deploying changes requires the owner's explicit approval.
