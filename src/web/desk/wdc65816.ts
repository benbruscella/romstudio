import type { Wdc65816Machine } from '../../runtime/wdc65816.js';
import type { SnesPlayer } from '../../systems/snes/player.js';
import type { DeskCheckpoint, DeskRun, DeskState, DeskStepKind, DeskTarget } from './types.js';

const hex = (value: number, width = 2) => value.toString(16).toUpperCase().padStart(width, '0');

const flagNames = [
  ['N', 0x80, 'Negative'],
  ['V', 0x40, 'Overflow'],
  ['M', 0x20, '8-bit Accumulator/Memory'],
  ['X', 0x10, '8-bit Index registers'],
  ['D', 0x08, 'Decimal mode'],
  ['I', 0x04, 'IRQ disable'],
  ['Z', 0x02, 'Zero'],
  ['C', 0x01, 'Carry'],
] as const;

export function wdc65816State(player: SnesPlayer, tier: string, last?: string): DeskState {
  const cpu = player.system.cpu;
  const spc = player.system.bus.apu.spc;
  const ppu = player.system.bus.ppu;
  const pc24 = cpu.pc24;
  const bytes: number[] = [];
  for (let i = 0; i < 4; i++) {
    const v = player.peek((pc24 & 0xff0000) | ((cpu.pc + i) & 0xffff));
    if (v === undefined) {
      break;
    }
    bytes.push(v);
  }
  return {
    processors: [
      {
        id: 'cpu',
        label: '65C816 CPU',
        pc: pc24,
        bytes,
        opcode: bytes[0],
        identity: player.identity(pc24),
        registers: [
          { name: 'PC', value: '$' + hex(pc24, 6) },
          { name: 'A', value: '$' + hex(cpu.a, 4) },
          { name: 'X', value: '$' + hex(cpu.x, 4) },
          { name: 'Y', value: '$' + hex(cpu.y, 4) },
          { name: 'S', value: '$' + hex(cpu.s, 4) },
          { name: 'D', value: '$' + hex(cpu.d, 4), title: 'Direct page base' },
          { name: 'DBR', value: '$' + hex(cpu.dbr, 2), title: 'Data bank register' },
          {
            name: 'P',
            value: '$' + hex(cpu.p, 2),
            title: cpu.e ? 'Emulation mode' : 'Native mode',
          },
        ],
        flags: [
          ...flagNames.map(([name, mask, title]) => ({ name, set: !!(cpu.p & mask), title })),
          { name: 'E', set: cpu.e, title: '6502 Emulation mode' },
        ],
        sourceDirectory: 'game-code/',
      },
      {
        id: 'spc700',
        label: 'SPC700 APU',
        pc: spc.pc,
        bytes: [spc.ram[spc.pc] ?? 0],
        opcode: spc.ram[spc.pc],
        identity: spc.pc >= 0xffc0 && spc.iplEnabled ? 'IPL boot ROM' : 'Audio RAM (64 KB)',
        registers: [
          { name: 'PC', value: '$' + hex(spc.pc, 4) },
          { name: 'A', value: '$' + hex(spc.a, 2) },
          { name: 'X', value: '$' + hex(spc.x, 2) },
          { name: 'Y', value: '$' + hex(spc.y, 2) },
          { name: 'SP', value: '$' + hex(spc.sp, 2) },
          { name: 'PSW', value: '$' + hex(spc.psw, 2) },
        ],
        sourceDirectory: 'game-code/',
      },
    ],
    counters: [
      { name: 'CPU cycles', value: cpu.cycles.toLocaleString() },
      { name: 'Instructions', value: cpu.instructions.toLocaleString() },
      { name: 'Frames', value: player.frames.toLocaleString() },
      { name: 'Scanline', value: `${player.system.scanline} · Mode ${ppu.bgMode & 7}` },
      { name: 'Input polls', value: player.controlFrames.toLocaleString() },
    ],
    frame: player.frames,
    tier,
    ...(last ? { last } : {}),
    ...(player.gap
      ? { gap: `${player.gap.kind} at $${hex(player.gap.pc, 6)}: ${player.gap.detail}` }
      : {}),
  };
}

export function wdc65816Desk(options: {
  host: () => SnesPlayer | undefined;
  pause: () => void;
  resume: () => void;
  restart: () => void;
  picture: () => void;
}): DeskTarget {
  const tier = 'reference (the only tier for this system)';
  let interrupted = false;
  const maxCheckpoints = 20;
  let nextCheckpointId = 1;
  const history: (DeskCheckpoint & { snapshot: ReturnType<SnesPlayer['snapshot']> })[] = [];
  const host = (): SnesPlayer => {
    const value = options.host();
    if (!value) {
      throw new Error('The game has not started.');
    }
    return value;
  };
  const recordCheckpoint = (label: string) => {
    const h = options.host();
    if (!h) {
      return;
    }
    const last = history[history.length - 1];
    if (last && last.frame === h.frames && last.pc === h.system.cpu.pc24) {
      return;
    }
    history.push({
      id: nextCheckpointId++,
      frame: h.frames,
      pc: h.system.cpu.pc24,
      label,
      snapshot: h.snapshot(),
    });
    if (history.length > maxCheckpoints) {
      history.shift();
    }
  };
  const state = (last?: string) => wdc65816State(host(), tier, last);

  return {
    system: 'snes',
    steps: [
      {
        kind: 'instruction',
        label: 'Step',
        title: 'Run one 65C816 instruction (and synchronized PPU/APU)',
      },
      { kind: 'frame', label: 'Frame', title: 'Run to the next VBlank frame boundary' },
    ],
    memory: [
      { id: 'wram', label: 'Work RAM (128 KB, $7E0000–$7FFFFF)', start: 0x7e0000, size: 0x20000 },
      { id: 'vram', label: 'PPU VRAM (64 KB)', start: 0, size: 0x10000 },
      { id: 'rom', label: 'Cartridge LoROM (Bank $00)', start: 0x008000, size: 0x8000 },
      { id: 'sram', label: 'Battery SRAM', start: 0, size: 0x800 },
    ],
    async open() {
      options.pause();
      recordCheckpoint('Opened Desk');
      return state('Paused at frame boundary.');
    },
    async close() {
      options.resume();
    },
    async state() {
      return state();
    },
    async step(kind: DeskStepKind) {
      const h = host();
      if (kind === 'frame') {
        recordCheckpoint(`Frame ${h.frames}`);
        h.advanceFrame();
        options.picture();
        recordCheckpoint(`Frame ${h.frames}`);
        return state(`Ran to frame ${h.frames}.`);
      }
      const before = h.system.cpu.pc24;
      h.stepOne();
      options.picture();
      return state(`Stepped $${hex(before, 6)} → $${hex(h.system.cpu.pc24, 6)}.`);
    },
    async run(request: DeskRun) {
      const h = host();
      const breaks = new Set(request.breakpoints);
      recordCheckpoint(`Before run (F${h.frames})`);
      interrupted = false;
      let hit = false;
      let ran = 0;
      const start = h.system.cpu.instructions;
      while (ran < request.frames && !interrupted && !h.gap) {
        const stopped = h.runFrame((cpu: Wdc65816Machine) => {
          if (cpu.instructions > start && breaks.has(cpu.pc24)) {
            hit = true;
            return true;
          }
          return false;
        });
        if (stopped) {
          break;
        }
        ran++;
        if (ran % 10 === 0) {
          recordCheckpoint(`Frame ${h.frames}`);
        }
      }
      options.picture();
      recordCheckpoint(hit ? `Break F${h.frames}` : `Paused F${h.frames}`);
      const reason = h.gap ? 'gap' : hit ? 'breakpoint' : 'frames';
      return {
        ...state(
          hit
            ? `Hit breakpoint at $${hex(h.system.cpu.pc24, 6)}.`
            : `Ran ${ran} frame${ran === 1 ? '' : 's'}.`,
        ),
        stopped: reason,
      };
    },
    interrupt() {
      interrupted = true;
    },
    async read(space: string, address: number, length: number) {
      const h = host();
      const out: (number | undefined)[] = [];
      for (let i = 0; i < length; i++) {
        const a = address + i;
        if (space === 'vram') {
          out.push(
            a >= 0 && a < h.system.bus.ppu.vram.length ? h.system.bus.ppu.vram[a] : undefined,
          );
        } else if (space === 'sram') {
          out.push(a >= 0 && a < h.system.bus.sram.length ? h.system.bus.sram[a] : undefined);
        } else {
          out.push(h.peek(a));
        }
      }
      return out;
    },
    async restart() {
      options.restart();
      options.pause();
      options.picture();
      history.length = 0;
      recordCheckpoint('Restarted');
      return state('Restarted.');
    },
    async checkpoints() {
      return history.map(({ id, frame, pc, label }) => ({ id, frame, pc, label }));
    },
    async rewind(id: number) {
      const h = host();
      const index = history.findIndex((item) => item.id === id);
      if (index < 0) {
        throw new Error('Checkpoint not found.');
      }
      const chosen = history[index]!;
      h.restore(chosen.snapshot);
      history.splice(index + 1);
      options.picture();
      return state(`Rewound to frame ${chosen.frame} ($${hex(chosen.pc, 6)}).`);
    },
    async inspectPixel(x: number, y: number) {
      return host().inspectPixel(x, y);
    },
  };
}
