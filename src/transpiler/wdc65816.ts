import type { Wdc65816Machine } from '../runtime/wdc65816.js';
import {
  FLAG_C,
  FLAG_D,
  FLAG_I,
  FLAG_M,
  FLAG_N,
  FLAG_V,
  FLAG_X,
  FLAG_Z,
} from '../runtime/wdc65816.js';

export type AddrMode =
  | 'imp'
  | 'acc'
  | 'imm8'
  | 'imm16'
  | 'immM'
  | 'immX'
  | 'rel8'
  | 'rel16'
  | 'dp'
  | 'dpX'
  | 'dpY'
  | 'dpInd'
  | 'dpIndX'
  | 'dpIndY'
  | 'dpIndLong'
  | 'dpIndLongY'
  | 'sr'
  | 'srIndY'
  | 'abs'
  | 'absX'
  | 'absY'
  | 'absInd'
  | 'absIndX'
  | 'absIndLong'
  | 'long'
  | 'longX'
  | 'bm';

export interface Wdc65816OpcodeSpec {
  readonly mnemonic: string;
  readonly mode: AddrMode;
  readonly cycles: number;
}

const S = (mnemonic: string, mode: AddrMode, cycles: number): Wdc65816OpcodeSpec => ({
  mnemonic,
  mode,
  cycles,
});

/** Complete 256-entry WDC 65C816 opcode specification table. */
export const WDC65816_OPCODES: readonly Wdc65816OpcodeSpec[] = [
  // 0x00 - 0x0F
  S('BRK', 'imm8', 7),
  S('ORA', 'dpIndX', 6),
  S('COP', 'imm8', 7),
  S('ORA', 'sr', 4),
  S('TSB', 'dp', 5),
  S('ORA', 'dp', 3),
  S('ASL', 'dp', 5),
  S('ORA', 'dpIndLong', 6),
  S('PHP', 'imp', 3),
  S('ORA', 'immM', 2),
  S('ASL', 'acc', 2),
  S('PHD', 'imp', 4),
  S('TSB', 'abs', 6),
  S('ORA', 'abs', 4),
  S('ASL', 'abs', 6),
  S('ORA', 'long', 5),
  // 0x10 - 0x1F
  S('BPL', 'rel8', 2),
  S('ORA', 'dpIndY', 5),
  S('ORA', 'dpInd', 5),
  S('ORA', 'srIndY', 7),
  S('TRB', 'dp', 5),
  S('ORA', 'dpX', 4),
  S('ASL', 'dpX', 6),
  S('ORA', 'dpIndLongY', 6),
  S('CLC', 'imp', 2),
  S('ORA', 'absY', 4),
  S('INC', 'acc', 2),
  S('TCS', 'imp', 2),
  S('TRB', 'abs', 6),
  S('ORA', 'absX', 4),
  S('ASL', 'absX', 7),
  S('ORA', 'longX', 5),
  // 0x20 - 0x2F
  S('JSR', 'abs', 6),
  S('AND', 'dpIndX', 6),
  S('JSL', 'long', 8),
  S('AND', 'sr', 4),
  S('BIT', 'dp', 3),
  S('AND', 'dp', 3),
  S('ROL', 'dp', 5),
  S('AND', 'dpIndLong', 6),
  S('PLP', 'imp', 4),
  S('AND', 'immM', 2),
  S('ROL', 'acc', 2),
  S('PLD', 'imp', 5),
  S('BIT', 'abs', 4),
  S('AND', 'abs', 4),
  S('ROL', 'abs', 6),
  S('AND', 'long', 5),
  // 0x30 - 0x3F
  S('BMI', 'rel8', 2),
  S('AND', 'dpIndY', 5),
  S('AND', 'dpInd', 5),
  S('AND', 'srIndY', 7),
  S('BIT', 'dpX', 4),
  S('AND', 'dpX', 4),
  S('ROL', 'dpX', 6),
  S('AND', 'dpIndLongY', 6),
  S('SEC', 'imp', 2),
  S('AND', 'absY', 4),
  S('DEC', 'acc', 2),
  S('TSC', 'imp', 2),
  S('BIT', 'absX', 4),
  S('AND', 'absX', 4),
  S('ROL', 'absX', 7),
  S('AND', 'longX', 5),
  // 0x40 - 0x4F
  S('RTI', 'imp', 6),
  S('EOR', 'dpIndX', 6),
  S('WDM', 'imm8', 2),
  S('EOR', 'sr', 4),
  S('MVP', 'bm', 7),
  S('EOR', 'dp', 3),
  S('LSR', 'dp', 5),
  S('EOR', 'dpIndLong', 6),
  S('PHA', 'imp', 3),
  S('EOR', 'immM', 2),
  S('LSR', 'acc', 2),
  S('PHK', 'imp', 3),
  S('JMP', 'abs', 3),
  S('EOR', 'abs', 4),
  S('LSR', 'abs', 6),
  S('EOR', 'long', 5),
  // 0x50 - 0x5F
  S('BVC', 'rel8', 2),
  S('EOR', 'dpIndY', 5),
  S('EOR', 'dpInd', 5),
  S('EOR', 'srIndY', 7),
  S('MVN', 'bm', 7),
  S('EOR', 'dpX', 4),
  S('LSR', 'dpX', 6),
  S('EOR', 'dpIndLongY', 6),
  S('CLI', 'imp', 2),
  S('EOR', 'absY', 4),
  S('PHY', 'imp', 3),
  S('TCD', 'imp', 2),
  S('JML', 'long', 4),
  S('EOR', 'absX', 4),
  S('LSR', 'absX', 7),
  S('EOR', 'longX', 5),
  // 0x60 - 0x6F
  S('RTS', 'imp', 6),
  S('ADC', 'dpIndX', 6),
  S('PER', 'rel16', 6),
  S('ADC', 'sr', 4),
  S('STZ', 'dp', 3),
  S('ADC', 'dp', 3),
  S('ROR', 'dp', 5),
  S('ADC', 'dpIndLong', 6),
  S('PLA', 'imp', 4),
  S('ADC', 'immM', 2),
  S('ROR', 'acc', 2),
  S('RTL', 'imp', 6),
  S('JMP', 'absInd', 5),
  S('ADC', 'abs', 4),
  S('ROR', 'abs', 6),
  S('ADC', 'long', 5),
  // 0x70 - 0x7F
  S('BVS', 'rel8', 2),
  S('ADC', 'dpIndY', 5),
  S('ADC', 'dpInd', 5),
  S('ADC', 'srIndY', 7),
  S('STZ', 'dpX', 4),
  S('ADC', 'dpX', 4),
  S('ROR', 'dpX', 6),
  S('ADC', 'dpIndLongY', 6),
  S('SEI', 'imp', 2),
  S('ADC', 'absY', 4),
  S('PLY', 'imp', 4),
  S('TDC', 'imp', 2),
  S('JMP', 'absIndX', 6),
  S('ADC', 'absX', 4),
  S('ROR', 'absX', 7),
  S('ADC', 'longX', 5),
  // 0x80 - 0x8F
  S('BRA', 'rel8', 3),
  S('STA', 'dpIndX', 6),
  S('BRL', 'rel16', 4),
  S('STA', 'sr', 4),
  S('STY', 'dp', 3),
  S('STA', 'dp', 3),
  S('STX', 'dp', 3),
  S('STA', 'dpIndLong', 6),
  S('DEY', 'imp', 2),
  S('BIT', 'immM', 2),
  S('TXA', 'imp', 2),
  S('PHB', 'imp', 3),
  S('STY', 'abs', 4),
  S('STA', 'abs', 4),
  S('STX', 'abs', 4),
  S('STA', 'long', 5),
  // 0x90 - 0x9F
  S('BCC', 'rel8', 2),
  S('STA', 'dpIndY', 6),
  S('STA', 'dpInd', 5),
  S('STA', 'srIndY', 7),
  S('STY', 'dpX', 4),
  S('STA', 'dpX', 4),
  S('STX', 'dpY', 4),
  S('STA', 'dpIndLongY', 6),
  S('TYA', 'imp', 2),
  S('STA', 'absY', 5),
  S('TXS', 'imp', 2),
  S('TXY', 'imp', 2),
  S('STZ', 'abs', 4),
  S('STA', 'absX', 5),
  S('STZ', 'absX', 5),
  S('STA', 'longX', 5),
  // 0xA0 - 0xAF
  S('LDY', 'immX', 2),
  S('LDA', 'dpIndX', 6),
  S('LDX', 'immX', 2),
  S('LDA', 'sr', 4),
  S('LDY', 'dp', 3),
  S('LDA', 'dp', 3),
  S('LDX', 'dp', 3),
  S('LDA', 'dpIndLong', 6),
  S('TAY', 'imp', 2),
  S('LDA', 'immM', 2),
  S('TAX', 'imp', 2),
  S('PLB', 'imp', 4),
  S('LDY', 'abs', 4),
  S('LDA', 'abs', 4),
  S('LDX', 'abs', 4),
  S('LDA', 'long', 5),
  // 0xB0 - 0xBF
  S('BCS', 'rel8', 2),
  S('LDA', 'dpIndY', 5),
  S('LDA', 'dpInd', 5),
  S('LDA', 'srIndY', 7),
  S('LDY', 'dpX', 4),
  S('LDA', 'dpX', 4),
  S('LDX', 'dpY', 4),
  S('LDA', 'dpIndLongY', 6),
  S('CLV', 'imp', 2),
  S('LDA', 'absY', 4),
  S('TSX', 'imp', 2),
  S('TYX', 'imp', 2),
  S('LDY', 'absX', 4),
  S('LDA', 'absX', 4),
  S('LDX', 'absY', 4),
  S('LDA', 'longX', 5),
  // 0xC0 - 0xCF
  S('CPY', 'immX', 2),
  S('CMP', 'dpIndX', 6),
  S('REP', 'imm8', 3),
  S('CMP', 'sr', 4),
  S('CPY', 'dp', 3),
  S('CMP', 'dp', 3),
  S('DEC', 'dp', 5),
  S('CMP', 'dpIndLong', 6),
  S('INY', 'imp', 2),
  S('CMP', 'immM', 2),
  S('DEX', 'imp', 2),
  S('WAI', 'imp', 3),
  S('CPY', 'abs', 4),
  S('CMP', 'abs', 4),
  S('DEC', 'abs', 6),
  S('CMP', 'long', 5),
  // 0xD0 - 0xDF
  S('BNE', 'rel8', 2),
  S('CMP', 'dpIndY', 5),
  S('CMP', 'dpInd', 5),
  S('CMP', 'srIndY', 7),
  S('PEI', 'dpInd', 6),
  S('CMP', 'dpX', 4),
  S('DEC', 'dpX', 6),
  S('CMP', 'dpIndLongY', 6),
  S('CLD', 'imp', 2),
  S('CMP', 'absY', 4),
  S('PHX', 'imp', 3),
  S('STP', 'imp', 3),
  S('JML', 'absIndLong', 6),
  S('CMP', 'absX', 4),
  S('DEC', 'absX', 7),
  S('CMP', 'longX', 5),
  // 0xE0 - 0xEF
  S('CPX', 'immX', 2),
  S('SBC', 'dpIndX', 6),
  S('SEP', 'imm8', 3),
  S('SBC', 'sr', 4),
  S('CPX', 'dp', 3),
  S('SBC', 'dp', 3),
  S('INC', 'dp', 5),
  S('SBC', 'dpIndLong', 6),
  S('INX', 'imp', 2),
  S('SBC', 'immM', 2),
  S('NOP', 'imp', 2),
  S('XBA', 'imp', 3),
  S('CPX', 'abs', 4),
  S('SBC', 'abs', 4),
  S('INC', 'abs', 6),
  S('SBC', 'long', 5),
  // 0xF0 - 0xFF
  S('BEQ', 'rel8', 2),
  S('SBC', 'dpIndY', 5),
  S('SBC', 'dpInd', 5),
  S('SBC', 'srIndY', 7),
  S('PEA', 'imm16', 5),
  S('SBC', 'dpX', 4),
  S('INC', 'dpX', 6),
  S('SBC', 'dpIndLongY', 6),
  S('SED', 'imp', 2),
  S('SBC', 'absY', 4),
  S('PLX', 'imp', 4),
  S('XCE', 'imp', 2),
  S('JSR', 'absIndX', 8),
  S('SBC', 'absX', 4),
  S('INC', 'absX', 7),
  S('SBC', 'longX', 5),
];

export function operandLength(mode: AddrMode, m8: boolean, x8: boolean): number {
  switch (mode) {
    case 'imp':
    case 'acc':
      return 0;
    case 'imm8':
    case 'rel8':
    case 'dp':
    case 'dpX':
    case 'dpY':
    case 'dpInd':
    case 'dpIndX':
    case 'dpIndY':
    case 'dpIndLong':
    case 'dpIndLongY':
    case 'sr':
    case 'srIndY':
      return 1;
    case 'immM':
      return m8 ? 1 : 2;
    case 'immX':
      return x8 ? 1 : 2;
    case 'imm16':
    case 'rel16':
    case 'abs':
    case 'absX':
    case 'absY':
    case 'absInd':
    case 'absIndX':
    case 'absIndLong':
    case 'bm':
      return 2;
    case 'long':
    case 'longX':
      return 3;
  }
}

export interface Wdc65816Instruction {
  readonly address: number;
  readonly flagsMX: number;
  readonly opcode: number;
  readonly bytes: readonly number[];
  readonly mnemonic: string;
  readonly mode: AddrMode;
  readonly text: string;
  readonly cycles: number;
}

function hex(value: number, width: number): string {
  return value.toString(16).toUpperCase().padStart(width, '0');
}

export function decodeWdc65816(
  readByte: (address: number) => number,
  address: number,
  m8: boolean,
  x8: boolean,
): Wdc65816Instruction {
  const bank = address & 0xff0000;
  const pc = address & 0xffff;
  const opcode = readByte(bank | pc) & 0xff;
  const spec = WDC65816_OPCODES[opcode]!;
  const opLen = operandLength(spec.mode, m8, x8);
  const bytes: number[] = [opcode];
  for (let i = 1; i <= opLen; i++) {
    bytes.push(readByte(bank | ((pc + i) & 0xffff)) & 0xff);
  }
  const b1 = bytes[1] ?? 0;
  const b2 = bytes[2] ?? 0;
  const b3 = bytes[3] ?? 0;
  const w16 = b1 | (b2 << 8);
  const w24 = b1 | (b2 << 8) | (b3 << 16);
  let operand = '';
  switch (spec.mode) {
    case 'imp':
      operand = '';
      break;
    case 'acc':
      operand = 'A';
      break;
    case 'imm8':
      operand = `#$${hex(b1, 2)}`;
      break;
    case 'imm16':
      operand = `#$${hex(w16, 4)}`;
      break;
    case 'immM':
      operand = m8 ? `#$${hex(b1, 2)}` : `#$${hex(w16, 4)}`;
      break;
    case 'immX':
      operand = x8 ? `#$${hex(b1, 2)}` : `#$${hex(w16, 4)}`;
      break;
    case 'rel8': {
      const target = (pc + 2 + ((b1 << 24) >> 24)) & 0xffff;
      operand = `$${hex(target, 4)}`;
      break;
    }
    case 'rel16': {
      const target = (pc + 3 + ((w16 << 16) >> 16)) & 0xffff;
      operand = `$${hex(target, 4)}`;
      break;
    }
    case 'dp':
      operand = `$${hex(b1, 2)}`;
      break;
    case 'dpX':
      operand = `$${hex(b1, 2)},X`;
      break;
    case 'dpY':
      operand = `$${hex(b1, 2)},Y`;
      break;
    case 'dpInd':
      operand = `($${hex(b1, 2)})`;
      break;
    case 'dpIndX':
      operand = `($${hex(b1, 2)},X)`;
      break;
    case 'dpIndY':
      operand = `($${hex(b1, 2)}),Y`;
      break;
    case 'dpIndLong':
      operand = `[$${hex(b1, 2)}]`;
      break;
    case 'dpIndLongY':
      operand = `[$${hex(b1, 2)}],Y`;
      break;
    case 'sr':
      operand = `$${hex(b1, 2)},S`;
      break;
    case 'srIndY':
      operand = `($${hex(b1, 2)},S),Y`;
      break;
    case 'abs':
      operand = `$${hex(w16, 4)}`;
      break;
    case 'absX':
      operand = `$${hex(w16, 4)},X`;
      break;
    case 'absY':
      operand = `$${hex(w16, 4)},Y`;
      break;
    case 'absInd':
      operand = `($${hex(w16, 4)})`;
      break;
    case 'absIndX':
      operand = `($${hex(w16, 4)},X)`;
      break;
    case 'absIndLong':
      operand = `[$${hex(w16, 4)}]`;
      break;
    case 'long':
      operand = `$${hex(w24, 6)}`;
      break;
    case 'longX':
      operand = `$${hex(w24, 6)},X`;
      break;
    case 'bm':
      operand = `$${hex(b1, 2)},$${hex(b2, 2)}`;
      break;
  }
  return {
    address: (bank | pc) >>> 0,
    flagsMX: (m8 ? 2 : 0) | (x8 ? 1 : 0),
    opcode,
    bytes,
    mnemonic: spec.mnemonic,
    mode: spec.mode,
    text: operand ? `${spec.mnemonic} ${operand}` : spec.mnemonic,
    cycles: spec.cycles + (!m8 && isMWidthOp(spec.mnemonic) ? 1 : 0),
  };
}

function isMWidthOp(mnemonic: string): boolean {
  return (
    mnemonic === 'LDA' ||
    mnemonic === 'STA' ||
    mnemonic === 'STZ' ||
    mnemonic === 'ORA' ||
    mnemonic === 'AND' ||
    mnemonic === 'EOR' ||
    mnemonic === 'ADC' ||
    mnemonic === 'SBC' ||
    mnemonic === 'CMP' ||
    mnemonic === 'BIT' ||
    mnemonic === 'TSB' ||
    mnemonic === 'TRB' ||
    mnemonic === 'ASL' ||
    mnemonic === 'LSR' ||
    mnemonic === 'ROL' ||
    mnemonic === 'ROR' ||
    mnemonic === 'INC' ||
    mnemonic === 'DEC'
  );
}

/** Direct execution of one WDC 65C816 instruction for build-time original recovery. */
export function executeWdc65816(s: Wdc65816Machine): void {
  if (s.stopped) {
    s.cycles += 2;
    return;
  }
  if (s.waiting) {
    s.cycles += 2;
    return;
  }
  const opcode = s.fetch8();
  s.instructions++;
  const spec = WDC65816_OPCODES[opcode]!;
  const m8 = s.m8;
  const x8 = s.x8;
  s.cycles += spec.cycles + (!m8 && isMWidthOp(spec.mnemonic) ? 1 : 0);

  const addr = (): number => {
    switch (spec.mode) {
      case 'dp':
        return s.dp(s.fetch8());
      case 'dpX':
        return s.dpX(s.fetch8());
      case 'dpY':
        return s.dpY(s.fetch8());
      case 'dpInd':
        return s.dpInd(s.fetch8());
      case 'dpIndX':
        return s.dpIndX(s.fetch8());
      case 'dpIndY':
        return s.dpIndY(s.fetch8());
      case 'dpIndLong':
        return s.dpIndLong(s.fetch8());
      case 'dpIndLongY':
        return s.dpIndLongY(s.fetch8());
      case 'sr':
        return s.sr(s.fetch8());
      case 'srIndY':
        return s.srIndY(s.fetch8());
      case 'abs':
        return s.abs(s.fetch16());
      case 'absX':
        return s.absX(s.fetch16());
      case 'absY':
        return s.absY(s.fetch16());
      case 'long':
        return s.fetch24();
      case 'longX':
        return s.longX(s.fetch24());
      default:
        return 0;
    }
  };

  switch (spec.mnemonic) {
    case 'LDA':
      s.lda(spec.mode === 'immM' ? (m8 ? s.fetch8() : s.fetch16()) : s.readM(addr()));
      return;
    case 'LDX':
      s.ldx(spec.mode === 'immX' ? (x8 ? s.fetch8() : s.fetch16()) : s.readX(addr()));
      return;
    case 'LDY':
      s.ldy(spec.mode === 'immX' ? (x8 ? s.fetch8() : s.fetch16()) : s.readX(addr()));
      return;
    case 'STA':
      s.writeM(addr(), s.a);
      return;
    case 'STX':
      s.writeX(addr(), s.x);
      return;
    case 'STY':
      s.writeX(addr(), s.y);
      return;
    case 'STZ':
      s.writeM(addr(), 0);
      return;
    case 'ORA':
      s.ora(spec.mode === 'immM' ? (m8 ? s.fetch8() : s.fetch16()) : s.readM(addr()));
      return;
    case 'AND':
      s.and(spec.mode === 'immM' ? (m8 ? s.fetch8() : s.fetch16()) : s.readM(addr()));
      return;
    case 'EOR':
      s.eor(spec.mode === 'immM' ? (m8 ? s.fetch8() : s.fetch16()) : s.readM(addr()));
      return;
    case 'ADC':
      s.adc(spec.mode === 'immM' ? (m8 ? s.fetch8() : s.fetch16()) : s.readM(addr()));
      return;
    case 'SBC':
      s.sbc(spec.mode === 'immM' ? (m8 ? s.fetch8() : s.fetch16()) : s.readM(addr()));
      return;
    case 'CMP':
      s.cmpM(s.a, spec.mode === 'immM' ? (m8 ? s.fetch8() : s.fetch16()) : s.readM(addr()));
      return;
    case 'CPX':
      s.cmpX(s.x, spec.mode === 'immX' ? (x8 ? s.fetch8() : s.fetch16()) : s.readX(addr()));
      return;
    case 'CPY':
      s.cmpX(s.y, spec.mode === 'immX' ? (x8 ? s.fetch8() : s.fetch16()) : s.readX(addr()));
      return;
    case 'BIT':
      if (spec.mode === 'immM') {
        s.bit(m8 ? s.fetch8() : s.fetch16(), true);
      } else {
        s.bit(s.readM(addr()), false);
      }
      return;
    case 'TSB':
      s.tsb(addr());
      return;
    case 'TRB':
      s.trb(addr());
      return;
    case 'ASL':
      if (spec.mode === 'acc') {
        s.a = m8 ? (s.a & 0xff00) | s.aslVal(s.a) : s.aslVal(s.a);
      } else {
        const a = addr();
        s.writeM(a, s.aslVal(s.readM(a)));
      }
      return;
    case 'LSR':
      if (spec.mode === 'acc') {
        s.a = m8 ? (s.a & 0xff00) | s.lsrVal(s.a) : s.lsrVal(s.a);
      } else {
        const a = addr();
        s.writeM(a, s.lsrVal(s.readM(a)));
      }
      return;
    case 'ROL':
      if (spec.mode === 'acc') {
        s.a = m8 ? (s.a & 0xff00) | s.rolVal(s.a) : s.rolVal(s.a);
      } else {
        const a = addr();
        s.writeM(a, s.rolVal(s.readM(a)));
      }
      return;
    case 'ROR':
      if (spec.mode === 'acc') {
        s.a = m8 ? (s.a & 0xff00) | s.rorVal(s.a) : s.rorVal(s.a);
      } else {
        const a = addr();
        s.writeM(a, s.rorVal(s.readM(a)));
      }
      return;
    case 'INC':
      if (spec.mode === 'acc') {
        s.a = m8 ? (s.a & 0xff00) | s.incVal(s.a) : s.incVal(s.a);
      } else {
        const a = addr();
        s.writeM(a, s.incVal(s.readM(a)));
      }
      return;
    case 'DEC':
      if (spec.mode === 'acc') {
        s.a = m8 ? (s.a & 0xff00) | s.decVal(s.a) : s.decVal(s.a);
      } else {
        const a = addr();
        s.writeM(a, s.decVal(s.readM(a)));
      }
      return;
    case 'INX':
      s.x = x8 ? s.setNZ8(s.x + 1) : s.setNZ16(s.x + 1);
      return;
    case 'DEX':
      s.x = x8 ? s.setNZ8(s.x - 1) : s.setNZ16(s.x - 1);
      return;
    case 'INY':
      s.y = x8 ? s.setNZ8(s.y + 1) : s.setNZ16(s.y + 1);
      return;
    case 'DEY':
      s.y = x8 ? s.setNZ8(s.y - 1) : s.setNZ16(s.y - 1);
      return;
    case 'TAX':
      s.x = x8 ? s.setNZ8(s.a) : s.setNZ16(s.a);
      return;
    case 'TAY':
      s.y = x8 ? s.setNZ8(s.a) : s.setNZ16(s.a);
      return;
    case 'TXA':
      s.a = m8 ? (s.a & 0xff00) | s.setNZ8(s.x) : s.setNZ16(s.x);
      return;
    case 'TYA':
      s.a = m8 ? (s.a & 0xff00) | s.setNZ8(s.y) : s.setNZ16(s.y);
      return;
    case 'TXY':
      s.y = x8 ? s.setNZ8(s.x) : s.setNZ16(s.x);
      return;
    case 'TYX':
      s.x = x8 ? s.setNZ8(s.y) : s.setNZ16(s.y);
      return;
    case 'TSX':
      s.x = x8 ? s.setNZ8(s.s) : s.setNZ16(s.s);
      return;
    case 'TXS':
      s.s = s.e ? 0x0100 | (s.x & 0xff) : s.x & 0xffff;
      return;
    case 'TCD':
      s.d = s.setNZ16(s.a);
      return;
    case 'TDC':
      s.a = s.setNZ16(s.d);
      return;
    case 'TCS':
      s.s = s.e ? 0x0100 | (s.a & 0xff) : s.a & 0xffff;
      return;
    case 'TSC':
      s.a = s.setNZ16(s.s);
      return;
    case 'XBA': {
      const lo = (s.a >>> 8) & 0xff;
      const hi = s.a & 0xff;
      s.a = (hi << 8) | s.setNZ8(lo);
      return;
    }
    case 'XCE': {
      const oldC = (s.p & FLAG_C) !== 0;
      const oldE = s.e;
      s.e = oldC;
      s.setCarry(oldE);
      if (s.e) {
        s.p |= FLAG_M | FLAG_X;
        s.x &= 0xff;
        s.y &= 0xff;
        s.s = 0x0100 | (s.s & 0xff);
      }
      return;
    }
    case 'CLC':
      s.p &= ~FLAG_C;
      return;
    case 'SEC':
      s.p |= FLAG_C;
      return;
    case 'CLI':
      s.p &= ~FLAG_I;
      return;
    case 'SEI':
      s.p |= FLAG_I;
      return;
    case 'CLV':
      s.p &= ~FLAG_V;
      return;
    case 'CLD':
      s.p &= ~FLAG_D;
      return;
    case 'SED':
      s.p |= FLAG_D;
      return;
    case 'REP':
      s.setP(s.p & ~s.fetch8());
      return;
    case 'SEP':
      s.setP(s.p | s.fetch8());
      return;
    case 'PHA':
      if (m8) {
        s.push8(s.a);
      } else {
        s.push16(s.a);
      }
      return;
    case 'PLA':
      if (m8) {
        s.a = (s.a & 0xff00) | s.setNZ8(s.pull8());
      } else {
        s.a = s.setNZ16(s.pull16());
      }
      return;
    case 'PHX':
      if (x8) {
        s.push8(s.x);
      } else {
        s.push16(s.x);
      }
      return;
    case 'PLX':
      s.x = x8 ? s.setNZ8(s.pull8()) : s.setNZ16(s.pull16());
      return;
    case 'PHY':
      if (x8) {
        s.push8(s.y);
      } else {
        s.push16(s.y);
      }
      return;
    case 'PLY':
      s.y = x8 ? s.setNZ8(s.pull8()) : s.setNZ16(s.pull16());
      return;
    case 'PHP':
      s.push8(s.p);
      return;
    case 'PLP':
      s.setP(s.pull8());
      return;
    case 'PHD':
      s.push16(s.d);
      return;
    case 'PLD':
      s.d = s.setNZ16(s.pull16());
      return;
    case 'PHB':
      s.push8(s.dbr);
      return;
    case 'PLB':
      s.dbr = s.setNZ8(s.pull8());
      return;
    case 'PHK':
      s.push8(s.pbr);
      return;
    case 'PEA':
      s.push16(s.fetch16());
      return;
    case 'PEI':
      s.push16(s.read16Dp(s.dp(s.fetch8())));
      return;
    case 'PER': {
      const rel = s.fetch16();
      s.push16((s.pc + ((rel << 16) >> 16)) & 0xffff);
      return;
    }
    case 'BPL':
      s.branch8((s.p & FLAG_N) === 0, s.fetch8());
      return;
    case 'BMI':
      s.branch8((s.p & FLAG_N) !== 0, s.fetch8());
      return;
    case 'BVC':
      s.branch8((s.p & FLAG_V) === 0, s.fetch8());
      return;
    case 'BVS':
      s.branch8((s.p & FLAG_V) !== 0, s.fetch8());
      return;
    case 'BCC':
      s.branch8((s.p & FLAG_C) === 0, s.fetch8());
      return;
    case 'BCS':
      s.branch8((s.p & FLAG_C) !== 0, s.fetch8());
      return;
    case 'BNE':
      s.branch8((s.p & FLAG_Z) === 0, s.fetch8());
      return;
    case 'BEQ':
      s.branch8((s.p & FLAG_Z) !== 0, s.fetch8());
      return;
    case 'BRA':
      s.branch8(true, s.fetch8());
      return;
    case 'BRL':
      s.branch16(s.fetch16());
      return;
    case 'JMP':
      if (spec.mode === 'abs') {
        s.pc = s.fetch16();
      } else if (spec.mode === 'absInd') {
        s.pc = s.read16Dp(s.fetch16());
      } else {
        // absIndX uses PBR!
        const base = (s.fetch16() + s.x) & 0xffff;
        s.pc = s.read16BankWrap(s.pbr, base);
      }
      return;
    case 'JML':
      if (spec.mode === 'long') {
        const target = s.fetch24();
        s.pc = target & 0xffff;
        s.pbr = (target >>> 16) & 0xff;
      } else {
        const ptr = s.fetch16();
        const target = s.read24Dp(ptr);
        s.pc = target & 0xffff;
        s.pbr = (target >>> 16) & 0xff;
      }
      return;
    case 'JSR':
      if (spec.mode === 'abs') {
        const target = s.fetch16();
        s.push16((s.pc - 1) & 0xffff);
        s.pc = target;
      } else {
        // absIndX uses PBR!
        const base = (s.fetch16() + s.x) & 0xffff;
        s.push16((s.pc - 1) & 0xffff);
        s.pc = s.read16BankWrap(s.pbr, base);
      }
      return;
    case 'JSL': {
      const target = s.fetch24();
      s.push8(s.pbr);
      s.push16((s.pc - 1) & 0xffff);
      s.pc = target & 0xffff;
      s.pbr = (target >>> 16) & 0xff;
      return;
    }
    case 'RTS':
      s.pc = (s.pull16() + 1) & 0xffff;
      return;
    case 'RTL': {
      const lo = s.pull8();
      const hi = s.pull8();
      s.pbr = s.pull8();
      s.pc = ((lo | (hi << 8)) + 1) & 0xffff;
      return;
    }
    case 'RTI':
      s.setP(s.pull8());
      s.pc = s.pull16();
      if (!s.e) {
        s.pbr = s.pull8();
      }
      return;
    case 'BRK':
      s.fetch8();
      s.triggerSoftwareInterrupt(false);
      return;
    case 'COP':
      s.fetch8();
      s.triggerSoftwareInterrupt(true);
      return;
    case 'MVN': {
      const dst = s.fetch8();
      const src = s.fetch8();
      s.blockMove(dst, src, 1);
      return;
    }
    case 'MVP': {
      const dst = s.fetch8();
      const src = s.fetch8();
      s.blockMove(dst, src, -1);
      return;
    }
    case 'NOP':
      return;
    case 'WDM':
      s.fetch8();
      return;
    case 'WAI':
      s.waiting = true;
      return;
    case 'STP':
      s.stopped = true;
      return;
  }
}

/** Generates the static JS/TS body statements for one decoded 65C816 opcode,
 * adapting 8/16-bit M/X widths via `s.m8`/`s.x8` so one static function covers
 * all M/X modes at that address. */
export function emitWdc65816Body(inst: Wdc65816Instruction): string {
  const baseCycles = WDC65816_OPCODES[inst.opcode]!.cycles;
  const cycleExpr = isMWidthOp(inst.mnemonic)
    ? `s.cycles += s.m8 ? ${baseCycles} : ${baseCycles + 1};`
    : `s.cycles += ${baseCycles};`;
  const lines: string[] = [cycleExpr];

  const addrExpr = (): string => {
    switch (inst.mode) {
      case 'dp':
        return 's.dp(s.fetch8())';
      case 'dpX':
        return 's.dpX(s.fetch8())';
      case 'dpY':
        return 's.dpY(s.fetch8())';
      case 'dpInd':
        return 's.dpInd(s.fetch8())';
      case 'dpIndX':
        return 's.dpIndX(s.fetch8())';
      case 'dpIndY':
        return 's.dpIndY(s.fetch8())';
      case 'dpIndLong':
        return 's.dpIndLong(s.fetch8())';
      case 'dpIndLongY':
        return 's.dpIndLongY(s.fetch8())';
      case 'sr':
        return 's.sr(s.fetch8())';
      case 'srIndY':
        return 's.srIndY(s.fetch8())';
      case 'abs':
        return 's.abs(s.fetch16())';
      case 'absX':
        return 's.absX(s.fetch16())';
      case 'absY':
        return 's.absY(s.fetch16())';
      case 'long':
        return 's.fetch24()';
      case 'longX':
        return 's.longX(s.fetch24())';
      default:
        return '0';
    }
  };

  const readMExpr = (): string =>
    inst.mode === 'immM' ? '(s.m8 ? s.fetch8() : s.fetch16())' : `s.readM(${addrExpr()})`;
  const readXExpr = (): string =>
    inst.mode === 'immX' ? '(s.x8 ? s.fetch8() : s.fetch16())' : `s.readX(${addrExpr()})`;

  switch (inst.mnemonic) {
    case 'LDA':
      lines.push(`s.lda(${readMExpr()});`);
      break;
    case 'LDX':
      lines.push(`s.ldx(${readXExpr()});`);
      break;
    case 'LDY':
      lines.push(`s.ldy(${readXExpr()});`);
      break;
    case 'STA':
      lines.push(`s.writeM(${addrExpr()}, s.a);`);
      break;
    case 'STX':
      lines.push(`s.writeX(${addrExpr()}, s.x);`);
      break;
    case 'STY':
      lines.push(`s.writeX(${addrExpr()}, s.y);`);
      break;
    case 'STZ':
      lines.push(`s.writeM(${addrExpr()}, 0);`);
      break;
    case 'ORA':
      lines.push(`s.ora(${readMExpr()});`);
      break;
    case 'AND':
      lines.push(`s.and(${readMExpr()});`);
      break;
    case 'EOR':
      lines.push(`s.eor(${readMExpr()});`);
      break;
    case 'ADC':
      lines.push(`s.adc(${readMExpr()});`);
      break;
    case 'SBC':
      lines.push(`s.sbc(${readMExpr()});`);
      break;
    case 'CMP':
      lines.push(`s.cmpM(s.a, ${readMExpr()});`);
      break;
    case 'CPX':
      lines.push(`s.cmpX(s.x, ${readXExpr()});`);
      break;
    case 'CPY':
      lines.push(`s.cmpX(s.y, ${readXExpr()});`);
      break;
    case 'BIT':
      if (inst.mode === 'immM') {
        lines.push('s.bit(s.m8 ? s.fetch8() : s.fetch16(), true);');
      } else {
        lines.push(`s.bit(s.readM(${addrExpr()}), false);`);
      }
      break;
    case 'TSB':
      lines.push(`s.tsb(${addrExpr()});`);
      break;
    case 'TRB':
      lines.push(`s.trb(${addrExpr()});`);
      break;
    case 'ASL':
    case 'LSR':
    case 'ROL':
    case 'ROR':
    case 'INC':
    case 'DEC': {
      const fn = `${inst.mnemonic.toLowerCase()}Val`;
      if (inst.mode === 'acc') {
        lines.push(`s.a = s.m8 ? (s.a & 0xff00) | s.${fn}(s.a) : s.${fn}(s.a);`);
      } else {
        lines.push(`{ const a = ${addrExpr()}; s.writeM(a, s.${fn}(s.readM(a))); }`);
      }
      break;
    }
    case 'INX':
      lines.push('s.x = s.x8 ? s.setNZ8(s.x + 1) : s.setNZ16(s.x + 1);');
      break;
    case 'DEX':
      lines.push('s.x = s.x8 ? s.setNZ8(s.x - 1) : s.setNZ16(s.x - 1);');
      break;
    case 'INY':
      lines.push('s.y = s.x8 ? s.setNZ8(s.y + 1) : s.setNZ16(s.y + 1);');
      break;
    case 'DEY':
      lines.push('s.y = s.x8 ? s.setNZ8(s.y - 1) : s.setNZ16(s.y - 1);');
      break;
    case 'TAX':
      lines.push('s.x = s.x8 ? s.setNZ8(s.a) : s.setNZ16(s.a);');
      break;
    case 'TAY':
      lines.push('s.y = s.x8 ? s.setNZ8(s.a) : s.setNZ16(s.a);');
      break;
    case 'TXA':
      lines.push('s.a = s.m8 ? (s.a & 0xff00) | s.setNZ8(s.x) : s.setNZ16(s.x);');
      break;
    case 'TYA':
      lines.push('s.a = s.m8 ? (s.a & 0xff00) | s.setNZ8(s.y) : s.setNZ16(s.y);');
      break;
    case 'TXY':
      lines.push('s.y = s.x8 ? s.setNZ8(s.x) : s.setNZ16(s.x);');
      break;
    case 'TYX':
      lines.push('s.x = s.x8 ? s.setNZ8(s.y) : s.setNZ16(s.y);');
      break;
    case 'TSX':
      lines.push('s.x = s.x8 ? s.setNZ8(s.s) : s.setNZ16(s.s);');
      break;
    case 'TXS':
      lines.push('s.s = s.e ? 0x0100 | (s.x & 0xff) : s.x & 0xffff;');
      break;
    case 'TCD':
      lines.push('s.d = s.setNZ16(s.a);');
      break;
    case 'TDC':
      lines.push('s.a = s.setNZ16(s.d);');
      break;
    case 'TCS':
      lines.push('s.s = s.e ? 0x0100 | (s.a & 0xff) : s.a & 0xffff;');
      break;
    case 'TSC':
      lines.push('s.a = s.setNZ16(s.s);');
      break;
    case 'XBA':
      lines.push('s.a = ((s.a & 0xff) << 8) | s.setNZ8((s.a >>> 8) & 0xff);');
      break;
    case 'XCE':
      lines.push(
        '{ const c = (s.p & 1) !== 0, e = s.e; s.e = c; s.setCarry(e); if (s.e) { s.p |= 0x30; s.x &= 0xff; s.y &= 0xff; s.s = 0x0100 | (s.s & 0xff); } }',
      );
      break;
    case 'CLC':
      lines.push('s.p &= ~1;');
      break;
    case 'SEC':
      lines.push('s.p |= 1;');
      break;
    case 'CLI':
      lines.push('s.p &= ~4;');
      break;
    case 'SEI':
      lines.push('s.p |= 4;');
      break;
    case 'CLV':
      lines.push('s.p &= ~0x40;');
      break;
    case 'CLD':
      lines.push('s.p &= ~8;');
      break;
    case 'SED':
      lines.push('s.p |= 8;');
      break;
    case 'REP':
      lines.push('s.setP(s.p & ~s.fetch8());');
      break;
    case 'SEP':
      lines.push('s.setP(s.p | s.fetch8());');
      break;
    case 'PHA':
      lines.push('if (s.m8) s.push8(s.a); else s.push16(s.a);');
      break;
    case 'PLA':
      lines.push(
        'if (s.m8) s.a = (s.a & 0xff00) | s.setNZ8(s.pull8()); else s.a = s.setNZ16(s.pull16());',
      );
      break;
    case 'PHX':
      lines.push('if (s.x8) s.push8(s.x); else s.push16(s.x);');
      break;
    case 'PLX':
      lines.push('s.x = s.x8 ? s.setNZ8(s.pull8()) : s.setNZ16(s.pull16());');
      break;
    case 'PHY':
      lines.push('if (s.x8) s.push8(s.y); else s.push16(s.y);');
      break;
    case 'PLY':
      lines.push('s.y = s.x8 ? s.setNZ8(s.pull8()) : s.setNZ16(s.pull16());');
      break;
    case 'PHP':
      lines.push('s.push8(s.p);');
      break;
    case 'PLP':
      lines.push('s.setP(s.pull8());');
      break;
    case 'PHD':
      lines.push('s.push16(s.d);');
      break;
    case 'PLD':
      lines.push('s.d = s.setNZ16(s.pull16());');
      break;
    case 'PHB':
      lines.push('s.push8(s.dbr);');
      break;
    case 'PLB':
      lines.push('s.dbr = s.setNZ8(s.pull8());');
      break;
    case 'PHK':
      lines.push('s.push8(s.pbr);');
      break;
    case 'PEA':
      lines.push('s.push16(s.fetch16());');
      break;
    case 'PEI':
      lines.push('s.push16(s.read16Dp(s.dp(s.fetch8())));');
      break;
    case 'PER':
      lines.push('{ const r = s.fetch16(); s.push16((s.pc + ((r << 16) >> 16)) & 0xffff); }');
      break;
    case 'BPL':
      lines.push('s.branch8((s.p & 0x80) === 0, s.fetch8());');
      break;
    case 'BMI':
      lines.push('s.branch8((s.p & 0x80) !== 0, s.fetch8());');
      break;
    case 'BVC':
      lines.push('s.branch8((s.p & 0x40) === 0, s.fetch8());');
      break;
    case 'BVS':
      lines.push('s.branch8((s.p & 0x40) !== 0, s.fetch8());');
      break;
    case 'BCC':
      lines.push('s.branch8((s.p & 1) === 0, s.fetch8());');
      break;
    case 'BCS':
      lines.push('s.branch8((s.p & 1) !== 0, s.fetch8());');
      break;
    case 'BNE':
      lines.push('s.branch8((s.p & 2) === 0, s.fetch8());');
      break;
    case 'BEQ':
      lines.push('s.branch8((s.p & 2) !== 0, s.fetch8());');
      break;
    case 'BRA':
      lines.push('s.branch8(true, s.fetch8());');
      break;
    case 'BRL':
      lines.push('s.branch16(s.fetch16());');
      break;
    case 'JMP':
      if (inst.mode === 'abs') {
        lines.push('s.pc = s.fetch16();');
      } else if (inst.mode === 'absInd') {
        lines.push('s.pc = s.read16Dp(s.fetch16());');
      } else {
        lines.push('s.pc = s.read16BankWrap(s.pbr, (s.fetch16() + s.x) & 0xffff);');
      }
      break;
    case 'JML':
      if (inst.mode === 'long') {
        lines.push('{ const t = s.fetch24(); s.pc = t & 0xffff; s.pbr = (t >>> 16) & 0xff; }');
      } else {
        lines.push(
          '{ const t = s.read24Dp(s.fetch16()); s.pc = t & 0xffff; s.pbr = (t >>> 16) & 0xff; }',
        );
      }
      break;
    case 'JSR':
      if (inst.mode === 'abs') {
        lines.push('{ const t = s.fetch16(); s.push16((s.pc - 1) & 0xffff); s.pc = t; }');
      } else {
        lines.push(
          '{ const b = (s.fetch16() + s.x) & 0xffff; s.push16((s.pc - 1) & 0xffff); s.pc = s.read16BankWrap(s.pbr, b); }',
        );
      }
      break;
    case 'JSL':
      lines.push(
        '{ const t = s.fetch24(); s.push8(s.pbr); s.push16((s.pc - 1) & 0xffff); s.pc = t & 0xffff; s.pbr = (t >>> 16) & 0xff; }',
      );
      break;
    case 'RTS':
      lines.push('s.pc = (s.pull16() + 1) & 0xffff;');
      break;
    case 'RTL':
      lines.push(
        '{ const lo = s.pull8(), hi = s.pull8(); s.pbr = s.pull8(); s.pc = ((lo | (hi << 8)) + 1) & 0xffff; }',
      );
      break;
    case 'RTI':
      lines.push('s.setP(s.pull8()); s.pc = s.pull16(); if (!s.e) s.pbr = s.pull8();');
      break;
    case 'BRK':
      lines.push('s.fetch8(); s.triggerSoftwareInterrupt(false);');
      break;
    case 'COP':
      lines.push('s.fetch8(); s.triggerSoftwareInterrupt(true);');
      break;
    case 'MVN':
      lines.push('{ const d = s.fetch8(), src = s.fetch8(); s.blockMove(d, src, 1); }');
      break;
    case 'MVP':
      lines.push('{ const d = s.fetch8(), src = s.fetch8(); s.blockMove(d, src, -1); }');
      break;
    case 'NOP':
      break;
    case 'WDM':
      lines.push('s.fetch8();');
      break;
    case 'WAI':
      lines.push('s.waiting = true;');
      break;
    case 'STP':
      lines.push('s.stopped = true;');
      break;
  }
  return lines.join(' ');
}

export interface LiftedWdc65816Pages {
  readonly files: ReadonlyMap<string, string>;
  readonly count: number;
}

/** Lowers recovered WDC 65C816 instructions into static 4 KiB page modules with
 * guarded address/opcode dispatch — no runtime interpreter in the browser. */
export function liftWdc65816Pages(
  instructions: readonly Wdc65816Instruction[],
): LiftedWdc65816Pages {
  const byPage = new Map<number, Map<number, Wdc65816Instruction[]>>();
  for (const inst of instructions) {
    const page = inst.address >>> 12;
    let map = byPage.get(page);
    if (!map) {
      map = new Map();
      byPage.set(page, map);
    }
    const key = inst.address & 0xfff;
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    if (!list.some((existing) => existing.opcode === inst.opcode)) {
      list.push(inst);
    }
  }

  const files = new Map<string, string>();
  const sortedPages = [...byPage.keys()].sort((a, b) => a - b);
  const importsJs: string[] = [];
  const importsTs: string[] = [];
  const entries: string[] = [];

  for (const page of sortedPages) {
    const name = hex(page << 12, 6).toLowerCase();
    const map = byPage.get(page)!;
    const cases: string[] = [];
    for (const key of [...map.keys()].sort((a, b) => a - b)) {
      const variants = map.get(key)!;
      if (variants.length === 1) {
        const inst = variants[0]!;
        cases.push(
          `    case ${key}: /* $${hex(inst.address, 6)} ${inst.text} */ s.begin(${inst.address}, ${inst.opcode}); ${emitWdc65816Body(inst)} return;`,
        );
      } else {
        const branches = variants
          .map(
            (inst) =>
              `if (op === ${inst.opcode}) { s.begin(${inst.address}, ${inst.opcode}); ${emitWdc65816Body(inst)} return; }`,
          )
          .join(' else ');
        cases.push(
          `    case ${key}: { const op = s.read(s.pc24); ${branches} s.gap('uncompiled-instruction', 'This 65C816 instruction variant was not included.'); } return;`,
        );
      }
    }
    const bodyJs = `export function step(s) {\n  switch (s.pc & 0xfff) {\n${cases.join('\n')}\n    default:\n      s.gap('uncompiled-instruction', 'This 65C816 instruction was not included in the static program.');\n  }\n}\n`;
    const bodyTs = `import type { Wdc65816Machine } from '../../../runtime/wdc65816.js';\nexport function step(s: Wdc65816Machine): void {\n  switch (s.pc & 0xfff) {\n${cases.join('\n')}\n    default:\n      s.gap('uncompiled-instruction', 'This 65C816 instruction was not included in the static program.');\n  }\n}\n`;
    files.set(`pages/${name}.js`, bodyJs);
    files.set(`pages/${name}.ts`, bodyTs);
    importsJs.push(`import { step as page_${name} } from './pages/${name}.js';`);
    importsTs.push(`import { step as page_${name} } from './pages/${name}.js';`);
    entries.push(`[${page}, page_${name}]`);
  }

  const dispatchJs = `// Generated from original WDC 65C816 instructions; address pages contain static functions.
export const architecture = 'wdc65816';
${importsJs.join('\n')}
const pages = new Map([${entries.join(',')}]);
let lastPage = -1, lastStep;
export function step(s) {
  if (s.stopped || s.waiting) { s.cycles += 2; return; }
  const index = s.pc24 >>> 12;
  let page = lastStep;
  if (index !== lastPage) { page = pages.get(index); lastPage = index; lastStep = page; }
  if (!page) {
    s.gap('uncompiled-instruction', 'This 65C816 source page was not included.');
  }
  page(s);
}
`;
  const dispatchTs = `// Generated from original WDC 65C816 instructions; address pages contain static functions.
import type { Wdc65816Machine } from '../../runtime/wdc65816.js';
export const architecture = 'wdc65816';
${importsTs.join('\n')}
const pages = new Map<number, (s: Wdc65816Machine) => void>([${entries.join(',')}]);
let lastPage = -1;
let lastStep: ((s: Wdc65816Machine) => void) | undefined;
export function step(s: Wdc65816Machine): void {
  if (s.stopped || s.waiting) { s.cycles += 2; return; }
  const index = s.pc24 >>> 12;
  let page = lastStep;
  if (index !== lastPage) { page = pages.get(index); lastPage = index; lastStep = page; }
  if (!page) {
    s.gap('uncompiled-instruction', 'This 65C816 source page was not included.');
  }
  page(s);
}
`;
  files.set('program.js', dispatchJs);
  files.set('program.ts', dispatchTs);
  return { files, count: instructions.length };
}
