import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Diagnostic, sha256 } from '../../core.js';

/** Optional local Commodore 64 system ROMs under ignored `roms/c64/console/`.
 * Existing disk studies (Lemmings, Nebulus, Elite) do not require them.
 * Cartridges and tape images that rely on stock Character ROM, BASIC or KERNAL
 * boot use these verified console images instead of inventing ROM bytes. */
export const c64ConsoleMedia = {
  chargen: {
    path: 'roms/c64/console/chargen.rom',
    bytes: 4096,
    sha256: 'fd0d53b8480e86163ac98998976c72cc58d5dd8eb824ed7b829774e74213b420',
  },
  basic: {
    path: 'roms/c64/console/basic.rom',
    bytes: 8192,
    sha256: '89878cea0a268734696de11c4bae593eaaa506465d2029d619c0e0cbccdfa62d',
  },
  kernal: {
    path: 'roms/c64/console/kernal.rom',
    bytes: 8192,
    sha256: '83c60d47047d7beab8e5b7bf6f67f80daa088b7a6a27de0d7e016f6484042721',
  },
} as const;

export interface C64ConsoleRoms {
  chargen?: Uint8Array;
  basic?: Uint8Array;
  kernal?: Uint8Array;
}

async function readPinnedRom(
  root: string,
  spec: { readonly path: string; readonly bytes: number; readonly sha256: string },
): Promise<Uint8Array | undefined> {
  let bytes: Uint8Array;
  try {
    bytes = await readFile(join(root, spec.path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
  if (bytes.length !== spec.bytes || sha256(bytes) !== spec.sha256) {
    throw new Diagnostic(
      'C64_CONSOLE_ROM',
      `${spec.path} does not match the pinned C64 ROM (${spec.bytes} bytes, sha256 ${spec.sha256}).`,
    );
  }
  return new Uint8Array(bytes);
}

/** Reads installed local C64 console ROMs; missing files are omitted. */
export async function readC64ConsoleRoms(root: string): Promise<C64ConsoleRoms> {
  const [chargen, basic, kernal] = await Promise.all([
    readPinnedRom(root, c64ConsoleMedia.chargen),
    readPinnedRom(root, c64ConsoleMedia.basic),
    readPinnedRom(root, c64ConsoleMedia.kernal),
  ]);
  return {
    ...(chargen ? { chargen } : {}),
    ...(basic ? { basic } : {}),
    ...(kernal ? { kernal } : {}),
  };
}
