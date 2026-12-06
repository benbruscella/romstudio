import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decode, type Instruction } from './mos6502.js';
import { buildBlockGraph, type ObservedFlow } from './mos6502-blocks.js';
import {
  checkStructure,
  routineEntries,
  structureRoutine,
  type Node,
  type Routine,
} from './mos6502-structure.js';
import { compareRoutines, type EntrySample } from './mos6502-structure-check.js';
import { printReadableRoutine } from './mos6502-readable.js';
import { recover } from './recover.js';
import { Machine, RamBus } from '../runtime/mos6502.js';

function decodeAll(bus: RamBus, start: number, end: number): Instruction[] {
  const instructions: Instruction[] = [];
  for (let at = start; at < end;) {
    const i = decode(bus.bytes, at);
    instructions.push(i);
    at += i.size;
  }
  return instructions;
}

/** Original Tetris (PAL) $ABCB–$ABE7: two-sample controller filter for both players. */
const controller = [
  0xa5, 0xf5, 0x25, 0xa9, 0x85, 0xf5, 0xa5, 0xf6, 0x25, 0xaa, 0x85, 0xf6, 0xa2, 1, 0xb5, 0xf5, 0xa8,
  0x55, 0xf7, 0x35, 0xf5, 0x95, 0xf5, 0x94, 0xf7, 0xca, 0x10, 0xf2, 0x60,
];

function controllerRoutine(): { routine: Routine; instructions: Instruction[]; bus: RamBus } {
  const bus = new RamBus();
  bus.bytes.set(controller, 0xabcb);
  const instructions = decodeAll(bus, 0xabcb, 0xabcb + controller.length);
  const graph = buildBlockGraph(instructions, { entries: [0xabcb] });
  return { routine: structureRoutine(graph, 0xabcb), instructions, bus };
}

const shape = (nodes: readonly Node[]): unknown[] =>
  nodes.map((node) => {
    switch (node.kind) {
      case 'block':
        return node.block.start;
      case 'if':
        return {
          if: node.branch,
          negate: node.negate,
          then: shape(node.then),
          else: shape(node.otherwise),
        };
      case 'loop':
        return { loop: node.header, body: shape(node.body) };
      case 'exit':
        return node.exit.kind;
      case 'call':
        return { call: node.target };
      default:
        return `${node.kind} ${'loop' in node ? node.loop : node.target}`;
    }
  });

test('the Tetris controller filter structures as one loop over both players', () => {
  const { routine } = controllerRoutine();
  assert.deepEqual(shape(routine.body), [
    0xabcb,
    {
      loop: 0xabd9,
      body: [0xabd9, { if: 'BPL', negate: false, then: ['continue 43993'], else: ['break 43993'] }],
    },
    0xabe7,
    'return',
  ]);
  assert.equal(routine.sections.length, 0);
  assert.equal(
    printReadableRoutine(routine, {
      routines: new Map([[0xabcb, { name: 'filterControllers' }]]),
      memory: new Map([
        [0xf5, { name: 'pressed' }],
        [0xf7, { name: 'held' }],
        [0xa9, { name: 'secondSample' }],
      ]),
    }),
    [
      'routine filterControllers() {  // $ABCB',
      '  A = pressed                         // $ABCB LDA $F5',
      '  A = A & secondSample                // $ABCD AND $A9',
      '  pressed = A                         // $ABCF STA $F5',
      '  A = mem[$F6]                        // $ABD1 LDA $F6',
      '  A = A & mem[$AA]                    // $ABD3 AND $AA',
      '  mem[$F6] = A                        // $ABD5 STA $F6',
      '  X = $01                             // $ABD7 LDX #$01',
      '  loop {  // $ABD9',
      '    A = pressed[X]                      // $ABD9 LDA $F5,X',
      '    Y = A                               // $ABDB TAY',
      '    A = A ^ held[X]                     // $ABDC EOR $F7,X',
      '    A = A & pressed[X]                  // $ABDE AND $F5,X',
      '    pressed[X] = A                      // $ABE0 STA $F5,X',
      '    held[X] = Y                         // $ABE2 STY $F7,X',
      '    X = X - $01                         // $ABE4 DEX',
      '    if (X < $80) {',
      '      continue',
      '    } else {',
      '      break',
      '    }',
      '  }',
      '  return',
      '}',
      '',
    ].join('\n'),
  );
});

test('structured walks agree with the block graph on seeded branch outcomes', () => {
  const { routine, instructions } = controllerRoutine();
  const graph = buildBlockGraph(instructions, { entries: [0xabcb] });
  assert.deepEqual(checkStructure(graph, routine), { checked: 64 });
});

test('the structure check catches a structure that swaps a branch', () => {
  const { routine, instructions } = controllerRoutine();
  const graph = buildBlockGraph(instructions, { entries: [0xabcb] });
  const loop = routine.body[1] as Extract<Node, { kind: 'loop' }>;
  const branch = loop.body[1] as Extract<Node, { kind: 'if' }>;
  [branch.then, branch.otherwise] = [branch.otherwise, branch.then];
  assert.ok(checkStructure(graph, routine).mismatch);
});

function samples(entry: number, bus: RamBus, count: number): EntrySample[] {
  const out: EntrySample[] = [];
  for (let n = 0; n < count; n++) {
    const memory = Uint8Array.from(bus.bytes);
    for (let address = 0; address < 0x800; address++) {
      memory[address] = (address * 73 + n * 151 + ((address * n) >> 3)) & 255;
    }
    out.push({
      entry,
      cpu: {
        a: n * 17,
        x: n,
        y: 255 - n,
        sp: 0xf0,
        p: 0x24 | (n & 0xc3),
        pc: entry,
        cycles: 0,
        instructions: 0,
      },
      memory,
    });
  }
  return out;
}

test('executable structured routines match the address-function form state for state', async () => {
  const { routine, instructions, bus } = controllerRoutine();
  const [result] = await compareRoutines(instructions, [routine], samples(0xabcb, bus, 24));
  assert.deepEqual(result, { entry: 0xabcb, samples: 24, passed: 24, budgeted: 0, failures: [] });
});

test('the executable comparison reports a swapped branch at the first wrong step', async () => {
  const { routine, instructions, bus } = controllerRoutine();
  const loop = routine.body[1] as Extract<Node, { kind: 'loop' }>;
  const branch = loop.body[1] as Extract<Node, { kind: 'if' }>;
  [branch.then, branch.otherwise] = [branch.otherwise, branch.then];
  const [result] = await compareRoutines(instructions, [routine], samples(0xabcb, bus, 2));
  assert.equal(result!.passed, 0);
  assert.match(result!.failures[0]!.reason, /expected \$ab/);
});

// $8000 LDA $10      ; entry
// $8002 BEQ $8008
// $8004 LDX #1
// $8006 BNE $800C    ; always taken, into the second loop's middle
// $8008 LDX #2
// $800A DEX          ; loop A
// $800B NOP
// $800C DEX          ; loop B: entered from $8006 and from $800B → irreducible
// $800D BNE $800A
// $800F JSR $8020
// $8012 RTS
// $8020 INC $11      ; callee
// $8022 RTS
const irreducible = [
  0xa5, 0x10, 0xf0, 0x04, 0xa2, 1, 0xd0, 0x04, 0xa2, 2, 0xca, 0xea, 0xca, 0xd0, 0xfb, 0x20, 0x20,
  0x80, 0x60,
];

test('irreducible flow keeps explicit gotos, and both checks still pass', async () => {
  const bus = new RamBus();
  bus.bytes.set(irreducible, 0x8000);
  bus.bytes.set([0xe6, 0x11, 0x60], 0x8020);
  const instructions = [...decodeAll(bus, 0x8000, 0x8013), ...decodeAll(bus, 0x8020, 0x8023)];
  const graph = buildBlockGraph(instructions, { entries: [0x8000] });
  assert.deepEqual(routineEntries(graph), [0x8000, 0x8020]);
  const routine = structureRoutine(graph, 0x8000);
  assert.ok(routine.sections.length > 0, 'expected a labelled section');
  assert.deepEqual(checkStructure(graph, routine), { checked: 64 });
  const callee = structureRoutine(graph, 0x8020);
  const results = await compareRoutines(
    instructions,
    [routine, callee],
    [...samples(0x8000, bus, 12), ...samples(0x8020, bus, 4)],
  );
  assert.deepEqual(
    results.map((r) => [r.entry, r.passed, r.failures.length]),
    [
      [0x8000, 12, 0],
      [0x8020, 4, 0],
    ],
  );
  assert.match(printReadableRoutine(routine), /goto L_800C/);
  assert.match(printReadableRoutine(routine), /sub_8020\(\)/);
});

test('a JSR whose return was never observed ends the routine as a dispatch, not a return', () => {
  // $8000 JSR $8010 ; jump-table idiom: the callee discards its return address
  // $8003 .word $8020 (table data, decoded statically as BRK/JSR garbage)
  // $8010 PLA; PLA; JMP $8020
  // $8020 RTS
  const bus = new RamBus();
  bus.bytes.set([0x20, 0x10, 0x80, 0x20, 0x80], 0x8000);
  bus.bytes.set([0x68, 0x68, 0x4c, 0x20, 0x80], 0x8010);
  bus.bytes.set([0x60], 0x8020);
  const instructions = [
    ...decodeAll(bus, 0x8000, 0x8003),
    ...decodeAll(bus, 0x8010, 0x8015),
    ...decodeAll(bus, 0x8020, 0x8021),
  ];
  bus.bytes[0x1ff] = 0x12;
  bus.bytes[0x1fe] = 0x34;
  const machine = new Machine(bus);
  machine.pc = 0x8000;
  machine.sp = 0xfb;
  const trace = recover(machine, { stopAt: 0x9000, maxInstructions: 5, maxVariants: 10 });
  const observed: ObservedFlow = {
    ...trace.flow,
    visits: new Map(trace.variants.map((v) => [v.address, v.visits])),
  };
  const graph = buildBlockGraph(instructions, { entries: [0x8000], observed });
  const routine = structureRoutine(graph, 0x8000);
  assert.deepEqual(shape(routine.body), [0x8000, 'no-return']);
  assert.match(printReadableRoutine(routine), /did not return here in recorded routes/);
});
