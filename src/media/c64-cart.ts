import { Diagnostic, sha256 } from '../core.js';

export interface C64CartridgeImage {
  readonly format: 'crt' | 'raw-80';
  readonly name: string;
  readonly hardwareType: number;
  readonly exrom: boolean;
  readonly game: boolean;
  readonly romL: Uint8Array;
  readonly romH?: Uint8Array;
  readonly coldStart: number;
  readonly warmStart: number;
  readonly hasCbm80: boolean;
  readonly sha256: string;
}

const CBM80 = [0xc3, 0xc2, 0xcd, 0x38, 0x30] as const;
const CRT_SIGNATURE = 'C64 CARTRIDGE   ';

export function hasCbm80Signature(bytes: Uint8Array): boolean {
  return bytes.length >= 9 && CBM80.every((byte, index) => bytes[4 + index] === byte);
}

export function isCrtHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 64) {
    return false;
  }
  for (let i = 0; i < CRT_SIGNATURE.length; i++) {
    if (bytes[i] !== CRT_SIGNATURE.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

/** Parse a standard 8 KiB / 16 KiB C64 cartridge from either a CCS64/VICE `.crt`
 * container or a raw MAME `.80` ROM image with a `CBM80` header at $8004. */
export function readC64Cartridge(bytes: Uint8Array): C64CartridgeImage {
  if (isCrtHeader(bytes)) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const headerLength = view.getUint32(16, false);
    if (headerLength < 64 || headerLength > bytes.length) {
      throw new Diagnostic('C64_CRT', 'Invalid CRT header length.');
    }
    const hardwareType = view.getUint16(22, false);
    if (hardwareType !== 0) {
      throw new Diagnostic(
        'C64_CRT_MAPPER',
        `Unsupported C64 cartridge hardware type ${hardwareType}; only standard 8K/16K cartridges (type 0) are implemented.`,
      );
    }
    const exrom = bytes[24] !== 0;
    const game = bytes[25] !== 0;
    let nameEnd = 64;
    while (nameEnd > 32 && bytes[nameEnd - 1] === 0) {
      nameEnd--;
    }
    const name = String.fromCharCode(...bytes.subarray(32, nameEnd)).trim();
    let romL: Uint8Array | undefined;
    let romH: Uint8Array | undefined;
    let offset = headerLength;
    while (offset + 16 <= bytes.length) {
      const magic = String.fromCharCode(...bytes.subarray(offset, offset + 4));
      if (magic !== 'CHIP') {
        throw new Diagnostic('C64_CRT', `Unexpected CRT packet signature '${magic}'.`);
      }
      const packetLength = view.getUint32(offset + 4, false);
      const loadAddress = view.getUint16(offset + 12, false);
      const romSize = view.getUint16(offset + 14, false);
      if (packetLength < 16 + romSize || offset + packetLength > bytes.length) {
        throw new Diagnostic('C64_CRT', 'Truncated CRT CHIP packet.');
      }
      const chip = bytes.slice(offset + 16, offset + 16 + romSize);
      if (loadAddress === 0x8000 && romSize === 0x2000) {
        romL = chip;
      } else if (loadAddress === 0x8000 && romSize === 0x4000) {
        romL = chip.slice(0, 0x2000);
        romH = chip.slice(0x2000, 0x4000);
      } else if ((loadAddress === 0xa000 || loadAddress === 0xe000) && romSize === 0x2000) {
        romH = chip;
      } else {
        throw new Diagnostic(
          'C64_CRT',
          `Unsupported CRT chip placement $${loadAddress.toString(16)} (${romSize} bytes).`,
        );
      }
      offset += packetLength;
    }
    if (!romL) {
      throw new Diagnostic('C64_CRT', 'CRT image contains no ROML chip at $8000.');
    }
    return {
      format: 'crt',
      name,
      hardwareType,
      exrom,
      game,
      romL,
      ...(romH ? { romH } : {}),
      coldStart: romL[0]! | (romL[1]! << 8),
      warmStart: romL[2]! | (romL[3]! << 8),
      hasCbm80: hasCbm80Signature(romL),
      sha256: sha256(bytes),
    };
  }
  if ((bytes.length === 0x2000 || bytes.length === 0x4000) && hasCbm80Signature(bytes)) {
    const romL = bytes.slice(0, 0x2000);
    const romH = bytes.length === 0x4000 ? bytes.slice(0x2000, 0x4000) : undefined;
    return {
      format: 'raw-80',
      name: '',
      hardwareType: 0,
      exrom: false,
      game: !romH,
      romL,
      ...(romH ? { romH } : {}),
      coldStart: romL[0]! | (romL[1]! << 8),
      warmStart: romL[2]! | (romL[3]! << 8),
      hasCbm80: true,
      sha256: sha256(bytes),
    };
  }
  throw new Diagnostic(
    'C64_CART',
    'Input is neither a valid CRT container nor an 8 KiB / 16 KiB CBM80 cartridge ROM.',
  );
}

/** Non-throwing probe for CLI identification. */
export function tryReadC64Cartridge(bytes: Uint8Array): C64CartridgeImage | undefined {
  try {
    return readC64Cartridge(bytes);
  } catch {
    return undefined;
  }
}
