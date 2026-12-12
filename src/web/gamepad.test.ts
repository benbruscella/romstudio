import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sampleN64Gamepad, scaleAnalogStick, type GamepadLike } from './gamepad.js';

function makePad(
  axes: number[] = [0, 0, 0, 0],
  pressedIndices: readonly number[] = [],
): GamepadLike {
  const buttons = Array.from({ length: 16 }, (_, i) => ({
    pressed: pressedIndices.includes(i),
    value: pressedIndices.includes(i) ? 1 : 0,
  }));
  return { connected: true, axes, buttons };
}

test('scaleAnalogStick zeroes inside radial deadzone and rescales smoothly to ±80', () => {
  assert.deepEqual(scaleAnalogStick(0.08, 0.08), { x: 0, y: 0 });
  assert.deepEqual(scaleAnalogStick(1, 0), { x: 80, y: 0 });
  // Browser +Y is down; N64 +Y is up.
  assert.deepEqual(scaleAnalogStick(0, -1), { x: 0, y: 80 });
  assert.deepEqual(scaleAnalogStick(0, 1), { x: 0, y: -80 });
  // Diagonal clamp stays within radius 80.
  const diag = scaleAnalogStick(1, -1);
  assert.ok(Math.hypot(diag.x, diag.y) <= 81);
  assert.ok(diag.x > 50 && diag.y > 50);
});

test('sampleN64Gamepad maps triggers, bumpers, face buttons, and right stick to C-buttons', () => {
  const result = sampleN64Gamepad(makePad([0.5, -0.5, 0.8, -0.8], [0, 4, 5, 7, 9]));
  assert.ok(result.stickX > 0 && result.stickY > 0);
  assert.deepEqual(
    result.pressed.sort(),
    ['Enter', 'KeyI', 'KeyL', 'KeyQ', 'ShiftLeft', 'ShiftRight', 'Space'].sort(),
  );
});
