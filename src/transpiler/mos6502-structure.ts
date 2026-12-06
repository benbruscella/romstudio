import { BRANCHES, type Gap } from './mos6502.js';
import type { Block, BlockGraph } from './mos6502-blocks.js';

/** Structured routines over a 6502 block graph.
 *
 * A routine starts at an entry (reset or interrupt vector, observed system entry),
 * a JSR target or an observed indirect-jump target, and owns the blocks reachable
 * from there without calling or returning. Its blocks are arranged as loops,
 * conditionals and calls. Where that is not possible the routine keeps an explicit
 * `goto` to a labelled section, so no edge of the block graph is dropped.
 *
 * The structured routine is a second view. The address-function form produced by
 * lift.ts stays the executable reference, and every structured routine is checked
 * against it (structureWalk below, and the executable comparison in
 * mos6502-structure-check.ts).
 */

export type Exit =
  /** `jumps`: routines this RTS reached as a jump through a pushed address. */
  | { kind: 'return'; jumps?: number[] }
  | { kind: 'interrupt-return' }
  /** Continues in another routine without returning here. */
  | { kind: 'tail-call'; target: number }
  /** Indirect jump: the targets observed in recovery, possibly none. */
  | { kind: 'dispatch'; targets: number[] }
  /** A JSR whose return was never observed (for example a jump-table dispatcher
   * that discards its return address). */
  | { kind: 'no-return'; target: number }
  | { kind: 'interrupt' }
  /** No recovered instruction at the next address. */
  | { kind: 'unknown'; target?: number };

export type Node =
  /** Execute every instruction of the block, including its final control instruction. */
  | { kind: 'block'; block: Block }
  /** Condition: the block's final branch is taken (or not, when negated). */
  | {
      kind: 'if';
      at: number;
      branch: string;
      negate: boolean;
      then: Node[];
      otherwise: Node[];
    }
  | { kind: 'loop'; header: number; body: Node[] }
  | { kind: 'break'; loop: number }
  | { kind: 'continue'; loop: number }
  /** The preceding JSR's callee runs, then control returns after the JSR. */
  | { kind: 'call'; target: number; returnTo: number }
  | { kind: 'goto'; target: number }
  | { kind: 'exit'; exit: Exit };

export interface Routine {
  entry: number;
  blocks: Map<number, Block>;
  body: Node[];
  /** Out-of-line sections reached by goto, in label order. */
  sections: { label: number; body: Node[] }[];
  /** Instruction visits of the entry block in recovery. */
  visits: number;
  /** Executed instructions in this routine's blocks / all instructions. */
  executedInstructions: number;
  instructions: number;
  gaps: Gap[];
}

const returnJumps = new WeakMap<BlockGraph, Set<number>>();

/** Targets that an RTS reached without any JSR returning there: the RTS was used
 * as a jump through an address the program pushed (a jump-table idiom). */
export function returnJumpTargets(graph: BlockGraph): Set<number> {
  let targets = returnJumps.get(graph);
  if (!targets) {
    const afterCalls = new Set(
      graph.edges.filter((e) => e.kind === 'call-return').map((e) => e.to),
    );
    targets = new Set(
      graph.edges
        .filter((e) => e.kind === 'return' && e.observed > 0 && !afterCalls.has(e.to))
        .map((e) => e.to),
    );
    returnJumps.set(graph, targets);
  }
  return targets;
}

/** Routine entries: graph entries, call targets, and observed indirect-jump and
 * return-jump targets. */
export function routineEntries(graph: BlockGraph): number[] {
  const entries = new Set([...graph.entries, ...returnJumpTargets(graph)]);
  for (const edge of graph.edges) {
    if (edge.kind === 'call' || edge.kind === 'indirect-jump') {
      entries.add(edge.to);
    }
  }
  return [...entries].filter((entry) => graph.blocks.has(entry)).sort((a, b) => a - b);
}

type Step =
  | { kind: 'next'; to: number }
  | { kind: 'branch'; taken: number; notTaken: number }
  | { kind: 'call'; target: number; returnTo: number }
  | { kind: 'exit'; exit: Exit };

/** How control leaves a block, from the routine's point of view. */
export function blockStep(graph: BlockGraph, block: Block): Step {
  const edge = (kind: string) => block.successors.find((e) => e.kind === kind);
  switch (block.exit) {
    case 'branch':
      return {
        kind: 'branch',
        taken: edge('branch-taken')!.to,
        notTaken: edge('branch-not-taken')!.to,
      };
    case 'fallthrough':
    case 'jump':
      return { kind: 'next', to: (edge('fallthrough') ?? edge('jump'))!.to };
    case 'call': {
      const call = edge('call')!,
        back = edge('call-return')!;
      // The callee returns here if recovery saw it do so, if the code after the
      // call ran, or if the JSR itself never ran (no evidence either way).
      const returns =
        back.observed > 0 || (graph.blocks.get(back.to)?.visits ?? 0) > 0 || block.visits === 0;
      return returns
        ? { kind: 'call', target: call.to, returnTo: back.to }
        : { kind: 'exit', exit: { kind: 'no-return', target: call.to } };
    }
    case 'indirect-jump':
      return {
        kind: 'exit',
        exit: {
          kind: 'dispatch',
          targets: block.successors.filter((e) => e.kind === 'indirect-jump').map((e) => e.to),
        },
      };
    case 'return': {
      const jumps = returnJumpTargets(graph);
      const targets = block.successors
        .filter((e) => e.kind === 'return' && jumps.has(e.to))
        .map((e) => e.to);
      return {
        kind: 'exit',
        exit: targets.length ? { kind: 'return', jumps: targets } : { kind: 'return' },
      };
    }
    case 'interrupt-return':
      return { kind: 'exit', exit: { kind: 'interrupt-return' } };
    case 'interrupt':
      return { kind: 'exit', exit: { kind: 'interrupt' } };
    case 'unknown-successor':
      return { kind: 'exit', exit: { kind: 'unknown' } };
  }
}

/** Intra-routine successors after classifying targets that leave the routine. */
function classify(
  graph: BlockGraph,
  entry: number,
  entries: ReadonlySet<number>,
  target: number,
): { kind: 'block'; to: number } | { kind: 'exit'; exit: Exit } {
  if (target !== entry && entries.has(target)) {
    return { kind: 'exit', exit: { kind: 'tail-call', target } };
  }
  if (!graph.blocks.has(target)) {
    return { kind: 'exit', exit: { kind: 'unknown', target } };
  }
  return { kind: 'block', to: target };
}

const VIRTUAL_EXIT = -1;

/** Immediate dominators by the iterative Cooper–Harvey–Kennedy method. */
function dominators(
  root: number,
  successors: (node: number) => number[],
  predecessors: Map<number, number[]>,
): { idom: Map<number, number>; order: number[] } {
  const order: number[] = [],
    seen = new Set<number>();
  const visit = (node: number) => {
    // Iterative post-order: routines can be long chains.
    const stack: [number, number][] = [[node, 0]];
    seen.add(node);
    while (stack.length) {
      const top = stack[stack.length - 1]!;
      const next = successors(top[0])[top[1]++];
      if (next === undefined) {
        order.push(top[0]);
        stack.pop();
      } else if (!seen.has(next)) {
        seen.add(next);
        stack.push([next, 0]);
      }
    }
  };
  visit(root);
  order.reverse();
  const index = new Map(order.map((node, i) => [node, i]));
  const idom = new Map<number, number>([[root, root]]);
  const intersect = (a: number, b: number): number => {
    while (a !== b) {
      while (index.get(a)! > index.get(b)!) {
        a = idom.get(a)!;
      }
      while (index.get(b)! > index.get(a)!) {
        b = idom.get(b)!;
      }
    }
    return a;
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const node of order) {
      if (node === root) {
        continue;
      }
      let candidate: number | undefined;
      for (const p of predecessors.get(node) ?? []) {
        if (idom.has(p) && index.has(p)) {
          candidate = candidate === undefined ? p : intersect(p, candidate);
        }
      }
      if (candidate !== undefined && idom.get(node) !== candidate) {
        idom.set(node, candidate);
        changed = true;
      }
    }
  }
  return { idom, order };
}

const dominates = (idom: Map<number, number>, a: number, b: number): boolean => {
  for (let node = b; ; node = idom.get(node)!) {
    if (node === a) {
      return true;
    }
    if (idom.get(node) === node || !idom.has(node)) {
      return false;
    }
  }
};

export function structureRoutine(
  graph: BlockGraph,
  entry: number,
  entries: ReadonlySet<number> = new Set(routineEntries(graph)),
): Routine {
  // Collect the routine's blocks and intra-routine edges.
  const blocks = new Map<number, Block>();
  const succ = new Map<number, number[]>();
  const pending = [entry];
  while (pending.length) {
    const start = pending.pop()!;
    if (blocks.has(start)) {
      continue;
    }
    const block = graph.blocks.get(start)!;
    blocks.set(start, block);
    const step = blockStep(graph, block);
    const targets =
      step.kind === 'next'
        ? [step.to]
        : step.kind === 'branch'
          ? [step.taken, step.notTaken]
          : step.kind === 'call'
            ? [step.returnTo]
            : [];
    const inside: number[] = [];
    for (const target of targets) {
      const c = classify(graph, entry, entries, target);
      if (c.kind === 'block' && !inside.includes(c.to)) {
        inside.push(c.to);
        pending.push(c.to);
      }
    }
    succ.set(start, inside);
  }
  const successors = (node: number) => succ.get(node) ?? [];
  const preds = new Map<number, number[]>();
  for (const [from, list] of succ) {
    for (const to of list) {
      preds.set(to, [...(preds.get(to) ?? []), from]);
    }
  }

  // Natural loops from back edges u → h where h dominates u.
  const { idom } = dominators(entry, successors, preds);
  const loops = new Map<number, Set<number>>();
  const backEdges = new Set<string>();
  for (const [from, list] of succ) {
    for (const to of list) {
      if (dominates(idom, to, from)) {
        backEdges.add(`${from}>${to}`);
        const body = loops.get(to) ?? new Set([to]);
        const work = [from];
        while (work.length) {
          const node = work.pop()!;
          if (!body.has(node)) {
            body.add(node);
            work.push(...(preds.get(node) ?? []));
          }
        }
        loops.set(to, body);
      }
    }
  }

  // Post-dominators on the acyclic graph (back edges removed) give join points.
  const forward = (node: number) =>
    successors(node).filter((to) => !backEdges.has(`${node}>${to}`));
  const reverseSucc = (node: number): number[] =>
    node === VIRTUAL_EXIT
      ? [...blocks.keys()].filter((b) => forward(b).length === 0)
      : (preds.get(node) ?? []).filter((p) => !backEdges.has(`${p}>${node}`));
  const reversePreds = new Map<number, number[]>();
  for (const b of blocks.keys()) {
    const list = forward(b);
    reversePreds.set(b, list.length ? list : [VIRTUAL_EXIT]);
  }
  const { idom: ipdom } = dominators(VIRTUAL_EXIT, reverseSucc, reversePreds);

  interface LoopContext {
    header: number;
    follow: number | undefined;
    body: Set<number>;
  }
  const followOf = (header: number, body: Set<number>): number | undefined => {
    for (let node = ipdom.get(header); node !== undefined && node !== VIRTUAL_EXIT;) {
      if (!body.has(node)) {
        return node;
      }
      const up = ipdom.get(node);
      if (up === node) {
        break;
      }
      node = up;
    }
    const exits = new Set<number>();
    for (const node of body) {
      for (const to of successors(node)) {
        if (!body.has(to)) {
          exits.add(to);
        }
      }
    }
    return exits.size ? Math.min(...exits) : undefined;
  };

  const placed = new Set<number>();
  const gotoTargets: number[] = [];

  const sequence = (start: number, stop: number | undefined, context: LoopContext[]): Node[] => {
    const out: Node[] = [];
    let node: number | undefined = start;
    while (node !== undefined && node !== stop) {
      const loop = [...context].reverse().find((l) => l.header === node);
      if (loop) {
        out.push({ kind: 'continue', loop: loop.header });
        return out;
      }
      const leaving = [...context].reverse().find((l) => l.follow === node);
      if (leaving) {
        out.push({ kind: 'break', loop: leaving.header });
        return out;
      }
      if (placed.has(node)) {
        out.push({ kind: 'goto', target: node });
        if (!gotoTargets.includes(node)) {
          gotoTargets.push(node);
        }
        return out;
      }
      const body = loops.get(node);
      if (body) {
        const inner: LoopContext = { header: node, follow: followOf(node, body), body };
        const nested = [...context, inner];
        const loopBody: Node[] = [];
        const after = place(node, undefined, nested, loopBody);
        if (after !== undefined) {
          loopBody.push(...sequence(after, undefined, nested));
        }
        out.push({ kind: 'loop', header: node, body: loopBody });
        node = inner.follow;
        continue;
      }
      node = place(node, stop, context, out);
    }
    return out;
  };

  /** Emit one block and its control; return the node that follows, if any. */
  const place = (
    start: number,
    stop: number | undefined,
    context: LoopContext[],
    out: Node[],
  ): number | undefined => {
    placed.add(start);
    const block = blocks.get(start)!;
    out.push({ kind: 'block', block });
    const step = blockStep(graph, block);
    const go = (target: number): number | undefined => {
      const c = classify(graph, entry, entries, target);
      if (c.kind === 'exit') {
        out.push({ kind: 'exit', exit: c.exit });
        return undefined;
      }
      return c.to;
    };
    switch (step.kind) {
      case 'exit':
        out.push({ kind: 'exit', exit: step.exit });
        return undefined;
      case 'next':
        return go(step.to);
      case 'call':
        out.push({ kind: 'call', target: step.target, returnTo: step.returnTo });
        return go(step.returnTo);
      case 'branch': {
        const inner = context[context.length - 1];
        let join: number | undefined = ipdom.get(start);
        if (join === VIRTUAL_EXIT || (inner && join !== undefined && !inner.body.has(join))) {
          join = undefined;
        }
        if (join === undefined && stop !== undefined) {
          join = stop;
        }
        const arm = (target: number): Node[] => {
          const c = classify(graph, entry, entries, target);
          return c.kind === 'exit'
            ? [{ kind: 'exit', exit: c.exit }]
            : sequence(c.to, join, context);
        };
        const taken = arm(step.taken),
          notTaken = arm(step.notTaken);
        const negate = taken.length === 0 && notTaken.length > 0;
        out.push({
          kind: 'if',
          at: block.instructions[block.instructions.length - 1]!.address,
          branch: block.instructions[block.instructions.length - 1]!.mnemonic,
          negate,
          then: negate ? notTaken : taken,
          otherwise: negate ? [] : notTaken,
        });
        return join === stop ? undefined : join;
      }
    }
  };

  const body = sequence(entry, undefined, []);
  const sections: Routine['sections'] = [];
  for (let i = 0; i < gotoTargets.length; i++) {
    // A goto target already placed inside another structure is emitted again
    // under its label, so every goto lands on the start of a section.
    const label = gotoTargets[i]!;
    placed.delete(label);
    sections.push({ label, body: sequence(label, undefined, []) });
  }
  sections.sort((a, b) => a.label - b.label);

  let instructions = 0,
    executedInstructions = 0;
  for (const block of blocks.values()) {
    instructions += block.instructions.length;
    if (block.visits > 0) {
      executedInstructions += block.instructions.length;
    }
  }
  const owned = new Set([...blocks.values()].flatMap((b) => b.instructions.map((i) => i.address)));
  return {
    entry,
    blocks,
    body,
    sections,
    visits: graph.blocks.get(entry)!.visits,
    executedInstructions,
    instructions,
    gaps: graph.unresolved.filter((gap) => owned.has(gap.address)),
  };
}

/** One path through a routine: blocks entered, and how the path ended. */
export interface Walk {
  blocks: number[];
  end: string;
}

/** Follow a routine's block graph with a branch oracle. */
export function graphWalk(
  graph: BlockGraph,
  routine: Routine,
  taken: (at: number) => boolean,
  limit = 256,
): Walk {
  const entries = new Set(routineEntries(graph));
  const blocks: number[] = [];
  let node: number | undefined = routine.entry;
  const end = (exit: Exit): Walk => ({ blocks, end: exitKey(exit) });
  while (node !== undefined) {
    if (blocks.length >= limit) {
      return { blocks, end: 'limit' };
    }
    blocks.push(node);
    const block = graph.blocks.get(node)!;
    const step = blockStep(graph, block);
    let target: number;
    switch (step.kind) {
      case 'exit':
        return end(step.exit);
      case 'next':
        target = step.to;
        break;
      case 'call':
        target = step.returnTo;
        break;
      case 'branch':
        target = taken(block.instructions[block.instructions.length - 1]!.address)
          ? step.taken
          : step.notTaken;
        break;
    }
    const c = classify(graph, routine.entry, entries, target);
    if (c.kind === 'exit') {
      return end(c.exit);
    }
    node = c.to;
  }
  return { blocks, end: 'none' };
}

const exitKey = (exit: Exit): string =>
  exit.kind === 'tail-call' || exit.kind === 'no-return'
    ? `${exit.kind}:${exit.target}`
    : exit.kind === 'dispatch'
      ? `dispatch:${exit.targets.join(',')}`
      : exit.kind === 'unknown'
        ? `unknown:${exit.target ?? ''}`
        : exit.kind;

class Ended extends Error {
  constructor(readonly end: string) {
    super(end);
  }
}

/** Follow a structured routine with the same branch oracle. */
export function structureWalk(routine: Routine, taken: (at: number) => boolean, limit = 256): Walk {
  const blocks: number[] = [];
  const sections = new Map(routine.sections.map((s) => [s.label, s.body]));
  class Jump {
    constructor(
      readonly kind: 'break' | 'continue' | 'goto',
      readonly target: number,
    ) {}
  }
  const run = (nodes: Node[]): void => {
    for (const node of nodes) {
      switch (node.kind) {
        case 'block':
          if (blocks.length >= limit) {
            throw new Ended('limit');
          }
          blocks.push(node.block.start);
          break;
        case 'if': {
          const condition = taken(node.at) !== node.negate;
          run(condition ? node.then : node.otherwise);
          break;
        }
        case 'loop':
          for (;;) {
            try {
              run(node.body);
              // A body that ends without a transfer repeats, as a loop does.
            } catch (jump) {
              if (jump instanceof Jump && jump.target === node.header) {
                if (jump.kind === 'break') {
                  break;
                }
                if (jump.kind === 'continue') {
                  continue;
                }
              }
              throw jump;
            }
          }
          break;
        case 'break':
        case 'continue':
        case 'goto':
          throw new Jump(node.kind, node.kind === 'goto' ? node.target : node.loop);
        case 'call':
          break;
        case 'exit':
          throw new Ended(exitKey(node.exit));
      }
    }
  };
  let current: Node[] = routine.body;
  for (;;) {
    try {
      run(current);
      return { blocks, end: 'none' };
    } catch (signal) {
      if (signal instanceof Ended) {
        return { blocks, end: signal.end };
      }
      if (signal instanceof Jump && signal.kind === 'goto' && sections.has(signal.target)) {
        current = sections.get(signal.target)!;
        continue;
      }
      throw signal;
    }
  }
}

/** Compare graph and structured walks over seeded branch outcomes, in the manner
 * of arcade-decomp's check_structure.py. Returns the first disagreement. */
export function checkStructure(
  graph: BlockGraph,
  routine: Routine,
  seeds = 64,
): { checked: number; mismatch?: { seed: number; graph: Walk; structured: Walk } } {
  const branches = [...routine.blocks.values()]
    .filter((b) => b.exit === 'branch')
    .map((b) => b.instructions[b.instructions.length - 1]!.address);
  for (let seed = 0; seed < seeds; seed++) {
    // Each branch's outcomes follow its own small generator, so the two walks
    // see the same outcome for the n-th execution of the same branch.
    const oracle = () => {
      const counts = new Map<number, number>();
      return (at: number) => {
        const n = counts.get(at) ?? 0;
        counts.set(at, n + 1);
        if (seed === 0) {
          return false;
        }
        if (seed === 1) {
          return n < 3;
        }
        let x = (seed * 2654435761 + at * 40503 + n * 9973) >>> 0;
        x ^= x >>> 15;
        x = Math.imul(x, 2246822519) >>> 0;
        x ^= x >>> 13;
        return (x & 3) !== 0 || branches.length === 0;
      };
    };
    const expected = graphWalk(graph, routine, oracle());
    const actual = structureWalk(routine, oracle());
    if (expected.end !== actual.end || expected.blocks.join() !== actual.blocks.join()) {
      return { checked: seed, mismatch: { seed, graph: expected, structured: actual } };
    }
  }
  return { checked: seeds };
}

export const branchFlag = (mnemonic: string) => BRANCHES[mnemonic]!;
