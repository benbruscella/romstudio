# Super Mario Bros. 3

This NES study runs the supplied PAL PRG/CHR chips (`pal-um-0`) on the declared NES-TSROM (**Mapper 4 / MMC3**) board with 256 KiB PRG ROM, 128 KiB CHR ROM, 8 KiB cartridge WRAM and MMC3 scanline IRQ splits. Recorded routes cover cold boot, the opening curtain/title sequence, World 1 map navigation, and World 1-1 movement and jumping. The original sound driver feeds the shared PAL 2A07 APU; builds compare original/static machine state, pictures and per-frame PCM audio. Later worlds, minigames and independent hardware parity remain unverified.

[Recipe](recipe.json) · [Project status](../../../../docs/PROJECT-STATUS.md) · [Contributing](../../../../CONTRIBUTING.md)

## Chapters

- [Startup](docs/STARTUP.md)
- [Original sound driver](docs/AUDIO.md)

## Reading the code

The recipe pins original bytes and board wiring (`mapper: 4`, PAL 2A07 timing). Recovery executes original 6502 instructions while MMC3 switches 8 KiB PRG windows (`$8000`, `$A000`, `$C000`, fixed `$E000`) and 1/2 KiB CHR banks and clocks its scanline IRQ counter at PPU A12 edges for the bottom status bar split. Generated `game-code/` pages retain source addresses; browser labels and controls live in `web/`.
