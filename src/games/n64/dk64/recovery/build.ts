import {
  packageN64Playback,
  packageN64Web,
  type N64PreparedPlayback,
} from '../../../../build/n64-package.js';
import type { StartupOptions } from '../../../../startup.js';
import { loadDk64Capture, prepareDk64Playback, type Dk64PlaybackOptions } from './playback.js';

export async function buildDk64Web(options: Dk64PlaybackOptions = {}) {
  return packageDk64Playback(await prepareDk64Playback(options), options);
}

export function packageDk64Web(options: Dk64PlaybackOptions = {}) {
  return packageN64Web(
    {
      gameKey: 'n64/dk64',
      label: 'DK64',
      captureCode: 'DK64_CAPTURE',
      loadCapture: loadDk64Capture,
      prepare: prepareDk64Playback,
      packagePlayback: packageDk64Playback,
    },
    options,
  );
}

export function packageDk64Playback(
  prepared: N64PreparedPlayback,
  options: StartupOptions & { verified?: boolean } = {},
) {
  return packageN64Playback(
    prepared,
    {
      gameKey: 'n64/dk64',
      titleId: 'dk64',
      // Story cutscenes divide by VIs elapsed between frames; charging two ticks
      // per compiled instruction keeps frames from finishing inside one VI.
      blockTicksPerInstruction: 2,
      observedScope:
        'Original CIC-6105 IPL3 boot and title-to-menu execution, checked by fresh static CPU/RSP replay. Unvisited instruction words from declared memory ranges broaden coverage but are not observations. Hardware parity and full gameplay remain unverified.',
      recoveryScope:
        'Captured original title through Adventure menu; broader live play requires separate acceptance.',
      consoleReset: 'ipl3-verified',
      defaultOrigin: { kind: 'current-original-ipl3' },
      snapshotCode: 'DK64_MODEL_SNAPSHOT',
      learnDocs: [['README.md', 'README.md']],
    },
    options,
  );
}
