import { Diagnostic, sha256 } from '../core.js';

export type SnesMapping = 'lorom' | 'hirom';
export type SnesRegion = 'NTSC' | 'PAL';

export interface SnesHeader {
  readonly title: string;
  readonly mapping: SnesMapping;
  readonly mapMode: number;
  readonly romType: number;
  readonly romSizeBytes: number;
  readonly sramBytes: number;
  readonly country: number;
  readonly region: SnesRegion;
  readonly version: number;
  readonly complement: number;
  readonly checksum: number;
  readonly checksumValid: boolean;
  readonly resetVector: number;
  readonly nmiVector: number;
  readonly irqVector: number;
  readonly hasCopierHeader: boolean;
}

export interface ParsedSnesRom {
  readonly rom: Uint8Array;
  readonly header: SnesHeader;
  readonly rawSha256: string;
  readonly canonicalSha256: string;
}

const palCountries = new Set([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 17]);

function scoreHeader(rom: Uint8Array, offset: number, mapping: SnesMapping): number {
  if (offset + 0x40 > rom.length) {
    return -1;
  }
  const mapMode = rom[offset + 0x15]!;
  const romType = rom[offset + 0x16]!;
  const romSize = rom[offset + 0x17]!;
  const sramSize = rom[offset + 0x18]!;
  const complement = rom[offset + 0x1c]! | (rom[offset + 0x1d]! << 8);
  const checksum = rom[offset + 0x1e]! | (rom[offset + 0x1f]! << 8);
  const reset = rom[offset + 0x3c]! | (rom[offset + 0x3d]! << 8);
  let score = 0;
  if (((complement ^ checksum) & 0xffff) === 0xffff) {
    score += 4;
  }
  if (reset >= 0x8000) {
    score += 2;
  }
  if (romSize >= 7 && romSize <= 13) {
    score += 1;
  }
  if (sramSize <= 8) {
    score += 1;
  }
  if (romType <= 0x36) {
    score += 1;
  }
  const expectedLow = mapping === 'lorom' ? 0 : 1;
  if ((mapMode & 0x0f) === expectedLow || (mapMode & 0x01) === expectedLow) {
    score += 2;
  }
  // Printable ASCII title bytes.
  let printable = 0;
  for (let i = 0; i < 21; i++) {
    const b = rom[offset + i]!;
    if (b >= 0x20 && b <= 0x7e) {
      printable++;
    }
  }
  if (printable >= 16) {
    score += 2;
  }
  return score;
}

function parseHeaderAt(
  rom: Uint8Array,
  offset: number,
  mapping: SnesMapping,
  hasCopierHeader: boolean,
): SnesHeader {
  const title = Array.from(rom.subarray(offset, offset + 21), (b) =>
    b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ' ',
  )
    .join('')
    .trimEnd();
  const mapMode = rom[offset + 0x15]!;
  const romType = rom[offset + 0x16]!;
  const romSizeCode = rom[offset + 0x17]!;
  const sramCode = rom[offset + 0x18]!;
  const country = rom[offset + 0x19]!;
  const version = rom[offset + 0x1b]!;
  const complement = rom[offset + 0x1c]! | (rom[offset + 0x1d]! << 8);
  const checksum = rom[offset + 0x1e]! | (rom[offset + 0x1f]! << 8);
  const nmiVector = rom[offset + 0x2a]! | (rom[offset + 0x2b]! << 8);
  const irqVector = rom[offset + 0x2e]! | (rom[offset + 0x2f]! << 8);
  const resetVector = rom[offset + 0x3c]! | (rom[offset + 0x3d]! << 8);
  const romSizeBytes = romSizeCode >= 7 && romSizeCode <= 13 ? 1024 << romSizeCode : rom.length;
  const sramBytes = sramCode > 0 && sramCode <= 8 ? 1024 << sramCode : 0;
  return {
    title,
    mapping,
    mapMode,
    romType,
    romSizeBytes,
    sramBytes,
    country,
    region: palCountries.has(country) ? 'PAL' : 'NTSC',
    version,
    complement,
    checksum,
    checksumValid: ((complement ^ checksum) & 0xffff) === 0xffff,
    resetVector,
    nmiVector,
    irqVector,
    hasCopierHeader,
  };
}

/** Parses a Super NES cartridge image (.sfc, .smc, or MAME .u1), stripping any
 * 512-byte copier header and detecting LoROM vs HiROM from the internal header. */
export function readSnesRom(raw: Uint8Array): ParsedSnesRom {
  if (raw.length < 0x8000) {
    throw new Diagnostic('SNES_ROM_SIZE', 'SNES ROM must be at least 32 KiB.');
  }
  const hasCopierHeader = raw.length % 1024 === 512;
  const rom = hasCopierHeader ? raw.subarray(512) : raw;
  if (rom.length < 0x8000 || rom.length % 0x8000 !== 0) {
    throw new Diagnostic('SNES_ROM_SIZE', 'SNES ROM size must be a multiple of 32 KiB.');
  }
  const loScore = scoreHeader(rom, 0x7fc0, 'lorom');
  const hiScore = scoreHeader(rom, 0xffc0, 'hirom');
  const mapping: SnesMapping = hiScore > loScore ? 'hirom' : 'lorom';
  const offset = mapping === 'hirom' ? 0xffc0 : 0x7fc0;
  const bestScore = Math.max(loScore, hiScore);
  if (bestScore < 6) {
    throw new Diagnostic('SNES_ROM_HEADER', 'Input does not contain a valid SNES internal header.');
  }
  const header = parseHeaderAt(rom, offset, mapping, hasCopierHeader);
  const rawSha256 = sha256(raw);
  const canonicalSha256 = hasCopierHeader ? sha256(rom) : rawSha256;
  return { rom: new Uint8Array(rom), header, rawSha256, canonicalSha256 };
}

/** Non-throwing SNES ROM detector for `roms identify`. */
export function tryReadSnesRom(raw: Uint8Array): ParsedSnesRom | undefined {
  if (raw.length < 0x8000 || raw.length > 8 * 1024 * 1024 + 512) {
    return undefined;
  }
  const hasCopierHeader = raw.length % 1024 === 512;
  const body = hasCopierHeader ? raw.subarray(512) : raw;
  if (body.length % 0x8000 !== 0) {
    return undefined;
  }
  try {
    const parsed = readSnesRom(raw);
    if (!parsed.header.checksumValid) {
      return undefined;
    }
    return parsed;
  } catch {
    return undefined;
  }
}
