import {
  binary32,
  binary64,
  finiteBinary,
  roundBinary,
  roundInteger,
  sqrtBinary,
  type BinaryFormat,
  type FiniteBinary,
  type FloatRounding,
  type RoundedBinary,
} from './binary-float.js';
import { registerWords, lowRegisterWord, highRegisterWord } from './register-words.js';

const singleConditions = new Map(
  [
    'F',
    'UN',
    'EQ',
    'UEQ',
    'OLT',
    'ULT',
    'OLE',
    'ULE',
    'SF',
    'NGLE',
    'SEQ',
    'NGL',
    'LT',
    'NGE',
    'LE',
    'NGT',
  ].map((name, index) => [`C.${name}.S`, index]),
);
const doubleConditions = new Map(
  [...singleConditions].map(([name, index]) => [name.replace(/\.S$/, '.D'), index]),
);
/** Smallest normal binary64 magnitude. */
const minimumNormal = 2 ** -1022;
/** Operands at or below this magnitude can be split for Dekker's exact
 * product without overflowing (2^27 + 1 times the operand). */
const splitLimit = 2 ** 995;
const normalOrZeroDouble = (value: number) =>
  value === 0 || (Number.isFinite(value) && Math.abs(value) >= minimumNormal);
/** The rounding error of a * b, exactly, when neither the product nor the
 * partial products leave the normal range (Dekker's TwoProduct). */
function productError(a: number, b: number, product: number): number {
  const ca = 134217729 * a,
    ah = ca - (ca - a),
    al = a - ah,
    cb = 134217729 * b,
    bh = cb - (cb - b),
    bl = b - bh;
  return ah * bh - product + ah * bl + al * bh + al * bl;
}
const integerModes = new Map<string, FloatRounding>([
  ['ROUND.W.S', 0],
  ['TRUNC.W.S', 1],
  ['CEIL.W.S', 2],
  ['FLOOR.W.S', 3],
]);
const normalSingle = new Set(['ADD.S', 'SUB.S', 'MUL.S', 'ABS.S', 'NEG.S']);
const normalOrZero = (word: number) => {
  const exponent = (word >>> 23) & 255;
  return (exponent > 0 && exponent < 255) || (word & 0x7fffffff) === 0;
};

export interface Vr4300FpuOptions {
  /** The retained BigInt arithmetic path is an independent numerical reference
   * and handles rounding modes/operands outside the guarded native path. */
  nativeSingle?: boolean;
}

/** Raw CP1 register layout. With FR=0 an odd word register addresses the high
 * half of its preceding even register. This layout is independent of the
 * big-endian memory order used by LDC1/SDC1. */
export class Vr4300Fpu {
  readonly registers = new BigUint64Array(32);
  readonly words = registerWords(this.registers);
  private readonly single = new Float32Array(1);
  private readonly singleBits = new Uint32Array(this.single.buffer);
  /** Doubleword registers as binary64, for the guarded native path. */
  private readonly doubles = new Float64Array(this.registers.buffer);
  readonly executionStats = { nativeSingle: 0, nativeDouble: 0, exact: 0 };
  control = 0;

  constructor(
    private readonly status: () => number,
    private readonly unavailable: () => never,
    private readonly unsupported: (detail: string) => never,
    private readonly exception: (detail: string) => never,
    private readonly options: Readonly<Vr4300FpuOptions> = {},
  ) {}

  private require(): void {
    if ((this.status() & 0x20000000) === 0) {
      this.unavailable();
    }
  }

  word(index: number): number {
    this.require();
    const paired = (this.status() & 0x04000000) === 0;
    const physical = paired ? index & ~1 : index;
    const word = paired && (index & 1) !== 0 ? highRegisterWord : lowRegisterWord;
    return this.words[physical * 2 + word]!;
  }

  setWord(index: number, value: number): void {
    this.require();
    const paired = (this.status() & 0x04000000) === 0;
    const physical = paired ? index & ~1 : index;
    const word = paired && (index & 1) !== 0 ? highRegisterWord : lowRegisterWord;
    this.words[physical * 2 + word] = value >>> 0;
  }

  private doubleIndex(index: number): number {
    this.require();
    if ((this.status() & 0x04000000) === 0 && (index & 1) !== 0) {
      this.unsupported('A doubleword CP1 access needs an even register when FR=0.');
    }
    return index;
  }

  doubleword(index: number): bigint {
    return this.registers[this.doubleIndex(index)]!;
  }

  setDoubleword(index: number, value: bigint): void {
    this.registers[this.doubleIndex(index)] = BigInt.asUintN(64, value);
  }

  get condition(): boolean {
    this.require();
    return (this.control & 0x800000) !== 0;
  }

  private flags(flags: number): void {
    this.control = (this.control & ~0x3f000) | (flags << 12);
    const enabled = (this.control >>> 7) & 31;
    this.control |= (flags & ~enabled) << 2;
    if ((flags & enabled) !== 0) {
      this.exception('Enabled floating-point exception.');
    }
  }

  private unimplemented(detail: string): never {
    this.control = (this.control & ~0x3f000) | 0x20000;
    return this.exception(detail);
  }

  private format(name: string): BinaryFormat {
    if (name === 'S') {
      return binary32;
    }
    if (name === 'D') {
      return binary64;
    }
    return this.unsupported(`Floating-point format ${name} is not implemented.`);
  }

  private bits(index: number, format: string): bigint {
    return format === 'S' || format === 'W' ? BigInt(this.word(index)) : this.doubleword(index);
  }

  private setBits(index: number, format: string, bits: bigint): void {
    if (format === 'S' || format === 'W') {
      this.setWord(index, Number(BigInt.asUintN(32, bits)));
    } else {
      this.setDoubleword(index, bits);
    }
  }

  /** Compares accept denormal operands: only arithmetic traps on them.
   * DK64 compares a pointer word as a single (a denormal) and continues. */
  private value(index: number, name: string, denormalAllowed = false): FiniteBinary {
    const bits = this.bits(index, name);
    if (name === 'W' || name === 'L') {
      return {
        numerator: BigInt.asIntN(name === 'W' ? 32 : 64, bits),
        exponent: 0,
        negativeZero: false,
      };
    }
    const format = this.format(name);
    const value = finiteBinary(bits, format);
    if (!value) {
      return this.unsupported('Arithmetic with NaN or infinity operands is not yet implemented.');
    }
    const magnitude = value.numerator < 0n ? -value.numerator : value.numerator;
    if (!denormalAllowed && magnitude !== 0n && magnitude < 1n << BigInt(format.fractionBits)) {
      return this.unimplemented('VR4300 arithmetic with a denormal operand.');
    }
    return value;
  }

  private result(
    index: number,
    name: string,
    rounded: RoundedBinary,
    rounding: FloatRounding,
  ): void {
    let flags = Number(rounded.inexact) | (rounded.overflow ? 4 : 0);
    let bits = rounded.bits;
    if (rounded.underflow) {
      // FS flushes a denormal result only while the underflow and inexact
      // enables are clear; any other combination traps as unimplemented.
      if ((this.control & 0x01000000) === 0 || (this.control & 0x180) !== 0) {
        this.unimplemented('VR4300 underflow requires a software exception with this FCSR.');
      }
      const format = this.format(name);
      const signMask = 1n << BigInt(format.fractionBits + format.exponentBits);
      const negative = (bits & signMask) !== 0n;
      const awayFromZero = (rounding === 2 && !negative) || (rounding === 3 && negative);
      bits = (bits & signMask) | (awayFromZero ? 1n << BigInt(format.fractionBits) : 0n);
      flags |= 3;
    }
    this.flags(flags);
    this.setBits(index, name, bits);
  }

  execute(instruction: string, destination: number, left: number, right: number): void {
    this.require();
    if (
      this.options.nativeSingle !== false &&
      this.fastSingle(instruction, destination, left, right)
    ) {
      this.executionStats.nativeSingle++;
      return;
    }
    if (
      this.options.nativeSingle !== false &&
      this.fastDouble(instruction, destination, left, right)
    ) {
      this.executionStats.nativeDouble++;
      return;
    }
    this.executionStats.exact++;
    const parts = instruction.split('.'),
      operation = parts[0]!;
    const conversion = ['CVT', 'ROUND', 'TRUNC', 'CEIL', 'FLOOR'].includes(operation);
    const name = parts[conversion || operation === 'C' ? 2 : 1]!;
    const rounding = (this.control & 3) as FloatRounding;
    if (operation === 'MOV') {
      this.setBits(destination, name, this.bits(left, name));
      return;
    }
    const a = this.value(left, name, operation === 'C');
    if (conversion) {
      const target = parts[1]!;
      if (target === 'W' || target === 'L') {
        const mode =
          ({ ROUND: 0, TRUNC: 1, CEIL: 2, FLOOR: 3 } as Record<string, FloatRounding>)[operation] ??
          rounding;
        const result = roundInteger(a.numerator, a.exponent, mode);
        const width = target === 'W' ? 32 : 64;
        const valid = result.value === BigInt.asIntN(width, result.value);
        this.flags(valid ? Number(result.inexact) : 16);
        this.setBits(destination, target, valid ? result.value : (1n << BigInt(width - 1)) - 1n);
      } else {
        this.result(
          destination,
          target,
          roundBinary(a.numerator, 1n, a.exponent, this.format(target), rounding, a.negativeZero),
          rounding,
        );
      }
      return;
    }
    if (operation === 'ABS' || operation === 'NEG') {
      const bits = this.bits(left, name),
        format = this.format(name);
      const sign = 1n << BigInt(format.fractionBits + format.exponentBits);
      this.flags(0);
      this.setBits(destination, name, operation === 'NEG' ? bits ^ sign : bits & ~sign);
      return;
    }
    const format = this.format(name);
    if (operation === 'SQRT') {
      if (a.numerator < 0n) {
        this.flags(16);
        this.setBits(destination, name, name === 'S' ? 0x7fbfffffn : 0x7ff7ffffffffffffn);
      } else {
        this.result(destination, name, sqrtBinary(a, format, rounding), rounding);
      }
      return;
    }
    const b = this.value(right, name, operation === 'C');
    const commonExponent = Math.min(a.exponent, b.exponent);
    const leftInteger = a.numerator << BigInt(a.exponent - commonExponent);
    const rightInteger = b.numerator << BigInt(b.exponent - commonExponent);
    if (operation === 'C') {
      const condition = [
        'F',
        'UN',
        'EQ',
        'UEQ',
        'OLT',
        'ULT',
        'OLE',
        'ULE',
        'SF',
        'NGLE',
        'SEQ',
        'NGL',
        'LT',
        'NGE',
        'LE',
        'NGT',
      ].indexOf(parts[1]!);
      if (condition < 0) {
        this.unsupported(`Unknown floating-point comparison ${instruction}.`);
      }
      const result =
        ((condition & 4) !== 0 && leftInteger < rightInteger) ||
        ((condition & 2) !== 0 && leftInteger === rightInteger);
      this.flags(0);
      this.control = result ? this.control | 0x800000 : this.control & ~0x800000;
      return;
    }
    let numerator: bigint,
      denominator = 1n,
      exponent: number;
    let negativeZero: boolean;
    if (operation === 'ADD' || operation === 'SUB') {
      numerator = operation === 'ADD' ? leftInteger + rightInteger : leftInteger - rightInteger;
      exponent = commonExponent;
      const aNegative = a.numerator < 0n || a.negativeZero;
      const bNegative = (b.numerator < 0n || b.negativeZero) !== (operation === 'SUB');
      negativeZero = numerator === 0n && (aNegative === bNegative ? aNegative : rounding === 3);
    } else if (operation === 'MUL') {
      numerator = a.numerator * b.numerator;
      exponent = a.exponent + b.exponent;
      negativeZero = (a.numerator < 0n || a.negativeZero) !== (b.numerator < 0n || b.negativeZero);
    } else if (operation === 'DIV') {
      const negative =
        (a.numerator < 0n || a.negativeZero) !== (b.numerator < 0n || b.negativeZero);
      if (b.numerator === 0n) {
        this.flags(a.numerator === 0n ? 16 : 8);
        const sign = negative ? 1n << BigInt(format.fractionBits + format.exponentBits) : 0n;
        this.setBits(
          destination,
          name,
          a.numerator === 0n
            ? name === 'S'
              ? 0x7fbfffffn
              : 0x7ff7ffffffffffffn
            : sign | (((1n << BigInt(format.exponentBits)) - 1n) << BigInt(format.fractionBits)),
        );
        return;
      }
      numerator = b.numerator < 0n ? -a.numerator : a.numerator;
      denominator = b.numerator < 0n ? -b.numerator : b.numerator;
      exponent = a.exponent - b.exponent;
      negativeZero = negative;
    } else {
      return this.unsupported(`Floating-point operation ${instruction} is not implemented.`);
    }
    this.result(
      destination,
      name,
      roundBinary(numerator, denominator, exponent, format, rounding, negativeZero),
      rounding,
    );
  }

  /** Commit only exact binary64 intermediates followed by one binary32
   * rounding. Tiny/overflow results and other rounding modes keep the general
   * integer-significand implementation. flags() still runs before the write,
   * so enabled exceptions preserve the original destination. */
  private nearestSingle(destination: number, value: number): boolean {
    if (value !== 0 && Math.abs(value) < 2 ** -126) {
      return false;
    }
    this.single[0] = value;
    const rounded = this.single[0]!;
    if (!Number.isFinite(rounded)) {
      return false;
    }
    const bits = this.singleBits[0]!;
    this.flags(value === rounded ? 0 : 1);
    this.setWord(destination, bits);
    return true;
  }

  /**
   * Native binary64 for the VR4300's default round-to-nearest-even mode,
   * which host doubles share. Results are exact IEEE results; the Inexact
   * flag comes from error-free transformations (TwoSum, TwoProduct), so FCSR
   * matches the exact path. Denormal, infinite or NaN operands and results,
   * other rounding modes and division by zero return false for the exact path.
   */
  private fastDouble(
    instruction: string,
    destination: number,
    left: number,
    right: number,
  ): boolean {
    if (instruction === 'MOV.D') {
      this.registers[this.doubleIndex(destination)] = this.registers[this.doubleIndex(left)]!;
      return true; // MOV preserves FCSR, including pending cause bits.
    }
    if (instruction === 'CVT.D.W') {
      this.flags(0);
      this.doubles[this.doubleIndex(destination)] = this.word(left) | 0;
      return true;
    }
    if (instruction === 'CVT.D.S') {
      const word = this.word(left);
      if (!normalOrZero(word)) {
        return false;
      }
      this.singleBits[0] = word;
      this.flags(0);
      this.doubles[this.doubleIndex(destination)] = this.single[0]!;
      return true;
    }
    if (!instruction.endsWith('.D') || instruction.startsWith('CVT.D')) {
      return false;
    }
    const a = this.doubles[this.doubleIndex(left)]!;
    if (!normalOrZeroDouble(a)) {
      return false;
    }
    if (instruction === 'NEG.D' || instruction === 'ABS.D') {
      this.flags(0);
      this.doubles[this.doubleIndex(destination)] = instruction === 'NEG.D' ? -a : Math.abs(a);
      return true;
    }
    if (instruction === 'CVT.S.D') {
      return !(this.control & 3) && this.nearestSingle(destination, a);
    }
    const condition = doubleConditions.get(instruction);
    const arithmetic =
      instruction === 'ADD.D' ||
      instruction === 'SUB.D' ||
      instruction === 'MUL.D' ||
      instruction === 'DIV.D';
    if (condition === undefined && !arithmetic) {
      return false;
    }
    const b = this.doubles[this.doubleIndex(right)]!;
    if (!normalOrZeroDouble(b)) {
      return false;
    }
    if (condition !== undefined) {
      const result = !!((condition & 4 && a < b) || (condition & 2 && a === b));
      this.flags(0);
      this.control = result ? this.control | 0x800000 : this.control & ~0x800000;
      return true;
    }
    if (this.control & 3) {
      return false;
    }
    let result: number, exact: boolean;
    if (instruction === 'MUL.D' || instruction === 'DIV.D') {
      if (Math.abs(a) > splitLimit || Math.abs(b) > splitLimit) {
        return false;
      }
      if (instruction === 'MUL.D') {
        result = a * b;
        if (result === 0 && a !== 0 && b !== 0) {
          return false; // Underflow to zero.
        }
        exact = result === 0 || productError(a, b, result) === 0;
      } else {
        // The remainder check multiplies result * b back, near a's magnitude.
        if (b === 0 || (a !== 0 && Math.abs(a) < 2 ** -967)) {
          return false;
        }
        result = a / b;
        if ((result === 0 && a !== 0) || Math.abs(result) > splitLimit) {
          return false; // Underflow to zero, or a quotient too large to split.
        }
        // The remainder a - result * b is exact: result * b = p + e exactly,
        // and a - p is exact because p is within a factor of two of a.
        const p = result * b;
        exact = result === 0 || a - p === productError(result, b, p);
      }
      // TwoProduct's partial products stay exact while the product's lowest
      // possible bit (|a·b|·2^-104) is representable: |a·b| ≥ 2^-970.
      if (result !== 0 && Math.abs(result) < 2 ** -968) {
        return false;
      }
    } else {
      const signedB = instruction === 'SUB.D' ? -b : b;
      result = a + signedB;
      const approximateB = result - a;
      exact = a - (result - approximateB) + (signedB - approximateB) === 0;
    }
    if (!normalOrZeroDouble(result)) {
      return false;
    }
    this.flags(exact ? 0 : 1);
    this.doubles[this.doubleIndex(destination)] = result;
    return true;
  }

  private fastSingle(
    instruction: string,
    destination: number,
    left: number,
    right: number,
  ): boolean {
    if (instruction === 'MOV.S') {
      this.setWord(destination, this.word(left));
      return true; // MOV preserves FCSR, including pending cause bits.
    }
    if (instruction === 'CVT.S.W') {
      return !(this.control & 3) && this.nearestSingle(destination, this.word(left) | 0);
    }
    const condition = singleConditions.get(instruction),
      integerMode = instruction === 'CVT.W.S' ? this.control & 3 : integerModes.get(instruction);
    if (condition === undefined && integerMode === undefined && !normalSingle.has(instruction)) {
      return false;
    }
    const aWord = this.word(left);
    if (!normalOrZero(aWord)) {
      return false;
    }
    this.singleBits[0] = aWord;
    const a = this.single[0]!;
    if (integerMode !== undefined) {
      const lower = Math.floor(a),
        fraction = a - lower;
      const value =
        integerMode === 1
          ? Math.trunc(a)
          : integerMode === 2
            ? Math.ceil(a)
            : integerMode === 3
              ? lower
              : fraction < 0.5
                ? lower
                : fraction > 0.5
                  ? lower + 1
                  : lower % 2 === 0
                    ? lower
                    : lower + 1;
      if (value < -0x80000000 || value > 0x7fffffff) {
        return false;
      }
      this.flags(value === a ? 0 : 1);
      this.setWord(destination, value >>> 0);
      return true;
    }
    if (instruction === 'ABS.S' || instruction === 'NEG.S') {
      this.flags(0);
      this.setWord(destination, instruction === 'ABS.S' ? aWord & 0x7fffffff : aWord ^ 0x80000000);
      return true;
    }
    const bWord = this.word(right);
    if (!normalOrZero(bWord)) {
      return false;
    }
    this.singleBits[0] = bWord;
    const b = this.single[0]!;
    if (condition !== undefined) {
      const result = !!((condition & 4 && a < b) || (condition & 2 && a === b));
      this.flags(0);
      this.control = result ? this.control | 0x800000 : this.control & ~0x800000;
      return true;
    }
    if (this.control & 3) {
      return false;
    }
    if (instruction === 'MUL.S') {
      // Two 24-bit significands produce at most 48 significant bits. Their
      // product is exact in binary64; no intermediate rounding is discarded.
      return this.nearestSingle(destination, a * b);
    }
    const signedB = instruction === 'SUB.S' ? -b : b,
      sum = a + signedB;
    // TwoSum detects information lost in the binary64 addition. A nonzero
    // residual falls back instead of hiding it from the guest's Inexact flag.
    const approximateB = sum - a,
      residual = a - (sum - approximateB) + (signedB - approximateB);
    return residual === 0 && this.nearestSingle(destination, sum);
  }

  /** Play tier: direct single-precision helpers avoiding string dispatch and
   * repeated status/register lookups. Every helper preserves exact IEEE/VR4300
   * rounding and FCSR flags, falling back to `execute` outside the envelope. */
  private slot(index: number, paired: boolean): number {
    return (
      (paired ? index & ~1 : index) * 2 +
      (paired && (index & 1) !== 0 ? highRegisterWord : lowRegisterWord)
    );
  }

  movS(destination: number, left: number): void {
    const st = this.status();
    if ((st & 0x20000000) === 0) {
      this.unavailable();
    }
    const paired = (st & 0x04000000) === 0;
    this.words[this.slot(destination, paired)] = this.words[this.slot(left, paired)]!;
    this.executionStats.nativeSingle++;
  }

  absS(destination: number, left: number): void {
    const st = this.status();
    if ((st & 0x20000000) === 0) {
      this.unavailable();
    }
    const paired = (st & 0x04000000) === 0,
      w = this.words[this.slot(left, paired)]!;
    if (this.options.nativeSingle === false || !normalOrZero(w)) {
      this.execute('ABS.S', destination, left, 0);
      return;
    }
    this.flags(0);
    this.words[this.slot(destination, paired)] = w & 0x7fffffff;
    this.executionStats.nativeSingle++;
  }

  negS(destination: number, left: number): void {
    const st = this.status();
    if ((st & 0x20000000) === 0) {
      this.unavailable();
    }
    const paired = (st & 0x04000000) === 0,
      w = this.words[this.slot(left, paired)]!;
    if (this.options.nativeSingle === false || !normalOrZero(w)) {
      this.execute('NEG.S', destination, left, 0);
      return;
    }
    this.flags(0);
    this.words[this.slot(destination, paired)] = (w ^ 0x80000000) >>> 0;
    this.executionStats.nativeSingle++;
  }

  cvtSW(destination: number, left: number): void {
    const st = this.status();
    if ((st & 0x20000000) === 0) {
      this.unavailable();
    }
    if (this.options.nativeSingle === false || (this.control & 3) !== 0) {
      this.execute('CVT.S.W', destination, left, 0);
      return;
    }
    const paired = (st & 0x04000000) === 0,
      value = this.words[this.slot(left, paired)]! | 0;
    this.single[0] = value;
    const rounded = this.single[0]!;
    this.flags(value === rounded ? 0 : 1);
    this.words[this.slot(destination, paired)] = this.singleBits[0]!;
    this.executionStats.nativeSingle++;
  }

  toIntS(mode: -1 | 0 | 1 | 2 | 3, destination: number, left: number, mnemonic: string): void {
    const st = this.status();
    if ((st & 0x20000000) === 0) {
      this.unavailable();
    }
    const paired = (st & 0x04000000) === 0,
      aWord = this.words[this.slot(left, paired)]!;
    if (this.options.nativeSingle === false || !normalOrZero(aWord)) {
      this.execute(mnemonic, destination, left, 0);
      return;
    }
    this.singleBits[0] = aWord;
    const a = this.single[0]!,
      m = mode < 0 ? this.control & 3 : mode,
      lower = Math.floor(a),
      fraction = a - lower;
    const value =
      m === 1
        ? Math.trunc(a)
        : m === 2
          ? Math.ceil(a)
          : m === 3
            ? lower
            : fraction < 0.5
              ? lower
              : fraction > 0.5
                ? lower + 1
                : lower % 2 === 0
                  ? lower
                  : lower + 1;
    if (value < -0x80000000 || value > 0x7fffffff) {
      this.execute(mnemonic, destination, left, 0);
      return;
    }
    this.flags(value === a ? 0 : 1);
    this.words[this.slot(destination, paired)] = value >>> 0;
    this.executionStats.nativeSingle++;
  }

  addS(destination: number, left: number, right: number): void {
    this.addSubS(destination, left, right, false);
  }

  subS(destination: number, left: number, right: number): void {
    this.addSubS(destination, left, right, true);
  }

  private addSubS(destination: number, left: number, right: number, subtract: boolean): void {
    const st = this.status();
    if ((st & 0x20000000) === 0) {
      this.unavailable();
    }
    const paired = (st & 0x04000000) === 0,
      aWord = this.words[this.slot(left, paired)]!,
      bWord = this.words[this.slot(right, paired)]!;
    if (
      this.options.nativeSingle === false ||
      (this.control & 3) !== 0 ||
      !normalOrZero(aWord) ||
      !normalOrZero(bWord)
    ) {
      this.execute(subtract ? 'SUB.S' : 'ADD.S', destination, left, right);
      return;
    }
    this.singleBits[0] = aWord;
    const a = this.single[0]!;
    this.singleBits[0] = bWord;
    const signedB = subtract ? -this.single[0]! : this.single[0]!,
      sum = a + signedB,
      approximateB = sum - a,
      residual = a - (sum - approximateB) + (signedB - approximateB);
    if (residual !== 0 || (sum !== 0 && Math.abs(sum) < 2 ** -126)) {
      this.execute(subtract ? 'SUB.S' : 'ADD.S', destination, left, right);
      return;
    }
    this.single[0] = sum;
    const rounded = this.single[0]!;
    if (!Number.isFinite(rounded)) {
      this.execute(subtract ? 'SUB.S' : 'ADD.S', destination, left, right);
      return;
    }
    this.flags(sum === rounded ? 0 : 1);
    this.words[this.slot(destination, paired)] = this.singleBits[0]!;
    this.executionStats.nativeSingle++;
  }

  mulS(destination: number, left: number, right: number): void {
    const st = this.status();
    if ((st & 0x20000000) === 0) {
      this.unavailable();
    }
    const paired = (st & 0x04000000) === 0,
      aWord = this.words[this.slot(left, paired)]!,
      bWord = this.words[this.slot(right, paired)]!;
    if (
      this.options.nativeSingle === false ||
      (this.control & 3) !== 0 ||
      !normalOrZero(aWord) ||
      !normalOrZero(bWord)
    ) {
      this.execute('MUL.S', destination, left, right);
      return;
    }
    this.singleBits[0] = aWord;
    const a = this.single[0]!;
    this.singleBits[0] = bWord;
    const product = a * this.single[0]!;
    if (product !== 0 && Math.abs(product) < 2 ** -126) {
      this.execute('MUL.S', destination, left, right);
      return;
    }
    this.single[0] = product;
    const rounded = this.single[0]!;
    if (!Number.isFinite(rounded)) {
      this.execute('MUL.S', destination, left, right);
      return;
    }
    this.flags(product === rounded ? 0 : 1);
    this.words[this.slot(destination, paired)] = this.singleBits[0]!;
    this.executionStats.nativeSingle++;
  }

  divS(destination: number, left: number, right: number): void {
    const st = this.status();
    if ((st & 0x20000000) === 0) {
      this.unavailable();
    }
    const paired = (st & 0x04000000) === 0,
      aWord = this.words[this.slot(left, paired)]!,
      bWord = this.words[this.slot(right, paired)]!;
    if (
      this.options.nativeSingle === false ||
      (this.control & 3) !== 0 ||
      !normalOrZero(aWord) ||
      !normalOrZero(bWord) ||
      (bWord & 0x7fffffff) === 0
    ) {
      this.execute('DIV.S', destination, left, right);
      return;
    }
    this.singleBits[0] = aWord;
    const a = this.single[0]!;
    this.singleBits[0] = bWord;
    const b = this.single[0]!,
      quotient = a / b;
    if (quotient !== 0 && Math.abs(quotient) < 2 ** -126) {
      this.execute('DIV.S', destination, left, right);
      return;
    }
    // Single-precision (24-bit) division computed in IEEE binary64 (53 bits >=
    // 2*24 + 1) cannot double-round, and b * rounded is exact in binary64.
    this.single[0] = quotient;
    const rounded = this.single[0]!;
    if (!Number.isFinite(rounded)) {
      this.execute('DIV.S', destination, left, right);
      return;
    }
    this.flags(a === b * rounded ? 0 : 1);
    this.words[this.slot(destination, paired)] = this.singleBits[0]!;
    this.executionStats.nativeSingle++;
  }

  compareS(code: number, left: number, right: number, mnemonic: string): void {
    const st = this.status();
    if ((st & 0x20000000) === 0) {
      this.unavailable();
    }
    const paired = (st & 0x04000000) === 0,
      aWord = this.words[this.slot(left, paired)]!,
      bWord = this.words[this.slot(right, paired)]!;
    if (this.options.nativeSingle === false || !normalOrZero(aWord) || !normalOrZero(bWord)) {
      this.execute(mnemonic, 0, left, right);
      return;
    }
    this.singleBits[0] = aWord;
    const a = this.single[0]!;
    this.singleBits[0] = bWord;
    const b = this.single[0]!,
      result = !!((code & 4 && a < b) || (code & 2 && a === b));
    this.flags(0);
    this.control = result ? this.control | 0x800000 : this.control & ~0x800000;
    this.executionStats.nativeSingle++;
  }

  snapshot() {
    return Array.from(this.registers, (value) => value.toString(16).padStart(16, '0'));
  }
  restore(state: ReturnType<Vr4300Fpu['snapshot']>): void {
    this.registers.set(state.map((value) => BigInt('0x' + value)));
  }
}
