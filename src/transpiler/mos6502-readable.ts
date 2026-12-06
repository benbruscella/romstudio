import { BRANCHES, type Instruction } from './mos6502.js';
import { lowerInstruction, type Expression, type Local, type Statement } from './mos6502-ir.js';
import type { Block } from './mos6502-blocks.js';
import type { Exit, Node, Routine } from './mos6502-structure.js';

/** Reviewed names for one game, kept apart from recovered facts. Names never
 * change what is generated or executed; they only label the readable view. */
export interface Symbols {
  routines: ReadonlyMap<number, { name: string; summary?: string }>;
  memory: ReadonlyMap<number, { name: string }>;
}

export const NO_SYMBOLS: Symbols = { routines: new Map(), memory: new Map() };

const hex = (value: number, width: number) =>
  '$' + value.toString(16).toUpperCase().padStart(width, '0');
const byte = (value: number) => hex(value, value > 0xff ? 4 : 2);

export function routineLabel(entry: number, symbols: Symbols = NO_SYMBOLS): string {
  return (
    symbols.routines.get(entry)?.name ?? `sub_${entry.toString(16).toUpperCase().padStart(4, '0')}`
  );
}

/** Readable text for one structured routine. Each line keeps its source address. */
export function printReadableRoutine(routine: Routine, symbols: Symbols = NO_SYMBOLS): string {
  const lines: string[] = [];
  const name = routineLabel(routine.entry, symbols);
  const summary = symbols.routines.get(routine.entry)?.summary;
  if (summary) {
    lines.push(`// ${summary}`);
  }
  lines.push(`routine ${name}() {  // ${hex(routine.entry, 4)}`);
  const printer = new Printer(symbols, lines);
  printer.nodes(routine.body, '  ', []);
  for (const section of routine.sections) {
    lines.push(`L_${hex(section.label, 4).slice(1)}:`);
    printer.nodes(section.body, '  ', []);
  }
  lines.push('}');
  return lines.join('\n') + '\n';
}

class Printer {
  constructor(
    private readonly symbols: Symbols,
    private readonly lines: string[],
  ) {}

  nodes(nodes: readonly Node[], indent: string, loops: number[]): void {
    for (const node of nodes) {
      switch (node.kind) {
        case 'block':
          this.block(node.block, indent);
          break;
        case 'if': {
          const condition = this.condition(node);
          this.lines.push(`${indent}if (${condition}) {`);
          this.nodes(node.then, indent + '  ', loops);
          if (node.otherwise.length) {
            this.lines.push(`${indent}} else {`);
            this.nodes(node.otherwise, indent + '  ', loops);
          }
          this.lines.push(`${indent}}`);
          break;
        }
        case 'loop':
          this.lines.push(`${indent}loop {  // ${hex(node.header, 4)}`);
          this.nodes(node.body, indent + '  ', [...loops, node.header]);
          this.lines.push(`${indent}}`);
          break;
        case 'break':
        case 'continue': {
          const inner = loops[loops.length - 1] === node.loop;
          this.lines.push(`${indent}${node.kind}${inner ? '' : ` ${hex(node.loop, 4)}`}`);
          break;
        }
        case 'call':
          this.lines.push(`${indent}${routineLabel(node.target, this.symbols)}()`);
          break;
        case 'goto':
          this.lines.push(`${indent}goto L_${hex(node.target, 4).slice(1)}`);
          break;
        case 'exit':
          this.lines.push(`${indent}${this.exit(node.exit)}`);
          break;
      }
    }
  }

  private exit(exit: Exit): string {
    switch (exit.kind) {
      case 'return':
        return exit.jumps
          ? `return  // also jumps through a pushed address; observed: ${exit.jumps.map((t) => routineLabel(t, this.symbols)).join(', ')}`
          : 'return';
      case 'interrupt-return':
        return 'return from interrupt';
      case 'tail-call':
        return `return ${routineLabel(exit.target, this.symbols)}()  // tail call`;
      case 'dispatch':
        return exit.targets.length
          ? `jump indirect  // observed: ${exit.targets.map((t) => routineLabel(t, this.symbols)).join(', ')}`
          : 'jump indirect  // no target observed';
      case 'no-return':
        return `${routineLabel(exit.target, this.symbols)}()  // did not return here in recorded routes`;
      case 'interrupt':
        return 'break  // BRK: needs interrupt service support';
      case 'unknown':
        return exit.target === undefined
          ? 'stop  // no recovered instruction follows'
          : `stop  // no recovered instruction at ${hex(exit.target, 4)}`;
    }
  }

  /** The source of a branch's flag, when the same block sets it and nothing
   * between changes the value it describes. */
  private condition(node: Extract<Node, { kind: 'if' }>): string {
    const flag = BRANCHES[node.branch]!;
    const derived = this.lastCondition.get(node.at);
    let text: string;
    if (derived) {
      text = flag.set ? derived.set : derived.clear;
    } else {
      const letter = { 1: 'C', 2: 'Z', 64: 'V', 128: 'N' }[flag.flag]!;
      text = flag.set ? letter : `!${letter}`;
    }
    return node.negate ? negate(text) : text;
  }

  private readonly lastCondition = new Map<number, { set: string; clear: string }>();

  private block(block: Block, indent: string): void {
    const last = block.instructions[block.instructions.length - 1]!;
    const branch = BRANCHES[last.mnemonic];
    let consumed: Instruction | undefined;
    if (branch) {
      const found = this.flagSource(block, branch.flag);
      if (found) {
        this.lastCondition.set(last.address, found.condition);
        consumed = found.compare;
      }
    }
    for (const i of block.instructions) {
      if (i === consumed) {
        continue;
      }
      for (const text of this.instruction(i)) {
        this.lines.push(`${indent}${text.padEnd(36)}// ${hex(i.address, 4)} ${i.text}`);
      }
    }
  }

  private flagSource(
    block: Block,
    flag: number,
  ): { condition: { set: string; clear: string }; compare?: Instruction } | undefined {
    const instructions = block.instructions.slice(0, -1);
    for (let k = instructions.length - 1; k >= 0; k--) {
      const i = instructions[k]!;
      const effects = flatEffects(i);
      const sets = flagsSet(effects);
      if (!(sets & flag)) {
        // An instruction that changes registers or memory between the setter and
        // the branch makes a value-based condition misleading; fall back to the flag.
        if (effects.some((s) => ['set-register', 'write', 'push'].includes(s.kind))) {
          return undefined;
        }
        continue;
      }
      return this.describe(i, effects, flag);
    }
    return undefined;
  }

  private describe(
    i: Instruction,
    effects: Statement[],
    flag: number,
  ): { condition: { set: string; clear: string }; compare?: Instruction } | undefined {
    const env = environment(effects);
    const value = (e: Expression) => this.expression(e, env);
    const compare = effects.find((s) => s.kind === 'compare');
    if (compare && compare.kind === 'compare') {
      const r = compare.register.toUpperCase(),
        v = value(compare.value);
      if (flag === 2) {
        return { condition: { set: `${r} == ${v}`, clear: `${r} != ${v}` }, compare: i };
      }
      if (flag === 1) {
        return { condition: { set: `${r} >= ${v}`, clear: `${r} < ${v}` }, compare: i };
      }
      return undefined;
    }
    if (i.mnemonic === 'BIT') {
      const v = value(env.get('value')!);
      if (flag === 2) {
        return { condition: { set: `(A & ${v}) == 0`, clear: `(A & ${v}) != 0` } };
      }
      const bit = flag === 128 ? '$80' : '$40';
      return { condition: { set: `${v} & ${bit}`, clear: `!(${v} & ${bit})` } };
    }
    if (flag !== 2 && flag !== 128) {
      return undefined;
    }
    // The N/Z result is the last value written to a register or to memory.
    let result: string | undefined;
    for (const s of effects) {
      if (s.kind === 'set-register' && s.value.kind === 'nz') {
        result = s.register.toUpperCase();
      } else if (s.kind === 'write' && s.value.kind === 'nz') {
        result = this.memory(s.address, env);
      } else if (s.kind === 'add-with-carry' || s.kind === 'subtract-with-carry') {
        result = 'A';
      }
    }
    if (!result) {
      return undefined;
    }
    return flag === 2
      ? { condition: { set: `${result} == 0`, clear: `${result} != 0` } }
      : { condition: { set: `${result} >= $80`, clear: `${result} < $80` } };
  }

  /** Readable statements for one instruction; control flow is printed by the tree. */
  private instruction(i: Instruction): string[] {
    if (BRANCHES[i.mnemonic] || ['JMP', 'JSR', 'RTS', 'RTI'].includes(i.mnemonic)) {
      return [];
    }
    const effects = flatEffects(i);
    const env = environment(effects);
    const out: string[] = [];
    const memory = (address: Expression) => this.memory(address, env);
    const value = (e: Expression) => this.expression(e, env);
    if (i.mnemonic === 'BIT') {
      return [`test A & ${value(env.get('value')!)}`];
    }
    if (i.mnemonic === 'PLP') {
      return ['P = pull()'];
    }
    for (let k = 0; k < effects.length; k++) {
      const s = effects[k]!;
      switch (s.kind) {
        case 'set-register':
          out.push(`${s.register.toUpperCase()} = ${value(s.value)}`);
          break;
        case 'write': {
          // Read-modify-write first writes the old value back: a bus detail.
          const nextWrite = effects[k + 1];
          if (s.value.kind === 'local' && s.value.name === 'old' && nextWrite?.kind === 'write') {
            break;
          }
          out.push(`${memory(s.address)} = ${value(s.value)}`);
          break;
        }
        case 'push':
          out.push(`push(${value(s.value).replace('P | $30', 'P')})`);
          break;
        case 'flag':
          if (s.value.kind === 'boolean') {
            const letter = { 1: 'C', 4: 'I', 8: 'D', 64: 'V' }[s.mask] ?? `P.${s.mask}`;
            out.push(`${letter} = ${Number(s.value.value)}`);
          }
          break;
        case 'add-with-carry':
          out.push(`A = A + ${value(s.value)} + C`);
          break;
        case 'subtract-with-carry':
          out.push(`A = A - ${value(s.value)} - !C`);
          break;
        case 'compare':
          out.push(`compare ${s.register.toUpperCase()}, ${value(s.value)}`);
          break;
        case 'discard':
          out.push(`read ${value(s.value)}  (bus access only)`);
          break;
        case 'gap':
          out.push(`unsupported: ${s.detail}`);
          break;
        default:
          break;
      }
    }
    return out;
  }

  private memory(address: Expression, env: Map<Local, Expression>): string {
    const resolved = substitute(address, env);
    const constant = constantOf(resolved);
    if (constant !== undefined) {
      return this.symbols.memory.get(constant)?.name ?? `mem[${byte(constant)}]`;
    }
    // Indexed forms: base + register, possibly wrapped.
    const unmasked = stripMask(resolved);
    if (
      unmasked.kind === 'binary' &&
      unmasked.operator === '+' &&
      unmasked.right.kind === 'register'
    ) {
      const base = constantOf(unmasked.left);
      const register = unmasked.right.register.toUpperCase();
      if (base !== undefined) {
        const name = this.symbols.memory.get(base)?.name;
        return name ? `${name}[${register}]` : `mem[${byte(base)} + ${register}]`;
      }
      if (unmasked.left.kind === 'zero-page-word') {
        const pointer = constantOf(unmasked.left.address);
        if (pointer !== undefined) {
          const name = this.symbols.memory.get(pointer)?.name ?? byte(pointer);
          return `mem[word(${name}) + ${register}]`;
        }
      }
    }
    if (resolved.kind === 'zero-page-word') {
      return `mem[word(${this.expression(resolved.address, env)})]`;
    }
    return `mem[${this.expression(resolved, env)}]`;
  }

  private expression(e: Expression, env: Map<Local, Expression>, nested = false): string {
    switch (e.kind) {
      case 'number':
        return byte(e.value);
      case 'boolean':
        return String(Number(e.value));
      case 'register':
        return e.register.toUpperCase();
      case 'local': {
        if (e.name === 'carry') {
          return 'C';
        }
        if (e.name === 'old') {
          const old = env.get('old');
          return old ? this.expression(old, env, nested) : 'old';
        }
        const bound = env.get(e.name);
        return bound ? this.expression(bound, env, nested) : e.name;
      }
      case 'read':
        return this.memory(e.address, env);
      case 'zero-page-word':
        return `word(${this.expression(e.address, env)})`;
      case 'pop':
        return 'pull()';
      case 'nz':
        return this.expression(e.value, env, nested);
      case 'binary': {
        // Masks that only express 8- or 16-bit wrap are implied in this view.
        if (
          e.operator === '&' &&
          e.right.kind === 'number' &&
          (e.right.value === 255 || e.right.value === 65535)
        ) {
          return this.expression(e.left, env, nested);
        }
        const text = `${this.expression(e.left, env, true)} ${e.operator} ${this.expression(e.right, env, true)}`;
        return nested ? `(${text})` : text;
      }
      case 'truth':
        return `${e.negate ? '!' : ''}${this.expression(e.value, env, true)}`;
      case 'choose':
        return `${this.expression(e.test, env)} ? ${this.expression(e.then, env)} : ${this.expression(e.otherwise, env)}`;
    }
  }
}

/** Effects without timing, guards or the locals that only carry control flow. */
function flatEffects(i: Instruction): Statement[] {
  const out: Statement[] = [];
  const visit = (s: Statement) => {
    if (s.kind === 'if') {
      return; // page-cross timing and branch control
    }
    if (['guard', 'begin', 'idle', 'add-extra', 'finish', 'assign'].includes(s.kind)) {
      return;
    }
    out.push(s);
  };
  for (const line of lowerInstruction(i).lines) {
    line.forEach(visit);
  }
  return out;
}

function environment(effects: Statement[]): Map<Local, Expression> {
  const env = new Map<Local, Expression>();
  for (const s of effects) {
    if (s.kind === 'declare' && s.name !== 'next' && s.name !== 'extra') {
      env.set(s.name, s.value);
    }
  }
  return env;
}

function substitute(e: Expression, env: Map<Local, Expression>): Expression {
  switch (e.kind) {
    case 'local': {
      const bound = env.get(e.name);
      return bound ? substitute(bound, env) : e;
    }
    case 'binary':
      return { ...e, left: substitute(e.left, env), right: substitute(e.right, env) };
    case 'zero-page-word':
    case 'read':
      return { ...e, address: substitute(e.address, env) };
    default:
      return e;
  }
}

const stripMask = (e: Expression): Expression =>
  e.kind === 'binary' &&
  e.operator === '&' &&
  e.right.kind === 'number' &&
  (e.right.value === 255 || e.right.value === 65535)
    ? e.left
    : e;

const constantOf = (e: Expression): number | undefined =>
  e.kind === 'number' ? e.value : undefined;

/** Flags an instruction's effects set. */
function flagsSet(effects: Statement[]): number {
  let mask = 0;
  for (const s of effects) {
    if (s.kind === 'compare') {
      mask |= 1 | 2 | 128;
    } else if (s.kind === 'add-with-carry' || s.kind === 'subtract-with-carry') {
      mask |= 1 | 2 | 64 | 128;
    } else if ((s.kind === 'set-register' || s.kind === 'write') && s.value.kind === 'nz') {
      mask |= 2 | 128;
    } else if (s.kind === 'flag') {
      mask |= s.mask;
    } else if (s.kind === 'set-register' && s.register === 'p') {
      mask |= 0xff;
    }
  }
  return mask;
}

function negate(condition: string): string {
  const pairs: [string, string][] = [
    [' == ', ' != '],
    [' >= ', ' < '],
  ];
  for (const [a, b] of pairs) {
    if (condition.includes(a) && !condition.includes('(')) {
      return condition.replace(a, b);
    }
    if (condition.includes(b) && !condition.includes('(')) {
      return condition.replace(b, a);
    }
  }
  if (/^![A-Z]$/.test(condition)) {
    return condition.slice(1);
  }
  return condition.startsWith('!(') && condition.endsWith(')')
    ? condition.slice(2, -1)
    : `!(${condition})`;
}
