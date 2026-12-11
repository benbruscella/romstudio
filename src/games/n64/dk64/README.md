# Donkey Kong 64 — USA

The second N64 cartridge, added under #11 so N64 machine code can be separated from SM64's own facts ([Systems and cartridges](../../../../docs/ARCHITECTURE.md#systems-and-cartridges)).

| Fact      | Value                                                                                                     | Evidence                                                                                                                      |
| --------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Release   | USA, game code NDOE, revision 0                                                                           | cartridge header                                                                                                              |
| Image     | 32 MiB, 16-bit byte-swapped (`nus-ndoe-0.u1`), SHA-256 `5778c9ef…babed`, canonical SHA-1 `cf806ff2…f4a50` | [recipe](recipe.json)                                                                                                         |
| Boot chip | CIC 6105                                                                                                  | CRC32 of the boot code (ROM 0x40–0xFFF) is `98bc2c86`. The same method gives 6102 for SM64 and reproduces SM64's pinned SHA-1 |
| RDRAM     | 8 MiB (Expansion Pak)                                                                                     | the release's documented requirement; its IPL3 stores the size at `0x800003F0`                                                |
| Video     | NTSC                                                                                                      | release region                                                                                                                |
| Entry     | `0x80000400`                                                                                              | cartridge header                                                                                                              |
| Save      | 4 Kbit EEPROM                                                                                             | the release's documented save type; the game sends an EEPROM status request on joybus channel 4 during boot                   |
| Microcode | F3DEX2, "F3DEX fifo 2.07" (Yasumoto 1998), plus L3DEX                                                     | version strings in RDRAM after the game inflates its code; its graphics tasks write RDP commands to a FIFO in RDRAM           |

**Delivery: site.** The recipe pins the image (`roms/n64/dk64/`) alongside the console PIF boot IMEM (`roms/n64/console/pif-boot-imem.bin`), and DK64 is packaged and verified for the site like Super Mario 64.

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

## Play tier

The play tier draws F3DEX2 graphics tasks high-level ([`f3dex2Microcode`](../../../systems/n64/fast3d.ts)) and leaves the others, audio and L3DEX, to their microcode. On a local intro run, the high-level path handled every graphics task with no fallback.

- **Pictures.** Against the microcode, from snapshots at frames 60, 200, 330, 500 and 700, the next two frames match within the picture tolerance (at most 0.5% of pixels off by more than 32, mean error at most 2). By the third frame the scene has moved slightly (the coin turned further, the dancers one pose apart), so the outlines differ.
- **Task time.** A task stays busy for the microcode's time, estimated from its work: 12,604 + 39 per command + 160 per vertex + 31 per drawn triangle RSP instructions. The fit covers 533 unyielded intro tasks, with median error 10%, p90 17%, and total within 0.1%. When the CPU asks for a yield (SIG0), the task yields: it sets SIG1 and halts, and its output and remaining time wait for the OS_TASK_YIELDED restart. Audio tasks run in between, as on the microcode.
- **Frozen RDP.** DK64 freezes the RDP before each graphics task and thaws it in its VI handler, which is when the RDP runs the queued commands and the frame's full sync arrives. High-level output waits for the thaw in the same way. Without that wait the game rendered about five times as many frames as it shows. With it, full syncs per field match the microcode exactly (63, 150, 142, 150… per 300 fields).
- **Speed.** Local Chrome measurements on the owner's laptop, with an 8-job background workload sharing the CPU:
  - With the RDP on two band workers ([`RdpStreamSink`](../../../systems/n64/rdp-stream.ts)), the intro runs at 98–100% of real time in 10-second windows, with no audio underruns.
  - The title screen's attract demo runs at 72–83% while the viewer is still compiling blocks for newly reached code.
  - Drawing on the main thread, the intro averaged 81–95%; before this work the heavy scenes ran at 25–33%.
- **Gameplay.** A local run with scripted Start and A presses (one every 90 fields from field 1500) goes through the title, the Adventure menu, the whole opening story and into DK's treehouse, where the stick walks DK around and Start opens the pause menu. That took about 24,000 fields, with no high-level fallback and no gap after the fixes below:
  - Thread 3 compares a denormal (`C.EQ.S`) while loading. The VR4300 compares denormal operands without trapping, and only arithmetic on them raises Unimplemented Operation.
  - In the story cutscenes the game divides by the VIs elapsed since its last frame (word `0x80744478`), and that count must not be zero. Retiring one compiled instruction per clock tick let a frame begun mid-field finish before the next VI. The play tier now charges two ticks per instruction ([`blockTicksPerInstruction`](../../../systems/n64/system.ts)); 1.5 still stalls.
  - Colour-indexed textures sampled with the TLUT off read the index (under the tile palette for CI4) as intensity and alpha.
  - Scissor bounds with quarter-pixel fractions round up to whole pixels; interlaced field scissoring is still a gap.
  - Restored into the local viewer in real Chrome, the treehouse plays at 101% of real time with one RDP worker (no fallbacks, no audio underruns), and DK walks out to the DK Isles. With two workers the renderer crashed on this host in three of four runs, matching its earlier native JIT crashes.
- **Streamed loads.** DK64 textures from its own framebuffers and render targets. The stream therefore leaves bytes inside drawn images to the worker's mirror; the machine's RDRAM never receives drawn pixels.
