import { lowerVr4300, type Vr4300Instruction } from './vr4300.js';

/**
 * Play tier: compiles recovered VR4300 instructions into basic-block
 * functions. The reference tier keeps one guarded function per instruction
 * for Learn, ROM Desk and verification; Play may run these blocks instead.
 *
 * A block runs straight-line from a branch target or fall-through address
 * up to and including the next branch and its delay slot. It checks every
 * original instruction word on entry and returns 0 without effects when any
 * word differs, so the reference functions run instead. Common integer
 * operations use exact 64-bit arithmetic on the register file's 32-bit
 * halves rather than BigInt. Loads and stores to KSEG0/KSEG1 RDRAM read and
 * write memory directly; every other access takes the reference path,
 * including its faults. Time is accounted once per block by the machine.
 *
 * Generated function signature: (s: Vr4300Machine, w: Int32Array registers
 * as low/high words on a little-endian host, m: DataView of RDRAM) → number
 * of instructions retired, or 0 when the block did not run.
 */

const maximumBlock = 64;
const stops = new Set(['ERET', 'SYSCALL', 'BREAK', 'TLBWI', 'TLBWR', 'TLBP', 'TLBR']);

function isBranch(mnemonic: string): boolean {
  return (mnemonic.startsWith('B') && mnemonic !== 'BREAK') || mnemonic.startsWith('J');
}

const hex = (value: number) => '0x' + (value >>> 0).toString(16);
/** Byte-swap a 32-bit big-endian instruction word for little-endian Int32Array guards. */
const bswap32 = (word: number) =>
  ((word & 0xff) << 24) |
  ((word & 0xff00) << 8) |
  ((word >>> 8) & 0xff00) |
  ((word >>> 24) & 0xff) |
  0;
const low = (r: number) => (r === 0 ? '0' : `w[${r * 2}]`);
const high = (r: number) => (r === 0 ? '0' : `w[${r * 2 + 1}]`);
const fpuWordSlot = (reg: number) =>
  (reg & 1) === 0 ? String(reg * 2) : `(st & 0x04000000 ? ${reg * 2} : ${(reg - 1) * 2 + 1})`;

const singleCompareCodes: Record<string, number> = {
  'C.F.S': 0,
  'C.UN.S': 1,
  'C.EQ.S': 2,
  'C.UEQ.S': 3,
  'C.OLT.S': 4,
  'C.ULT.S': 5,
  'C.OLE.S': 6,
  'C.ULE.S': 7,
  'C.SF.S': 8,
  'C.NGLE.S': 9,
  'C.SEQ.S': 10,
  'C.NGL.S': 11,
  'C.LT.S': 12,
  'C.NGE.S': 13,
  'C.LE.S': 14,
  'C.NGT.S': 15,
};

function set32(rd: number, expression: string): string {
  return rd === 0
    ? ''
    : `{ const v = (${expression}) | 0; w[${rd * 2}] = v; w[${rd * 2 + 1}] = v >> 31; }`;
}
function set64(rd: number, lowExpression: string, highExpression: string): string {
  return rd === 0
    ? ''
    : `{ const lo = ${lowExpression}, hi = ${highExpression}; w[${rd * 2}] = lo; w[${rd * 2 + 1}] = hi; }`;
}
function lessThan(
  aLow: string,
  aHigh: string,
  bLow: string,
  bHigh: string,
  signed: boolean,
): string {
  const highLess = signed ? `${aHigh} < ${bHigh}` : `(${aHigh} >>> 0) < (${bHigh} >>> 0)`;
  return `(${highLess} || (${aHigh} === ${bHigh} && (${aLow} >>> 0) < (${bLow} >>> 0)))`;
}
function add64(rd: number, aLow: string, aHigh: string, bLow: string, bHigh: string): string {
  return rd === 0
    ? ''
    : `{ const lo = (${aLow} >>> 0) + (${bLow} >>> 0), hi = (${aHigh} + ${bHigh} + (lo > 4294967295 ? 1 : 0)) | 0; w[${rd * 2}] = lo | 0; w[${rd * 2 + 1}] = hi; }`;
}
function subtract64(rd: number, aLow: string, aHigh: string, bLow: string, bHigh: string): string {
  return rd === 0
    ? ''
    : `{ const lo = (${aLow} >>> 0) - (${bLow} >>> 0), hi = (${aHigh} - ${bHigh} - (lo < 0 ? 1 : 0)) | 0; w[${rd * 2}] = lo | 0; w[${rd * 2 + 1}] = hi; }`;
}

const loads: Record<string, [number, string, boolean]> = {
  LB: [1, 'getInt8', true],
  LBU: [1, 'getUint8', false],
  LH: [2, 'getInt16', true],
  LHU: [2, 'getUint16', false],
  LW: [4, 'getInt32', true],
  LWU: [4, 'getUint32', false],
  LD: [8, '', true],
};
const stores: Record<string, [number, string]> = {
  SB: [1, 'setInt8'],
  SH: [2, 'setInt16'],
  SW: [4, 'setInt32'],
  SD: [8, ''],
};

/** Direct RDRAM access when the 64-bit effective address is a sign-extended
 * KSEG0/KSEG1 address inside installed RDRAM and naturally aligned. */
function memory(instruction: Vr4300Instruction, mark: string): string | undefined {
  const { mnemonic, rs, rt, signedImmediate } = instruction;
  const load = loads[mnemonic],
    store = stores[mnemonic];
  if (!load && !store) {
    return undefined;
  }
  const size = load ? load[0] : store![0];
  const condition =
    `${high(rs)} === (${low(rs)} >> 31) && a < -1073741824` +
    (size > 1 ? ` && (a & ${size - 1}) === 0` : '') +
    ` && (a & 0x1fffffff) + ${size} <= m.byteLength`;
  let fast: string;
  if (load) {
    const [, getter, signed] = load;
    if (rt === 0) {
      fast = '';
    } else if (size === 8) {
      fast = `w[${rt * 2 + 1}] = m.getInt32(p); w[${rt * 2}] = m.getInt32(p + 4);`;
    } else if (signed) {
      fast = `const v = m.${getter}(p); w[${rt * 2}] = v; w[${rt * 2 + 1}] = v >> 31;`;
    } else {
      fast = `w[${rt * 2}] = m.${getter}(p); w[${rt * 2 + 1}] = 0;`;
    }
  } else {
    const [, setter] = store!;
    fast =
      size === 8
        ? `m.setInt32(p, ${high(rt)}); m.setInt32(p + 4, ${low(rt)});`
        : `m.${setter}(p, ${low(rt)});`;
  }
  return `{ const a = ${low(rs)} + ${signedImmediate}; if (${condition}) { const p = a & 0x1fffffff; ${fast} } else { ${mark} ${lowerVr4300(instruction)} } }`;
}

/** Inline lowering for operations that cannot fault. */
function pure(instruction: Vr4300Instruction): string | undefined {
  const { mnemonic, rs, rt, rd, shift, immediate, signedImmediate } = instruction;
  const signHigh = signedImmediate < 0 ? '-1' : '0';
  switch (mnemonic) {
    case 'NOP':
    case 'SYNC':
      return '';
    case 'LUI':
      return set32(rt, String((immediate << 16) | 0));
    case 'ADDIU':
      return set32(rt, `${low(rs)} + ${signedImmediate}`);
    case 'ADDU':
      return set32(rd, `${low(rs)} + ${low(rt)}`);
    case 'SUBU':
      return set32(rd, `${low(rs)} - ${low(rt)}`);
    case 'SLL':
      return set32(rd, `${low(rt)} << ${shift}`);
    case 'SRL':
      return set32(rd, `${low(rt)} >>> ${shift}`);
    case 'SRA':
      return set32(rd, `${low(rt)} >> ${shift}`);
    case 'SLLV':
      return set32(rd, `${low(rt)} << (${low(rs)} & 31)`);
    case 'SRLV':
      return set32(rd, `${low(rt)} >>> (${low(rs)} & 31)`);
    case 'SRAV':
      return set32(rd, `${low(rt)} >> (${low(rs)} & 31)`);
    case 'OR':
      return set64(rd, `${low(rs)} | ${low(rt)}`, `${high(rs)} | ${high(rt)}`);
    case 'AND':
      return set64(rd, `${low(rs)} & ${low(rt)}`, `${high(rs)} & ${high(rt)}`);
    case 'XOR':
      return set64(rd, `${low(rs)} ^ ${low(rt)}`, `${high(rs)} ^ ${high(rt)}`);
    case 'NOR':
      return set64(rd, `~(${low(rs)} | ${low(rt)})`, `~(${high(rs)} | ${high(rt)})`);
    case 'ANDI':
      return set64(rt, `${low(rs)} & ${immediate}`, '0');
    case 'ORI':
      return set64(rt, `${low(rs)} | ${immediate}`, high(rs));
    case 'XORI':
      return set64(rt, `${low(rs)} ^ ${immediate}`, high(rs));
    case 'SLT':
      return set64(rd, `${lessThan(low(rs), high(rs), low(rt), high(rt), true)} ? 1 : 0`, '0');
    case 'SLTU':
      return set64(rd, `${lessThan(low(rs), high(rs), low(rt), high(rt), false)} ? 1 : 0`, '0');
    case 'SLTI':
      return set64(
        rt,
        `${lessThan(low(rs), high(rs), String(signedImmediate), signHigh, true)} ? 1 : 0`,
        '0',
      );
    case 'SLTIU':
      return set64(
        rt,
        `${lessThan(low(rs), high(rs), String(signedImmediate), signHigh, false)} ? 1 : 0`,
        '0',
      );
    case 'DADDIU':
      return add64(rt, low(rs), high(rs), String(signedImmediate), signHigh);
    case 'DADDU':
      return add64(rd, low(rs), high(rs), low(rt), high(rt));
    case 'DSUBU':
      return subtract64(rd, low(rs), high(rs), low(rt), high(rt));
    case 'DSLL':
      return shift === 0
        ? set64(rd, low(rt), high(rt))
        : set64(
            rd,
            `${low(rt)} << ${shift}`,
            `(${high(rt)} << ${shift}) | (${low(rt)} >>> ${32 - shift})`,
          );
    case 'DSRL':
      return shift === 0
        ? set64(rd, low(rt), high(rt))
        : set64(
            rd,
            `(${low(rt)} >>> ${shift}) | (${high(rt)} << ${32 - shift})`,
            `${high(rt)} >>> ${shift}`,
          );
    case 'DSRA':
      return shift === 0
        ? set64(rd, low(rt), high(rt))
        : set64(
            rd,
            `(${low(rt)} >>> ${shift}) | (${high(rt)} << ${32 - shift})`,
            `${high(rt)} >> ${shift}`,
          );
    case 'DSLL32':
      return set64(rd, '0', `${low(rt)} << ${shift}`);
    case 'DSRL32':
      return set64(rd, `${high(rt)} >>> ${shift}`, '0');
    case 'DSRA32':
      return set64(rd, `${high(rt)} >> ${shift}`, `${high(rt)} >> 31`);
  }
  return undefined;
}

/** ADDI and ADD trap on signed 32-bit overflow. The sum is computed inline
 * and only an overflow takes the reference lowering, which raises the
 * exception exactly as the per-instruction path does. */
function trappingAdd(instruction: Vr4300Instruction, mark: string): string | undefined {
  const { mnemonic, rs, rt, rd, signedImmediate } = instruction;
  if (mnemonic !== 'ADDI' && mnemonic !== 'ADD') {
    return undefined;
  }
  const destination = mnemonic === 'ADDI' ? rt : rd,
    operand = mnemonic === 'ADDI' ? String(signedImmediate) : low(rt);
  return `{ const t = ${low(rs)} + ${operand}; if (t >= -2147483648 && t <= 2147483647) { ${set32(destination, 't')} } else { ${mark} ${lowerVr4300(instruction)} } }`;
}

/** Direct RDRAM access for CP1 loads/stores (LWC1/SWC1/LDC1/SDC1) when CP1
 * is enabled and the effective address is an aligned KSEG0/KSEG1 RDRAM word. */
function fpuMemory(instruction: Vr4300Instruction, mark: string): string | undefined {
  const { mnemonic, rs, rt, signedImmediate } = instruction;
  if (mnemonic !== 'LWC1' && mnemonic !== 'SWC1' && mnemonic !== 'LDC1' && mnemonic !== 'SDC1') {
    return undefined;
  }
  const wide = mnemonic === 'LDC1' || mnemonic === 'SDC1',
    store = mnemonic === 'SWC1' || mnemonic === 'SDC1',
    size = wide ? 8 : 4;
  const frCheck = wide && (rt & 1) !== 0 ? ' && (st & 0x04000000) !== 0' : '';
  const condition = `(st & 0x20000000) !== 0${frCheck} && ${high(rs)} === (${low(rs)} >> 31) && a < -1073741824 && (a & ${size - 1}) === 0 && (a & 0x1fffffff) + ${size} <= m.byteLength`;
  let fast: string;
  if (wide) {
    fast = store
      ? `const fw = s.fpu.words; m.setUint32(p, fw[${rt * 2 + 1}]); m.setUint32(p + 4, fw[${rt * 2}]);`
      : `const fw = s.fpu.words; fw[${rt * 2 + 1}] = m.getUint32(p); fw[${rt * 2}] = m.getUint32(p + 4);`;
  } else {
    const slot = fpuWordSlot(rt);
    fast = store
      ? `m.setUint32(p, s.fpu.words[${slot}]);`
      : `s.fpu.words[${slot}] = m.getUint32(p);`;
  }
  return `{ const st = s.control.registers[12], a = ${low(rs)} + ${signedImmediate}; if (${condition}) { const p = a & 0x1fffffff; ${fast} } else { ${mark} ${lowerVr4300(instruction)} } }`;
}

/** Direct CP1 transfers and single-precision arithmetic/compares without string
 * dispatch. CP1-unusable and non-standard cases fall back to reference code. */
function fpuOperation(instruction: Vr4300Instruction, mark: string): string | undefined {
  const { mnemonic, rs, rt, rd, shift } = instruction;
  if (mnemonic === 'MFC1') {
    const slot = fpuWordSlot(rd);
    return `{ const st = s.control.registers[12]; if ((st & 0x20000000) !== 0) { ${set32(rt, `s.fpu.words[${slot}]`)} } else { ${mark} ${lowerVr4300(instruction)} } }`;
  }
  if (mnemonic === 'MTC1') {
    const slot = fpuWordSlot(rd);
    return `{ const st = s.control.registers[12]; if ((st & 0x20000000) !== 0) { s.fpu.words[${slot}] = ${low(rt)} >>> 0; } else { ${mark} ${lowerVr4300(instruction)} } }`;
  }
  if (instruction.opcode !== 17 || rs < 16) {
    return undefined;
  }
  switch (mnemonic) {
    case 'ADD.S':
      return `${mark} s.fpu.addS(${shift}, ${rd}, ${rt});`;
    case 'SUB.S':
      return `${mark} s.fpu.subS(${shift}, ${rd}, ${rt});`;
    case 'MUL.S':
      return `${mark} s.fpu.mulS(${shift}, ${rd}, ${rt});`;
    case 'DIV.S':
      return `${mark} s.fpu.divS(${shift}, ${rd}, ${rt});`;
    case 'MOV.S':
      return `${mark} s.fpu.movS(${shift}, ${rd});`;
    case 'ABS.S':
      return `${mark} s.fpu.absS(${shift}, ${rd});`;
    case 'NEG.S':
      return `${mark} s.fpu.negS(${shift}, ${rd});`;
    case 'CVT.S.W':
      return `${mark} s.fpu.cvtSW(${shift}, ${rd});`;
    case 'CVT.W.S':
      return `${mark} s.fpu.toIntS(-1, ${shift}, ${rd}, 'CVT.W.S');`;
    case 'ROUND.W.S':
      return `${mark} s.fpu.toIntS(0, ${shift}, ${rd}, 'ROUND.W.S');`;
    case 'TRUNC.W.S':
      return `${mark} s.fpu.toIntS(1, ${shift}, ${rd}, 'TRUNC.W.S');`;
    case 'CEIL.W.S':
      return `${mark} s.fpu.toIntS(2, ${shift}, ${rd}, 'CEIL.W.S');`;
    case 'FLOOR.W.S':
      return `${mark} s.fpu.toIntS(3, ${shift}, ${rd}, 'FLOOR.W.S');`;
    default: {
      const code = singleCompareCodes[mnemonic];
      if (code !== undefined) {
        return `${mark} s.fpu.compareS(${code}, ${rd}, ${rt}, '${mnemonic}');`;
      }
      return undefined;
    }
  }
}

function operation(
  instruction: Vr4300Instruction,
  mark: string,
): { code: string; canFault: boolean } {
  const add = trappingAdd(instruction, mark);
  if (add !== undefined) {
    return { code: add, canFault: true };
  }
  const inline = pure(instruction);
  if (inline !== undefined) {
    return { code: inline, canFault: false };
  }
  const lowered =
    memory(instruction, mark) ??
    fpuMemory(instruction, mark) ??
    fpuOperation(instruction, mark) ??
    `${mark} ${lowerVr4300(instruction)}`;
  return { code: lowered, canFault: true };
}

function condition(instruction: Vr4300Instruction): string {
  const { mnemonic, rs, rt } = instruction;
  if (mnemonic.startsWith('BC1')) {
    return mnemonic.includes('T') ? 's.fpu.condition' : '!s.fpu.condition';
  }
  if (mnemonic.startsWith('BEQ')) {
    return `${low(rs)} === ${low(rt)} && ${high(rs)} === ${high(rt)}`;
  }
  if (mnemonic.startsWith('BNE')) {
    return `!(${low(rs)} === ${low(rt)} && ${high(rs)} === ${high(rt)})`;
  }
  if (mnemonic.startsWith('BLEZ')) {
    return `${high(rs)} < 0 || (${high(rs)} === 0 && ${low(rs)} === 0)`;
  }
  if (mnemonic.startsWith('BGTZ')) {
    return `${high(rs)} > 0 || (${high(rs)} === 0 && ${low(rs)} !== 0)`;
  }
  if (mnemonic.startsWith('BLTZ')) {
    return `${high(rs)} < 0`;
  }
  if (mnemonic.startsWith('BGEZ')) {
    return `${high(rs)} >= 0`;
  }
  throw new Error(`No block condition for ${mnemonic}.`);
}

const jumpTarget = (rs: number) =>
  `${high(rs)} === (${low(rs)} >> 31) ? ${low(rs)} >>> 0 : s.address(s.r(${rs}))`;

/** One block's source, or undefined when its first instruction cannot start one. */
function emitBlock(list: readonly Vr4300Instruction[]): string {
  const start = list[0]!.address,
    count = list.length,
    last = list[count - 1]!,
    branchIndex = count >= 2 && isBranch(list[count - 2]!.mnemonic) ? count - 2 : -1;
  const guard = list
    .map((i) => `r[${hex((i.address & 0x1fffffff) >>> 2)}] !== ${bswap32(i.word)}`)
    .join(' || ');
  const body: string[] = [];
  let canFault = false;
  const mark = (index: number) => `s.pc = ${hex(list[index]!.address)}; i = ${index};`;
  const limit = branchIndex >= 0 ? branchIndex : count;
  for (let index = 0; index < limit; index++) {
    const op = operation(list[index]!, mark(index));
    if (op.canFault) {
      canFault = true;
    }
    body.push(op.code);
  }
  if (branchIndex < 0) {
    body.push(`s.endBlock(${hex(last.address + 4)}, ${count}); return ${count};`);
  } else {
    const branch = list[branchIndex]!,
      slot = list[count - 1]!,
      { mnemonic, address, rs, rd } = branch,
      fallThrough = hex(address + 8),
      slotOp = operation(slot, `s.blockSlot(${hex(slot.address)}); i = ${count - 1};`),
      slotCode = slotOp.code,
      branchCanFault = mnemonic === 'JR' || mnemonic === 'JALR' || slotOp.canFault;
    if (branchCanFault) {
      canFault = true;
      body.push(`s.pc = ${hex(address)}; i = ${branchIndex};`);
    }
    if (mnemonic === 'J' || mnemonic === 'JAL') {
      if (mnemonic === 'JAL') {
        body.push(set32(31, hex(address + 8)));
      }
      body.push(slotCode, `s.endBlock(${hex(branch.target)}, ${count}); return ${count};`);
    } else if (mnemonic === 'JR' || mnemonic === 'JALR') {
      body.push(`const target = ${jumpTarget(rs)};`);
      if (mnemonic === 'JALR') {
        body.push(set32(rd, hex(address + 8)));
      }
      body.push(slotCode, `s.endBlock(target, ${count}); return ${count};`);
    } else {
      const likely = mnemonic.endsWith('L') && !mnemonic.endsWith('AL');
      body.push(`const taken = ${condition(branch)};`);
      if (mnemonic.includes('AL')) {
        body.push(set32(31, hex(address + 8)));
      }
      if (likely) {
        body.push(
          `if (taken) { ${slotCode} s.endBlock(${hex(branch.target)}, ${count}); return ${count}; }`,
          `s.endBlock(${fallThrough}, ${count - 1}); return ${count - 1};`,
        );
      } else {
        body.push(
          slotCode,
          `s.endBlock(taken ? ${hex(branch.target)} : ${fallThrough}, ${count}); return ${count};`,
        );
      }
    }
  }
  const lines = body.filter(Boolean);
  if (!canFault) {
    return [
      `function b_${(start >>> 0).toString(16)}(s, w, m, r) {`,
      `  if (${guard}) return 0;`,
      ...lines.map((line) => '  ' + line),
      '}',
    ].join('\n');
  }
  return [
    `function b_${(start >>> 0).toString(16)}(s, w, m, r) {`,
    `  if (${guard}) return 0;`,
    '  let i = 0;',
    '  try {',
    ...lines.map((line) => '    ' + line),
    '  } catch (error) { s.blockTicks = i + 1; throw error; }',
    '}',
  ].join('\n');
}

export interface Vr4300BlockProgram {
  /** Modules relative to game-code/: the play-blocks.js index and its parts. */
  files: Record<string, string>;
  /** The standalone part modules, each exporting its own `blocks` map. */
  parts: string[];
  blocks: number;
  instructions: number;
}

/** Each part stays well below the site's 16 MiB per-file input limit. */
const partBytes = 4000000;
const header = [
  '// Generated by ROM Studio: play-tier VR4300 basic blocks. Reference',
  '// per-instruction functions remain the verified path for Learn and Desk.',
];

/** Emits the play-tier block module for recovered KSEG0/KSEG1 code. */
export function emitVr4300Blocks(
  instructions: readonly Vr4300Instruction[],
  entries: readonly number[] = [],
): Vr4300BlockProgram {
  const byAddress = new Map<number, Vr4300Instruction>();
  const variants = new Set<number>();
  for (const instruction of instructions) {
    if (
      byAddress.has(instruction.address) &&
      byAddress.get(instruction.address)!.word !== instruction.word
    ) {
      variants.add(instruction.address);
    }
    byAddress.set(instruction.address, instruction);
  }
  const usable = (address: number) => {
    const instruction = byAddress.get(address);
    return instruction && !variants.has(address) && address >= 0x80000000 && address < 0xc0000000
      ? instruction
      : undefined;
  };
  // The exception vector and any caller-declared entry points also start blocks.
  const starts = new Set<number>([0x80000180, ...entries.map((entry) => entry >>> 0)]);
  for (const instruction of byAddress.values()) {
    if (isBranch(instruction.mnemonic)) {
      if (instruction.mnemonic !== 'JR' && instruction.mnemonic !== 'JALR') {
        starts.add(instruction.target >>> 0);
      }
      starts.add((instruction.address + 8) >>> 0);
    }
  }
  const emitted = new Map<number, string>();
  let covered = 0;
  const pending = [...starts];
  while (pending.length) {
    const start = pending.pop()!;
    if (emitted.has(start)) {
      continue;
    }
    const first = usable(start);
    // The machine summarizes BEQ $0,$0,-1 + NOP wait loops separately.
    if (!first || first.word === 0x1000ffff) {
      continue;
    }
    const list: Vr4300Instruction[] = [];
    let address = start,
      continuation: number | undefined;
    for (;;) {
      const instruction = usable(address);
      if (!instruction || stops.has(instruction.mnemonic)) {
        break;
      }
      if (isBranch(instruction.mnemonic)) {
        const slot = usable(address + 4);
        if (slot && !isBranch(slot.mnemonic) && !stops.has(slot.mnemonic)) {
          list.push(instruction, slot);
        }
        break;
      }
      list.push(instruction);
      address += 4;
      if (list.length >= maximumBlock) {
        continuation = address;
        break;
      }
    }
    if (!list.length) {
      continue;
    }
    emitted.set(start, emitBlock(list));
    covered += list.length;
    if (continuation !== undefined) {
      pending.push(continuation);
    }
  }
  const ordered = [...emitted.keys()].sort((a, b) => a - b);
  const parts: string[] = [];
  const flush = (starts: number[]) =>
    parts.push(
      [
        ...header,
        ...starts.map((start) => emitted.get(start)!),
        `export const blocks = new Map([${starts.map((start) => `[${hex(start)}, b_${start.toString(16)}]`).join(', ')}]);`,
        '',
      ].join('\n'),
    );
  let group: number[] = [],
    size = 0;
  for (const start of ordered) {
    const length = emitted.get(start)!.length;
    if (group.length && size + length > partBytes) {
      flush(group);
      group = [];
      size = 0;
    }
    group.push(start);
    size += length;
  }
  if (group.length) {
    flush(group);
  }
  const name = (index: number) => `play-blocks/${index.toString(16).padStart(4, '0')}.js`;
  const files: Record<string, string> = {
    'play-blocks.js': [
      ...header,
      "export const architecture = 'mips3-vr4300-blocks';",
      ...parts.map((_, index) => `import { blocks as part${index} } from './${name(index)}';`),
      `export const blocks = new Map([${parts.map((_, index) => `...part${index}`).join(', ')}]);`,
      '',
    ].join('\n'),
  };
  parts.forEach((source, index) => {
    files[name(index)] = source;
  });
  return { files, parts, blocks: emitted.size, instructions: covered };
}
