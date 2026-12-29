# Review v0.1 locally

Use the Node version in `.nvmrc`, then run:

```sh
npm ci
npm run check
npm test -- unit
npm run cli -- identify roms
npm test -- integration
npm run dev -- --port 4175
```

Integration tests and the full build require the pinned originals described in [ROMS.md](ROMS.md). A source-only checkout can run checks, unit tests and `npm run dev` to browse the learning material. `npm run build` packages games for local review; only `build --deploy` enforces the 14-game release gate before publishing. Integration tests run game verification in temporary folders: original recovery and original/static comparison for the current sources. `build --deploy` verifies every game again for the packages it publishes.

## Library and learning

- On the development library (4175), use **Learn** and **Try study** to test the experimental games.
- SM64 plays at full speed on the castle grounds; the title screen still runs below 25 fps until audio moves to the play tier. Its **Learn** studies are below.
- Refresh `/c64/nebulus` and `/nes/tetris/learn`. Back and Forward should restore the right view.
- Open **Assembly → TypeScript** in Learn, search an address and select instructions. Original bytes and generated functions should agree; named chapters explain the game-specific meaning.
- At laptop and desktop sizes, the screen and run control should fit without duplicate large headings. On a narrow phone viewport, controls and learning content must remain reachable without horizontal scrolling.

## Games

| Game              | Try                                                                                                                                                                                                                                                                                                                              |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lemmings          | The current first-level checkpoint runs automatically; move the crosshair with arrows, tap **8**, then **Space** over a walking lemming to assign a digger. Stock should fall from 10 to 9. Two Delete taps (Backspace on a Mac keyboard) end remaining lemmings. Restart, then play the checked example: it should rescue 6/10. |
| Nebulus           | The original title runs automatically and waits for Space. Enable sound to hear its music without resetting. Start, move Right, press Up at the first tunnel, move Left and press Up at the next doorway/lift. Check doorway alignment, direction + Space jumping, sound toggle, pause and restart back to the title.            |
| Elite             | The original title runs automatically; press **N** for a new commander, then **Space**, then **F1** to launch. Try arrows/Space and the view controls shown on screen. These routes do not establish complete trading, combat or saving.                                                                                         |
| BC's Quest        | Cold-boots the 16 KiB `CBM80` cartridge into the opening course; use arrows for speed/duck and **Space** to jump/start (**F1** for options).                                                                                                                                                                                     |
| Jumpman Junior    | Cold-boots the 16 KiB `CBM80` cartridge to the title banner; select players (**1–4**) and speed (**1–8**), then use arrows to move/climb and **Space** to jump in Level 1.                                                                                                                                                       |
| Uridium           | Launches post-TAP-load Hewson title screen; press **Space** to start/fire, arrows to fly/flip over the Dreadnought, **P** to pause.                                                                                                                                                                                              |
| Beach-Head        | Launches post-TAP-load title screen; use **F1/F3** for options, **Space** to start/fire and arrows to steer/aim in the opening mission.                                                                                                                                                                                          |
| Boulder Dash      | Launches post-TAP-load First Star title screen; use **F1/F3** for cave/level, **Space** to start/grab adjacent and arrows to dig/move in Cave A.                                                                                                                                                                                 |
| SMB               | The original title runs automatically; use **Enter** for Start, arrows to move and the displayed A/B keys for jump/run. Test Start pause/resume and the checked example.                                                                                                                                                         |
| Tetris            | Original startup runs automatically; use Start through the original menus, then arrows and the displayed A/B keys to move, rotate and drop pieces. Test pause/resume and the checked example.                                                                                                                                    |
| Super Mario World | PAL Rev 1 LoROM cold boot with stereo N-SPC audio; use **Enter** for Start, arrows for D-pad, **Space/Z** to jump, **X** to spin-jump, **A/Shift** to run. Check IndexedDB SRAM save persistence.                                                                                                                                |
| SM64              | Play-tier Fast3D + aspMain HLE runs the EU title, menus, opening and castle grounds with radial Gamepad/keyboard controls and IndexedDB EEPROM saves. Run `npm run cli -- check-play-tier n64/sm64` to verify Play vs Reference parity. Open `/n64/sm64/learn/code` and search `80241800` for CPU/RSP Learn studies.             |
| DK64              | CIC-6105 IPL3 boot with 8 MiB RDRAM, F3DEX2 + n_aspMain Play-tier HLE through title and Adventure menu. Run `npm run cli -- check-play-tier n64/dk64` to verify Play vs Reference parity.                                                                                                                                        |
| Quake 64          | CIC-6102 IPL3 boot with F3DEX.NoN + F3DLP.Rej 1.21 Play-tier HLE from Main menu into E1M1 3D level. Run `npm run cli -- check-play-tier n64/quake64` to verify Play vs Reference parity.                                                                                                                                         |

C64 sound is approximate SID synthesis. NES sound follows original PAL APU register writes with approximate analogue output. Both NES games pass original/static per-frame PCM replay and live browser audio checks; broader songs/effects and physical-console parity remain unverified. Startup runs without a Play click; use Enable sound or a game key to unlock audio, and confirm that doing so does not reset the game. A recovery-gap message is a real unsupported path: record the game, the route from Restart and the last keys rather than treating it as a successful test.

## Execution tiers

Where a game has a separate [play tier](ARCHITECTURE.md#execution-tiers), currently planned only for SM64, check it against the reference tier:

- Replay the recorded opening and castle routes on both tiers. Game state at frame boundaries and the PCM stream must match. Pictures must match exactly, or stay within the declared tolerance for parallel or GPU drawing.
- Confirm unrecognized microcode runs its original instructions rather than stopping or being guessed.
- Pause Play and open Desk: the game must continue from the same state on the reference tier, without a reset.
- Measure full speed in the actual browser build at the game's regional rate, with sound running.

## Workbench — required for v0.1

[ROM Desk](DESK.md) is implemented across all four systems. `src/web/desk/stepping.integration.test.ts` runs each built `release-ready` package both ways (C64/NES: 150 frames stepped one frame-clock operation at a time; SNES: 20 frames stepped one 65C816 instruction at a time; N64: two FullSyncs tick by tick), compares registers, cycles and memory with ordinary execution, and checks Rewind snapshot restore and Click-a-Pixel Archaeology. For every game in [the release scope](RELEASES.md), the browser review covers:

- Load the supported original media and verify identity; mismatched versions remain identifiable rather than executing as a different build.
- Run, pause, restart and step actual instructions/frames on the reference tier; compare stepped and ordinary execution at the same boundary. Identify N64 CPU/RSP separately.
- Follow the current instruction between bytes, assembly and generated TypeScript, retaining bank/epoch/address-space identity and annotation limits.
- Inspect registers/flags/memory without advancing paused state, then hit an address breakpoint and resume without losing device work.
- Check basic system diagrams against the modeled devices and identify source attribution and simplifications.
- Verify Play/Learn/Desk navigation, direct history URLs, keyboard operation and desktop/laptop/narrow layouts.

These checks must be implemented and added to release acceptance; the existing six-game gate alone is insufficient.

## Publishing gate

After all release games and the workbench meet [release acceptance](RELEASES.md), verify the production artifact:

```sh
npm run build -- --deploy
npm run cli -- preview --port 4176
```

This strict build must report 14 ready games across C64, NES, SNES and N64. An explicit `--studies` export is useful development evidence and does not pass this release condition.

Review [project status](PROJECT-STATUS.md) and [build/CI setup](BUILD.md). The Pages workflow deploys main updates after checks, tests and a verified build. Tagging `v0.1.0`, pushing or deploying requires the owner's explicit approval. Nothing in this checklist performs a push or remote setup.
