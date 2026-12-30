# Donkey Kong Country

This Super NES study cold-boots the pinned 4 MiB PAL Rev 1 **HiROM** cartridge (`DONKEY KONG COUNTRY`, 2 KiB battery SRAM) through the WDC 65C816 CPU, S-PPU (Modes 0–7, HDMA twilight gradients, Mode 5 logos), and Rare's custom SPC700/S-DSP stereo audio driver, and verifies static replay parity across CPU state, WRAM, VRAM, rendered picture, and stereo PCM.

[Recipe](recipe.json) · [ROMs](../../../../docs/ROMS.md) · [Contributing](../../../../CONTRIBUTING.md)

## Verified scope

- HiROM FastROM internal header verification, canonical SHA-256 pinning, and 2 KiB IndexedDB SRAM persistence.
- Cold boot through the wireframe-to-gold Rareware logo, Nintendo Presents, Cranky Kong intro, File Select, Kongo Jungle overworld, and Jungle Hijinxs platforming with Rare's custom SPC700 stereo soundtrack.
- Original vs. static replay parity on CPU, WRAM, VRAM, picture, and stereo PCM, plus ROM Desk stepping, Rewind, and Click-a-Pixel Archaeology.
- Later worlds, bonus rooms, and cycle-exact hardware parity remain unverified.
