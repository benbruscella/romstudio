# The Goonies

This C64 study loads the pinned 1985 Datasoft / U.S. Gold cassette image (`Goonies.tap`) through the real C64 KERNAL tape loader and its native 6510 turbo loader via `C64Datasette`, captures the post-load title screen checkpoint, and verifies static replay parity across CPU state, RAM, VIC-II display, input logs and approximate SID audio.

[Recipe](recipe.json) · [ROMs](../../../../docs/ROMS.md) · [Contributing](../../../../CONTRIBUTING.md)

## Verified scope

- TAP v1 cassette identification (718,581 pulses) and SHA-256 pinning.
- Full native tape load through `C64Datasette` + CIA1 FLAG1 to the Datasoft title screen.
- Original vs. static replay parity on bounded title and opening screen routes.
- Later puzzle screens and hardware-level timing parity remain unverified.
