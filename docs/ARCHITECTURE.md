# Architecture: bytes, game code, hardware, browser

ROM Studio has two outcomes: a playable static game and an explanation of how its original code works. A reusable converter alone does not satisfy the educational goal.

The agreed path is **ROM → TypeScript → Web**, with TypeScript compiled to JavaScript for delivery. The one excluded technology is Emscripten: ROM Studio does not ship a native engine compiled for the browser. WebAssembly, GPU drawing and high-level microcode implementations are permitted in the [play tier](#execution-tiers) when measurements justify them. [Inspiration and credits](INSPIRATION.md) records the projects informing the work and the distinction from MAMEKIT: it studies machine behavior from MAME source, while ROM Studio studies game behavior from original binaries. A shared hardware interface is a future possibility, not a current dependency.

## The boundaries

| Layer               | Source                                    | Responsibility                                                                                          |
| ------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Original media      | `roms/`                                   | Immutable disk images, cartridges or chip dumps, pinned by SHA-256                                      |
| Media readers       | `src/media/`                              | File chains, load addresses, headers and chip extraction                                                |
| Transpiler          | `src/transpiler/`                         | Decode assembly, recover executed variants, follow known control flow and emit source-address functions |
| CPU runtime         | `src/runtime/`                            | Registers, arithmetic, bus operations and the shared frame clock                                        |
| System hardware     | `src/systems/<system>/`                   | Memory mapping, video, input, interrupts and sound devices                                              |
| Game study          | `src/games/<system>/<game>/`              | Recipe, release/loader knowledge, recovery scenarios, named interpretations and documentation           |
| Browser application | `src/web/`                                | Navigation, controls, layout, canvas presentation and audio output                                      |
| Node tooling        | `src/cli/`, `src/analysis/`, `src/build/` | Identification, isolated analysis, verification and static packaging                                    |

## Three kinds of game-related code

**Original assembly translated mechanically:** `dist/work/games/<system>/<game>/game-code/program.ts` and `.js`, with address pages for larger programs. Functions retain original source addresses and guarded instructions. Some reviewed 6502 exports guard the opcode and read mutable operands from RAM; other exports guard exact bytes or instruction words. The manifest declares that choice. This is executable recovered game code, not web UI or a high-level explanation. No decoder or dynamic compiler is shipped in the browser.

**Named interpretations:** `src/games/<system>/<game>/code/`. These explain a recovered routine using meaningful names and comments tied to addresses. The names are ours, not recovered author symbols. Lemmings' digger is compared with the original handler in a separate memory copy. An interpretation is not silently substituted for the original game.

**Browser adapters:** `src/games/<system>/<game>/web/title.ts` and the shared shell. These describe controls, labels, learning links and display geometry. They do not move game characters, invent level terrain, or implement game rules.

## Execution tiers

Playing at full speed and explaining exactly are separate jobs, decided on 9 November 2026 ([RELEASES.md](RELEASES.md#execution-tiers--decided-9-november-2026)). The **reference tier** executes every processor's original instructions one functional step at a time. It is the verification baseline and the execution behind Learn and ROM Desk, and it may run below full speed. The **play tier** runs the same recovered game code with faster implementations of the system work beneath it. It powers Play Game.

| Layer                 | Reference tier                                     | Play tier                                                                                                |
| --------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Game CPU code         | Recovered static functions, one instruction a step | The same recovered code; may be compiled into larger guarded blocks                                      |
| Named interpretations | Explained in Learn and compared with the original  | Never substituted for the original                                                                       |
| N64 RSP microcode     | Original RSP instructions                          | High-level implementation of recognized microcode; unrecognized microcode runs its original instructions |
| N64 RDP drawing       | Software renderer writing RDRAM synchronously      | Software renderer, a parallel worker or GPU drawing, within a declared picture tolerance                 |
| Device scheduling     | Per-tick references                                | Event deadlines and batching                                                                             |
| Used by               | Verification, Learn, ROM Desk                      | Play Game                                                                                                |

C64 and NES currently use one path for both tiers. A play-tier implementation of system microcode is a fourth kind of code alongside the three above: ROM Studio's TypeScript account of documented library behavior, such as Fast3D display-list commands (`src/systems/n64/fast3d.ts`) or the audio microcode's commands (`src/systems/n64/aspmain.ts`). It lives with the system under `src/systems/<system>/`, keyed by the exact microcode bytes it recognizes, and is labelled as our implementation rather than recovered original code. It never encodes game rules. A task it cannot complete exactly is declined before any effect is committed, and the original microcode runs.

The tiers exchange state only at declared boundaries. For N64 the boundary is between RSP tasks, when CPU, RDRAM and device state agree. Opening ROM Desk from Play transfers state to the reference tier there. Play-tier acceptance replays recorded input routes on both tiers and compares game state at frame boundaries, PCM where the implementation permits it, and pictures within a declared tolerance. Tick-identical machine hashes remain the reference tier's own original/static acceptance. High-level tasks complete when they start, so they move interrupts relative to the CPU. A game that reacts to timing can then diverge from the reference tier even when every task's output is exact; SM64 sizes its audio buffers from the AI's remaining length. Exactness of an implementation is therefore checked per task, with the original microcode's own inputs. The SM64 audio check also replays a whole route with completion held to the original's ticks; see [SM64 audio](../src/games/n64/sm64/docs/AUDIO.md#play-tier-the-audio-microcode-in-typescript-10-november).

## Shared execution, distinct machines

Game implementations are grouped by platform: `src/games/c64/lemmings/`, `src/games/nes/tetris/` and `src/games/n64/sm64/`. Reusable machine hardware stays in `src/systems/<system>/`. A port has its own original program, media, recovery evidence and explanations, so it does not live inside the hardware implementation or share an executable game identity with another port.

The canonical game key is **`<system>/<game>`**. Source discovery, the registry, recovery outputs, learning JSON, media-bundle identities and browser routes preserve that pair. For example, future `c64/tetris` and current `nes/tetris` can coexist without overwriting files. Short CLI aliases are accepted only when unique; `--system` can disambiguate them. A shared display name or future cross-port comparison page is metadata, not shared original game code.

C64 and NES share the 6502 instruction backend and pacing support. Their buses are separate. The C64 has banking, VIC-II, CIA and SID; the NES has cartridge boards, PPU, serial controllers, OAM DMA and a PAL 2A07 APU. The [APU](systems/nes/AUDIO.md) models the five voices, frame/DMC IRQs and sample DMA; host-rate PCM sampling is an observer of that hardware. Muting must preserve machine execution. The NES CPU disables decimal arithmetic while retaining the D flag. That difference belongs to CPU/system configuration, not a game-specific patch.

N64 uses a separate VR4300/MIPS backend with 64-bit integer registers, delay slots, system control and floating-point state. Its machine models CPU-visible RDRAM, cartridge, PI/SI DMA, interrupts, controller/EEPROM protocol, VI registers, AI PCM FIFO and SP memory/DMA. The RSP scalar/vector backend executes original microcode; RDP packet decoding, rasterization, texture sampling and color/depth processing are separate hardware services. Bounded CPU, audio, clear, texture and rendered-task studies have static replay evidence. A later title-to-opening replay also completed for its captured source fingerprint; it is separate from current browser validation. Pixel precision remains approximate. See [CPU](../src/games/n64/sm64/docs/CPU.md), [graphics](../src/games/n64/sm64/docs/GRAPHICS.md) and [current acceptance](PROJECT-STATUS.md). This machine is the N64 reference tier; the SM64 play tier (high-level Fast3D graphics and audio microcode tasks, compiled CPU blocks and a parallel RDP worker) runs on top of it, as described under [Execution tiers](#execution-tiers).

The RSP compiler also emits bounded execution metadata for safe local operations and branches. The N64 scheduler can use it while the CPU waits, strictly before the next observable event. Specific status reads require an explicit system guarantee; device writes, semaphore reads and faulting operations stay on the ordinary path. Instruction guards and the single-step path remain available. This optimization is separate from the proposed general semantic IR below. [Performance](../src/games/n64/sm64/docs/PERFORMANCE.md) records its invariants and evidence.

Play mode can defer otherwise idle device calls until an event or MMIO/snapshot observation, keeping CPU Count and RSP phase current. Guarded status-wait iterations and pure DMEM halfword transfers preserve the ordinary stepping/byte-transfer references. These are targeted functional-model optimizations, with current replay evidence in the game performance chapter.

The N64 software renderer consumes reusable scanline buffers. Draw packets prepare color/depth state, resolve combiner selectors to scratch-register indices and choose packed texture fetchers. Scalar tuple-based APIs remain numerical references. Both paths write original RDRAM synchronously and retain the documented functional precision. Broader arithmetic/block prototypes were removed after disappointing browser results; they do not replace the proposed general semantic IR or the ordinary stepping contract.

Hardware execution also uses shared 32/64-bit register views, guarded single-precision math, alias-aware vector reads and scanline/texture sampling optimizations. These preserve original instruction and device boundaries. The exact arithmetic reference, scalar rendering comparisons and ordinary stepping paths remain available; none substitutes Mario rules or changes the cartridge's clocks.

The C64/NES host uses the shared shell. An N64 player and worker host exist under `src/systems/n64/`, with game prose under `src/games/n64/sm64/web/`. The checked local package has reached original menus, Mario movement, jumping, kicks and punches. A later hillside profile measured 4.75 completed graphics tasks per second, still below playable acceptance. [Performance evidence](../src/games/n64/sm64/docs/PERFORMANCE.md) distinguishes title comparisons and live controls. Usable sound, full-speed sustained gameplay and wider progression remain unfinished. Reference-tier optimization has reached diminishing returns, so full-speed SM64 depends on the play tier. Browser presentation stays separate from original CPU/RSP execution and hardware models in both hosts.

Browser input is a neutral set of pressed controls. The selected system converts that to CIA pins, NES controller bits or N64 buttons/stick values. System-specific input logs are sampled at original game polling points. A system profile supplies display size and frame timing; the web shell does not import C64 hardware.

Node analysis can compile recovered instructions while exploring a trace. Static browser output contains only emitted functions and execution support. Per-route child processes isolate analysis heaps. A failed comparison or error fails the build; a native V8 crash reruns the same deterministic analysis at most twice, still checked in full. Node runs with `--no-concurrent-sparkplug`: V8's concurrent Sparkplug compilation of the very large generated code crashes natively, while the optimizing tiers are stable. This is not a correctness fallback.

## Systems and cartridges

One game cannot show which of its assumptions belong to the machine. Each system therefore needs **at least three cartridges** (or disks). The second and third are where machine code is separated from cartridge facts. The rules:

1. **Cartridge facts live in the recipe.** Anything that differs between releases on the same hardware is declared in `src/games/<system>/<game>/recipe.json` and read by the machine. Machine code does not hard-code it. Examples:
   - N64: RDRAM size (4 MiB, or 8 MiB with the Expansion Pak), TV type and video clock, CIC and boot program, entry point, save type and size, byte order, microcode.
   - NES: board wiring, mirroring, PRG/CHR sizes, NTSC or PAL timing.
   - C64: disk format, loader, PAL or NTSC.
2. **Machine code never names a game.** `src/systems/`, `src/runtime/` and `src/transpiler/` do not import from `src/games/`; [`architecture.test.ts`](../src/architecture.test.ts) enforces this. They also contain no game identifiers or game-specific constants. Comments may cite a game as evidence for a hardware behaviour. High-level microcode implementations are keyed by the microcode's bytes, not by the game that ships it.
3. **Start-up is shared.** The state a console's boot program or KERNAL leaves behind (for N64, the post-IPL3 RDRAM contents and `osTvType`/`osRomBase`/`osMemSize`) is built by the system from recipe facts. A game study only adds what is genuinely its own.
4. **Unsupported hardware stops by name.** A cartridge that needs something the machine lacks (an Expansion Pak, a CIC challenge, a save type, a mapper) stops with a diagnostic naming it. The machine never guesses or substitutes another game's value.
5. **Lift before you add.** When a new cartridge contradicts a hard-coded value, first move that value into the recipes, with every existing game still passing its tests. Only then add the new game's code.
6. **Every cartridge has the same minimum:**
   - a pinned recipe (raw and canonical hashes, release identity);
   - a row in [ROMS.md](ROMS.md);
   - an identification check;
   - a boot test that skips when the media is not installed, and records how far the shared machine runs it;
   - a README stating what is and is not verified.

### N64: SM64 assumptions lifted under #11

Super Mario 64 was the only N64 cartridge until Donkey Kong 64 (USA) was added under #11. Console facts now reach the machine as one required, typed value, `N64Hardware` ([`hardware.ts`](../src/systems/n64/hardware.ts)): RDRAM size, TV type and EEPROM size. It comes from each recipe's `hardware` section, and N64 packages carry it in `checkpoint.json`. TypeScript rejects a machine built without it, so no SM64 value can be picked up by default. Synthetic machine tests use `syntheticN64Hardware`.

| Former SM64 assumption      | Now                                                                                                               |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| RDRAM is 4 MiB              | `hardware.ramBytes` sizes RDRAM, the player's launch check and the ROM Desk region                                |
| PAL video clock (49.66 MHz) | the VI and the audio DAC take the clock for `hardware.tvType` (PAL 49.656530, NTSC 48.681812, MPAL 48.628316 MHz) |
| 512-byte EEPROM             | `hardware.eepromBytes`                                                                                            |
| 40 ms game frame            | the paced presenter and `roms measure` use the game's own period, the median guest time between frames            |
| SM64-only post-IPL3 fixture | shared and recipe-driven ([`startup.ts`](../src/systems/n64/startup.ts)); checked against SM64's own IPL3         |
| CIC assumed 6102            | `cartridge.cic` in the recipe, checked against the boot code's CRC32; the PIF seed comes from it                  |

Still open:

- **IPL3 runs, but builds still declare its result.** [`runN64Ipl3`](../src/systems/n64/startup.ts) runs a cartridge's own boot code from SP DMEM, starting from the PIF's hand-off: the CIC seed and TV type in registers, and RDRAM already configured. SM64's CIC-6102 IPL3 reaches the entry in 6.28 M instructions and leaves exactly the declared start-up's loaded megabyte and low-memory words, which an integration test checks. CIC-6105 IPL3 decrypts an RSP routine with the eight words the console boot ROM leaves in IMEM. Those words are console bytes, which the project does not carry, so DK64 still boots from the declared start-up and stops at its 6105 check. Run outside the repository with those words, its IPL3 reaches the entry and leaves the word the game checks. How to supply them is the owner's decision (a local console input, like media, would fit [docs/BUILD.md](BUILD.md)'s rule).
- **Microcode coverage.** High-level microcode (aspMain audio ABI 1, and Fast3D as shipped in SM64 EU) is correctly keyed by hash. Other microcode runs as original code until implemented; DK64 is expected to use F3DEX2.

## Verification and honesty

Original instruction recovery and exported static replay must agree on CPU state, RAM, devices, recorded input and capture-enabled pixels/audio. Independent synthetic tests check hardware rules and arithmetic. Comparing two executions of our own hardware model establishes internal consistency, not independent hardware accuracy. A play tier is checked against the reference tier on recorded routes; that comparison establishes agreement between our two tiers, not hardware accuracy for either.

C64 unknown RAM stays unknown unless loaded, written or explicitly seeded. NES launch RAM fill is an explicit fixture. Startup services and reviewed release shortcuts retain byte guards, preconditions, source addresses and limitations. Unrecovered execution stops with a diagnostic rather than becoming invented game behavior.

N64 startup declares its post-IPL3 memory/register fixture and functional instruction clock. The isolated SM64 entry has an independent named interpretation with nonzero initial state. Longer startup and paused-CPU audio/graphics fixtures have separate original/static comparisons. Their supplying CPU captures remain distinct from the later title-to-opening replay. Each report describes its own launch, source fingerprint and stopping boundary; none establishes a console-reset path, hardware timing or ordinary browser gameplay.

## Workbench boundary

ROM Desk is required for v0.1. The browser workbench presents source, registers, memory and system diagrams; a system debug adapter controls the reference tier, which runs the same recovered game code as Play. Entering Desk from Play transfers state at a declared tier boundary. Run/pause/restart, instruction/frame steps and address breakpoints must preserve actual device state and identify the active processor/address space. Paused inspection must not change machine state. [ROM Desk](DESK.md) implements this: one `DeskTarget` contract (`src/web/desk/types.ts`) with a C64/NES adapter driving the page's player through the shared frame clock, and an N64 adapter answered by the machine worker. [RELEASES.md](RELEASES.md) defines acceptance, while advanced exploration stays in Blue sky.

## Compiler direction: explicit instruction and control-flow IR

An abstract syntax tree (AST) represents source-language structure; an intermediate representation (IR) records the program facts and operations that analysis and code generation need. Our input is a binary, so a source-language AST is not the first missing layer. Current decoded `Instruction` and `Vr4300Instruction` records already provide a small instruction representation. The 6502 backend lowers each instruction to typed effects ([mos6502-ir.ts](../src/transpiler/mos6502-ir.ts)): register and flag results, ordered bus reads, writes, pushes and idle cycles, guards and gaps, linked to the decoded instruction's address, bytes and media source. [lift.ts](../src/transpiler/lift.ts) only prints that record, and a fingerprint test holds its output identical to the string emitter it replaced. The VR4300 and RSP backends still build JavaScript/TypeScript strings, and observation data is assembled separately.

For the 6502, three further stages build on that record:

- **Blocks and edges** ([mos6502-blocks.ts](../src/transpiler/mos6502-blocks.ts)). Recovery records every transition it executes (`RecoveryResult.flow`) and every entry after a system boundary. Each edge is marked static (implied by the encoding), observed (with a count), or both. RTS, RTI and indirect JMP targets come only from observation. A second byte variant at an address, an unrecovered target and a dynamic transfer with no observed target stay as gaps with their address.
- **Structured routines** ([mos6502-structure.ts](../src/transpiler/mos6502-structure.ts)). A routine starts at a vector, a JSR target, an observed indirect-jump target or an observed RTS jump through a pushed address (Tetris dispatches through such tables). Natural loops come from dominators, and conditionals join at post-dominators. A JSR whose return was never observed ends the routine. An edge that cannot be nested becomes a `goto` to a labelled section, so no edge is dropped.
- **Checks** ([mos6502-structure-check.ts](../src/transpiler/mos6502-structure-check.ts)). A structure walk compares the block graph with the structured tree on 64 generated branch-outcome sequences, in the manner of arcade-decomp's `check_structure.py`. Each executed routine is also printed as executable TypeScript. That code runs exactly the typed effects of each instruction, but its control comes from the tree, and it confirms the PC before every instruction. It runs beside the address functions from machine states captured at routine entries on the recorded routes, and both sides must agree on registers, cycles, memory and the ordered bus log. The readable view ([mos6502-readable.ts](../src/transpiler/mos6502-readable.ts)) is printed from the same checked tree. Names come from the game's reviewed `desk/symbols.json`. The address-function program stays the executable reference, and nothing structured is shipped to Play.

Tetris builds this study ([analysis/structured-study.ts](../src/analysis/structured-study.ts)) and shows it in Learn as **Structured routines**. A failed check fails the build.

The local MAMEKIT implementation supplies a useful pattern: its [source-preserving AST](https://github.com/benbruscella/mamekit/blob/main/src/mame/ast.ts) retains C++ spans; [BoardIR](https://github.com/benbruscella/mamekit/blob/main/src/ir/board.ts) is a typed compiler/execution contract; [artifact decoding](https://github.com/benbruscella/mamekit/blob/main/src/ir/decode.ts) rejects malformed or stale schemas; and [code-generation tests](https://github.com/benbruscella/mamekit/blob/main/src/mame/board-codegen.spec.ts) compare generated handlers with reference execution. These are inspected implementation patterns, not a claim that we ran MAMEKIT's tests or share its runtime.

ROM Studio should grow its own small IR incrementally:

```text
Original bytes + explicit launch/mapping state
  → decoded instructions + binary provenance
  → typed instruction effects + basic blocks/control-flow edges
  → guarded TypeScript + source maps
  → JavaScript for Play and ROM Desk
```

The same records should supply assembly views, coverage and source correlation. The IR must not depend on browser APIs, Node tools, a particular game or generated source text. CPU-specific semantics remain explicit: 6502 status flags, NES decimal configuration, MIPS widths/exceptions/delay slots and RSP vector lanes cannot be flattened into ordinary JavaScript arithmetic without preserving their rules.

| Information to retain                                                                         | Purpose                                                                                          |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Processor/address space, address, exact bytes/word, media offset and observed mapping/variant | Distinguish different code at the same address and link behavior back to original bytes          |
| Register and memory effects, widths, signedness, flags, traps and ordered bus operations      | Make transformations inspectable without changing machine behavior                               |
| Instruction boundaries, timing, delay slots and event/interrupt barriers                      | Preserve stepping and device interactions; identify where batching is permitted                  |
| Direct/indirect control-flow edges, unresolved targets and observation evidence               | Explain known routines while retaining gaps and separating observed code from coverage envelopes |
| Annotations and their evidence                                                                | Keep human names/types distinct from recovered author symbols and from executable facts          |

A block IR can support data-flow analysis and later structured routines. A structured AST of expressions, loops and named calls belongs at that higher layer. A TypeScript AST printer may also improve emission, but it does not supply missing game semantics by itself. Neither representation automatically solves missing execution coverage, audio accuracy or SM64 performance.

Adopt one backend through an unchanged-output pass first, then check its generated execution against the existing instruction path, device state and input/pixel/PCM fixtures. Every optimization must preserve that evidence and remain observable at original instruction boundaries; debugger stepping must bypass batching where needed. Keep reference evaluation in analysis/tests and ship static generated code to Play. Version and validate serialized IR at its boundary, and report unsupported constructs with binary provenance. General SSA, a large universal instruction language and a replacement MAME hardware compiler are not prerequisites for this first step.

## Files and outputs

Each game owns `recipe.json`, `recovery/`, `code/` where meaningful, `web/`, colocated tests, `README.md` and `docs/`. Shared documentation stays in `docs/`. `*.integration.test.ts` requires original local media; synthetic unit tests do not. The test runner discovers current source tests, so stale compiled test files do not reappear in runs.

Everything generated goes under `dist/`: `tools/` for compiled tools, `work/` for recovery evidence and game packages, and `site/` for deployment. Only verified declared game files, learning material and explicitly included hashed media enter the site. Recovery scratch files and test/browser profiles remain in work.

SM64's bounded boot commands write their read-only source packages under `analysis/startup/source-study/`. The browser builder uses the game package directory separately. Running a boot study must not overwrite an executable package or silently certify newer source using an older cache.

## Assembly and TypeScript explorer

Each game package includes `game-code/observed-source.json`. It retains the first observed byte variant for each source address/opcode and links it to the emitted `at_<address>_<opcode>` function. Learn's code explorer shows both without executing source text. The full analysis traces retain additional variants and provenance in dist/work. The browser sample is not a complete bank/epoch reconstruction, and generated instruction code remains distinct from named interpretations.
