import { BRANCHES, branchTarget, type Gap, type Instruction } from './mos6502.js';

/** Typed effects of one recovered 6502 instruction.
 *
 * The lowering records what an instruction does to registers, flags, memory and
 * the bus, in the order the runtime performs those operations. The emitter in
 * lift.ts prints this record as guarded TypeScript; later stages (basic blocks,
 * structured routines) read the same record instead of parsing generated text.
 *
 * Values are 6502 machine values: registers and memory are 8 bits, addresses are
 * 16 bits, and every wrap is an explicit mask. `nz` marks an 8-bit result that
 * also sets N and Z. ADC, SBC and compare stay runtime operations because their
 * carry, overflow and NES/C64 decimal rules are defined once in the runtime.
 */

export type Register = 'a' | 'x' | 'y' | 'sp' | 'p';

/** Names local to one instruction's generated case. */
export type Local =
  'next' | 'extra' | 'operand' | 'base' | 'address' | 'old' | 'carry' | 'value' | 'low' | 'target';

export type BinaryOperator = '+' | '-' | '&' | '|' | '^' | '<<' | '>>>' | '<' | '!==';

export type Expression =
  | { kind: 'number'; value: number }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'register'; register: Register }
  | { kind: 'local'; name: Local }
  /** One bus read. */
  | { kind: 'read'; address: Expression }
  /** Two bus reads of a little-endian pointer that wraps within page zero. */
  | { kind: 'zero-page-word'; address: Expression }
  /** Stack pull: one bus read after incrementing S. */
  | { kind: 'pop' }
  /** An 8-bit result that also sets N and Z. */
  | { kind: 'nz'; value: Expression }
  | { kind: 'binary'; operator: BinaryOperator; left: Expression; right: Expression }
  /** Boolean of a value: true when non-zero, or when zero if negated. */
  | { kind: 'truth'; value: Expression; negate: boolean }
  | { kind: 'choose'; test: Expression; then: Expression; otherwise: Expression };

export type Statement =
  /** Stop with a diagnostic unless the original bytes are still at this address. */
  | { kind: 'guard'; address: number; bytes: number[] }
  | { kind: 'begin' }
  | { kind: 'declare'; mutable: boolean; name: Local; value: Expression }
  | { kind: 'assign'; name: Local; value: Expression }
  /** Additional cycles beyond the opcode's base timing. */
  | { kind: 'add-extra'; value: Expression }
  | { kind: 'set-register'; register: Register; value: Expression }
  /** One bus write. */
  | { kind: 'write'; address: Expression; value: Expression }
  /** Stack push: one bus write, then decrement S. */
  | { kind: 'push'; value: Expression }
  | { kind: 'flag'; mask: number; value: Expression }
  /** Bus cycles with no modelled side effect. */
  | { kind: 'idle'; cycles: number }
  /** Evaluate for its bus reads only. */
  | { kind: 'discard'; value: Expression }
  | { kind: 'add-with-carry' | 'subtract-with-carry'; value: Expression }
  | { kind: 'compare'; register: Register; value: Expression }
  | { kind: 'if'; test: Expression; then: Statement[] }
  | { kind: 'gap'; gap: 'interrupt'; detail: string }
  /** Commit PC = next and account `cycles` for the instruction. */
  | { kind: 'finish'; cycles: Expression };

export interface InstructionIR {
  /** The decoded instruction, with its address, exact bytes and media source. */
  instruction: Instruction;
  /** Statements in execution order. Each inner array is one emitted line. */
  lines: Statement[][];
  /** Constructs this lowering cannot execute, reported with their address. */
  gaps: Gap[];
}

export interface LowerOptions {
  /** Read operands from memory at execution instead of using the decoded bytes. */
  mutableOperands?: boolean;
}

const number = (value: number): Expression => ({ kind: 'number', value });
const register = (name: Register): Expression => ({ kind: 'register', register: name });
const local = (name: Local): Expression => ({ kind: 'local', name });
const read = (address: Expression): Expression => ({ kind: 'read', address });
const nz = (value: Expression): Expression => ({ kind: 'nz', value });
const binary = (operator: BinaryOperator, left: Expression, right: Expression): Expression => ({
  kind: 'binary',
  operator,
  left,
  right,
});
const truth = (value: Expression, negate = false): Expression => ({
  kind: 'truth',
  value,
  negate,
});
const choose = (test: Expression, then: Expression, otherwise: Expression): Expression => ({
  kind: 'choose',
  test,
  then,
  otherwise,
});
const declare = (name: Local, value: Expression, mutable = false): Statement => ({
  kind: 'declare',
  mutable,
  name,
  value,
});
const assign = (name: Local, value: Expression): Statement => ({ kind: 'assign', name, value });
const idle = (cycles: number): Statement => ({ kind: 'idle', cycles });
const finish = (cycles: Expression): Statement => ({ kind: 'finish', cycles });
/** P after a pull: bit 5 always reads as 1 and B does not exist in the register. */
const pulledStatus = (): Expression =>
  binary('&', binary('|', { kind: 'pop' }, number(32)), number(239));
const samePage = (left: Expression, right: Expression): Expression =>
  binary('!==', binary('&', left, number(65280)), binary('&', right, number(65280)));

const READ_MODIFY_WRITE_OR_STORE = new Set([
  'STA',
  'STX',
  'STY',
  'INC',
  'DEC',
  'DCP',
  'ASL',
  'LSR',
  'ROL',
  'ROR',
]);

/** Lower one decoded instruction to typed effects. */
export function lowerInstruction(i: Instruction, options: LowerOptions = {}): InstructionIR {
  const mutable = options.mutableOperands === true;
  const next = (i.address + i.size) & 65535;
  const lines: Statement[][] = [
    [{ kind: 'guard', address: i.address, bytes: mutable ? [i.opcode] : i.bytes }],
    [{ kind: 'begin' }],
    [declare('next', number(next), true)],
    [declare('extra', number(0), true)],
  ];
  const gaps: Gap[] = [];
  const line = (...statements: Statement[]): void => {
    lines.push(statements);
  };

  if (i.mnemonic === 'JSR') {
    // JSR fetches its high operand after the two return-address writes.
    line(declare('low', read(number((i.address + 1) & 65535))));
    line(idle(1));
    line(
      { kind: 'push', value: number((next - 1) >>> 8) },
      { kind: 'push', value: number((next - 1) & 255) },
    );
    line(
      assign(
        'next',
        binary('|', local('low'), binary('<<', read(number((i.address + 2) & 65535)), number(8))),
      ),
    );
    line(finish(number(6)));
    return { instruction: i, lines, gaps };
  }

  if (mutable && i.size > 1) {
    const low = read(number((i.address + 1) & 65535));
    line(
      declare(
        'operand',
        i.size === 3
          ? binary('|', low, binary('<<', read(number((i.address + 2) & 65535)), number(8)))
          : low,
      ),
    );
  } else if (i.size > 1) {
    line(idle(i.size - 1));
  }
  const operand = mutable ? local('operand') : number(i.operand);

  let address: Expression | undefined, base: Expression | undefined;
  switch (i.mode) {
    case 'zp':
    case 'abs':
    case 'ind':
      address = operand;
      break;
    case 'zpx':
    case 'zpy':
      address = binary(
        '&',
        binary('+', operand, register(i.mode === 'zpx' ? 'x' : 'y')),
        number(255),
      );
      break;
    case 'abx':
    case 'aby':
      base = operand;
      address = binary(
        '&',
        binary('+', local('base'), register(i.mode === 'abx' ? 'x' : 'y')),
        number(65535),
      );
      break;
    case 'izx':
      address = {
        kind: 'zero-page-word',
        address: binary('&', binary('+', operand, register('x')), number(255)),
      };
      break;
    case 'izy':
      base = { kind: 'zero-page-word', address: operand };
      address = binary('&', binary('+', local('base'), register('y')), number(65535));
      break;
  }
  if (i.mode === 'zpx' || i.mode === 'zpy' || i.mode === 'izx') {
    line(idle(1));
  }
  if (base) {
    line(declare('base', base));
  }
  if (address) {
    line(declare('address', address));
  }
  if (i.pagePenalty) {
    line({
      kind: 'add-extra',
      value: choose(samePage(local('base'), local('address')), number(1), number(0)),
    });
  }
  if ((i.mode === 'abx' || i.mode === 'aby' || i.mode === 'izy') && i.mnemonic !== 'NOP') {
    if (READ_MODIFY_WRITE_OR_STORE.has(i.mnemonic)) {
      line(idle(1));
    } else {
      line({ kind: 'if', test: local('extra'), then: [idle(1)] });
    }
  }
  if (i.mnemonic === 'PHA' || i.mnemonic === 'PHP') {
    line(idle(1));
  }
  if (['PLA', 'PLP', 'RTS', 'RTI'].includes(i.mnemonic)) {
    line(idle(2));
  }

  const value = i.mode === 'imm' ? operand : read(local('address'));
  const branch = BRANCHES[i.mnemonic];
  if (branch) {
    const test = truth(binary('&', register('p'), number(branch.flag)), !branch.set);
    if (mutable) {
      const offset = choose(
        binary('<', operand, number(128)),
        operand,
        binary('-', operand, number(256)),
      );
      line({
        kind: 'if',
        test,
        then: [
          declare('target', binary('&', binary('+', local('next'), offset), number(65535))),
          {
            kind: 'add-extra',
            value: binary(
              '+',
              number(1),
              choose(samePage(local('next'), local('target')), number(1), number(0)),
            ),
          },
          assign('next', local('target')),
        ],
      });
    } else {
      const target = branchTarget(i.address, i.operand);
      line({
        kind: 'if',
        test,
        then: [
          assign('next', number(target)),
          {
            kind: 'add-extra',
            value: number(1 + ((next & 0xff00) !== (target & 0xff00) ? 1 : 0)),
          },
        ],
      });
    }
  } else {
    lowerOperation(i, value, operand, line, gaps);
  }
  line(finish(binary('+', number(i.cycles), local('extra'))));
  return { instruction: i, lines, gaps };
}

function lowerOperation(
  i: Instruction,
  value: Expression,
  operand: Expression,
  line: (...statements: Statement[]) => void,
  gaps: Gap[],
): void {
  const address = local('address');
  const indexRegister = (mnemonic: string): Register =>
    mnemonic[2]!.toLowerCase() as 'a' | 'x' | 'y';
  const setNz = (target: Register, result: Expression): void => {
    line({ kind: 'set-register', register: target, value: nz(result) });
  };
  switch (i.mnemonic) {
    case 'LDA':
    case 'LDX':
    case 'LDY':
      setNz(indexRegister(i.mnemonic), value);
      return;
    case 'STA':
    case 'STX':
    case 'STY':
      line({ kind: 'write', address, value: register(indexRegister(i.mnemonic)) });
      return;
    case 'TAX':
      return setNz('x', register('a'));
    case 'TAY':
      return setNz('y', register('a'));
    case 'TXA':
      return setNz('a', register('x'));
    case 'TYA':
      return setNz('a', register('y'));
    case 'TSX':
      return setNz('x', register('sp'));
    case 'TXS':
      // TXS is the one transfer that leaves N and Z unchanged.
      line({ kind: 'set-register', register: 'sp', value: register('x') });
      return;
    case 'INX':
      return setNz('x', binary('+', register('x'), number(1)));
    case 'INY':
      return setNz('y', binary('+', register('y'), number(1)));
    case 'DEX':
      return setNz('x', binary('-', register('x'), number(1)));
    case 'DEY':
      return setNz('y', binary('-', register('y'), number(1)));
    case 'INC':
    case 'DEC':
      // NMOS read-modify-write writes the unmodified value back before the result.
      line(
        declare('old', read(address)),
        { kind: 'write', address, value: local('old') },
        {
          kind: 'write',
          address,
          value: nz(binary(i.mnemonic === 'INC' ? '+' : '-', local('old'), number(1))),
        },
      );
      return;
    case 'DCP':
      line(
        declare('old', read(address)),
        { kind: 'write', address, value: local('old') },
        declare('value', binary('&', binary('-', local('old'), number(1)), number(255))),
        { kind: 'write', address, value: local('value') },
        { kind: 'compare', register: 'a', value: local('value') },
      );
      return;
    case 'AND':
      return setNz('a', binary('&', register('a'), value));
    case 'ORA':
      return setNz('a', binary('|', register('a'), value));
    case 'EOR':
      return setNz('a', binary('^', register('a'), value));
    case 'ADC':
      line({ kind: 'add-with-carry', value });
      return;
    case 'SBC':
      line({ kind: 'subtract-with-carry', value });
      return;
    case 'CMP':
      line({ kind: 'compare', register: 'a', value });
      return;
    case 'CPX':
    case 'CPY':
      line({ kind: 'compare', register: indexRegister(i.mnemonic), value });
      return;
    case 'BIT':
      line(
        declare('value', value),
        { kind: 'flag', mask: 2, value: truth(binary('&', register('a'), local('value')), true) },
        { kind: 'flag', mask: 128, value: truth(binary('&', local('value'), number(128))) },
        { kind: 'flag', mask: 64, value: truth(binary('&', local('value'), number(64))) },
      );
      return;
    case 'ASL':
    case 'LSR':
    case 'ROL':
    case 'ROR': {
      const accumulator = i.mode === 'acc';
      line(
        declare('old', accumulator ? register('a') : read(address)),
        declare('carry', binary('&', register('p'), number(1))),
      );
      const left = i.mnemonic === 'ASL' || i.mnemonic === 'ROL';
      line({
        kind: 'flag',
        mask: 1,
        value: truth(binary('&', local('old'), number(left ? 128 : 1))),
      });
      const old = local('old'),
        carry = local('carry');
      const result =
        i.mnemonic === 'ASL'
          ? binary('<<', old, number(1))
          : i.mnemonic === 'LSR'
            ? binary('>>>', old, number(1))
            : i.mnemonic === 'ROL'
              ? binary('|', binary('<<', old, number(1)), carry)
              : binary('|', binary('>>>', old, number(1)), binary('<<', carry, number(7)));
      if (accumulator) {
        setNz('a', result);
      } else {
        line({ kind: 'write', address, value: old }, { kind: 'write', address, value: nz(result) });
      }
      return;
    }
    case 'CLC':
    case 'SEC':
      line({ kind: 'flag', mask: 1, value: { kind: 'boolean', value: i.mnemonic === 'SEC' } });
      return;
    case 'CLI':
    case 'SEI':
      line({ kind: 'flag', mask: 4, value: { kind: 'boolean', value: i.mnemonic === 'SEI' } });
      return;
    case 'CLD':
    case 'SED':
      line({ kind: 'flag', mask: 8, value: { kind: 'boolean', value: i.mnemonic === 'SED' } });
      return;
    case 'CLV':
      line({ kind: 'flag', mask: 64, value: { kind: 'boolean', value: false } });
      return;
    case 'PHA':
      line({ kind: 'push', value: register('a') });
      return;
    case 'PHP':
      // The pushed copy has B and bit 5 set.
      line({ kind: 'push', value: binary('|', register('p'), number(48)) });
      return;
    case 'PLA':
      return setNz('a', { kind: 'pop' });
    case 'PLP':
      line({ kind: 'set-register', register: 'p', value: pulledStatus() });
      return;
    case 'JMP':
      line(
        assign(
          'next',
          i.mode === 'ind'
            ? // The NMOS indirect jump does not carry into the pointer's high byte.
              binary(
                '|',
                read(address),
                binary(
                  '<<',
                  read(
                    binary(
                      '|',
                      binary('&', address, number(65280)),
                      binary('&', binary('+', address, number(1)), number(255)),
                    ),
                  ),
                  number(8),
                ),
              )
            : operand,
        ),
      );
      return;
    case 'RTS':
      line(
        assign(
          'next',
          binary(
            '&',
            binary(
              '+',
              binary('|', { kind: 'pop' }, binary('<<', { kind: 'pop' }, number(8))),
              number(1),
            ),
            number(65535),
          ),
        ),
      );
      return;
    case 'RTI':
      line(
        { kind: 'set-register', register: 'p', value: pulledStatus() },
        assign('next', binary('|', { kind: 'pop' }, binary('<<', { kind: 'pop' }, number(8)))),
      );
      return;
    case 'NOP':
      if (i.mode === 'abx') {
        // The reviewed NMOS skip NOPs read the unfixed address first on a page cross.
        line({
          kind: 'if',
          test: local('extra'),
          then: [
            {
              kind: 'discard',
              value: read(
                binary(
                  '|',
                  binary('&', local('base'), number(65280)),
                  binary('&', address, number(255)),
                ),
              ),
            },
          ],
        });
        line({ kind: 'discard', value: read(address) });
      } else if (i.mode === 'zp' || i.mode === 'zpx' || i.mode === 'abs') {
        line({ kind: 'discard', value: read(address) });
      }
      return;
    default:
      gaps.push({
        address: i.address,
        kind: 'unsupported-lift',
        detail: `${i.mnemonic} requires interrupt service support.`,
      });
      line({
        kind: 'gap',
        gap: 'interrupt',
        detail: `${i.mnemonic} needs an interrupt-capable system adapter.`,
      });
  }
}
