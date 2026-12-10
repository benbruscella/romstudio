import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vr4300Fpu } from './vr4300-fpu.js';

test('guarded native single operations match exact BigInt arithmetic, flags, aliases and traps', () => {
  let status = 0x24000000,
    seed = 0x866c72d7;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  const fail = (detail = 'unavailable'): never => {
    throw Error(detail);
  };
  const fast = new Vr4300Fpu(
      () => status,
      () => fail(),
      fail,
      fail,
    ),
    exact = new Vr4300Fpu(
      () => status,
      () => fail(),
      fail,
      fail,
      { nativeSingle: false },
    );
  const edges = [
    0, 0x80000000, 1, 0x80000001, 0x007fffff, 0x00800000, 0x80800000, 0x3f800000, 0xbf800000,
    0x3f800001, 0x3fc00000, 0xbfc00000, 0x4effffff, 0x4f000000, 0xcf000000, 0x7f7fffff, 0xff7fffff,
    0x7f800000, 0xff800000, 0x7fc00000, 0x7fbfffff,
  ];
  const operations = [
    'ADD.S',
    'SUB.S',
    'MUL.S',
    'DIV.S',
    'SQRT.S',
    'ABS.S',
    'NEG.S',
    'MOV.S',
    'CVT.S.W',
    'CVT.W.S',
    'ROUND.W.S',
    'TRUNC.W.S',
    'CEIL.W.S',
    'FLOOR.W.S',
    ...[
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
    ].map((c) => 'C.' + c + '.S'),
    'ADD.D',
    'MUL.D',
    'CVT.S.L',
  ];
  const outcome = (fpu: Vr4300Fpu, operation: string, destination: number) => {
    let error: string | undefined;
    try {
      fpu.execute(operation, destination, 1, 2);
    } catch (e) {
      error = (e as Error).message;
    }
    return { error, control: fpu.control, registers: fpu.snapshot() };
  };
  for (let i = 0; i < 10000; i++) {
    status = 0x20000000 | (i & 4 ? 0x04000000 : 0);
    const a = i % 3 ? next() : edges[next() % edges.length]!,
      b = i % 3 ? next() : edges[next() % edges.length]!,
      operation = operations[i % operations.length]!,
      destination = [0, 1, 2, 3][(i >>> 3) % 4]!,
      control =
        (i & 16 ? 0x800000 : 0) | (i & 3) | ((i % 5 === 0 ? next() & 31 : 0) << 7) | 0x20004;
    for (const fpu of [fast, exact]) {
      fpu.registers.fill(0x0123456789abcdefn);
      fpu.control = control;
      fpu.setWord(1, a);
      fpu.setWord(2, b);
    }
    assert.deepEqual(
      outcome(fast, operation, destination),
      outcome(exact, operation, destination),
      `case ${i}: ${operation}`,
    );
  }
  assert.ok(fast.executionStats.nativeSingle > 100);
  assert.ok(fast.executionStats.exact > 100);
  assert.equal(exact.executionStats.nativeSingle, 0);
});

test('wide-exponent sums and tiny products retain exact fallback and enabled exceptions preserve destinations', () => {
  const fail = (detail = 'unavailable'): never => {
    throw Error(detail);
  };
  const fpu = new Vr4300Fpu(
    () => 0x24000000,
    () => fail(),
    fail,
    fail,
  );
  fpu.setWord(1, 0x3f800000);
  fpu.setWord(2, 0x0d800000);
  fpu.execute('ADD.S', 3, 1, 2);
  assert.equal(fpu.word(3), 0x3f800000);
  assert.equal((fpu.control >>> 12) & 31, 1);
  assert.equal(fpu.executionStats.exact, 1);
  fpu.control = 0;
  fpu.setWord(1, 0x00800000);
  fpu.setWord(2, 0x3f000000);
  assert.throws(() => fpu.execute('MUL.S', 3, 1, 2));
  assert.equal(fpu.executionStats.exact, 2);
  fpu.setWord(1, 0x3f800001);
  fpu.setWord(2, 0x3f800001);
  fpu.setWord(3, 0xdeadbeef);
  fpu.control = 0x80;
  assert.throws(() => fpu.execute('MUL.S', 3, 1, 2), /Enabled floating-point exception/);
  assert.equal(fpu.word(3), 0xdeadbeef);
  assert.equal(fpu.control & 0x1004, 0x1000);
});

test('guarded native double operations match exact BigInt arithmetic, flags and traps', () => {
  let status = 0x24000000,
    seed = 0x2545f491;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  const fail = (detail = 'unavailable'): never => {
    throw Error(detail);
  };
  const make = (native: boolean) =>
    new Vr4300Fpu(
      () => status,
      () => fail(),
      fail,
      fail,
      native ? {} : { nativeSingle: false },
    );
  const fast = make(true),
    exact = make(false);
  const bits = new BigUint64Array(1),
    view = new Float64Array(bits.buffer);
  const edges = [
    0n,
    0x8000000000000000n,
    1n, // smallest denormal
    0x000fffffffffffffn,
    0x0010000000000000n, // smallest normal
    0x3ff0000000000000n,
    0xbff0000000000000n,
    0x3ff0000000000001n,
    0x7fefffffffffffffn,
    0x7ff0000000000000n,
    0x7ff8000000000000n,
    0x0020000000000000n,
    0x7fd0000000000000n,
  ];
  // Values with short significands make many results exact.
  const short = () => {
    view[0] = ((next() % 4096) - 2048) * 2 ** ((next() % 40) - 20);
    return bits[0]!;
  };
  const value = (i: number) =>
    i % 4 === 0
      ? edges[next() % edges.length]!
      : i % 4 === 1
        ? short()
        : (BigInt(next()) << 32n) | BigInt(next());
  const operations = [
    'ADD.D',
    'SUB.D',
    'MUL.D',
    'DIV.D',
    'SQRT.D',
    'NEG.D',
    'ABS.D',
    'MOV.D',
    'CVT.D.W',
    'CVT.D.S',
    'CVT.S.D',
    ...['F', 'UN', 'EQ', 'OLT', 'ULE', 'SEQ', 'LT', 'LE', 'NGT'].map((c) => 'C.' + c + '.D'),
  ];
  const outcome = (fpu: Vr4300Fpu, operation: string, destination: number) => {
    let error: string | undefined;
    try {
      fpu.execute(operation, destination, 2, 4);
    } catch (e) {
      error = (e as Error).message;
    }
    return { error, control: fpu.control, registers: fpu.snapshot() };
  };
  for (let i = 0; i < 20000; i++) {
    status = 0x20000000 | (i & 8 ? 0x04000000 : 0);
    const a = value(i),
      b = value(i >> 2),
      operation = operations[i % operations.length]!,
      destination = [0, 6][(i >>> 4) % 2]!,
      control = (i & 32 ? 0x800000 : 0) | (i % 7 === 0 ? i & 3 : 0) | 0x20004;
    for (const fpu of [fast, exact]) {
      fpu.registers.fill(0x0123456789abcdefn);
      fpu.control = control;
      fpu.setDoubleword(2, a);
      fpu.setDoubleword(4, b);
      if (operation === 'CVT.D.W' || operation === 'CVT.D.S') {
        fpu.setWord(2, Number(a & 0xffffffffn));
      }
    }
    assert.deepEqual(
      outcome(fast, operation, destination),
      outcome(exact, operation, destination),
      `case ${i}: ${operation} ${a.toString(16)} ${b.toString(16)}`,
    );
  }
  assert.ok(fast.executionStats.nativeDouble > 5000);
  assert.ok(fast.executionStats.exact > 100);
  assert.equal(exact.executionStats.nativeDouble, 0);
});

test('FS flushes a denormal result unless the underflow or inexact enable is set', () => {
  const fail = (detail = 'unavailable'): never => {
    throw Error(detail);
  };
  const fpu = new Vr4300Fpu(
    () => 0x24000000,
    () => fail(),
    fail,
    fail,
  );
  const tiny = 0x37e99c0000000000n; // ≈ 9.4e-39: a denormal once rounded to single.
  // Divide-by-zero and invalid enables, as Donkey Kong 64 runs, do not trap.
  fpu.control = 0x01000c00;
  fpu.setDoubleword(2, tiny);
  fpu.setWord(4, 0xdeadbeef);
  fpu.execute('CVT.S.D', 4, 2, 0);
  assert.equal(fpu.word(4), 0);
  assert.equal((fpu.control >>> 12) & 63, 3, 'underflow and inexact causes');
  assert.equal(fpu.control & 0x0c, 0x0c, 'underflow and inexact flags');
  for (const enable of [0x100, 0x80]) {
    fpu.control = 0x01000000 | enable;
    assert.throws(() => fpu.execute('CVT.S.D', 4, 2, 0));
    assert.equal((fpu.control >>> 12) & 63, 0x20, 'unimplemented operation');
  }
});

test('compares accept denormal operands while arithmetic on them traps', () => {
  const fail = (detail = 'unavailable'): never => {
    throw Error(detail);
  };
  const fpu = new Vr4300Fpu(
    () => 0x24000000,
    () => fail(),
    fail,
    fail,
  );
  fpu.control = 0x01000c00;
  // A pointer word read as a single, as Donkey Kong 64 compares one: denormal.
  fpu.setWord(16, 0x804c7a10);
  fpu.setWord(0, 0);
  fpu.execute('C.EQ.S', 0, 0, 16);
  assert.equal(fpu.condition, false);
  fpu.execute('C.LE.S', 0, 16, 0);
  assert.equal(fpu.condition, true, '-denormal <= 0');
  assert.throws(() => fpu.execute('ADD.S', 2, 0, 16));
  assert.equal((fpu.control >>> 12) & 63, 0x20, 'unimplemented operation');
});

test('direct single-precision FPU methods (including DIV.S) match exact reference', () => {
  let status = 0x20000000;
  const fail = (detail = 'unavailable'): never => {
    throw Error(detail);
  };
  const fast = new Vr4300Fpu(
      () => status,
      () => fail(),
      fail,
      fail,
    ),
    exact = new Vr4300Fpu(
      () => status,
      () => fail(),
      fail,
      fail,
      { nativeSingle: false },
    );
  let seed = 0x12345678;
  const next = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0), seed);
  const edges = [
    0x00000000, 0x80000000, 0x3f800000, 0xbf800000, 0x40400000, 0x40e00000, 0x00800000, 0x7f7fffff,
    0x00000001, 0x3f000001, 0x4b000000, 0xcf000000,
  ];
  const ops: [string, (fpu: Vr4300Fpu, d: number, a: number, b: number) => void][] = [
    ['ADD.S', (f, d, a, b) => f.addS(d, a, b)],
    ['SUB.S', (f, d, a, b) => f.subS(d, a, b)],
    ['MUL.S', (f, d, a, b) => f.mulS(d, a, b)],
    ['DIV.S', (f, d, a, b) => f.divS(d, a, b)],
    ['MOV.S', (f, d, a) => f.movS(d, a)],
    ['ABS.S', (f, d, a) => f.absS(d, a)],
    ['NEG.S', (f, d, a) => f.negS(d, a)],
    ['CVT.S.W', (f, d, a) => f.cvtSW(d, a)],
    ['TRUNC.W.S', (f, d, a) => f.toIntS(1, d, a, 'TRUNC.W.S')],
    ['ROUND.W.S', (f, d, a) => f.toIntS(0, d, a, 'ROUND.W.S')],
    ['C.LT.S', (f, _d, a, b) => f.compareS(12, a, b, 'C.LT.S')],
    ['C.EQ.S', (f, _d, a, b) => f.compareS(2, a, b, 'C.EQ.S')],
  ];
  const run = (fn: () => void, fpu: Vr4300Fpu) => {
    let error: string | undefined;
    try {
      fn();
    } catch (e) {
      error = (e as Error).message;
    }
    return { error, control: fpu.control, registers: fpu.snapshot() };
  };
  for (let i = 0; i < 6000; i++) {
    status = 0x20000000 | (i & 8 ? 0x04000000 : 0);
    const a = i % 3 === 0 ? edges[next() % edges.length]! : next(),
      b = i % 3 === 1 ? edges[next() % edges.length]! : next(),
      [name, direct] = ops[i % ops.length]!,
      control = (i & 16 ? 0x800000 : 0) | (i % 7 === 0 ? i & 3 : 0);
    for (const fpu of [fast, exact]) {
      fpu.registers.fill(0x0123456789abcdefn);
      fpu.control = control;
      fpu.setWord(1, a);
      fpu.setWord(2, b);
    }
    assert.deepEqual(
      run(() => direct(fast, 3, 1, 2), fast),
      run(() => exact.execute(name, 3, 1, 2), exact),
      `case ${i}: ${name} ${a.toString(16)} ${b.toString(16)}`,
    );
  }
  assert.ok(fast.executionStats.nativeSingle > 3000);
});
