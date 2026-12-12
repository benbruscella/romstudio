/** Sony S-DSP (SNES 8-voice BRR ADPCM + Gaussian interpolation + ADSR/GAIN + Echo FIR).
 * Runs at 32,000 Hz sharing 64 KiB ARAM with the SPC700. */

// Standard 512-entry SNES S-DSP Gaussian interpolation table (11-bit values).
const GAUSS: readonly number[] = [
  0x000, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000, 0x000,
  0x000, 0x000, 0x001, 0x001, 0x001, 0x001, 0x001, 0x001, 0x001, 0x001, 0x001, 0x001, 0x001, 0x002,
  0x002, 0x002, 0x002, 0x002, 0x002, 0x002, 0x003, 0x003, 0x003, 0x003, 0x003, 0x004, 0x004, 0x004,
  0x004, 0x004, 0x005, 0x005, 0x005, 0x005, 0x006, 0x006, 0x006, 0x006, 0x007, 0x007, 0x007, 0x008,
  0x008, 0x008, 0x009, 0x009, 0x009, 0x00a, 0x00a, 0x00a, 0x00b, 0x00b, 0x00b, 0x00c, 0x00c, 0x00d,
  0x00d, 0x00e, 0x00e, 0x00f, 0x00f, 0x00f, 0x010, 0x010, 0x011, 0x011, 0x012, 0x013, 0x013, 0x014,
  0x014, 0x015, 0x015, 0x016, 0x017, 0x017, 0x018, 0x018, 0x019, 0x01a, 0x01b, 0x01b, 0x01c, 0x01d,
  0x01d, 0x01e, 0x01f, 0x020, 0x020, 0x021, 0x022, 0x023, 0x024, 0x024, 0x025, 0x026, 0x027, 0x028,
  0x029, 0x02a, 0x02b, 0x02c, 0x02d, 0x02e, 0x02f, 0x030, 0x031, 0x032, 0x033, 0x034, 0x035, 0x036,
  0x037, 0x038, 0x03a, 0x03b, 0x03c, 0x03d, 0x03e, 0x040, 0x041, 0x042, 0x043, 0x045, 0x046, 0x047,
  0x049, 0x04a, 0x04c, 0x04d, 0x04e, 0x050, 0x051, 0x053, 0x054, 0x056, 0x057, 0x059, 0x05a, 0x05c,
  0x05e, 0x05f, 0x061, 0x063, 0x064, 0x066, 0x068, 0x06a, 0x06b, 0x06d, 0x06f, 0x071, 0x073, 0x075,
  0x076, 0x078, 0x07a, 0x07c, 0x07e, 0x080, 0x082, 0x084, 0x086, 0x089, 0x08b, 0x08d, 0x08f, 0x091,
  0x093, 0x096, 0x098, 0x09a, 0x09c, 0x09f, 0x0a1, 0x0a3, 0x0a6, 0x0a8, 0x0ab, 0x0ad, 0x0af, 0x0b2,
  0x0b4, 0x0b7, 0x0ba, 0x0bc, 0x0bf, 0x0c1, 0x0c4, 0x0c7, 0x0c9, 0x0cc, 0x0cf, 0x0d2, 0x0d4, 0x0d7,
  0x0da, 0x0dd, 0x0e0, 0x0e3, 0x0e6, 0x0e9, 0x0ec, 0x0ef, 0x0f2, 0x0f5, 0x0f8, 0x0fb, 0x0fe, 0x101,
  0x104, 0x107, 0x10b, 0x10e, 0x111, 0x114, 0x118, 0x11b, 0x11e, 0x122, 0x125, 0x129, 0x12c, 0x130,
  0x133, 0x137, 0x13a, 0x13e, 0x141, 0x145, 0x148, 0x14c, 0x150, 0x153, 0x157, 0x15b, 0x15f, 0x162,
  0x166, 0x16a, 0x16e, 0x172, 0x176, 0x17a, 0x17d, 0x181, 0x185, 0x189, 0x18d, 0x191, 0x195, 0x199,
  0x19d, 0x1a1, 0x1a5, 0x1a9, 0x1ad, 0x1b1, 0x1b5, 0x1b9, 0x1bd, 0x1c1, 0x1c5, 0x1c9, 0x1cd, 0x1d1,
  0x1d5, 0x1d9, 0x1dd, 0x1e1, 0x1e5, 0x1e9, 0x1ed, 0x1f1, 0x1f5, 0x1f9, 0x1fd, 0x201, 0x205, 0x209,
  0x20d, 0x211, 0x215, 0x219, 0x21d, 0x221, 0x225, 0x229, 0x22d, 0x231, 0x235, 0x239, 0x23d, 0x241,
  0x245, 0x249, 0x24d, 0x251, 0x255, 0x259, 0x25d, 0x261, 0x265, 0x269, 0x26d, 0x271, 0x275, 0x279,
  0x27d, 0x281, 0x285, 0x289, 0x28d, 0x291, 0x295, 0x299, 0x29d, 0x2a1, 0x2a5, 0x2a9, 0x2ad, 0x2b1,
  0x2b5, 0x2b9, 0x2bd, 0x2c1, 0x2c5, 0x2c9, 0x2cd, 0x2d1, 0x2d5, 0x2d9, 0x2dd, 0x2e1, 0x2e5, 0x2e9,
  0x2ed, 0x2f1, 0x2f5, 0x2f9, 0x2fd, 0x301, 0x305, 0x309, 0x30d, 0x311, 0x315, 0x319, 0x31d, 0x321,
  0x325, 0x329, 0x32d, 0x331, 0x335, 0x339, 0x33d, 0x341, 0x345, 0x349, 0x34d, 0x351, 0x355, 0x359,
  0x35d, 0x361, 0x365, 0x369, 0x36d, 0x371, 0x375, 0x379, 0x37d, 0x381, 0x385, 0x389, 0x38d, 0x391,
  0x395, 0x399, 0x39d, 0x3a1, 0x3a5, 0x3a9, 0x3ad, 0x3b1, 0x3b5, 0x3b9, 0x3bd, 0x3c1, 0x3c5, 0x3c9,
  0x3cd, 0x3d1, 0x3d5, 0x3d9, 0x3dd, 0x3e1, 0x3e5, 0x3e9, 0x3ed, 0x3f1, 0x3f5, 0x3f9, 0x3fd, 0x401,
  0x405, 0x409, 0x40d, 0x411, 0x415, 0x419, 0x41d, 0x421, 0x425, 0x429, 0x42d, 0x431, 0x435, 0x439,
  0x43d, 0x441, 0x445, 0x449, 0x44d, 0x451, 0x455, 0x459, 0x45d, 0x461, 0x465, 0x469, 0x46d, 0x471,
  0x475, 0x479, 0x47d, 0x481, 0x485, 0x489, 0x48d, 0x491, 0x495, 0x499, 0x49d, 0x4a1, 0x4a5, 0x4a9,
  0x4ad, 0x4b1, 0x4b5, 0x4b9, 0x4bd, 0x4c1, 0x4c5, 0x4c9, 0x4cd, 0x4d1, 0x4d5, 0x4d9, 0x4dd, 0x4e1,
  0x4e5, 0x4e9, 0x4ed, 0x4f1, 0x4f5, 0x4f9, 0x4fd, 0x501, 0x505, 0x509, 0x50d, 0x511, 0x515, 0x519,
  0x51d, 0x521, 0x525, 0x529, 0x52d, 0x531, 0x535, 0x539, 0x53d, 0x541, 0x545, 0x549, 0x54d, 0x551,
  0x555, 0x559, 0x55d, 0x561, 0x565, 0x569, 0x56d, 0x571, 0x575, 0x579, 0x57d, 0x581, 0x585, 0x589,
  0x58d, 0x591, 0x595, 0x599, 0x59d, 0x5a1, 0x5a5, 0x5a9, 0x5ad, 0x5b1, 0x5b5, 0x5b9, 0x5bd, 0x5c1,
  0x5c5, 0x5c9, 0x5cd, 0x5d1, 0x5d5, 0x5d9, 0x5dd, 0x5e1, 0x5e5, 0x5e9, 0x5ed, 0x5f1, 0x5f5, 0x5f9,
  0x5fd, 0x601,
];

// Counter rate periods (in 32 kHz samples) for S-DSP envelopes and noise.
const COUNTER_RATES: readonly number[] = [
  0, 2048, 1536, 1280, 1024, 768, 640, 512, 384, 320, 256, 192, 160, 128, 96, 80, 64, 48, 40, 32,
  24, 20, 16, 12, 10, 8, 6, 5, 4, 3, 2, 1,
];

const COUNTER_OFFSETS: readonly number[] = [
  0, 0, 1040, 536, 0, 1040, 536, 0, 1040, 536, 0, 1040, 536, 0, 1040, 536, 0, 1040, 536, 0, 1040,
  536, 0, 1040, 536, 0, 1040, 536, 0, 1040, 0, 0,
];

const enum EnvMode {
  Release = 0,
  Attack = 1,
  Decay = 2,
  Sustain = 3,
}

interface Voice {
  brrAddress: number;
  brrOffset: number;
  brrHeader: number;
  pitchCounter: number;
  buffer: Int16Array;
  bufPos: number;
  envLevel: number;
  envMode: EnvMode;
  konDelay: number;
  lastOut: number;
}

function clamp16(v: number): number {
  return v < -32768 ? -32768 : v > 32767 ? 32767 : v;
}

function s8(v: number): number {
  return (v << 24) >> 24;
}

function s16(v: number): number {
  return (v << 16) >> 16;
}

export interface SnesDspSnapshot {
  regs: number[];
  counter: number;
  noise: number;
  echoOffset: number;
  echoLength: number;
  firPos: number;
  firLeft: number[];
  firRight: number[];
  voices: {
    brrAddress: number;
    brrOffset: number;
    brrHeader: number;
    pitchCounter: number;
    buffer: number[];
    bufPos: number;
    envLevel: number;
    envMode: number;
    konDelay: number;
    lastOut: number;
  }[];
}

export class SnesDsp {
  readonly regs = new Uint8Array(128);
  private readonly voices: Voice[];
  private counter = 0;
  private noise = 0x4000;
  private echoOffset = 0;
  private echoLength = 0;
  private firPos = 0;
  private readonly firLeft = new Int16Array(8);
  private readonly firRight = new Int16Array(8);

  constructor(private readonly ram: Uint8Array) {
    this.voices = Array.from({ length: 8 }, () => ({
      brrAddress: 0,
      brrOffset: 1,
      brrHeader: 0,
      pitchCounter: 0,
      buffer: new Int16Array(12),
      bufPos: 0,
      envLevel: 0,
      envMode: EnvMode.Release,
      konDelay: 0,
      lastOut: 0,
    }));
    this.reset();
  }

  reset(): void {
    this.regs.fill(0);
    this.regs[0x6c] = 0xe0; // FLG: soft reset + mute + echo write disable
    this.counter = 0;
    this.noise = 0x4000;
    this.echoOffset = 0;
    this.echoLength = 0;
    this.firPos = 0;
    this.firLeft.fill(0);
    this.firRight.fill(0);
    for (const v of this.voices) {
      v.brrAddress = 0;
      v.brrOffset = 1;
      v.brrHeader = 0;
      v.pitchCounter = 0;
      v.buffer.fill(0);
      v.bufPos = 0;
      v.envLevel = 0;
      v.envMode = EnvMode.Release;
      v.konDelay = 0;
      v.lastOut = 0;
    }
  }

  read(reg: number): number {
    return this.regs[reg & 0x7f]!;
  }

  write(reg: number, value: number): void {
    if (reg & 0x80) {
      return;
    }
    const r = reg & 0x7f;
    const v = value & 0xff;
    if (r === 0x7c) {
      // ENDX: any write clears all bits.
      this.regs[0x7c] = 0;
      return;
    }
    this.regs[r] = v;
    if (r === 0x4c) {
      // KON
      for (let i = 0; i < 8; i++) {
        if (v & (1 << i)) {
          this.keyOn(i);
        }
      }
    } else if (r === 0x5c) {
      // KOF
      for (let i = 0; i < 8; i++) {
        if (v & (1 << i)) {
          this.voices[i]!.envMode = EnvMode.Release;
        }
      }
    }
  }

  private sampleDirAddress(voiceIndex: number, loop: boolean): number {
    const dir = (this.regs[0x5d]! << 8) & 0xffff;
    const srcn = this.regs[(voiceIndex << 4) | 0x04]!;
    const entry = (dir + srcn * 4 + (loop ? 2 : 0)) & 0xffff;
    return this.ram[entry]! | (this.ram[(entry + 1) & 0xffff]! << 8);
  }

  private keyOn(index: number): void {
    const v = this.voices[index]!;
    v.brrAddress = this.sampleDirAddress(index, false);
    v.brrOffset = 1;
    v.brrHeader = this.ram[v.brrAddress]!;
    v.pitchCounter = 0;
    v.buffer.fill(0);
    v.bufPos = 0;
    v.envLevel = 0;
    v.envMode = EnvMode.Attack;
    v.konDelay = 5;
    this.regs[0x7c]! &= ~(1 << index);
    // Decode initial samples into ring buffer.
    this.decodeBrrQuad(v);
    this.decodeBrrQuad(v);
    this.decodeBrrQuad(v);
  }

  private decodeBrrQuad(v: Voice): void {
    const header = v.brrHeader;
    const shift = header >>> 4;
    const filter = (header >>> 2) & 3;
    const base = v.brrAddress;
    for (let byteIdx = 0; byteIdx < 2; byteIdx++) {
      const byte = this.ram[(base + v.brrOffset) & 0xffff]!;
      v.brrOffset++;
      for (let nibble = 0; nibble < 2; nibble++) {
        let s = nibble === 0 ? (byte << 24) >> 28 : (byte << 28) >> 28;
        if (shift <= 12) {
          s = (s << shift) >> 1;
        } else {
          s = s < 0 ? -2048 : 0;
        }
        const p1 = v.buffer[(v.bufPos + 11) % 12]!;
        const p2 = v.buffer[(v.bufPos + 10) % 12]!;
        if (filter === 1) {
          s += p1 + (-p1 >> 4);
        } else if (filter === 2) {
          s += p1 * 2 + ((-p1 * 3) >> 5) - p2 + (p2 >> 4);
        } else if (filter === 3) {
          s += p1 * 2 + ((-p1 * 13) >> 6) - p2 + ((p2 * 3) >> 4);
        }
        s = clamp16(s);
        // Wrap to signed 15-bit as S-DSP does.
        s = ((s << 17) >> 17) & 0xffff;
        v.buffer[v.bufPos] = s16(s);
        v.bufPos = (v.bufPos + 1) % 12;
      }
    }
    if (v.brrOffset >= 9) {
      v.brrOffset = 1;
      if (header & 1) {
        // End flag
        const idx = this.voices.indexOf(v);
        this.regs[0x7c]! |= 1 << idx;
        if (header & 2) {
          v.brrAddress = this.sampleDirAddress(idx, true);
        } else {
          v.envMode = EnvMode.Release;
          v.envLevel = 0;
        }
      } else {
        v.brrAddress = (v.brrAddress + 9) & 0xffff;
      }
      v.brrHeader = this.ram[v.brrAddress]!;
    }
  }

  private pollRate(rate: number): boolean {
    const r = rate & 0x1f;
    if (r === 0) {
      return false;
    }
    const period = COUNTER_RATES[r]!;
    const offset = COUNTER_OFFSETS[r]!;
    return (this.counter + offset) % period === 0;
  }

  private stepEnvelope(index: number, v: Voice): void {
    const base = index << 4;
    const adsr1 = this.regs[base | 0x05]!;
    const adsr2 = this.regs[base | 0x06]!;
    const gain = this.regs[base | 0x07]!;

    if (v.envMode === EnvMode.Release) {
      v.envLevel = Math.max(0, v.envLevel - 8);
      return;
    }
    let level = v.envLevel;
    if (adsr1 & 0x80) {
      // ADSR mode
      if (v.envMode === EnvMode.Attack) {
        const ar = (adsr1 & 0x0f) * 2 + 1;
        if (this.pollRate(ar)) {
          level += ar === 31 ? 1024 : 32;
          if (level >= 0x7ff) {
            level = 0x7ff;
            v.envMode = EnvMode.Decay;
          }
        }
      } else if (v.envMode === EnvMode.Decay) {
        const dr = ((adsr1 >>> 4) & 7) * 2 + 16;
        if (this.pollRate(dr)) {
          level -= ((level - 1) >>> 8) + 1;
        }
        const sl = ((adsr2 >>> 5) + 1) << 8;
        if (level <= sl) {
          v.envMode = EnvMode.Sustain;
        }
      } else {
        // Sustain
        const sr = adsr2 & 0x1f;
        if (this.pollRate(sr)) {
          level -= ((level - 1) >>> 8) + 1;
        }
      }
    } else {
      // GAIN mode
      if ((gain & 0x80) === 0) {
        level = (gain & 0x7f) << 4;
      } else {
        const mode = (gain >>> 5) & 3;
        const rate = gain & 0x1f;
        if (this.pollRate(rate)) {
          if (mode === 0) {
            level -= 32;
          } else if (mode === 1) {
            level -= ((level - 1) >>> 8) + 1;
          } else if (mode === 2) {
            level += 32;
          } else {
            level += level < 0x600 ? 32 : 8;
          }
        }
      }
    }
    v.envLevel = level < 0 ? 0 : level > 0x7ff ? 0x7ff : level;
  }

  /** Steps one 32 kHz S-DSP sample and returns stereo [-1, 1] pair. */
  stepSample(): readonly [number, number] {
    this.counter = (this.counter + 1) & 0x7fff;
    const flg = this.regs[0x6c]!;
    if (flg & 0x80) {
      // Soft reset
      for (const v of this.voices) {
        v.envLevel = 0;
        v.envMode = EnvMode.Release;
      }
    }

    // Noise generator
    if (this.pollRate(flg & 0x1f)) {
      const bit = ((this.noise << 13) ^ (this.noise << 14)) & 0x4000;
      this.noise = (this.noise >>> 1) | bit;
    }

    const pmon = this.regs[0x2d]!;
    const non = this.regs[0x3d]!;
    const eon = this.regs[0x4d]!;

    let mainL = 0;
    let mainR = 0;
    let echoL = 0;
    let echoR = 0;

    for (let i = 0; i < 8; i++) {
      const v = this.voices[i]!;
      const base = i << 4;
      let pitch = (this.regs[base | 0x02]! | ((this.regs[base | 0x03]! & 0x3f) << 8)) & 0x3fff;
      if (i > 0 && (pmon & (1 << i)) !== 0) {
        const mod = this.voices[i - 1]!.lastOut >> 4;
        pitch = (pitch + ((mod * pitch) >> 10)) & 0x3fff;
      }

      if (v.konDelay > 0) {
        v.konDelay--;
      } else {
        this.stepEnvelope(i, v);
      }

      // Gaussian interpolation from ring buffer (4 oldest samples at current quad)
      let sample: number;
      if (non & (1 << i)) {
        sample = s16(this.noise << 1);
      } else {
        const interp = (v.pitchCounter >>> 4) & 0xff;
        const idx = (v.bufPos + (v.pitchCounter >>> 12)) % 12;
        const s0 = v.buffer[idx]!;
        const s1 = v.buffer[(idx + 1) % 12]!;
        const s2 = v.buffer[(idx + 2) % 12]!;
        const s3 = v.buffer[(idx + 3) % 12]!;
        // Use standard symmetric 4-point interpolation via GAUSS table (clamped indices)
        const g0 = GAUSS[Math.min(511, 255 - interp)]!;
        const g1 = GAUSS[Math.min(511, 511 - interp)]!;
        const g2 = GAUSS[Math.min(511, 256 + interp)]!;
        const g3 = GAUSS[Math.min(511, interp)]!;
        sample = clamp16(((g0 * s0 + g1 * s1 + g2 * s2 + g3 * s3) >> 11) & ~1);
      }

      const out = (sample * v.envLevel) >> 11;
      v.lastOut = out;
      this.regs[base | 0x08] = (v.envLevel >>> 4) & 0x7f;
      this.regs[base | 0x09] = (out >> 8) & 0xff;

      const volL = s8(this.regs[base | 0x00]!);
      const volR = s8(this.regs[base | 0x01]!);
      mainL = clamp16(mainL + ((out * volL) >> 7));
      mainR = clamp16(mainR + ((out * volR) >> 7));
      if (eon & (1 << i)) {
        echoL = clamp16(echoL + ((out * volL) >> 7));
        echoR = clamp16(echoR + ((out * volR) >> 7));
      }

      // Advance pitch counter and decode new BRR quad when crossing 4 samples
      v.pitchCounter += pitch;
      if (v.pitchCounter >= 0x4000) {
        v.pitchCounter -= 0x4000;
        this.decodeBrrQuad(v);
      }
    }

    // Echo buffer & 8-tap FIR filter
    const echoBase = (this.regs[0x6d]! << 8) & 0xffff;
    const echoAddr = (echoBase + this.echoOffset) & 0xffff;
    const inL = s16(this.ram[echoAddr]! | (this.ram[(echoAddr + 1) & 0xffff]! << 8)) >> 1;
    const inR =
      s16(this.ram[(echoAddr + 2) & 0xffff]! | (this.ram[(echoAddr + 3) & 0xffff]! << 8)) >> 1;
    this.firLeft[this.firPos] = inL;
    this.firRight[this.firPos] = inR;

    let firOutL = 0;
    let firOutR = 0;
    for (let tap = 0; tap < 8; tap++) {
      const c = s8(this.regs[(tap << 4) | 0x0f]!);
      const idx = (this.firPos + tap + 1) & 7;
      firOutL += (this.firLeft[idx]! * c) >> 6;
      firOutR += (this.firRight[idx]! * c) >> 6;
    }
    firOutL = clamp16(firOutL);
    firOutR = clamp16(firOutR);
    this.firPos = (this.firPos + 1) & 7;

    if ((flg & 0x20) === 0) {
      const efb = s8(this.regs[0x0d]!);
      const writeL = clamp16(echoL + ((firOutL * efb) >> 7)) & ~1;
      const writeR = clamp16(echoR + ((firOutR * efb) >> 7)) & ~1;
      this.ram[echoAddr] = writeL & 0xff;
      this.ram[(echoAddr + 1) & 0xffff] = (writeL >>> 8) & 0xff;
      this.ram[(echoAddr + 2) & 0xffff] = writeR & 0xff;
      this.ram[(echoAddr + 3) & 0xffff] = (writeR >>> 8) & 0xff;
    }

    if (this.echoOffset === 0) {
      this.echoLength = (this.regs[0x7d]! & 0x0f) << 11;
    }
    this.echoOffset += 4;
    if (this.echoOffset >= this.echoLength) {
      this.echoOffset = 0;
    }

    // Master mix + echo mix
    const mvolL = s8(this.regs[0x0c]!);
    const mvolR = s8(this.regs[0x1c]!);
    const evolL = s8(this.regs[0x2c]!);
    const evolR = s8(this.regs[0x3c]!);
    const finalL = flg & 0x40 ? 0 : clamp16(((mainL * mvolL) >> 7) + ((firOutL * evolL) >> 7));
    const finalR = flg & 0x40 ? 0 : clamp16(((mainR * mvolR) >> 7) + ((firOutR * evolR) >> 7));
    return [finalL / 32768, finalR / 32768];
  }

  snapshot(): SnesDspSnapshot {
    return {
      regs: [...this.regs],
      counter: this.counter,
      noise: this.noise,
      echoOffset: this.echoOffset,
      echoLength: this.echoLength,
      firPos: this.firPos,
      firLeft: [...this.firLeft],
      firRight: [...this.firRight],
      voices: this.voices.map((v) => ({
        brrAddress: v.brrAddress,
        brrOffset: v.brrOffset,
        brrHeader: v.brrHeader,
        pitchCounter: v.pitchCounter,
        buffer: [...v.buffer],
        bufPos: v.bufPos,
        envLevel: v.envLevel,
        envMode: v.envMode,
        konDelay: v.konDelay,
        lastOut: v.lastOut,
      })),
    };
  }

  restore(s: SnesDspSnapshot): void {
    this.regs.set(s.regs);
    this.counter = s.counter;
    this.noise = s.noise;
    this.echoOffset = s.echoOffset;
    this.echoLength = s.echoLength;
    this.firPos = s.firPos;
    this.firLeft.set(s.firLeft);
    this.firRight.set(s.firRight);
    s.voices.forEach((sv, i) => {
      const v = this.voices[i]!;
      v.brrAddress = sv.brrAddress;
      v.brrOffset = sv.brrOffset;
      v.brrHeader = sv.brrHeader;
      v.pitchCounter = sv.pitchCounter;
      v.buffer.set(sv.buffer);
      v.bufPos = sv.bufPos;
      v.envLevel = sv.envLevel;
      v.envMode = sv.envMode as EnvMode;
      v.konDelay = sv.konDelay;
      v.lastOut = sv.lastOut;
    });
  }
}
