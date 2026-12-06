import { test } from 'node:test';
import assert from 'node:assert/strict';
import { identifier, structuredStudy } from './structured-study.js';
import { decode, type Instruction } from '../transpiler/mos6502.js';
import { recover } from '../transpiler/recover.js';
import { Machine, RamBus } from '../runtime/mos6502.js';
import type { EntrySample } from '../transpiler/mos6502-structure-check.js';

test('reviewed phrases become stable identifiers', () => {
  assert.equal(identifier('Read controllers twice'), 'readControllersTwice');
  assert.equal(identifier('MMC1 serial write ($ACBD)'), 'mmc1SerialWriteAcbd');
  assert.equal(identifier('2-player filter'), '_2PlayerFilter');
});

// $8000 LDX #2      reset
// $8002 JSR $8010
// $8005 DEX
// $8006 BNE $8002
// $8008 JMP $8008   idle forever
// $8010 INC $20     callee
// $8012 RTS
// $8020 LDA #1      never executed
// $8022 RTS
function program() {
  const bus = new RamBus();
  bus.bytes.set([0xa2, 2, 0x20, 0x10, 0x80, 0xca, 0xd0, 0xfa, 0x4c, 0x08, 0x80], 0x8000);
  bus.bytes.set([0xe6, 0x20, 0x60], 0x8010);
  bus.bytes.set([0xa9, 1, 0x60], 0x8020);
  const decodeRange = (start: number, end: number) => {
    const out: Instruction[] = [];
    for (let at = start; at < end;) {
      const i = decode(bus.bytes, at);
      out.push(i);
      at += i.size;
    }
    return out;
  };
  return {
    bus,
    instructions: [
      ...decodeRange(0x8000, 0x800b),
      ...decodeRange(0x8010, 0x8013),
      ...decodeRange(0x8020, 0x8023),
    ],
  };
}

test('a study names, structures, checks and accounts for every reachable routine', async () => {
  const { bus, instructions } = program();
  const samples: EntrySample[] = [];
  const machine = new Machine(bus);
  machine.pc = 0x8000;
  let previous: Instruction | undefined;
  const trace = recover(machine, {
    stopAt: 0x8008,
    maxInstructions: 100,
    maxVariants: 100,
    onFetch: (i) => {
      if (previous?.mnemonic === 'JSR' || !previous) {
        samples.push({ entry: i.address, cpu: machine.snapshot(), memory: bus.bytes.slice() });
      }
      previous = i;
    },
  });
  const study = await structuredStudy({
    traces: [trace],
    staticInstructions: instructions,
    vectors: { reset: 0x8000, nmi: 0x8020, irq: 0x8020 },
    samples,
    symbols: [
      {
        start: 0x8010,
        end: 0x8012,
        name: 'Count calls',
        detail: 'Increments $20.',
        evidence: 'test',
      },
    ],
    scope: 'Synthetic.',
  });
  assert.deepEqual(
    study.routines.map((r) => [
      r.label,
      r.executed,
      r.checks.structure,
      r.checks.samples,
      r.checks.passed,
    ]),
    [
      ['reset', true, 'passed', 1, 1],
      ['countCalls', true, 'passed', 2, 2],
      ['irq', false, 'passed', 0, 0],
    ],
  );
  assert.equal(study.routines[1]!.name?.evidence, 'test');
  assert.match(study.routines[0]!.text, /countCalls\(\)/);
  assert.deepEqual(
    {
      executed: study.report.executedRoutines,
      checked: study.report.checkedExecutedRoutines,
      structured: study.report.structuredExecutedInstructions,
      executedInstructions: study.report.executedInstructions,
      never: study.report.neverExecutedInstructions,
      onlyAddressFunctions: study.report.addressFunctionOnlyInstructions,
    },
    {
      executed: 2,
      checked: 2,
      structured: 6,
      executedInstructions: 6,
      // JMP $8008 never ran (recovery stopped at it); $8020's two instructions never ran.
      never: 3,
      onlyAddressFunctions: 0,
    },
  );
});

test('a routine that disagrees with the original fails its check instead of being shown as checked', async () => {
  const { bus, instructions } = program();
  const machine = new Machine(bus);
  machine.pc = 0x8000;
  const trace = recover(machine, { stopAt: 0x8008, maxInstructions: 100, maxVariants: 100 });
  // A sample whose recorded PC is not the routine's entry cannot match its structure.
  const wrong: EntrySample = {
    entry: 0x8010,
    cpu: { ...machine.snapshot(), pc: 0x8012 },
    memory: bus.bytes.slice(),
  };
  const study = await structuredStudy({
    traces: [trace],
    staticInstructions: instructions,
    vectors: { reset: 0x8000, nmi: 0x8020, irq: 0x8020 },
    samples: [wrong],
    symbols: [],
    scope: 'Synthetic.',
  });
  const callee = study.routines.find((r) => r.entry === 0x8010)!;
  assert.equal(callee.checks.failures.length, 1);
  assert.equal(study.report.checkedExecutedRoutines, study.report.executedRoutines - 1);
});
