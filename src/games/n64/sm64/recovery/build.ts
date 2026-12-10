import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { packageN64Playback, type N64PreparedPlayback } from '../../../../build/n64-package.js';
import { Diagnostic } from '../../../../contracts.js';
import { sha256 } from '../../../../core.js';
import { gameBuildDirectory } from '../../../../paths.js';
import type { StartupOptions } from '../../../../startup.js';
import { bootSm64 } from './boot.js';
import { sm64Hardware } from './fixture.js';
import { loadSm64Capture, prepareSm64Playback, type Sm64PlaybackOptions } from './playback.js';

/** N64 packaging owns no CPU decoder at runtime. The browser gets original
 * instruction functions, exact captured launch memories and its worker UI. */
export async function buildSm64Web(options: Sm64PlaybackOptions = {}) {
  await ensureSm64StartupStudy(options);
  const prepared = await prepareSm64Playback(options);
  return packageSm64Playback(prepared, options);
}

/** The bounded CPU startup study ships as Learn source. It lives in
 * disposable dist/, so recreate it when a clean build finds it missing. */
async function ensureSm64StartupStudy(options: Sm64PlaybackOptions): Promise<void> {
  const study = join(gameBuildDirectory('n64/sm64'), 'analysis/startup/source-study/manifest.json');
  if (
    await stat(study).then(
      () => true,
      () => false,
    )
  ) {
    return;
  }
  options.onProgress?.('Recreating the SM64 startup study for Learn (about a minute)…');
  // The study writes to its own analysis folder, not the package directory.
  const startup = { ...options };
  delete startup.outputDirectory;
  await bootSm64(startup);
}

/** Build: package the saved recovery capture with the current code, without
 * re-verifying. The manifest marks verification stale unless the capture was
 * verified for these exact sources; `verify-game` refreshes it. */
export async function packageSm64Web(options: Sm64PlaybackOptions = {}) {
  await ensureSm64StartupStudy(options);
  let capture: Awaited<ReturnType<typeof loadSm64Capture>>;
  try {
    capture = await loadSm64Capture(options);
  } catch (error) {
    if (!(error instanceof Diagnostic) || error.code !== 'SM64_CAPTURE') {
      throw error;
    }
    // A clean dist/ has no capture: run the original recovery once and save
    // it. The static replay comparison stays in verification.
    options.onProgress?.(
      'No SM64 capture yet; running the original recovery once (no comparison)…',
    );
    await prepareSm64Playback({ ...options, skipReplay: true });
    capture = await loadSm64Capture(options);
  }
  options.onProgress?.(
    capture.current
      ? 'Packaging SM64 from the capture verified for the current sources…'
      : `Packaging SM64 from capture ${capture.record.fingerprint.slice(0, 8)}…; verification is stale until npm run cli -- verify-game n64/sm64.`,
  );
  return packageSm64Playback(capture, { ...options, verified: capture.current });
}

/** Package a capture separately from the expensive recovery. This also lets
 * browser and delivery tests exercise the exact same export. */
export function packageSm64Playback(
  prepared: N64PreparedPlayback,
  options: StartupOptions & { verified?: boolean } = {},
) {
  return packageN64Playback(
    prepared,
    {
      gameKey: 'n64/sm64',
      titleId: 'sm64',
      hardware: sm64Hardware,
      observedScope:
        'Original title-to-opening execution, checked by fresh static CPU/RSP replay. Unvisited instruction words from declared memory ranges broaden coverage but are not observations. Hardware parity and full gameplay remain unverified.',
      recoveryScope:
        prepared.record.origin?.kind === 'earlier-verified-original-endpoint'
          ? 'Current static title-to-opening execution compared with an explicitly captured earlier original endpoint and PCM; original recovery was not rerun under the current source.'
          : 'Captured original title through opening; broader live play requires separate acceptance.',
      consoleReset: 'unverified',
      defaultOrigin: { kind: 'earlier recorded startup' },
      snapshotCode: 'SM64_MODEL_SNAPSHOT',
      learnDocs: [
        ['README.md', 'README.md'],
        ['STARTUP.md', 'docs/STARTUP.md'],
        ['CPU.md', 'docs/CPU.md'],
        ['AUDIO.md', 'docs/AUDIO.md'],
        ['GRAPHICS.md', 'docs/GRAPHICS.md'],
      ],
      async extraFiles(put) {
        // Keep the independently checked bounded studies alongside the larger
        // interactive program. Running boot analyses never overwrites this player.
        const studyDirectory = join(
          gameBuildDirectory('n64/sm64'),
          'analysis/startup/source-study',
        );
        const study = JSON.parse(await readFile(join(studyDirectory, 'manifest.json'), 'utf8')) as {
          files: Record<string, string>;
        };
        for (const [name, hash] of Object.entries(study.files)) {
          if (!/^game-code\/(?:[a-z0-9-]+\/)?(?:program\.ts|observed-source\.json)$/.test(name)) {
            continue;
          }
          const bytes = await readFile(join(studyDirectory, name));
          if (sha256(bytes) !== hash) {
            throw new Diagnostic('SM64_STUDY_HASH', `Changed bounded source study: ${name}.`);
          }
          const target = name.startsWith('game-code/rsp')
            ? name
            : name.replace('game-code/', 'game-code/cpu-startup/');
          await put(target, bytes);
        }
      },
    },
    options,
  );
}
