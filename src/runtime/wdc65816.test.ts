import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FLAG_C, FLAG_D, FLAG_M, FLAG_X, Wdc65816Machine, type Wdc65816Bus } from './wdc65816.js';
import {
  decodeWdc65816,
  executeWdc65816,
  liftWdc65816Pages,
  type Wdc65816Instruction,
} from '../transpiler/wdc65816.js';

class FlatBus implements Wdc65816Bus {
  readonly mem = new Uint8Array(0x40000);
  read(address: number): number {
    return this.mem[address % this.mem.length]!;
  }
  write(address: number, value: number): void {
    this.mem[address % this.mem.length] = value & 0xff;
  }
}

test('WDC 65C816 switches to native mode, handles 16-bit M/X arithmetic, BCD, XBA, and MVN', () => {
  const bus = new FlatBus();
  // Program at $00:8000:
  // CLC; XCE (native mode)
  // REP #$30 (16-bit A, X, Y)
  // LDA #$1234; XBA -> $3412
  // ADC #$0001 -> $3413
  // SED; CLC; LDA #$0999; ADC #$0001 -> $1000 (16-bit BCD!); CLD
  // LDX #$0200; LDY #$0300; LDA #$0002; MVN $00,$00 (copy 3 bytes)
  // SEP #$10 (8-bit X/Y truncates high bytes)
  // STP
  const code = [
    0x18,
    0xfb, // CLC; XCE
    0xc2,
    0x30, // REP #$30
    0xa9,
    0x34,
    0x12, // LDA #$1234
    0xeb, // XBA
    0x18, // CLC (XCE set Carry from previous E=1!)
    0x69,
    0x01,
    0x00, // ADC #$0001
    0x8d,
    0x00,
    0x01, // STA $0100 (should be $3413)
    0xf8,
    0x18, // SED; CLC
    0xa9,
    0x99,
    0x09, // LDA #$0999
    0x69,
    0x01,
    0x00, // ADC #$0001 -> $1000
    0x8d,
    0x02,
    0x01, // STA $0102
    0xd8, // CLD
    0xa2,
    0x00,
    0x02, // LDX #$0200
    0xa0,
    0x00,
    0x03, // LDY #$0300
    0xa9,
    0x02,
    0x00, // LDA #$0002 (3 bytes)
    0x54,
    0x00,
    0x00, // MVN $00,$00
    0xe2,
    0x10, // SEP #$10
    0xdb, // STP
  ];
  bus.mem.set(code, 0x8000);
  bus.mem.set([0xaa, 0xbb, 0xcc], 0x0200);
  bus.mem[0xfffc] = 0x00;
  bus.mem[0xfffd] = 0x80;

  const cpu = new Wdc65816Machine(bus);
  cpu.reset();
  assert.equal(cpu.e, true);
  assert.equal(cpu.pc, 0x8000);

  let steps = 0;
  while (!cpu.stopped && steps++ < 100) {
    executeWdc65816(cpu);
  }
  assert.equal(cpu.stopped, true);
  assert.equal(cpu.e, false);
  assert.equal(bus.mem[0x0100]! | (bus.mem[0x0101]! << 8), 0x3413);
  assert.equal(bus.mem[0x0102]! | (bus.mem[0x0103]! << 8), 0x1000);
  assert.deepEqual([...bus.mem.subarray(0x0300, 0x0303)], [0xaa, 0xbb, 0xcc]);
  assert.equal(cpu.x, 0x03); // truncated from $0203 by SEP #$10
  assert.equal(cpu.y, 0x03); // truncated from $0303 by SEP #$10
  assert.equal((cpu.p & (FLAG_M | FLAG_X | FLAG_D | FLAG_C)) !== 0, true);
});

test('statically lifted 65C816 pages match direct execution identically', async () => {
  const bus1 = new FlatBus();
  const bus2 = new FlatBus();
  // Subroutine in bank 1 called via JSL, returning via RTL.
  const main = [
    0x18,
    0xfb, // CLC; XCE
    0xc2,
    0x20, // REP #$20 (16-bit A, 8-bit X/Y)
    0xa9,
    0x10,
    0x20, // LDA #$2010
    0x22,
    0x00,
    0x81,
    0x01, // JSL $018100
    0x8d,
    0x10,
    0x00, // STA $0010
    0xdb, // STP
  ];
  const sub = [
    0x18, // CLC
    0x69,
    0x05,
    0x00, // ADC #$0005
    0x6b, // RTL
  ];
  for (const b of [bus1, bus2]) {
    b.mem.set(main, 0x8000);
    b.mem.set(sub, 0x18100);
    b.mem[0xfffc] = 0x00;
    b.mem[0xfffd] = 0x80;
  }

  const orig = new Wdc65816Machine(bus1);
  orig.reset();
  const observed: Wdc65816Instruction[] = [];
  while (!orig.stopped) {
    observed.push(decodeWdc65816((a) => bus1.read(a), orig.pc24, orig.m8, orig.x8));
    executeWdc65816(orig);
  }

  const lifted = liftWdc65816Pages(observed);
  const dir = await mkdtemp(join(tmpdir(), 'romstudio-65816-'));
  try {
    for (const [rel, content] of lifted.files) {
      if (!rel.endsWith('.js')) {
        continue;
      }
      const full = join(dir, rel);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, content);
    }
    const mod = (await import(pathToFileURL(join(dir, 'program.js')).href)) as {
      step(s: Wdc65816Machine): void;
    };
    const stat = new Wdc65816Machine(bus2);
    stat.reset();
    while (!stat.stopped) {
      mod.step(stat);
    }
    assert.deepEqual(stat.snapshot(), orig.snapshot());
    assert.deepEqual(bus2.mem.subarray(0, 0x100), bus1.mem.subarray(0, 0x100));
    assert.equal(bus2.mem[0x10]! | (bus2.mem[0x11]! << 8), 0x2015);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
