import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AddressSpace } from '../../memory.js';
import { C64SystemBus } from './system.js';
import {
  applyC64Controls,
  c64ControlsFromBrowser,
  c64FunctionKeys,
  c64KeyboardMap,
  replayC64Controls,
} from './input.js';
import { c64BrowserTitle } from './title.js';
import { captureC64 } from './snapshot.js';
import { Machine } from '../../runtime/mos6502.js';
import { ExecutionGap } from '../../runtime/mos6502.js';

test('shared controller input drives joystick pins and the keyboard matrix on either port', () => {
  const bus = new C64SystemBus(new AddressSpace());
  applyC64Controls(bus, { joystick: 247, keys: [27] });
  assert.equal(bus.cia1.inputA, 247);
  assert.deepEqual([...bus.cia1.pressedKeys], [27]);
  bus.cia1.write(0, 0xf7);
  assert.equal(bus.cia1.read(1) & 8, 0);
  applyC64Controls(bus, { joystick: 239, keys: [] }, 1);
  assert.equal(bus.cia1.inputB, 239);
  assert.equal(bus.cia1.pressedKeys.size, 0);
  assert.throws(
    () => applyC64Controls(bus, { joystick: 300, keys: [] }),
    (e: unknown) => e instanceof ExecutionGap && e.kind === 'input-profile',
  );
  assert.throws(
    () => applyC64Controls(bus, { joystick: 255, keys: [64] }),
    /Invalid C64 controller/,
  );
});
test('shared input logs retain held switches and apply every event through a requested control boundary', () => {
  const input = replayC64Controls([
    { frame: 2, joystick: 247, keys: [27] },
    { frame: 5, joystick: 239, keys: [] },
    { frame: 6, joystick: 255, keys: [] },
  ]);
  assert.deepEqual(input(1), { joystick: 255, keys: [] });
  assert.deepEqual(input(3), { joystick: 247, keys: [27] });
  assert.deepEqual(input(6), { joystick: 255, keys: [] });
  assert.deepEqual(input(20), { joystick: 255, keys: [] });
});
test('c64ControlsFromBrowser supports KeyZ as primary Fire alias unless mapped as a C64 key', () => {
  assert.equal(c64ControlsFromBrowser({ pressed: ['KeyZ'] }, c64FunctionKeys()).joystick, 239);
  const mappedZ = c64ControlsFromBrowser({ pressed: ['KeyZ'] }, c64KeyboardMap('KeyZ'));
  assert.equal(mappedZ.joystick, 255);
  assert.deepEqual(mappedZ.keys, [12]);
});
test('c64FunctionKeys maps Mac-friendly Q/W/E/R to C64 F1/F3/F5/F7 switches', () => {
  const fnMap = c64FunctionKeys();
  assert.deepEqual(c64ControlsFromBrowser({ pressed: ['KeyQ'] }, fnMap).keys, [4]);
  assert.deepEqual(c64ControlsFromBrowser({ pressed: ['KeyW'] }, fnMap).keys, [5]);
  assert.deepEqual(c64ControlsFromBrowser({ pressed: ['KeyE'] }, fnMap).keys, [6]);
  assert.deepEqual(c64ControlsFromBrowser({ pressed: ['KeyR'] }, fnMap).keys, [3]);
});
test('c64BrowserTitle without controlAddress samples keyboard and joystick input on every frame', () => {
  const space = new AddressSpace();
  space.loaded.fill(1);
  space.bytes.set([0xea, 0x4c, 0x00, 0x10], 0x1000); // NOP; JMP $1000
  const bus = new C64SystemBus(space);
  bus.vic.registers[0x18] = 0x18; // Character data in RAM ($2000), not unprovided chargen ROM.
  const cpu = new Machine(bus);
  cpu.pc = 0x1000;
  const checkpoint = captureC64(bus, cpu);
  const adapter = c64BrowserTitle({
    id: 'test-c64',
    title: 'Test C64',
    eyebrow: 'C64 / TEST',
    heading: 'Test',
    description: 'Test',
    actions: [{ id: 'fire', label: 'Fire', hint: 'Z', code: 'KeyZ', offsets: [1, 2] }],
    help: [],
    example: 'Test',
    learn: [],
    keyMap: c64KeyboardMap('Digit1', 'F1', 'KeyP'),
  });
  assert.ok(adapter.keys?.includes('Digit1'));
  assert.ok(adapter.keys?.includes('F1'));
  assert.ok(adapter.keys?.includes('KeyP'));
  assert.ok(adapter.keys?.includes('KeyZ'));
  const step = (m: Machine) => {
    m.cycles += 2;
    m.instructions++;
  };
  const shell = adapter.create(checkpoint, step, () => ({
    pressed: ['ArrowRight', 'Digit1', 'KeyZ'],
  }));
  shell.advanceFrame();
  shell.advanceFrame();
  shell.advanceFrame();
  assert.ok(
    shell.controlFrames >= 2,
    `expected per-frame input sampling, got ${shell.controlFrames}`,
  );
  const desk = shell.desk as unknown as { bus: C64SystemBus };
  // Right (bit 3) + Fire (bit 4) active low on Port 2 -> 255 & ~8 & ~16 = 231.
  assert.equal(desk.bus.cia1.inputA, 231);
  // Digit1 = matrix key 56.
  assert.ok(desk.bus.cia1.pressedKeys.has(56));
});
