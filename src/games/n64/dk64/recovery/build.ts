import { packageN64Playback, type N64PreparedPlayback } from '../../../../build/n64-package.js';
import { Diagnostic } from '../../../../contracts.js';
import type { StartupOptions } from '../../../../startup.js';
import { loadDk64Capture, prepareDk64Playback, type Dk64PlaybackOptions } from './playback.js';

export async function buildDk64Web(options: Dk64PlaybackOptions = {}) {
  const prepared = await prepareDk64Playback(options);
  return packageDk64Playback(prepared, options);
}

export async function packageDk64Web(options: Dk64PlaybackOptions = {}) {
  let capture: Awaited<ReturnType<typeof loadDk64Capture>>;
  try {
    capture = await loadDk64Capture(options);
  } catch (error) {
    if (!(error instanceof Diagnostic) || error.code !== 'DK64_CAPTURE') {
      throw error;
    }
    options.onProgress?.(
      'No DK64 capture yet; running the original recovery once (no comparison)…',
    );
    await prepareDk64Playback({ ...options, skipReplay: true });
    capture = await loadDk64Capture(options);
  }
  options.onProgress?.(
    capture.current
      ? 'Packaging DK64 from the capture verified for the current sources…'
      : `Packaging DK64 from capture ${capture.record.fingerprint.slice(0, 8)}…; verification is stale until npm run cli -- verify-game n64/dk64.`,
  );
  return packageDk64Playback(capture, { ...options, verified: capture.current });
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
