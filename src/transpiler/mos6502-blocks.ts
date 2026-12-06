import { BRANCHES, branchTarget, type Gap, type Instruction } from './mos6502.js';

/** Basic blocks and control-flow edges over recovered 6502 instructions.
 *
 * Static edges come from the instruction rules alone. Observed edges come from a
 * recovery run, which records every source address the CPU reached after each
 * instruction. An edge can be either or both, so readers can tell executed flow
 * from flow that is only statically reachable. Targets that neither source can
 * name stay as unresolved gaps with the address that produced them.
 */

export type EdgeKind =
  | 'fallthrough'
  | 'branch-taken'
  | 'branch-not-taken'
  | 'jump'
  | 'indirect-jump'
  | 'call'
  /** From a JSR to the instruction after it, assuming the callee returns. */
  | 'call-return'
  | 'return'
  | 'interrupt-return';

export interface Edge {
  from: number;
  to: number;
  kind: EdgeKind;
  /** Follows from the instruction's encoding alone. */
  static: boolean;
  /** Times a recovery run took this edge; 0 if never observed. */
  observed: number;
}

export type BlockExit =
  | 'branch'
  | 'jump'
  | 'indirect-jump'
  | 'call'
  | 'return'
  | 'interrupt-return'
  | 'interrupt'
  /** Ends because the next address starts another block. */
  | 'fallthrough'
  /** Ends because no instruction was recovered at the next address. */
  | 'unknown-successor';

export interface Block {
  start: number;
  instructions: Instruction[];
  exit: BlockExit;
  /** Outgoing edges, static first, in encoding order (taken before not-taken). */
  successors: Edge[];
  /** Instruction visits in recovery; 0 means the block is only statically known. */
  visits: number;
}

export interface BlockGraph {
  blocks: Map<number, Block>;
  edges: Edge[];
  /** Entry addresses: reset/interrupt vectors and entries observed after a system boundary. */
  entries: number[];
  unresolved: Gap[];
}

/** Control flow recorded by a recovery run. */
export interface ObservedFlow {
  /** [from instruction address, next source address, count]. */
  edges: readonly (readonly [number, number, number])[];
  /** Source addresses execution entered from a system boundary (interrupt or service). */
  entries: readonly number[];
  /** Instruction address → visits. */
  visits?: ReadonlyMap<number, number>;
}

const RETURNS = new Set(['RTS', 'RTI']);

/** The edges an instruction's encoding implies. RTS, RTI and indirect JMP have
 * no static successor; their targets come only from observation. */
export function staticSuccessors(i: Instruction): { to: number; kind: EdgeKind }[] {
  const next = (i.address + i.size) & 0xffff;
  if (BRANCHES[i.mnemonic]) {
    return [
      { to: branchTarget(i.address, i.operand), kind: 'branch-taken' },
      { to: next, kind: 'branch-not-taken' },
    ];
  }
  switch (i.mnemonic) {
    case 'JMP':
      return i.mode === 'ind' ? [] : [{ to: i.operand, kind: 'jump' }];
    case 'JSR':
      return [
        { to: i.operand, kind: 'call' },
        { to: next, kind: 'call-return' },
      ];
    case 'RTS':
    case 'RTI':
    case 'BRK':
      return [];
    default:
      return [{ to: next, kind: 'fallthrough' }];
  }
}

function exitOf(i: Instruction): BlockExit | undefined {
  if (BRANCHES[i.mnemonic]) {
    return 'branch';
  }
  switch (i.mnemonic) {
    case 'JMP':
      return i.mode === 'ind' ? 'indirect-jump' : 'jump';
    case 'JSR':
      return 'call';
    case 'RTS':
      return 'return';
    case 'RTI':
      return 'interrupt-return';
    case 'BRK':
      return 'interrupt';
    default:
      return undefined;
  }
}

/** Classify an observed transition that the encoding does not name. */
function observedKind(i: Instruction, to: number): EdgeKind {
  if (i.mnemonic === 'RTS') {
    return 'return';
  }
  if (i.mnemonic === 'RTI') {
    return 'interrupt-return';
  }
  if (i.mnemonic === 'JMP' && i.mode === 'ind') {
    return 'indirect-jump';
  }
  if (i.mnemonic === 'JSR') {
    return to === i.operand ? 'call' : 'call-return';
  }
  return to === ((i.address + i.size) & 0xffff) ? 'fallthrough' : 'jump';
}

/** Build basic blocks from one instruction per source address.
 *
 * A block starts at an entry, at any edge target other than straight-line
 * fallthrough, and after any instruction that ends a block. A second instruction
 * at an address already taken (bank or self-modified variants) is reported, not
 * merged: blocks describe one byte variant at a time.
 */
export function buildBlockGraph(
  instructions: readonly Instruction[],
  options: { entries?: readonly number[]; observed?: ObservedFlow } = {},
): BlockGraph {
  const unresolved: Gap[] = [];
  const at = new Map<number, Instruction>();
  for (const i of instructions) {
    const existing = at.get(i.address);
    if (existing && existing.bytes.join() !== i.bytes.join()) {
      unresolved.push({
        address: i.address,
        kind: 'variant',
        detail: `A second byte variant (${i.text}) shares this address; blocks use the first (${existing.text}).`,
      });
      continue;
    }
    at.set(i.address, i);
  }

  const edges = new Map<string, Edge>();
  const addEdge = (from: number, to: number, kind: EdgeKind, isStatic: boolean, count = 0) => {
    const key = `${from}>${to}>${kind}`;
    const edge = edges.get(key);
    if (edge) {
      edge.static ||= isStatic;
      edge.observed += count;
    } else {
      edges.set(key, { from, to, kind, static: isStatic, observed: count });
    }
  };
  for (const i of at.values()) {
    for (const { to, kind } of staticSuccessors(i)) {
      addEdge(i.address, to, kind, true);
    }
  }
  for (const [from, to, count] of options.observed?.edges ?? []) {
    const i = at.get(from);
    if (!i) {
      unresolved.push({
        address: from,
        kind: 'observed-without-instruction',
        detail: `Recovery observed a transition to $${to.toString(16)} from an address with no recovered instruction.`,
      });
      continue;
    }
    // A taken branch and its fallthrough share a target when the offset is zero;
    // prefer the static classification of the same target.
    const known = staticSuccessors(i).find((edge) => edge.to === to);
    addEdge(from, to, known?.kind ?? observedKind(i, to), Boolean(known), count);
  }

  const entries = [...new Set([...(options.entries ?? []), ...(options.observed?.entries ?? [])])];
  const leaders = new Set(entries);
  // Why each leader exists: the first edge that targets it, if any. Addresses
  // that only follow a block-ending instruction need not hold code.
  const targetedBy = new Map<number, Edge>();
  for (const edge of edges.values()) {
    if (edge.kind !== 'fallthrough') {
      leaders.add(edge.to);
    }
    if (!targetedBy.has(edge.to)) {
      targetedBy.set(edge.to, edge);
    }
  }
  for (const i of at.values()) {
    if (exitOf(i)) {
      leaders.add((i.address + i.size) & 0xffff);
    }
  }

  const byFrom = new Map<number, Edge[]>();
  for (const edge of edges.values()) {
    const list = byFrom.get(edge.from) ?? [];
    list.push(edge);
    byFrom.set(edge.from, list);
  }
  const order: EdgeKind[] = [
    'branch-taken',
    'branch-not-taken',
    'call',
    'call-return',
    'jump',
    'indirect-jump',
    'return',
    'interrupt-return',
    'fallthrough',
  ];
  const successorsOf = (address: number): Edge[] =>
    (byFrom.get(address) ?? []).sort(
      (a, b) =>
        Number(b.static) - Number(a.static) ||
        order.indexOf(a.kind) - order.indexOf(b.kind) ||
        a.to - b.to,
    );

  const blocks = new Map<number, Block>();
  const visits = options.observed?.visits;
  for (const leader of [...leaders].sort((a, b) => a - b)) {
    if (!at.has(leader)) {
      const reason = targetedBy.get(leader);
      if (reason || entries.includes(leader)) {
        unresolved.push({
          address: leader,
          kind: 'unrecovered-target',
          detail: reason
            ? `${reason.kind} from $${reason.from.toString(16)} reaches an address with no recovered instruction.`
            : 'Entry has no recovered instruction.',
        });
      }
      continue;
    }
    const block: Block = {
      start: leader,
      instructions: [],
      exit: 'fallthrough',
      successors: [],
      visits: 0,
    };
    let address = leader;
    for (;;) {
      const i = at.get(address)!;
      block.instructions.push(i);
      block.visits += visits?.get(address) ?? 0;
      const exit = exitOf(i);
      const next = (address + i.size) & 0xffff;
      if (exit) {
        block.exit = exit;
        break;
      }
      if (!at.has(next)) {
        block.exit = 'unknown-successor';
        break;
      }
      if (leaders.has(next)) {
        break;
      }
      address = next;
    }
    const last = block.instructions[block.instructions.length - 1]!;
    block.successors = successorsOf(last.address);
    blocks.set(leader, block);
  }
  for (const i of at.values()) {
    if (
      (i.mnemonic === 'JMP' && i.mode === 'ind') ||
      RETURNS.has(i.mnemonic) ||
      i.mnemonic === 'BRK'
    ) {
      if (!(byFrom.get(i.address) ?? []).length) {
        unresolved.push({
          address: i.address,
          kind: i.mnemonic === 'BRK' ? 'interrupt' : 'dynamic-control',
          detail: `${i.text} has no static target and no observed one.`,
        });
      }
    }
  }
  return {
    blocks,
    edges: [...edges.values()].sort((a, b) => a.from - b.from || a.to - b.to),
    entries,
    unresolved: unresolved.sort((a, b) => a.address - b.address),
  };
}
