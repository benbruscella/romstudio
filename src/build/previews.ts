import { execFile } from 'node:child_process';
import { access, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { workDirectory } from '../paths.js';

const execFileAsync = promisify(execFile);

/** Generate (or load cached) looping animated gameplay GIF for one built game package.
 * Cache misses run in an isolated short-lived Node subprocess with
 * `--no-concurrent-sparkplug` so importing large lifted `program.js` bundles
 * never accumulates in the parent build process heap. Returns `undefined` if
 * the game is static or cannot capture at least 2 distinct frames. */
export async function gamePreviewGif(
  system: string,
  id: string,
  packageDir: string,
  exportId: string,
): Promise<Uint8Array | undefined> {
  const cacheDir = join(workDirectory, 'previews');
  const cacheFile = join(cacheDir, `${system}-${id}-${exportId.slice(0, 12)}.gif`);
  try {
    const cached = new Uint8Array(await readFile(cacheFile));
    return cached.length > 0 ? cached : undefined;
  } catch {
    // Cache miss; generate below.
  }

  try {
    await access(join(packageDir, 'checkpoint.json'));
    await access(join(packageDir, 'game-code/program.js'));
  } catch {
    return undefined;
  }

  const workerPath = fileURLToPath(new URL('./preview-worker.js', import.meta.url));
  await mkdir(cacheDir, { recursive: true });
  try {
    await execFileAsync(
      process.execPath,
      ['--no-concurrent-sparkplug', '--no-maglev', workerPath, system, packageDir, cacheFile],
      { timeout: 90_000, maxBuffer: 1024 * 1024 },
    );
    const bytes = new Uint8Array(await readFile(cacheFile));
    return bytes.length > 0 ? bytes : undefined;
  } catch {
    return undefined;
  }
}
