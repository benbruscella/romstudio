import {
  packageN64Playback,
  packageN64Web,
  type N64PreparedPlayback,
} from '../../../../build/n64-package.js';
import type { StartupOptions } from '../../../../startup.js';
import {
  loadQuake64Capture,
  prepareQuake64Playback,
  type Quake64PlaybackOptions,
} from './playback.js';

export async function buildQuake64Web(options: Quake64PlaybackOptions = {}) {
  return packageQuake64Playback(await prepareQuake64Playback(options), options);
}

export function packageQuake64Web(options: Quake64PlaybackOptions = {}) {
  return packageN64Web(
    {
      gameKey: 'n64/quake64',
      label: 'Quake 64',
      captureCode: 'QUAKE64_CAPTURE',
      loadCapture: loadQuake64Capture,
      prepare: prepareQuake64Playback,
      packagePlayback: packageQuake64Playback,
    },
    options,
  );
}

export function packageQuake64Playback(
  prepared: N64PreparedPlayback,
  options: StartupOptions & { verified?: boolean } = {},
) {
  return packageN64Playback(
    prepared,
    {
      gameKey: 'n64/quake64',
      titleId: 'quake64',
      observedScope:
        'Original CIC-6102 IPL3 boot and main-menu-to-level execution, checked by fresh static CPU/RSP replay. Unvisited instruction words from declared memory ranges broaden coverage but are not observations. Hardware parity and full gameplay remain unverified.',
      recoveryScope:
        'Captured original Main menu through Skill select into The Slipgate Complex (E1M1); broader live play requires separate acceptance.',
      consoleReset: 'ipl3-verified',
      defaultOrigin: { kind: 'current-original-ipl3' },
      snapshotCode: 'QUAKE64_MODEL_SNAPSHOT',
      learnDocs: [['README.md', 'README.md']],
    },
    options,
  );
}
