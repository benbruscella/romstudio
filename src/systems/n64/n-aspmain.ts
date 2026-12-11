import { fnv1a } from './fast3d.js';

/**
 * Play tier: a high-level implementation of the N_AUDIO microcode ("n_aspMain",
 * audio ABI 3) as shipped in DK64.
 *
 * The reference tier runs the cartridge's original RSP instructions. This
 * file is ROM Studio's own TypeScript account of that exact microcode, used
 * only by Play and only for the text/data images identified below. Each
 * command restates the original vector arithmetic per lane: the same
 * products, accumulator slices, roundings, saturations, loop counts, DMA
 * sizes and DMEM side effects, so the RDRAM it writes matches the original
 * instructions byte for byte. It encodes no game rules.
 *
 * DMEM is modelled as a private 4 KiB mirror that follows the microcode's own
 * layout (jump table, constants and 64-phase filter table in $000-$2AF,
 * command chunk at $2B0, ADPCM codebook at $3F0, buffers from $4F0 with fixed
 * 184-sample/368-byte frames, scratch/state from $FA0). Anything outside the
 * checked envelope abandons the task: RDRAM writes are undone and the mirror
 * is discarded, so the original microcode then runs from the untouched state.
 */

/** DK64 N_AUDIO microcode, identified by FNV-1a hashes of its code span
 * (IMEM $080-$CA7; the boot loader copies unused bytes after it) and of its
 * 688-byte data image ($000-$2AF; OSTask.ucode_data_size is 0x800). */
export const nAspMainMicrocode = {
  name: 'n_aspMain (N_AUDIO ABI 3)',
  codeBytes: 0xc28,
  code: 0x5770bdc2,
  dataHashBytes: 0x2b0,
  data: 0x488b3ca3,
  dataBytes: 0x800,
} as const;

class NAudioUnsupported extends Error {}

const DATA = 0x2b0, // end of jump table, constants and filter table
  COMMANDS = 0x2b0, // 320-byte command chunk buffer
  CHUNK = 320,
  CODEBOOK = 0x3f0,
  BUFFERS = 0x4f0, // base added to buffer DMEM offsets
  DRY_LEFT = 0x9d0,
  DRY_RIGHT = 0xb40,
  AUX_LEFT = 0xcb0,
  AUX_RIGHT = 0xe20,
  FRAME = 0x170, // fixed 368-byte (184-sample) N_AUDIO frame
  SCRATCH = 0xfa0; // RESAMPLE/ENVMIXER state, address lists, volume params

/** Jump targets in the data image's command table (IMEM offsets). */
const enum Handler {
  Adpcm = 0x38c,
  ClearBuffer = 0x190,
  EnvelopeMixer = 0xa28,
  LoadBuffer = 0x1bc,
  Resample = 0x7c0,
  SaveBuffer = 0x1fc,
  Mixer = 0xc58,
  SetVolume = 0x26c,
  MoveBuffer = 0x338,
  LoadCodebook = 0x23c,
  Interleave = 0x2c4,
  SetLoop = 0x374,
}

/** ENVMIXER's per-lane ramp fractions (data image $0A0): k/8, lane 7 $FFFF. */
const rampFractions = [0x2000, 0x4000, 0x6000, 0x8000, 0xa000, 0xc000, 0xe000, 0xffff];

function clamp16(value: number): number {
  return value < -32768 ? -32768 : value > 32767 ? 32767 : value;
}
function fraction(accumulator: number): number {
  const high = Math.floor(accumulator / 65536);
  return high < -32768 ? 0 : high > 32767 ? 0xffff : accumulator & 0xffff;
}
function fractional(a: number, b: number): number {
  return clamp16(Math.floor((a * b * 2 + 0x8000) / 65536));
}
function mix(destination: number, input: number, gain: number): number {
  return clamp16(Math.floor((destination * 0xfffe + 0x8000 + input * gain * 2) / 65536));
}
function signed16(value: number): number {
  return (value << 16) >> 16;
}

export class NAspMainTasks {
  /** Host observations; excluded from architectural checkpoints. */
  readonly stats = { tasks: 0, fallbacks: 0, commands: 0, lastFallback: '' };
  private readonly dmem = new Uint8Array(4096);
  private readonly view = new DataView(this.dmem.buffer);
  private readonly undo: { address: number; bytes: Uint8Array }[] = [];
  /** VCO, the vector carry flags. RESAMPLE and ENVMIXER's first VSUB consume
   * them, so a task's result can depend on the flags the previous microcode left. */
  private carry = 0;
  private readonly lanes = new Int32Array(64);

  constructor(
    private readonly ram: Uint8Array,
    /** The RSP's vector flags; read before and written after each task. */
    private readonly vector?: { carry: number },
  ) {}

  /** True when the OSTask in DMEM is a fresh audio task for the recognized
   * code and data images. */
  recognizes(dmem: DataView): boolean {
    const type = dmem.getUint32(0xfc0, false),
      flags = dmem.getUint32(0xfc4, false),
      text = dmem.getUint32(0xfd0, false) & 0x1fffffff,
      data = dmem.getUint32(0xfd8, false) & 0x1fffffff,
      dataBytes = dmem.getUint32(0xfdc, false);
    if (
      type !== 2 ||
      (flags & 1) !== 0 ||
      dataBytes < nAspMainMicrocode.dataHashBytes ||
      dataBytes > nAspMainMicrocode.dataBytes ||
      (dataBytes & 7) !== 0
    ) {
      return false;
    }
    if ((text & 7) !== 0 || (data & 7) !== 0) {
      return false;
    }
    if (
      text + nAspMainMicrocode.codeBytes > this.ram.length ||
      data + dataBytes > this.ram.length
    ) {
      return false;
    }
    return (
      fnv1a(this.ram, data, nAspMainMicrocode.dataHashBytes) === nAspMainMicrocode.data &&
      fnv1a(this.ram, text, nAspMainMicrocode.codeBytes) === nAspMainMicrocode.code
    );
  }

  /** Runs a whole recognized audio task. Returns false, with RDRAM and DMEM
   * unchanged, when the task must run on the original microcode instead. */
  run(dmem: DataView): boolean {
    if (!this.recognizes(dmem)) {
      return false;
    }
    const data = dmem.getUint32(0xfd8, false) & 0x1fffffff,
      dataBytes = dmem.getUint32(0xfdc, false);
    return this.runTask(
      new Uint8Array(dmem.buffer, dmem.byteOffset, 4096),
      this.ram.subarray(data, data + dataBytes),
      dmem.getUint32(0xff0, false) | 0,
      dmem.getUint32(0xff4, false) | 0,
    );
  }

  /** Executes one task's command list against `live` DMEM after copying
   * `dataImage` over DMEM $000, as the boot loader does. Commits DMEM and
   * RDRAM only when the whole list succeeds. */
  runTask(live: Uint8Array, dataImage: Uint8Array, list: number, bytes: number): boolean {
    this.dmem.set(live.subarray(0, 4096));
    this.dmem.set(dataImage.subarray(0, Math.min(dataImage.length, SCRATCH)), 0);
    this.carry = this.vector?.carry ?? 0;
    this.undo.length = 0;
    try {
      this.execute(list, bytes);
    } catch (error) {
      for (let i = this.undo.length - 1; i >= 0; i--) {
        this.ram.set(this.undo[i]!.bytes, this.undo[i]!.address);
      }
      this.undo.length = 0;
      if (error instanceof NAudioUnsupported) {
        this.stats.fallbacks++;
        this.stats.lastFallback = error.message;
        return false;
      }
      throw error;
    }
    this.undo.length = 0;
    live.set(this.dmem);
    if (this.vector) {
      this.vector.carry = this.carry;
    }
    this.stats.tasks++;
    return true;
  }

  /** The original dispatcher: 320-byte command chunks DMA'd to $2B0 and read
   * from DMEM as they execute, through the data image's jump table at $000. */
  private execute(list: number, remaining: number): void {
    let pointer = list;
    for (;;) {
      const loaded = remaining - CHUNK > 0 ? CHUNK : remaining;
      this.dma(COMMANDS, pointer, loaded - 1, false);
      let left = loaded,
        at = COMMANDS;
      do {
        const w0 = this.load32(at) | 0,
          w1 = this.load32(at + 4) | 0;
        pointer += 8;
        remaining -= 8;
        at += 8;
        left -= 8;
        this.command(w0, w1);
        this.stats.commands++;
      } while (left > 0);
      if (remaining <= 0) {
        return;
      }
    }
  }

  private command(w0: number, w1: number): void {
    const target = this.view.getUint16((w0 >>> 23) & 0xfe, false) & 0xffc;
    switch (target) {
      case Handler.Adpcm:
        return this.adpcm(w0, w1);
      case Handler.ClearBuffer:
        return this.clearBuffer(w0, w1);
      case Handler.EnvelopeMixer:
        return this.envelopeMixer(w0, w1);
      case Handler.LoadBuffer:
      case Handler.SaveBuffer: {
        const count = (w0 >>> 12) & 0xfff;
        if (count) {
          this.dma((w0 & 0xfff) + BUFFERS, w1 & 0xffffff, count - 1, target === Handler.SaveBuffer);
        }
        return;
      }
      case Handler.Resample:
        return this.resample(w0, w1);
      case Handler.Mixer:
        return this.mixer(w0, w1);
      case Handler.SetVolume:
        return this.setVolume(w0, w1);
      case Handler.MoveBuffer:
        return this.moveBuffer(w0, w1);
      case Handler.LoadCodebook:
        this.dma(CODEBOOK, w1 & 0xffffff, (w0 & 0xffff) - 1, false);
        return;
      case Handler.Interleave:
        return this.interleave();
      case Handler.SetLoop:
        // The microcode stores the 24-bit loop address at DMEM $00E (reusing
        // unused jump-table slots 7 and 8).
        this.store32(0x00e, w1 & 0xffffff);
        return;
      default:
        throw new NAudioUnsupported(
          `N_AUDIO command $${(w0 >>> 24).toString(16)} (handler $${target.toString(16)}) is not implemented.`,
        );
    }
  }

  private setVolume(w0: number, w1: number): void {
    const flags = w0 >>> 16;
    if (!(flags & 4)) {
      this.store16(SCRATCH + 64, w0);
      this.store16(SCRATCH + 66, w1 >>> 16);
      this.store16(SCRATCH + 68, w1);
    } else if (!(flags & 2)) {
      this.store16(SCRATCH + 70, w0);
      this.store16(SCRATCH + 72, w1 >>> 16);
      this.store16(SCRATCH + 74, w1);
    } else {
      this.store16(SCRATCH + 80, w0);
      this.store16(SCRATCH + 76, w1 >>> 16);
      this.store16(SCRATCH + 78, w1);
    }
  }

  /** CLEARBUFF clears 16-byte groups (do-while: even count 0 clears 16 bytes). */
  private clearBuffer(w0: number, w1: number): void {
    const count = w1 & 0xffff,
      start = (w0 & 0xffff) + BUFFERS,
      bytes = (count > 0 ? Math.ceil(count / 16) : 1) * 16;
    this.writable(start, bytes);
    this.dmem.fill(0, start & 0xfff, (start & 0xfff) + bytes);
  }

  /** DMEMMOVE copies 16-byte groups (do-while: even count 0 copies 16 bytes). */
  private moveBuffer(w0: number, w1: number): void {
    const count = w1 & 0xffff,
      groups = count > 0 ? Math.ceil(count / 16) : 1;
    let from = ((w0 & 0xffff) + BUFFERS) & 0xfff,
      to = ((w1 >>> 16) + BUFFERS) & 0xfff;
    this.readable(from, groups * 16);
    this.writable(to, groups * 16);
    for (let group = 0; group < groups; group++, from += 16, to += 16) {
      this.dmem.copyWithin(to, from, from + 16);
    }
  }

  /** INTERLEAVE: fixed 368-byte channels from $9D0 (left) and $B40 (right)
   * interleaved into $4F0 (736 bytes). */
  private interleave(): void {
    const view = this.view,
      lanes = this.lanes,
      loops = FRAME / 16;
    let left = DRY_LEFT,
      right = DRY_RIGHT,
      output = BUFFERS;
    for (let loop = 0; loop < loops; loop++, left += 16, right += 16, output += 32) {
      for (let i = 0; i < 8; i++) {
        lanes[i] = view.getUint16(left + i * 2, false);
        lanes[8 + i] = view.getUint16(right + i * 2, false);
      }
      for (let i = 0; i < 8; i++) {
        this.store16(output + i * 4, lanes[i]!);
        this.store16(output + i * 4 + 2, lanes[8 + i]!);
      }
    }
  }

  /** MIXER: fixed 368-byte out = out * $7FFF + in * gain, preserving the
   * original preload-before-store order. */
  private mixer(w0: number, w1: number): void {
    let output = ((w1 & 0xffff) + BUFFERS) & 0xfff,
      input = ((w1 >>> 16) + BUFFERS) & 0xfff;
    if ((output | input) & 15) {
      throw new NAudioUnsupported('N_AUDIO MIXER needs 16-byte aligned buffers.');
    }
    const gain = signed16(w0),
      loops = FRAME / 16,
      view = this.view,
      lanes = this.lanes;
    this.readable(input, FRAME);
    this.writable(output, FRAME);
    for (let i = 0; i < 8; i++) {
      lanes[i] = view.getInt16(output + i * 2, false);
      lanes[8 + i] = view.getInt16(input + i * 2, false);
    }
    for (let loop = 0; loop < loops; loop++) {
      for (let i = 0; i < 8; i++) {
        lanes[16 + i] = mix(lanes[i]!, lanes[8 + i]!, gain);
      }
      const storeAt = output;
      input += 16;
      output += 16;
      if (loop + 1 < loops) {
        for (let i = 0; i < 8; i++) {
          lanes[i] = view.getInt16(output + i * 2, false);
          lanes[8 + i] = view.getInt16(input + i * 2, false);
        }
      }
      for (let i = 0; i < 8; i++) {
        view.setInt16(storeAt + i * 2, lanes[16 + i]!, false);
      }
    }
  }

  /** ADPCM: 9-byte frames into 16 samples each, after the 32-byte previous state. */
  private adpcm(w0: number, w1: number): void {
    const view = this.view,
      dmem = this.dmem,
      flags = w1 >>> 28,
      count = (w1 >>> 16) & 0xfff,
      state = w0 & 0xffffff,
      register = (w1 & 0xfff) + BUFFERS;
    let input = ((w1 >>> 12) & 0xf) + BUFFERS;
    if (register & 15) {
      throw new NAudioUnsupported('N_AUDIO ADPCM needs a 16-byte aligned output.');
    }
    const frames = count ? Math.ceil(count / 32) : 0,
      output = register & 0xfff;
    this.writable(output, 32 + frames * 32);
    this.readable(input, frames * 9);
    if (flags & 1) {
      dmem.fill(0, output, output + 32);
    } else {
      this.dma(register, flags & 2 ? this.load32(0x00e) : state, 31, false);
    }
    let previous6 = view.getInt16(output + 28, false),
      previous7 = view.getInt16(output + 30, false);
    let at = output + 32;
    if (frames) {
      const samples = this.lanes,
        data = new Uint8Array(8),
        results = new Int32Array(8);
      let book = new Int32Array(16),
        nextBook = new Int32Array(16);
      const readBook = (target: Int32Array, header: number) => {
        const entry = CODEBOOK + ((header & 0xf) << 5);
        for (let i = 0; i < 16; i++) {
          target[i] = view.getInt16(entry + i * 2, false);
        }
      };
      let header = dmem[input & 0xfff]!;
      for (let i = 0; i < 8; i++) {
        data[i] = dmem[(input + 1 + i) & 0xfff]!;
      }
      readBook(book, header);
      for (let frame = 0; frame < frames; frame++) {
        const shift = 12 - (header >> 4);
        for (let i = 0; i < 8; i++) {
          const byte = data[i]!;
          let high = signed16((byte & 0xf0) << 8),
            low = signed16((byte & 0x0f) << 12);
          if (shift > 0) {
            high >>= shift;
            low >>= shift;
          }
          samples[i * 2] = high;
          samples[i * 2 + 1] = low;
        }
        input += 9;
        header = dmem[input & 0xfff]!;
        for (let i = 0; i < 8; i++) {
          data[i] = dmem[(input + 1 + i) & 0xfff]!;
        }
        readBook(nextBook, header);
        for (let half = 0; half < 2; half++) {
          const base = half * 8;
          for (let i = 0; i < 8; i++) {
            let sum = book[i]! * previous6 + book[8 + i]! * previous7 + samples[base + i]! * 2048;
            for (let k = 0; k < i; k++) {
              sum += book[8 + i - 1 - k]! * samples[base + k]!;
            }
            results[i] = clamp16((sum | 0) >> 11);
          }
          for (let i = 0; i < 8; i++) {
            view.setInt16((at + base * 2 + i * 2) & 0xfff, results[i]!, false);
          }
          previous6 = results[6]!;
          previous7 = results[7]!;
        }
        [book, nextBook] = [nextBook, book];
        at += 32;
      }
    }
    this.dma(register + frames * 32, state, 31, true);
  }

  /** RESAMPLE: fixed 368-byte four-tap polyphase interpolation from the
   * 64-phase table at $0B0, with 16-byte state (4 history samples + fraction). */
  private resample(w0: number, w1: number): void {
    const view = this.view,
      state = w0 & 0xffffff,
      init = w1 >>> 30 !== 0,
      pitch = (w1 >>> 14) & 0xffff,
      inBase = ((w1 >>> 2) & 0xfff) + 0x4e8;
    let output = (w1 & 3) === 0 ? BUFFERS : 0x660;
    let fraction0 = 0;
    const history = new Uint8Array(8);
    if (!init) {
      this.dma(SCRATCH, state, 15, false);
      history.set(this.dmem.subarray(SCRATCH, SCRATCH + 8));
      fraction0 = this.load16(SCRATCH + 8);
    }
    this.writable(inBase, 8);
    this.dmem.set(history, inBase & 0xfff);
    const loops = FRAME / 16;
    this.writable(output, FRAME);
    const base16 = signed16(inBase),
      sampleAddress = this.lanes,
      filterAddress = new Int32Array(8),
      whole = new Int32Array(8),
      part = new Int32Array(8);
    for (let k = 0; k < 8; k++) {
      const step = 2 * k - ((this.carry >> k) & 1);
      this.position(k, fraction0 + step * pitch, base16, whole, part, sampleAddress, filterAddress);
    }
    this.carry = 0;
    let lastWhole = whole[7]!,
      lastPart = part[7]!;
    const results = new Int32Array(8),
      taps = new Int32Array(32),
      coefficients = new Int32Array(32);
    for (let loop = 0; loop < loops; loop++) {
      for (let k = 0; k < 8; k++) {
        const samples = sampleAddress[k]! & 0xfff,
          filter = filterAddress[k]! & 0xfff;
        if (samples + 8 > SCRATCH) {
          throw new NAudioUnsupported('N_AUDIO RESAMPLE input reaches DMEM scratch.');
        }
        for (let tap = 0; tap < 4; tap++) {
          taps[k * 4 + tap] = view.getInt16(samples + tap * 2, false);
          coefficients[k * 4 + tap] = view.getInt16((filter + tap * 2) & 0xfff, false);
        }
      }
      const origin = lastWhole * 65536 + lastPart;
      for (let k = 0; k < 8; k++) {
        this.position(
          k,
          origin + (2 * k + 2) * pitch,
          base16,
          whole,
          part,
          sampleAddress,
          filterAddress,
        );
      }
      lastWhole = whole[7]!;
      lastPart = part[7]!;
      for (let k = 0; k < 8; k++) {
        const t = k * 4;
        const pair0 = clamp16(
            fractional(taps[t]!, coefficients[t]!) + fractional(taps[t + 1]!, coefficients[t + 1]!),
          ),
          pair1 = clamp16(
            fractional(taps[t + 2]!, coefficients[t + 2]!) +
              fractional(taps[t + 3]!, coefficients[t + 3]!),
          );
        results[k] = clamp16(pair0 + pair1);
      }
      for (let k = 0; k < 8; k++) {
        view.setInt16(output + k * 2, results[k]!, false);
      }
      output += 16;
    }
    // The last sample/filter address lists stay in scratch ($FB0, $FC0).
    for (let k = 0; k < 8; k++) {
      this.store16(0xfb0 + k * 2, sampleAddress[k]!);
      this.store16(0xfc0 + k * 2, filterAddress[k]!);
    }
    const next = signed16(sampleAddress[0]!);
    this.readable(next, 8);
    this.dmem.copyWithin(SCRATCH, next & 0xfff, (next & 0xfff) + 8);
    this.store16(SCRATCH + 8, part[0]!);
    this.dma(SCRATCH, state, 15, true);
  }

  private position(
    lane: number,
    accumulator: number,
    base16: number,
    whole: Int32Array,
    part: Int32Array,
    sampleAddress: Int32Array,
    filterAddress: Int32Array,
  ): void {
    const high = Math.floor(accumulator / 65536),
      integer = clamp16(high),
      low = fraction(accumulator);
    whole[lane] = integer;
    part[lane] = low;
    sampleAddress[lane] = (base16 + (integer & 0xffff) * 2) & 0xffff;
    filterAddress[lane] = (0xb0 + (low >>> 10) * 8) & 0xffff;
  }

  /** ENVMIXER: fixed 368-byte linear volume ramps (16.16 volume plus a 16.16
   * rate every eight samples, clamped with signed VLT/VGE), phase-invert XOR
   * from dry/wet bit 0, and 80-byte state. */
  private envelopeMixer(w0: number, w1: number): void {
    const view = this.view,
      lanes = this.lanes,
      init = ((w0 >>> 16) & 1) !== 0,
      state = w1 & 0xffffff;
    const leftWhole = new Int32Array(8),
      leftPart = new Int32Array(8),
      rightWhole = new Int32Array(8),
      rightPart = new Int32Array(8);
    if (!init) {
      this.dma(SCRATCH, state, 79, false);
      for (let i = 0; i < 8; i++) {
        leftWhole[i] = view.getUint16(SCRATCH + i * 2, false);
        leftPart[i] = view.getUint16(SCRATCH + 16 + i * 2, false);
        rightWhole[i] = view.getUint16(SCRATCH + 32 + i * 2, false);
        rightPart[i] = view.getUint16(SCRATCH + 48 + i * 2, false);
      }
    }
    const parameters = new Int32Array(8);
    for (let i = 0; i < 8; i++) {
      parameters[i] = view.getUint16(SCRATCH + 64 + i * 2, false);
    }
    const leftTarget = parameters[0]!,
      leftRateHigh = signed16(parameters[1]!),
      leftRateLow = parameters[2]!,
      rightTarget = parameters[3]!,
      rightRateHigh = signed16(parameters[4]!),
      rightRateLow = parameters[5]!,
      dry = signed16(parameters[6]!),
      wet = signed16(parameters[7]!);
    // Dry/wet bit 0 selects phase inversion (VSUB consumes incoming VCO once).
    const leftMask = new Int32Array(8),
      rightSwitch = new Int32Array(8),
      dryBit = parameters[6]! & 1,
      wetMask = parameters[7]! & 1 ? 0xffff : 0;
    for (let i = 0; i < 8; i++) {
      const m = (0 - dryBit - ((this.carry >> i) & 1)) & 0xffff;
      leftMask[i] = m;
      rightSwitch[i] = wetMask ^ m;
    }
    this.carry = 0;

    let input = BUFFERS,
      dryLeft = DRY_LEFT,
      dryRight = DRY_RIGHT,
      auxLeft = AUX_LEFT,
      auxRight = AUX_RIGHT,
      remaining = FRAME;

    const load = (address: number, at: number) => {
      for (let i = 0; i < 8; i++) {
        lanes[at + i] = view.getInt16(address + i * 2, false);
      }
    };
    const store = (address: number, at: number) => {
      for (let i = 0; i < 8; i++) {
        view.setInt16(address + i * 2, lanes[at + i]!, false);
      }
    };
    const xorInput = (mask: Int32Array) => {
      for (let i = 0; i < 8; i++) {
        lanes[i] = signed16((lanes[i]! & 0xffff) ^ mask[i]!);
      }
    };
    const mixChannel = (volume: Int32Array, dryAt: number, auxAt: number) => {
      for (let i = 0; i < 8; i++) {
        const v = signed16(volume[i]!),
          x = lanes[i]!;
        lanes[dryAt + i] = mix(lanes[dryAt + i]!, x, fractional(v, dry));
        lanes[auxAt + i] = mix(lanes[auxAt + i]!, x, fractional(v, wet));
      }
    };

    if (init) {
      this.startLinearRamp(
        signed16(this.load16(SCRATCH + 80)),
        leftRateHigh,
        leftRateLow,
        leftWhole,
        leftPart,
      );
      this.clampLinearRamp(leftWhole, leftTarget, leftRateHigh);
      this.startLinearRamp(signed16(w0), rightRateHigh, rightRateLow, rightWhole, rightPart);
      this.clampLinearRamp(rightWhole, rightTarget, rightRateHigh);
      load(input, 0);
      load(dryLeft, 8);
      load(auxLeft, 16);
      load(dryRight, 24);
      load(auxRight, 32);
      xorInput(leftMask);
      mixChannel(leftWhole, 8, 16);
      xorInput(rightSwitch);
      mixChannel(rightWhole, 24, 32);
      store(dryLeft, 8);
      store(auxLeft, 16);
      store(dryRight, 24);
      store(auxRight, 32);
      remaining -= 16;
      input += 16;
      dryLeft += 16;
      dryRight += 16;
      auxLeft += 16;
      auxRight += 16;
    }

    this.stepLinearRamp(leftWhole, leftPart, leftRateHigh, leftRateLow);
    for (;;) {
      this.stepLinearRamp(rightWhole, rightPart, rightRateHigh, rightRateLow);
      this.clampLinearRamp(leftWhole, leftTarget, leftRateHigh);
      this.clampLinearRamp(rightWhole, rightTarget, rightRateHigh);
      for (let i = 0; i < 8; i++) {
        view.setUint16(SCRATCH + i * 2, leftWhole[i]!, false);
        view.setUint16(SCRATCH + 16 + i * 2, leftPart[i]!, false);
      }
      load(input, 0);
      load(dryLeft, 8);
      load(auxLeft, 16);
      load(dryRight, 24);
      load(auxRight, 32);
      xorInput(leftMask);
      mixChannel(leftWhole, 8, 16);
      xorInput(rightSwitch);
      mixChannel(rightWhole, 24, 32);
      this.stepLinearRamp(leftWhole, leftPart, leftRateHigh, leftRateLow);
      store(dryLeft, 8);
      store(auxLeft, 16);
      store(dryRight, 24);
      store(auxRight, 32);
      remaining -= 16;
      input += 16;
      dryLeft += 16;
      auxLeft += 16;
      dryRight += 16;
      if (remaining <= 0) {
        break;
      }
      auxRight += 16;
    }
    for (let i = 0; i < 8; i++) {
      view.setUint16(SCRATCH + 32 + i * 2, rightWhole[i]!, false);
      view.setUint16(SCRATCH + 48 + i * 2, rightPart[i]!, false);
      view.setUint16(SCRATCH + 64 + i * 2, parameters[i]!, false);
    }
    this.dma(SCRATCH, state, 79, true);
  }

  /** First block after A_INIT: init + k/8 * rate across the eight lanes. */
  private startLinearRamp(
    volume: number,
    rateHigh: number,
    rateLow: number,
    whole: Int32Array,
    part: Int32Array,
  ): void {
    for (let i = 0; i < 8; i++) {
      const f = rampFractions[i]!,
        accumulator = Math.floor((f * rateLow) / 65536) + f * rateHigh + volume * 65536;
      whole[i] = clamp16(Math.floor(accumulator / 65536)) & 0xffff;
      part[i] = fraction(accumulator);
    }
  }

  /** Next block: 32-bit saturating add of (rateHigh.rateLow) via VADDC + VADD. */
  private stepLinearRamp(
    whole: Int32Array,
    part: Int32Array,
    rateHigh: number,
    rateLow: number,
  ): void {
    for (let i = 0; i < 8; i++) {
      const sum = part[i]! + rateLow;
      part[i] = sum & 0xffff;
      whole[i] = clamp16(signed16(whole[i]!) + rateHigh + ((sum >>> 16) & 1)) & 0xffff;
    }
  }

  /** Non-negative rates clamp with signed VLT; negative rates with signed VGE. */
  private clampLinearRamp(whole: Int32Array, target: number, rateHigh: number): void {
    const t = signed16(target);
    if (rateHigh >= 0) {
      for (let i = 0; i < 8; i++) {
        if (signed16(whole[i]!) >= t) {
          whole[i] = target;
        }
      }
    } else {
      for (let i = 0; i < 8; i++) {
        if (signed16(whole[i]!) < t) {
          whole[i] = target;
        }
      }
    }
  }

  private dma(memory: number, dram: number, length: number, write: boolean): void {
    const bytes = ((length & 0xfff) | 7) + 1,
      rows = ((length >>> 12) & 255) + 1;
    memory &= 0x1ff8;
    dram &= 0xfffff8;
    if (memory & 0x1000 || rows !== 1) {
      throw new NAudioUnsupported('N_AUDIO DMA outside the single-row DMEM model.');
    }
    if (dram + bytes > this.ram.length) {
      throw new NAudioUnsupported('N_AUDIO DMA beyond RDRAM.');
    }
    if (write) {
      this.undo.push({ address: dram, bytes: this.ram.slice(dram, dram + bytes) });
      if (memory + bytes <= 4096) {
        this.ram.set(this.dmem.subarray(memory, memory + bytes), dram);
      } else {
        for (let i = 0; i < bytes; i++) {
          this.ram[dram + i] = this.dmem[(memory + i) & 0xfff]!;
        }
      }
      return;
    }
    if (memory === SCRATCH) {
      if (bytes > 80) {
        throw new NAudioUnsupported('N_AUDIO state DMA larger than its scratch.');
      }
    } else if (memory !== COMMANDS && memory !== CODEBOOK) {
      this.writable(memory, bytes);
    } else if (memory + bytes > SCRATCH) {
      throw new NAudioUnsupported('N_AUDIO DMA reaches DMEM scratch.');
    }
    this.dmem.set(this.ram.subarray(dram, dram + bytes), memory);
  }

  private writable(start: number, bytes: number): void {
    const s = start & 0xfff;
    if (s < DATA || s + bytes > SCRATCH) {
      throw new NAudioUnsupported('N_AUDIO buffer outside the DMEM buffer area.');
    }
  }
  private readable(start: number, bytes: number): void {
    if ((start & 0xfff) + bytes > SCRATCH) {
      throw new NAudioUnsupported('N_AUDIO buffer reaches DMEM scratch.');
    }
  }

  private load16(address: number): number {
    const dmem = this.dmem;
    return (dmem[address & 0xfff]! << 8) | dmem[(address + 1) & 0xfff]!;
  }
  private load32(address: number): number {
    return ((this.load16(address) << 16) | this.load16(address + 2)) >>> 0;
  }
  private store16(address: number, value: number): void {
    this.dmem[address & 0xfff] = (value >>> 8) & 255;
    this.dmem[(address + 1) & 0xfff] = value & 255;
  }
  private store32(address: number, value: number): void {
    this.store16(address, value >>> 16);
    this.store16(address + 2, value);
  }
}
