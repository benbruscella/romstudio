# BC's Quest for Tires

This C64 study cold-boots the pinned 1983 Sierra On-Line 16 KiB cartridge (`bcquest.80`) through the C64 KERNAL `CBM80` vector (`$8009`), advances past the splash screen into the opening course, and verifies static replay parity across CPU state, RAM, VIC-II display, input logs and approximate SID audio.

[Recipe](recipe.json) · [ROMs](../../../../docs/ROMS.md) · [Contributing](../../../../CONTRIBUTING.md)

## Verified scope

- Cartridge identification (`CBM80` header, `$8009` cold start, `$8020` warm start) and SHA-256 pinning.
- Cold boot through real C64 KERNAL/BASIC/CHARGEN ROMs into gameplay with VIC-II sprites and collision registers (`$D01E`/`$D01F`).
- Original vs. static replay parity on bounded idle and control routes.
- Later stages, full game completion and hardware-level timing parity remain unverified.
