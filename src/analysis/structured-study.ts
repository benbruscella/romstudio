import { decode, type Instruction } from '../transpiler/mos6502.js';
import { buildBlockGraph, type ObservedFlow } from '../transpiler/mos6502-blocks.js';
import {
  checkStructure,
  routineEntries,
  structureRoutine,
  type Routine,
} from '../transpiler/mos6502-structure.js';
import { compareRoutines, type EntrySample } from '../transpiler/mos6502-structure-check.js';
import {
  printReadableRoutine,
  routineLabel,
  type Symbols,
} from '../transpiler/mos6502-readable.js';
import type { RecoveryResult } from '../transpiler/recover.js';
import { deskSymbols } from '../build/web-package.js';
import { Diagnostic } from '../core.js';

/** A reviewed symbol, as in a game's desk/symbols.json. */
export interface ReviewedSymbol {
  start: number;
  end: number;
  name: string;
  detail: string;
  evidence: string;
}

export interface StructuredRoutineRecord {
  entry: number;
  label: string;
  /** Reviewed name and its evidence, when the game's symbol file names this entry. */
  name?: { text: string; detail: string; evidence: string };
  executed: boolean;
  visits: number;
  instructions: number;
  executedInstructions: number;
  /** Labelled sections reached by goto: edges the structurer could not nest. */
  sections: number;
  text: string;
  checks: {
    structure: 'passed' | 'failed';
    samples: number;
    passed: number;
    budgeted: number;
    failures: { sample: number; reason: string }[];
  };
}

export interface StructuredStudy {
  schemaVersion: 1;
  scope: string;
  routines: StructuredRoutineRecord[];
  report: {
    routines: number;
    executedRoutines: number;
    checkedExecutedRoutines: number;
    /** Executed routines checked by the structure walk only: no entry state was captured. */
    executedRoutinesWithoutSamples: number;
    entrySamples: number;
    /** Samples that stopped at the instruction budget, still compared at that point. */
    budgetedSamples: number;
    reviewedNames: number;
    routinesWithGotos: number;
    /** Distinct instruction addresses known to recovery (observed and statically reachable). */
    programInstructions: number;
    executedInstructions: number;
    /** Executed instructions inside a structured routine that passed both checks. */
    structuredExecutedInstructions: number;
    /** Executed instructions only available as address functions. */
    addressFunctionOnlyInstructions: number;
    neverExecutedInstructions: number;
    unresolved: { kind: string; count: number }[];
  };
}

/** A game's reviewed symbols from desk/symbols.json; none if it has no file. */
export async function reviewedSymbols(gameKey: string): Promise<ReviewedSymbol[]> {
  const bytes = await deskSymbols(gameKey);
  if (!bytes) {
    return [];
  }
  const value = JSON.parse(bytes.toString()) as { schemaVersion?: number; symbols?: unknown };
  if (value.schemaVersion !== 1 || !Array.isArray(value.symbols)) {
    throw new Diagnostic('SYMBOLS', `Invalid symbol file for ${gameKey}.`);
  }
  return (value.symbols as ReviewedSymbol[]).filter(
    (symbol) =>
      Number.isInteger(symbol.start) &&
      Number.isInteger(symbol.end) &&
      symbol.start <= symbol.end &&
      typeof symbol.name === 'string' &&
      typeof symbol.evidence === 'string',
  );
}

/** Turn a reviewed phrase into an identifier: "Read controllers twice" → readControllersTwice. */
export function identifier(name: string): string {
  const words = name
    .replace(/\(\$([0-9A-Fa-f]+)\)/g, ' $1')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  const text = words
    .map((word, index) =>
      index === 0 ? word.toLowerCase() : word[0]!.toUpperCase() + word.slice(1).toLowerCase(),
    )
    .join('');
  return /^[0-9]/.test(text) ? `_${text}` : text;
}

/** Build, structure and check every routine reachable in a recovered 6502 program. */
export async function structuredStudy(options: {
  traces: readonly Pick<RecoveryResult, 'variants' | 'flow'>[];
  staticInstructions: readonly Instruction[];
  vectors: { reset: number; nmi: number; irq: number };
  samples: readonly EntrySample[];
  symbols: readonly ReviewedSymbol[];
  scope: string;
}): Promise<StructuredStudy> {
  // One instruction per address: the first observed byte variant, then static code.
  const scratch = new Uint8Array(65536);
  const byAddress = new Map<number, Instruction>();
  const visits = new Map<number, number>();
  const edges = new Map<string, [number, number, number]>();
  const entries = new Set<number>();
  for (const trace of options.traces) {
    for (const variant of trace.variants) {
      visits.set(variant.address, (visits.get(variant.address) ?? 0) + variant.visits);
      if (!byAddress.has(variant.address)) {
        variant.bytes.forEach((b, offset) => (scratch[(variant.address + offset) & 65535] = b));
        byAddress.set(variant.address, decode(scratch, variant.address));
      }
    }
    for (const [from, to, count] of trace.flow.edges) {
      const key = `${from}>${to}`;
      const edge = edges.get(key);
      if (edge) {
        edge[2] += count;
      } else {
        edges.set(key, [from, to, count]);
      }
    }
    trace.flow.entries.forEach((entry) => entries.add(entry));
  }
  for (const instruction of options.staticInstructions) {
    if (!byAddress.has(instruction.address)) {
      byAddress.set(instruction.address, instruction);
    }
  }
  const observed: ObservedFlow = { edges: [...edges.values()], entries: [...entries], visits };
  const graph = buildBlockGraph([...byAddress.values()], {
    entries: [options.vectors.reset, options.vectors.nmi, options.vectors.irq],
    observed,
  });

  const vectorNames = new Map([
    [options.vectors.reset, { text: 'reset', detail: 'Reset vector target ($FFFC).' }],
    [options.vectors.nmi, { text: 'nmi', detail: 'NMI vector target ($FFFA).' }],
    [options.vectors.irq, { text: 'irq', detail: 'IRQ/BRK vector target ($FFFE).' }],
  ]);
  const reviewed = new Map<number, ReviewedSymbol>();
  for (const symbol of options.symbols) {
    if (!reviewed.has(symbol.start)) {
      reviewed.set(symbol.start, symbol);
    }
  }
  const allEntries = routineEntries(graph);
  const symbols: Symbols = {
    routines: new Map(
      allEntries.flatMap((entry) => {
        const symbol = reviewed.get(entry);
        if (symbol) {
          return [[entry, { name: identifier(symbol.name), summary: symbol.name }] as const];
        }
        const vector = vectorNames.get(entry);
        return vector ? [[entry, { name: vector.text, summary: vector.detail }] as const] : [];
      }),
    ),
    memory: new Map(),
  };

  const entrySet = new Set(allEntries);
  const routines: Routine[] = allEntries.map((entry) => structureRoutine(graph, entry, entrySet));
  const executed = routines.filter((r) => r.executedInstructions > 0);
  const comparisons = new Map(
    (await compareRoutines([...byAddress.values()], executed, options.samples)).map((c) => [
      c.entry,
      c,
    ]),
  );

  const records: StructuredRoutineRecord[] = routines.map((routine) => {
    const structure = checkStructure(graph, routine);
    const comparison = comparisons.get(routine.entry);
    const symbol = reviewed.get(routine.entry);
    const vector = vectorNames.get(routine.entry);
    const name = symbol
      ? { text: symbol.name, detail: symbol.detail, evidence: symbol.evidence }
      : vector
        ? { text: vector.text, detail: vector.detail, evidence: 'CPU vector table' }
        : undefined;
    return {
      entry: routine.entry,
      label: routineLabel(routine.entry, symbols),
      ...(name ? { name } : {}),
      executed: routine.executedInstructions > 0,
      visits: routine.visits,
      instructions: routine.instructions,
      executedInstructions: routine.executedInstructions,
      sections: routine.sections.length,
      text: printReadableRoutine(routine, symbols),
      checks: {
        structure: structure.mismatch ? 'failed' : 'passed',
        samples: comparison?.samples ?? 0,
        passed: comparison?.passed ?? 0,
        budgeted: comparison?.budgeted ?? 0,
        failures: comparison?.failures ?? [],
      },
    };
  });

  const checkedRoutine = (record: StructuredRoutineRecord) =>
    record.checks.structure === 'passed' && record.checks.failures.length === 0;
  const executedAddresses = new Set([...visits].filter(([, n]) => n > 0).map(([a]) => a));
  const structuredAddresses = new Set<number>();
  routines.forEach((routine, index) => {
    if (checkedRoutine(records[index]!)) {
      for (const block of routine.blocks.values()) {
        for (const i of block.instructions) {
          if (executedAddresses.has(i.address)) {
            structuredAddresses.add(i.address);
          }
        }
      }
    }
  });
  const unresolved = new Map<string, number>();
  for (const gap of graph.unresolved) {
    unresolved.set(gap.kind, (unresolved.get(gap.kind) ?? 0) + 1);
  }
  const programInstructions = byAddress.size;
  return {
    schemaVersion: 1,
    scope: options.scope,
    routines: records,
    report: {
      routines: records.length,
      executedRoutines: records.filter((r) => r.executed).length,
      checkedExecutedRoutines: records.filter((r) => r.executed && checkedRoutine(r)).length,
      executedRoutinesWithoutSamples: records.filter((r) => r.executed && !r.checks.samples).length,
      entrySamples: records.reduce((sum, r) => sum + r.checks.samples, 0),
      budgetedSamples: records.reduce((sum, r) => sum + r.checks.budgeted, 0),
      reviewedNames: records.filter((r) => r.name).length,
      routinesWithGotos: records.filter((r) => r.sections > 0).length,
      programInstructions,
      executedInstructions: executedAddresses.size,
      structuredExecutedInstructions: structuredAddresses.size,
      addressFunctionOnlyInstructions: executedAddresses.size - structuredAddresses.size,
      neverExecutedInstructions: programInstructions - executedAddresses.size,
      unresolved: [...unresolved]
        .map(([kind, count]) => ({ kind, count }))
        .sort((a, b) => a.kind.localeCompare(b.kind)),
    },
  };
}
