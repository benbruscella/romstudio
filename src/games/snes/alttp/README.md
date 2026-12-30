# The Legend of Zelda: A Link to the Past

This Super NES study cold-boots the pinned 1 MiB PAL LoROM cartridge (`THE LEGEND OF ZELDA`, 8 KiB battery SRAM) through the WDC 65C816 CPU, S-PPU (Modes 0–7, HDMA circular iris windowing, color math), and stereo SPC700/S-DSP audio, and verifies static replay parity across CPU state, WRAM, VRAM, rendered picture, and stereo PCM.

[Recipe](recipe.json) · [ROMs](../../../../docs/ROMS.md) · [Contributing](../../../../CONTRIBUTING.md)

## Verified scope

- LoROM internal header verification, canonical SHA-256 pinning, and 8 KiB IndexedDB SRAM persistence.
- Cold boot through the spinning 3D Triforce title sequence, file registration, HDMA spotlight iris-open, and Link's House opening with N-SPC stereo audio.
- Original vs. static replay parity on CPU, WRAM, VRAM, picture, and stereo PCM, plus ROM Desk stepping, Rewind, and Click-a-Pixel Archaeology.
- Full Light/Dark World dungeon progression and cycle-exact hardware parity remain unverified.
