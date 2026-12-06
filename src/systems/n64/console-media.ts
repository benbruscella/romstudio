import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Diagnostic, sha256 } from '../../core.js';

/** Console inputs that, like cartridges, are supplied locally under ignored
 * `roms/` and never committed (docs/BUILD.md). The project pins only their
 * identity. */
export const n64ConsoleMedia = {
  /** The eight words the PIF boot ROM leaves at the start of SP IMEM,
   * big-endian. CIC-6105 IPL3 decrypts its RSP routine with them. */
  bootImem: {
    path: 'roms/n64/console/pif-boot-imem.bin',
    bytes: 32,
    sha256: '2f71f9a473ba74985028a43b1f786aebeac6fb5849eaac9b60cf9e8d54fcfa39',
  },
} as const;

/** Checks supplied PIF IMEM bytes against the pinned identity. */
export function parseN64BootImem(bytes: Uint8Array): Uint32Array {
  const pinned = n64ConsoleMedia.bootImem;
  if (bytes.length !== pinned.bytes || sha256(bytes) !== pinned.sha256) {
    throw new Diagnostic(
      'N64_BOOT_IMEM',
      `${pinned.path} is not the pinned PIF boot IMEM (${pinned.bytes} bytes, sha256 ${pinned.sha256}).`,
    );
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Uint32Array.from({ length: pinned.bytes / 4 }, (_, index) =>
    view.getUint32(index * 4, false),
  );
}

/** Reads the local PIF IMEM file; undefined when it is not installed. */
export async function readN64BootImem(root: string): Promise<Uint32Array | undefined> {
  let bytes: Uint8Array;
  try {
    bytes = await readFile(join(root, n64ConsoleMedia.bootImem.path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
  return parseN64BootImem(bytes);
}
