import { Diagnostic, sha256 } from '../core.js';

const TAP_SIGNATURE = 'C64-TAPE-RAW';

export interface TapImage {
  readonly version: 0 | 1;
  readonly declaredDataLength: number;
  /** Pulse durations in C64 CPU cycles (falling-edge to falling-edge). */
  readonly pulses: Uint32Array;
  readonly totalCycles: number;
  readonly sha256: string;
}

export function isTapHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 20) {
    return false;
  }
  for (let i = 0; i < TAP_SIGNATURE.length; i++) {
    if (bytes[i] !== TAP_SIGNATURE.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

/** Parse a Commodore 64 `.tap` raw pulse cassette image (version 0 or 1). */
export function readTapImage(bytes: Uint8Array): TapImage {
  if (!isTapHeader(bytes)) {
    throw new Diagnostic('C64_TAP', 'Missing C64-TAPE-RAW signature.');
  }
  const version = bytes[12]!;
  if (version !== 0 && version !== 1) {
    throw new Diagnostic('C64_TAP', `Unsupported TAP version ${version}; expected 0 or 1.`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const declaredDataLength = view.getUint32(16, true);
  const end = Math.min(bytes.length, 20 + declaredDataLength);

  // Pass 1: count pulses so we allocate one tight Uint32Array.
  let count = 0;
  for (let i = 20; i < end;) {
    if (bytes[i] === 0 && version === 1) {
      if (i + 4 > end) {
        break;
      }
      i += 4;
    } else {
      i += 1;
    }
    count++;
  }

  // Pass 2: decode pulse durations in CPU cycles.
  const pulses = new Uint32Array(count);
  let out = 0;
  let totalCycles = 0;
  for (let i = 20; i < end && out < count;) {
    const raw = bytes[i]!;
    let cycles: number;
    if (raw === 0) {
      if (version === 1) {
        cycles = bytes[i + 1]! | (bytes[i + 2]! << 8) | (bytes[i + 3]! << 16);
        i += 4;
      } else {
        cycles = 256 * 8;
        i += 1;
      }
    } else {
      cycles = raw * 8;
      i += 1;
    }
    // Guard against zero-length pulses stalling the datasette loop.
    const clamped = cycles > 0 ? cycles : 8;
    pulses[out++] = clamped;
    totalCycles += clamped;
  }

  return {
    version,
    declaredDataLength,
    pulses,
    totalCycles,
    sha256: sha256(bytes),
  };
}

export function tryReadTapImage(bytes: Uint8Array): TapImage | undefined {
  try {
    return readTapImage(bytes);
  } catch {
    return undefined;
  }
}
