import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decode, type Instruction } from './mos6502.js';
import { buildBlockGraph } from './mos6502-blocks.js';
import { recover } from './recover.js';
import { Machine, RamBus } from '../runtime/mos6502.js';

function program(bytes: number[], start = 0x8000): { instructions: Instruction[]; bus: RamBus } {
  const bus = new RamBus();
  bus.bytes.set(bytes, start);
  const instructions: Instruction[] = [];
  for (let at = start; at < start + bytes.length;) {
    const i = decode(bus.bytes, at);
    instructions.push(i);
    at += i.size;
  }
  return { instructions, bus };
}

// $8000 LDX #3
// $8002 DEX          ← loop
// $8003 BNE $8002
// $8005 JSR $800C
// $8008 JMP ($0010)
// $800B BRK
// $800C RTS
const loop = [0xa2, 3, 0xca, 0xd0, 0xfd, 0x20, 0x0c, 0x80, 0x6c, 0x10, 0x00, 0x00, 0x60];

test('static blocks split at branch targets, calls and returns', () => {
  const { instructions } = program(loop);
  const graph = buildBlockGraph(instructions, { entries: [0x8000] });
  assert.deepEqual(
    [...graph.blocks.values()].map((b) => [b.start, b.instructions.length, b.exit]),
    [
      [0x8000, 1, 'fallthrough'],
      [0x8002, 2, 'branch'],
      [0x8005, 1, 'call'],
      [0x8008, 1, 'indirect-jump'],
      [0x800b, 1, 'interrupt'],
      [0x800c, 1, 'return'],
    ],
  );
  assert.deepEqual(
    graph.blocks.get(0x8002)!.successors.map((e) => [e.kind, e.to, e.static, e.observed]),
    [
      ['branch-taken', 0x8002, true, 0],
      ['branch-not-taken', 0x8005, true, 0],
    ],
  );
  // Indirect jumps, returns and BRK have no static target; they stay visible.
  assert.deepEqual(
    graph.unresolved.map((gap) => [gap.address, gap.kind]),
    [
      [0x8008, 'dynamic-control'],
      [0x800b, 'interrupt'],
      [0x800c, 'dynamic-control'],
    ],
  );
});

test('observed flow marks executed edges and resolves returns and indirect jumps', () => {
  const { instructions, bus } = program(loop);
  bus.bytes[0x10] = 0x0b;
  bus.bytes[0x11] = 0x80;
  const machine = new Machine(bus);
  machine.pc = 0x8000;
  const trace = recover(machine, { stopAt: 0x800b, maxInstructions: 100, maxVariants: 100 });
  assert.equal(trace.stop, 'checkpoint');
  const graph = buildBlockGraph(instructions, {
    entries: [0x8000],
    observed: {
      ...trace.flow,
      visits: new Map(trace.variants.map((v) => [v.address, v.visits])),
    },
  });
  const edge = (from: number, to: number) =>
    graph.edges
      .filter((e) => e.from === from && e.to === to)
      .map((e) => [e.kind, e.static, e.observed]);
  assert.deepEqual(edge(0x8003, 0x8002), [['branch-taken', true, 2]]);
  assert.deepEqual(edge(0x8003, 0x8005), [['branch-not-taken', true, 1]]);
  assert.deepEqual(edge(0x8005, 0x800c), [['call', true, 1]]);
  // The return and the indirect jump are known only from observation.
  assert.deepEqual(edge(0x800c, 0x8008), [['return', false, 1]]);
  assert.deepEqual(edge(0x8008, 0x800b), [['indirect-jump', false, 1]]);
  assert.equal(graph.blocks.get(0x8002)!.visits, 6);
  assert.equal(graph.blocks.get(0x800b)!.visits, 0);
  assert.deepEqual(
    graph.unresolved.map((gap) => [gap.address, gap.kind]),
    [[0x800b, 'interrupt']],
  );
  assert.deepEqual(trace.flow.entries, [0x8000]);
});

test('a second byte variant at an address is reported, not merged', () => {
  const first = program([0xea, 0x60]).instructions;
  const second = program([0xe8, 0x60]).instructions;
  const graph = buildBlockGraph([...first, second[0]!], { entries: [0x8000] });
  assert.equal(graph.blocks.get(0x8000)!.instructions[0]!.mnemonic, 'NOP');
  assert.ok(graph.unresolved.some((gap) => gap.kind === 'variant' && gap.address === 0x8000));
});

test('targets without recovered instructions stay unresolved with their source', () => {
  const { instructions } = program([0x4c, 0x00, 0x90]);
  const graph = buildBlockGraph(instructions, { entries: [0x8000] });
  assert.deepEqual(graph.unresolved, [
    {
      address: 0x9000,
      kind: 'unrecovered-target',
      detail: 'jump from $8000 reaches an address with no recovered instruction.',
    },
  ]);
});
