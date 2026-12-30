# Original sound driver

Super Mario Bros. 3 drives all five PAL 2A07 APU channels—two pulse channels, triangle, noise, and DPCM percussion samples—from its bank-switched audio engine during NMI.

## Verification

- `roms verify-game nes/smb3` compares per-video-frame stereo-free mono 48 kHz PCM streams (SHA-256 per frame, peak, RMS, and DMC fetch counts) between original execution and static lifted replay across all recorded routes.
- Analogue output filtering and cycle-exact DMC/OAM DMA overlap remain unverified.
