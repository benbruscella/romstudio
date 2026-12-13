# Boulder Dash

This C64 study loads the pinned First Star Software _Boulder Dash_ program from the Pack of Aces Side A cassette (`Pack_of_Aces_Side_A.tap`, pulse offset `1,225,536`) through the real C64 KERNAL tape loader and its native Freeload 6510 turbo loader (using the reviewed NMOS `DCP zp` `$C7` extension), captures the post-load title screen checkpoint, and verifies static replay parity across CPU state, RAM, VIC-II display, input logs and approximate SID audio.

[Recipe](recipe.json) · [ROMs](../../../../docs/ROMS.md) · [Contributing](../../../../CONTRIBUTING.md)

## Verified scope

- TAP v1 cassette identification and SHA-256 pinning.
- Full native tape load of the Boulder Dash track (100% of pulses to end of tape) through `C64Datasette` + CIA1 FLAG1 to the First Star title screen.
- Original vs. static replay parity on bounded title and Cave A movement routes.
- Later caves, intermissions and hardware-level timing parity remain unverified.
