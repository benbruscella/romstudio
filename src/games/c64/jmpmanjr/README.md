# Jumpman Junior

This C64 study cold-boots the pinned 1983 Epyx 16 KiB cartridge (`jmpmanjr.80`) through the C64 KERNAL `CBM80` vector (`$8009`) to the title screen, selects 1 player at speed 3 to enter Level 1 (_"Nothing to it."_), and verifies static replay parity across CPU state, RAM, VIC-II display, input logs and approximate SID audio.

[Recipe](recipe.json) · [ROMs](../../../../docs/ROMS.md) · [Contributing](../../../../CONTRIBUTING.md)

## Verified scope

- Cartridge identification (`CBM80` header, `$8009` cold/warm start) and SHA-256 pinning.
- Cold boot through real C64 KERNAL/BASIC/CHARGEN ROMs into the animated title banner and Level 1 gameplay with VIC-II sprites and collision registers.
- Original vs. static replay parity on bounded title and Level 1 control routes.
- Later levels, high-score flow and hardware-level timing parity remain unverified.
