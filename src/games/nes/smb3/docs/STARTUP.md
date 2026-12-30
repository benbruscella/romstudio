# Startup and MMC3 bank switching

Super Mario Bros. 3 boots from the fixed top 8 KiB PRG bank (`$E000–$FFFF`, bank 31) on the NES-TSROM (MMC3, mapper 4) board.

## Hardware exercised

- **8 KiB PRG banking (`$8000`/`$A000`/`$C000`):** Switches level, overworld map, title curtain, and audio banks while keeping reset, NMI and IRQ dispatch pinned in `$E000–$FFFF`.
- **1 KiB / 2 KiB CHR banking:** Animates background tiles (blocks, coins, map scenery) and switches sprite sheets per frame via `$8000`/`$8001`.
- **MMC3 scanline IRQ (`$C000`/`$C001`/`$E000`/`$E001`):** Clocks on rendered PPU A12 edges to split the playfield above the stationary bottom HUD status bar on both the World 1 map and side-scrolling stages.
- **8 KiB cartridge WRAM (`$6000–$7FFF`):** Holds decompressed stage tile maps and world state, gated by MMC3 `$A001` PRG-RAM protect.
