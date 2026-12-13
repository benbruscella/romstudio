import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { decode, NMOS_EXTENSIONS, OPCODES, type Instruction } from './mos6502.js';
import { lowerInstruction, type Expression, type Statement } from './mos6502-ir.js';
import { lift } from './lift.js';

const legacyExtensions = [0x1c, 0x3c, 0x5c, 0x7c, 0xdc, 0xfc];

function instruction(bytes: number[], address = 0x8000): Instruction {
  const memory = new Uint8Array(65536);
  bytes.forEach((byte, offset) => (memory[(address + offset) & 0xffff] = byte));
  return decode(memory, address, { undocumentedOpcodes: [...NMOS_EXTENSIONS.keys()] });
}

/** Every opcode, at page and address-space edges, with sign/page operand edges,
 * in both operand modes. */
function emittedCorpus(): string {
  const parts: string[] = [];
  for (const opcode of [...OPCODES.keys(), ...legacyExtensions]) {
    for (const address of [0x0000, 0x80fd, 0xc0ff, 0xfffe]) {
      for (const operand of [
        [0x00, 0x00],
        [0x7f, 0x12],
        [0x80, 0x34],
        [0xff, 0xff],
      ]) {
        const i = instruction([opcode, ...operand], address);
        for (const mutableOperands of [false, true]) {
          const { javascript, gaps } = lift([i], { mutableOperands });
          parts.push(javascript, JSON.stringify(gaps));
        }
      }
    }
  }
  return parts.join('\n');
}

test('lowering through the typed IR emits the same program text as the string emitter it replaced', () => {
  // Fingerprint of the pre-IR emitter's output for this corpus (issue #10, step 1).
  // A change here changes every generated 6502 program: update it only with a
  // deliberate emitter change and fresh original/static replay evidence.
  assert.equal(
    createHash('sha256').update(emittedCorpus()).digest('hex'),
    '5f5659545186e885fd3f1365d593c27d4303f73695a1e3c1c730630eb31ac9eb',
  );
});

/** Bus operations of an instruction in execution order. */
function busOrder(statements: Statement[]): string[] {
  const order: string[] = [];
  const expression = (e: Expression): void => {
    switch (e.kind) {
      case 'read':
        expression(e.address);
        order.push('read');
        return;
      case 'zero-page-word':
        expression(e.address);
        order.push('read', 'read');
        return;
      case 'pop':
        order.push('pull');
        return;
      case 'nz':
      case 'truth':
        expression(e.value);
        return;
      case 'binary':
        expression(e.left);
        expression(e.right);
        return;
      case 'choose':
        expression(e.test);
        return;
      default:
        return;
    }
  };
  for (const s of statements) {
    switch (s.kind) {
      case 'idle':
        order.push(`idle ${s.cycles}`);
        break;
      case 'write':
        expression(s.address);
        expression(s.value);
        order.push('write');
        break;
      case 'push':
        expression(s.value);
        order.push('push');
        break;
      case 'if':
        order.push(`if(${busOrder(s.then).join(', ')})`);
        break;
      case 'declare':
      case 'assign':
      case 'set-register':
      case 'flag':
      case 'discard':
      case 'add-with-carry':
      case 'subtract-with-carry':
      case 'compare':
      case 'add-extra':
        expression(s.value);
        break;
      default:
        break;
    }
  }
  return order;
}

test('typed effects keep the NMOS bus order of stores, read-modify-write and JSR', () => {
  const flat = (bytes: number[]): string[] =>
    busOrder(lowerInstruction(instruction(bytes)).lines.flat());
  // STA abs,X always spends the index-fix cycle before writing.
  assert.deepEqual(flat([0x9d, 0x00, 0x02]), ['idle 2', 'idle 1', 'write']);
  // LDA abs,X spends it only on a page cross.
  assert.deepEqual(flat([0xbd, 0x00, 0x02]), ['idle 2', 'if(idle 1)', 'read']);
  // INC zp writes the old value back before the result.
  assert.deepEqual(flat([0xe6, 0x10]), ['idle 1', 'read', 'write', 'write']);
  // JSR pushes the return address before fetching its high operand byte.
  assert.deepEqual(flat([0x20, 0x34, 0x12]), ['read', 'idle 1', 'push', 'push', 'read']);
  // (zp),Y reads the pointer, then the target.
  assert.deepEqual(flat([0xb1, 0x10]), ['idle 1', 'read', 'read', 'if(idle 1)', 'read']);
});

test('typed effects separate register, flag and memory results', () => {
  const statements = (bytes: number[]): Statement[] =>
    lowerInstruction(instruction(bytes)).lines.flat();
  const tax = statements([0xaa]).find((s) => s.kind === 'set-register');
  assert.deepEqual(tax, {
    kind: 'set-register',
    register: 'x',
    value: { kind: 'nz', value: { kind: 'register', register: 'a' } },
  });
  // TXS is the one transfer without an N/Z result.
  const txs = statements([0x9a]).find((s) => s.kind === 'set-register');
  assert.deepEqual(txs, {
    kind: 'set-register',
    register: 'sp',
    value: { kind: 'register', register: 'x' },
  });
  assert.deepEqual(
    statements([0x38]).filter((s) => s.kind === 'flag'),
    [{ kind: 'flag', mask: 1, value: { kind: 'boolean', value: true } }],
  );
});

test('lowering keeps binary provenance and reports unsupported constructs by address', () => {
  const brk = instruction([0x00], 0x9abc);
  brk.source = {
    mediaHash: 'sha256:test',
    fileId: 'prg',
    fileOffset: 0x1abc,
    mediaOffset: 0x1acc,
    epoch: 0,
    bank: 'fixed',
  };
  const ir = lowerInstruction(brk);
  assert.equal(ir.instruction, brk);
  assert.deepEqual(ir.lines[0], [{ kind: 'guard', address: 0x9abc, bytes: [0x00] }]);
  assert.deepEqual(ir.gaps, [
    {
      address: 0x9abc,
      kind: 'unsupported-lift',
      detail: 'BRK requires interrupt service support.',
    },
  ]);
  assert.ok(ir.lines.flat().some((s) => s.kind === 'gap'));
});
