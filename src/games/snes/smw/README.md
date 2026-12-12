# Super Mario World (SNES, Europe Rev 1)

ROM Studio study of **Super Mario World** (`SNSP-MW-0`, Europe PAL Rev 1, MAME `smw` dump `spal-mw-1.u1`).

## Hardware & Cartridge Facts

| Field    | Value                                                                               |
| -------- | ----------------------------------------------------------------------------------- |
| System   | Super Nintendo Entertainment System (PAL, 50 Hz)                                    |
| CPU      | WDC 65C816 (16-bit native mode, 24-bit LoROM address space)                         |
| ROM      | 512 KiB LoROM SlowROM (`$00:$8000`–`$0F:$FFFF`)                                     |
| Save RAM | 2 KiB battery-backed SRAM (`$70:$0000`–`$70:$07FF`, persisted in browser IndexedDB) |
| Video    | S-PPU (Mode 1 gameplay & HUD with BG3 priority, Mode 7 zoom/bosses, HDMA iris wipe) |
| Audio    | Sony SPC700 + S-DSP (N-SPC sound engine uploaded via `$2140`–`$2143` IPL handshake) |
| Entry    | `RESET $00:8000`, `NMI $00:816A`, `IRQ $00:8374`                                    |

## Execution & Verification

- Main 65C816 game instructions are statically lowered to guarded TypeScript/JavaScript page functions (`game-code/program.js` and `game-code/pages/*.js`).
- Build-time verification replays the original recovery route (Nintendo Presents → Title screen → File select → Intro stage & Dinosaur Land message) and compares CPU/WRAM/VRAM state, framebuffer pixels, and the complete stereo 32 kHz S-DSP PCM stream byte-for-byte.
- Unvisited instructions in code banks `$00`–`$05`, `$07`, and `$0D` form a static coverage envelope kept separate from observed execution in `game-code/observed-source.json`.
