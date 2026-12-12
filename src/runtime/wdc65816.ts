/** WDC 65C816 CPU runtime for Super NES. Supports full 24-bit addressing,
 * emulation and native modes, 8/16-bit M/X widths, BCD arithmetic, block moves,
 * and hardware interrupts while remaining deterministic and snapshottable. */

export interface Wdc65816Bus {
  read(address: number): number;
  write(address: number, value: number): void;
  peek?(address: number): number;
}

export class Wdc65816Gap extends Error {
  constructor(
    readonly kind: string,
    readonly address: number,
    readonly detail: string,
  ) {
    super(detail);
    this.name = 'Wdc65816Gap';
  }
}

export interface Wdc65816Snapshot {
  a: number;
  x: number;
  y: number;
  s: number;
  d: number;
  dbr: number;
  pbr: number;
  pc: number;
  p: number;
  e: boolean;
  waiting: boolean;
  stopped: boolean;
  cycles: number;
  instructions: number;
}

export const FLAG_C = 0x01;
export const FLAG_Z = 0x02;
export const FLAG_I = 0x04;
export const FLAG_D = 0x08;
export const FLAG_X = 0x10;
export const FLAG_M = 0x20;
export const FLAG_V = 0x40;
export const FLAG_N = 0x80;

export class Wdc65816Machine {
  a = 0;
  x = 0;
  y = 0;
  s = 0x01ff;
  d = 0;
  dbr = 0;
  pbr = 0;
  pc = 0;
  p = FLAG_M | FLAG_X | FLAG_I;
  e = true;
  waiting = false;
  stopped = false;
  cycles = 0;
  instructions = 0;

  constructor(readonly bus: Wdc65816Bus) {}

  get pc24(): number {
    return ((this.pbr << 16) | (this.pc & 0xffff)) >>> 0;
  }

  get m8(): boolean {
    return this.e || (this.p & FLAG_M) !== 0;
  }

  get x8(): boolean {
    return this.e || (this.p & FLAG_X) !== 0;
  }

  reset(): void {
    this.a = 0;
    this.x = 0;
    this.y = 0;
    this.d = 0;
    this.dbr = 0;
    this.pbr = 0;
    this.s = 0x01fd;
    this.p = FLAG_M | FLAG_X | FLAG_I;
    this.e = true;
    this.waiting = false;
    this.stopped = false;
    this.pc = this.read16(0x00fffc);
    this.cycles += 8;
  }

  gap(kind: string, detail: string): never {
    throw new Wdc65816Gap(kind, this.pc24, detail);
  }

  /** Guarded instruction entry for statically lowered code. */
  begin(expectedPc24: number, expectedOpcode: number): void {
    if (this.pc24 !== expectedPc24) {
      this.gap('pc-mismatch', 'Statically lowered 65C816 dispatch mismatch.');
    }
    const fetched = this.read(expectedPc24);
    if (fetched !== expectedOpcode) {
      this.gap(
        'modified-instruction',
        `Instruction byte changed at $${expectedPc24.toString(16).toUpperCase().padStart(6, '0')}.`,
      );
    }
    this.pc = (this.pc + 1) & 0xffff;
    this.instructions++;
  }

  read(address: number): number {
    return this.bus.read(address & 0xffffff) & 0xff;
  }

  write(address: number, value: number): void {
    this.bus.write(address & 0xffffff, value & 0xff);
  }

  read16(address: number): number {
    const a = address & 0xffffff;
    const lo = this.read(a);
    const hi = this.read((a & 0xff0000) | ((a + 1) & 0xffff));
    return lo | (hi << 8);
  }

  read16BankWrap(bank: number, offset: number): number {
    const b = (bank & 0xff) << 16;
    const lo = this.read(b | (offset & 0xffff));
    const hi = this.read(b | ((offset + 1) & 0xffff));
    return lo | (hi << 8);
  }

  read16Linear(address: number): number {
    const lo = this.read(address);
    const hi = this.read((address + 1) & 0xffffff);
    return lo | (hi << 8);
  }

  write16Linear(address: number, value: number): void {
    this.write(address, value & 0xff);
    this.write((address + 1) & 0xffffff, (value >>> 8) & 0xff);
  }

  read16Dp(offset: number): number {
    const lo = this.read(offset & 0xffff);
    const hi = this.read((offset + 1) & 0xffff);
    return lo | (hi << 8);
  }

  write16Dp(offset: number, value: number): void {
    this.write(offset & 0xffff, value & 0xff);
    this.write((offset + 1) & 0xffff, (value >>> 8) & 0xff);
  }

  read24Dp(offset: number): number {
    const lo = this.read(offset & 0xffff);
    const mid = this.read((offset + 1) & 0xffff);
    const hi = this.read((offset + 2) & 0xffff);
    return lo | (mid << 8) | (hi << 16);
  }

  fetch8(): number {
    const v = this.read(this.pc24);
    this.pc = (this.pc + 1) & 0xffff;
    return v;
  }

  fetch16(): number {
    const lo = this.fetch8();
    const hi = this.fetch8();
    return lo | (hi << 8);
  }

  fetch24(): number {
    const lo = this.fetch8();
    const mid = this.fetch8();
    const hi = this.fetch8();
    return lo | (mid << 8) | (hi << 16);
  }

  push8(value: number): void {
    this.write(this.s & 0xffff, value & 0xff);
    if (this.e) {
      this.s = 0x0100 | ((this.s - 1) & 0xff);
    } else {
      this.s = (this.s - 1) & 0xffff;
    }
  }

  push16(value: number): void {
    this.push8((value >>> 8) & 0xff);
    this.push8(value & 0xff);
  }

  pull8(): number {
    if (this.e) {
      this.s = 0x0100 | ((this.s + 1) & 0xff);
    } else {
      this.s = (this.s + 1) & 0xffff;
    }
    return this.read(this.s & 0xffff);
  }

  pull16(): number {
    const lo = this.pull8();
    const hi = this.pull8();
    return lo | (hi << 8);
  }

  setP(value: number): void {
    this.p = value & 0xff;
    if (this.e) {
      this.p |= FLAG_M | FLAG_X;
    }
    if (this.x8) {
      this.x &= 0xff;
      this.y &= 0xff;
    }
  }

  setNZ8(value: number): number {
    const v = value & 0xff;
    this.p = (this.p & ~(FLAG_N | FLAG_Z)) | (v & 0x80) | (v === 0 ? FLAG_Z : 0);
    return v;
  }

  setNZ16(value: number): number {
    const v = value & 0xffff;
    this.p = (this.p & ~(FLAG_N | FLAG_Z)) | (v & 0x8000 ? FLAG_N : 0) | (v === 0 ? FLAG_Z : 0);
    return v;
  }

  setCarry(on: boolean): void {
    this.p = on ? this.p | FLAG_C : this.p & ~FLAG_C;
  }

  setOverflow(on: boolean): void {
    this.p = on ? this.p | FLAG_V : this.p & ~FLAG_V;
  }

  setZero(on: boolean): void {
    this.p = on ? this.p | FLAG_Z : this.p & ~FLAG_Z;
  }

  // --- Addressing mode helpers (return 24-bit effective address) ---

  dp(imm: number): number {
    if (this.e && (this.d & 0xff) === 0) {
      return (this.d & 0xff00) | (imm & 0xff);
    }
    return (this.d + imm) & 0xffff;
  }

  dpX(imm: number): number {
    if (this.e && (this.d & 0xff) === 0) {
      return (this.d & 0xff00) | ((imm + this.x) & 0xff);
    }
    return (this.d + imm + this.x) & 0xffff;
  }

  dpY(imm: number): number {
    if (this.e && (this.d & 0xff) === 0) {
      return (this.d & 0xff00) | ((imm + this.y) & 0xff);
    }
    return (this.d + imm + this.y) & 0xffff;
  }

  dpInd(imm: number): number {
    const base = this.dp(imm);
    const ptr = this.read16Dp(base);
    return (this.dbr << 16) | ptr;
  }

  dpIndX(imm: number): number {
    const base = this.dpX(imm);
    const ptr = this.read16Dp(base);
    return (this.dbr << 16) | ptr;
  }

  dpIndY(imm: number): number {
    const base = this.dp(imm);
    const ptr = this.read16Dp(base);
    return (((this.dbr << 16) | ptr) + this.y) & 0xffffff;
  }

  dpIndLong(imm: number): number {
    return this.read24Dp(this.dp(imm));
  }

  dpIndLongY(imm: number): number {
    return (this.read24Dp(this.dp(imm)) + this.y) & 0xffffff;
  }

  sr(imm: number): number {
    return (this.s + imm) & 0xffff;
  }

  srIndY(imm: number): number {
    const ptr = this.read16Dp((this.s + imm) & 0xffff);
    return (((this.dbr << 16) | ptr) + this.y) & 0xffffff;
  }

  abs(addr16: number): number {
    return (this.dbr << 16) | (addr16 & 0xffff);
  }

  absX(addr16: number): number {
    return (((this.dbr << 16) | (addr16 & 0xffff)) + this.x) & 0xffffff;
  }

  absY(addr16: number): number {
    return (((this.dbr << 16) | (addr16 & 0xffff)) + this.y) & 0xffffff;
  }

  longX(addr24: number): number {
    return (addr24 + this.x) & 0xffffff;
  }

  // --- Read/Write sized helpers ---

  readM(address: number): number {
    return this.m8 ? this.read(address) : this.read16Linear(address);
  }

  writeM(address: number, value: number): void {
    if (this.m8) {
      this.write(address, value);
    } else {
      this.write16Linear(address, value);
    }
  }

  readX(address: number): number {
    return this.x8 ? this.read(address) : this.read16Linear(address);
  }

  writeX(address: number, value: number): void {
    if (this.x8) {
      this.write(address, value);
    } else {
      this.write16Linear(address, value);
    }
  }

  // --- ALU Operations ---

  lda(value: number): void {
    if (this.m8) {
      this.a = (this.a & 0xff00) | this.setNZ8(value);
    } else {
      this.a = this.setNZ16(value);
    }
  }

  ldx(value: number): void {
    this.x = this.x8 ? this.setNZ8(value) : this.setNZ16(value);
  }

  ldy(value: number): void {
    this.y = this.x8 ? this.setNZ8(value) : this.setNZ16(value);
  }

  ora(value: number): void {
    if (this.m8) {
      this.a = (this.a & 0xff00) | this.setNZ8((this.a | value) & 0xff);
    } else {
      this.a = this.setNZ16(this.a | value);
    }
  }

  and(value: number): void {
    if (this.m8) {
      this.a = (this.a & 0xff00) | this.setNZ8(this.a & value & 0xff);
    } else {
      this.a = this.setNZ16(this.a & value);
    }
  }

  eor(value: number): void {
    if (this.m8) {
      this.a = (this.a & 0xff00) | this.setNZ8((this.a ^ value) & 0xff);
    } else {
      this.a = this.setNZ16(this.a ^ value);
    }
  }

  adc(value: number): void {
    const carry = this.p & FLAG_C;
    if (this.m8) {
      const a = this.a & 0xff;
      const b = value & 0xff;
      if (this.p & FLAG_D) {
        let lo = (a & 0x0f) + (b & 0x0f) + carry;
        if (lo > 9) {
          lo += 6;
        }
        let hi = (a >>> 4) + (b >>> 4) + (lo > 0x0f ? 1 : 0);
        const bin = (hi << 4) | (lo & 0x0f);
        this.setOverflow((~(a ^ b) & (a ^ bin) & 0x80) !== 0);
        if (hi > 9) {
          hi += 6;
        }
        this.setCarry(hi > 0x0f);
        this.a = (this.a & 0xff00) | this.setNZ8(((hi & 0x0f) << 4) | (lo & 0x0f));
      } else {
        const sum = a + b + carry;
        this.setCarry(sum > 0xff);
        this.setOverflow((~(a ^ b) & (a ^ sum) & 0x80) !== 0);
        this.a = (this.a & 0xff00) | this.setNZ8(sum);
      }
    } else {
      const a = this.a & 0xffff;
      const b = value & 0xffff;
      if (this.p & FLAG_D) {
        let n0 = (a & 0x000f) + (b & 0x000f) + carry;
        if (n0 > 9) {
          n0 += 6;
        }
        let n1 = ((a >>> 4) & 0xf) + ((b >>> 4) & 0xf) + (n0 > 0xf ? 1 : 0);
        if (n1 > 9) {
          n1 += 6;
        }
        let n2 = ((a >>> 8) & 0xf) + ((b >>> 8) & 0xf) + (n1 > 0xf ? 1 : 0);
        if (n2 > 9) {
          n2 += 6;
        }
        let n3 = ((a >>> 12) & 0xf) + ((b >>> 12) & 0xf) + (n2 > 0xf ? 1 : 0);
        const pre = (n3 << 12) | ((n2 & 0xf) << 8) | ((n1 & 0xf) << 4) | (n0 & 0xf);
        this.setOverflow((~(a ^ b) & (a ^ pre) & 0x8000) !== 0);
        if (n3 > 9) {
          n3 += 6;
        }
        this.setCarry(n3 > 0xf);
        this.a = this.setNZ16(
          ((n3 & 0xf) << 12) | ((n2 & 0xf) << 8) | ((n1 & 0xf) << 4) | (n0 & 0xf),
        );
      } else {
        const sum = a + b + carry;
        this.setCarry(sum > 0xffff);
        this.setOverflow((~(a ^ b) & (a ^ sum) & 0x8000) !== 0);
        this.a = this.setNZ16(sum);
      }
    }
  }

  sbc(value: number): void {
    const carry = this.p & FLAG_C;
    if (this.m8) {
      const a = this.a & 0xff;
      const b = value & 0xff;
      if (this.p & FLAG_D) {
        let lo = (a & 0x0f) - (b & 0x0f) - (1 - carry);
        let borrow = 0;
        if (lo < 0) {
          lo = (lo - 6) & 0x0f;
          borrow = 1;
        }
        let hi = (a >>> 4) - (b >>> 4) - borrow;
        const bin = a + (b ^ 0xff) + carry;
        this.setOverflow(((a ^ b) & (a ^ bin) & 0x80) !== 0);
        if (hi < 0) {
          hi = (hi - 6) & 0x0f;
          this.setCarry(false);
        } else {
          this.setCarry(true);
        }
        this.a = (this.a & 0xff00) | this.setNZ8((hi << 4) | (lo & 0x0f));
      } else {
        const inv = b ^ 0xff;
        const sum = a + inv + carry;
        this.setCarry(sum > 0xff);
        this.setOverflow((~(a ^ inv) & (a ^ sum) & 0x80) !== 0);
        this.a = (this.a & 0xff00) | this.setNZ8(sum);
      }
    } else {
      const a = this.a & 0xffff;
      const b = value & 0xffff;
      if (this.p & FLAG_D) {
        let borrow = 1 - carry;
        let n0 = (a & 0xf) - (b & 0xf) - borrow;
        borrow = 0;
        if (n0 < 0) {
          n0 = (n0 - 6) & 0xf;
          borrow = 1;
        }
        let n1 = ((a >>> 4) & 0xf) - ((b >>> 4) & 0xf) - borrow;
        borrow = 0;
        if (n1 < 0) {
          n1 = (n1 - 6) & 0xf;
          borrow = 1;
        }
        let n2 = ((a >>> 8) & 0xf) - ((b >>> 8) & 0xf) - borrow;
        borrow = 0;
        if (n2 < 0) {
          n2 = (n2 - 6) & 0xf;
          borrow = 1;
        }
        let n3 = ((a >>> 12) & 0xf) - ((b >>> 12) & 0xf) - borrow;
        const bin = a + (b ^ 0xffff) + carry;
        this.setOverflow(((a ^ b) & (a ^ bin) & 0x8000) !== 0);
        if (n3 < 0) {
          n3 = (n3 - 6) & 0xf;
          this.setCarry(false);
        } else {
          this.setCarry(true);
        }
        this.a = this.setNZ16((n3 << 12) | (n2 << 8) | (n1 << 4) | n0);
      } else {
        const inv = b ^ 0xffff;
        const sum = a + inv + carry;
        this.setCarry(sum > 0xffff);
        this.setOverflow((~(a ^ inv) & (a ^ sum) & 0x8000) !== 0);
        this.a = this.setNZ16(sum);
      }
    }
  }

  cmpM(reg: number, value: number): void {
    if (this.m8) {
      const diff = (reg & 0xff) - (value & 0xff);
      this.setCarry(diff >= 0);
      this.setNZ8(diff);
    } else {
      const diff = (reg & 0xffff) - (value & 0xffff);
      this.setCarry(diff >= 0);
      this.setNZ16(diff);
    }
  }

  cmpX(reg: number, value: number): void {
    if (this.x8) {
      const diff = (reg & 0xff) - (value & 0xff);
      this.setCarry(diff >= 0);
      this.setNZ8(diff);
    } else {
      const diff = (reg & 0xffff) - (value & 0xffff);
      this.setCarry(diff >= 0);
      this.setNZ16(diff);
    }
  }

  bit(value: number, immediate: boolean): void {
    if (this.m8) {
      const v = value & 0xff;
      this.setZero((this.a & v & 0xff) === 0);
      if (!immediate) {
        this.p = (this.p & ~(FLAG_N | FLAG_V)) | (v & (FLAG_N | FLAG_V));
      }
    } else {
      const v = value & 0xffff;
      this.setZero((this.a & v) === 0);
      if (!immediate) {
        this.p =
          (this.p & ~(FLAG_N | FLAG_V)) | (v & 0x8000 ? FLAG_N : 0) | (v & 0x4000 ? FLAG_V : 0);
      }
    }
  }

  aslVal(value: number): number {
    if (this.m8) {
      this.setCarry((value & 0x80) !== 0);
      return this.setNZ8(value << 1);
    }
    this.setCarry((value & 0x8000) !== 0);
    return this.setNZ16(value << 1);
  }

  lsrVal(value: number): number {
    this.setCarry((value & 1) !== 0);
    if (this.m8) {
      return this.setNZ8((value & 0xff) >>> 1);
    }
    return this.setNZ16((value & 0xffff) >>> 1);
  }

  rolVal(value: number): number {
    const c = this.p & FLAG_C;
    if (this.m8) {
      this.setCarry((value & 0x80) !== 0);
      return this.setNZ8((value << 1) | c);
    }
    this.setCarry((value & 0x8000) !== 0);
    return this.setNZ16((value << 1) | c);
  }

  rorVal(value: number): number {
    const c = this.p & FLAG_C;
    this.setCarry((value & 1) !== 0);
    if (this.m8) {
      return this.setNZ8(((value & 0xff) >>> 1) | (c << 7));
    }
    return this.setNZ16(((value & 0xffff) >>> 1) | (c << 15));
  }

  incVal(value: number): number {
    return this.m8 ? this.setNZ8(value + 1) : this.setNZ16(value + 1);
  }

  decVal(value: number): number {
    return this.m8 ? this.setNZ8(value - 1) : this.setNZ16(value - 1);
  }

  tsb(address: number): void {
    const v = this.readM(address);
    const a = this.m8 ? this.a & 0xff : this.a;
    this.setZero((v & a) === 0);
    this.writeM(address, v | a);
  }

  trb(address: number): void {
    const v = this.readM(address);
    const a = this.m8 ? this.a & 0xff : this.a;
    this.setZero((v & a) === 0);
    this.writeM(address, v & ~a);
  }

  branch8(condition: boolean, rel8: number): void {
    if (condition) {
      const signed = (rel8 << 24) >> 24;
      this.pc = (this.pc + signed) & 0xffff;
      this.cycles += 1;
    }
  }

  branch16(rel16: number): void {
    const signed = (rel16 << 16) >> 16;
    this.pc = (this.pc + signed) & 0xffff;
  }

  /** MVN (step = +1) or MVP (step = -1): copies 1 byte per instruction step. */
  blockMove(dstBank: number, srcBank: number, step: 1 | -1): void {
    this.dbr = dstBank & 0xff;
    const val = this.read(((srcBank & 0xff) << 16) | this.x);
    this.write((this.dbr << 16) | this.y, val);
    if (this.x8) {
      this.x = (this.x + step) & 0xff;
      this.y = (this.y + step) & 0xff;
    } else {
      this.x = (this.x + step) & 0xffff;
      this.y = (this.y + step) & 0xffff;
    }
    this.a = (this.a - 1) & 0xffff;
    if (this.a !== 0xffff) {
      this.pc = (this.pc - 3) & 0xffff;
    }
  }

  // --- Interrupts ---

  triggerNmi(): void {
    this.waiting = false;
    if (this.e) {
      this.push16(this.pc);
      this.push8(this.p & ~0x10);
      this.p = (this.p | FLAG_I) & ~FLAG_D;
      this.pbr = 0;
      this.pc = this.read16(0x00fffa);
      this.cycles += 7;
    } else {
      this.push8(this.pbr);
      this.push16(this.pc);
      this.push8(this.p);
      this.p = (this.p | FLAG_I) & ~FLAG_D;
      this.pbr = 0;
      this.pc = this.read16(0x00ffea);
      this.cycles += 8;
    }
  }

  triggerIrq(): boolean {
    this.waiting = false;
    if ((this.p & FLAG_I) !== 0) {
      return false;
    }
    if (this.e) {
      this.push16(this.pc);
      this.push8(this.p & ~0x10);
      this.p = (this.p | FLAG_I) & ~FLAG_D;
      this.pbr = 0;
      this.pc = this.read16(0x00fffe);
      this.cycles += 7;
    } else {
      this.push8(this.pbr);
      this.push16(this.pc);
      this.push8(this.p);
      this.p = (this.p | FLAG_I) & ~FLAG_D;
      this.pbr = 0;
      this.pc = this.read16(0x00ffee);
      this.cycles += 8;
    }
    return true;
  }

  triggerSoftwareInterrupt(cop: boolean): void {
    if (this.e) {
      this.push16(this.pc);
      this.push8(cop ? this.p : this.p | 0x10);
      this.p = (this.p | FLAG_I) & ~FLAG_D;
      this.pbr = 0;
      this.pc = this.read16(cop ? 0x00fff4 : 0x00fffe);
      this.cycles += 7;
    } else {
      this.push8(this.pbr);
      this.push16(this.pc);
      this.push8(this.p);
      this.p = (this.p | FLAG_I) & ~FLAG_D;
      this.pbr = 0;
      this.pc = this.read16(cop ? 0x00ffe4 : 0x00ffe6);
      this.cycles += 8;
    }
  }

  snapshot(): Wdc65816Snapshot {
    return {
      a: this.a,
      x: this.x,
      y: this.y,
      s: this.s,
      d: this.d,
      dbr: this.dbr,
      pbr: this.pbr,
      pc: this.pc,
      p: this.p,
      e: this.e,
      waiting: this.waiting,
      stopped: this.stopped,
      cycles: this.cycles,
      instructions: this.instructions,
    };
  }

  restore(state: Wdc65816Snapshot): void {
    this.a = state.a;
    this.x = state.x;
    this.y = state.y;
    this.s = state.s;
    this.d = state.d;
    this.dbr = state.dbr;
    this.pbr = state.pbr;
    this.pc = state.pc;
    this.p = state.p;
    this.e = state.e;
    this.waiting = state.waiting;
    this.stopped = state.stopped;
    this.cycles = state.cycles;
    this.instructions = state.instructions;
  }
}

/** Shared static program interface emitted by `liftWdc65816`. */
export interface Wdc65816Program {
  readonly architecture: 'wdc65816';
  step(machine: Wdc65816Machine): void;
}
