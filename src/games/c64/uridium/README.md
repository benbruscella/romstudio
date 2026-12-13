# Uridium

This C64 study loads the pinned 1986 Hewson / Graftgold cassette image (`Uridium.tap`) through the real C64 KERNAL tape loader and its native 6510 turbo loader via `C64Datasette`, captures the post-load title screen checkpoint, and verifies static replay parity across CPU state, RAM, VIC-II display, input logs and approximate SID audio.

[Recipe](recipe.json) · [ROMs](../../../../docs/ROMS.md) · [Contributing](../../../../CONTRIBUTING.md)

## Verified scope

- TAP v1 cassette identification (444,494 pulses) and SHA-256 pinning.
- Full native tape load (100% of pulses) through `C64Datasette` + CIA1 FLAG1 to the Hewson title screen.
- Original vs. static replay parity on bounded title and Dreadnought flight routes.
- Dreadnought destruction, landing sequences and hardware-level timing parity remain unverified.
