# Impossible Mission

This C64 study loads the pinned 1984 Epyx / U.S. Gold cassette image (`Impossible_Mission.tap`) through the real C64 KERNAL tape loader and its native 6510 turbo loader via `C64Datasette`, captures the post-load elevator-shaft checkpoint, and verifies static replay parity across CPU state, RAM, VIC-II display, input logs and approximate SID audio.

[Recipe](recipe.json) · [ROMs](../../../../docs/ROMS.md) · [Contributing](../../../../CONTRIBUTING.md)

## Verified scope

- TAP v1 cassette identification (530,563 pulses) and SHA-256 pinning.
- Full native tape load (100% of pulses) through `C64Datasette` + CIA1 FLAG1 into the opening fortress elevator.
- Original vs. static replay parity on bounded idle, elevator and room-entry routes.
- Full puzzle assembly, password decoding and hardware-level SID speech fidelity remain unverified.
