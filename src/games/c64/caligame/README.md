# California Games

This C64 study loads the pinned 1987 Epyx / U.S. Gold Side 1 cassette image (`California_Games_Side_1.tap`) through the real C64 KERNAL tape loader and its native 6510 turbo loader via `C64Datasette` to the license-plate title screen and SID soundtrack, and verifies static replay parity across CPU state, RAM, VIC-II display and approximate SID audio.

[Recipe](recipe.json) · [ROMs](../../../../docs/ROMS.md) · [Contributing](../../../../CONTRIBUTING.md)

## Verified scope

- TAP v1 cassette identification (2,132,941 pulses on Side 1) and SHA-256 pinning.
- Native turbo-loader boot through `C64Datasette` + CIA1 FLAG1 to the Side 1 title screen and soundtrack.
- Marked `partial-title` because individual sporting events require on-demand multi-load tape streaming beyond the post-title checkpoint.
