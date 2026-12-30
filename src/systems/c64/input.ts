import { ExecutionGap } from '../../runtime/mos6502.js';
import type { C64SystemBus } from './system.js';
import type { BrowserControls } from '../../runtime/controls.js';

/** Full C64 keyboard matrix: host KeyboardEvent.code → CIA1 (PA column * 8 + PB row).
 * Matches the physical 8×8 switch matrix wired to CIA1 Port A/Port B. */
export const C64_KEY_MATRIX: Readonly<Record<string, number>> = {
  // Column 0
  Delete: 0,
  Backspace: 0,
  Enter: 1,
  F7: 3,
  F1: 4,
  F3: 5,
  F5: 6,
  // Column 1
  Digit3: 8,
  KeyW: 9,
  KeyA: 10,
  Digit4: 11,
  KeyZ: 12,
  KeyS: 13,
  KeyE: 14,
  ShiftLeft: 15,
  // Column 2
  Digit5: 16,
  KeyR: 17,
  KeyD: 18,
  Digit6: 19,
  KeyC: 20,
  KeyF: 21,
  KeyT: 22,
  KeyX: 23,
  // Column 3
  Digit7: 24,
  KeyY: 25,
  KeyG: 26,
  Digit8: 27,
  KeyB: 28,
  KeyH: 29,
  KeyU: 30,
  KeyV: 31,
  // Column 4
  Digit9: 32,
  KeyI: 33,
  KeyJ: 34,
  Digit0: 35,
  KeyM: 36,
  KeyK: 37,
  KeyO: 38,
  KeyN: 39,
  // Column 5
  Equal: 40,
  KeyP: 41,
  KeyL: 42,
  Minus: 43,
  Period: 44,
  Semicolon: 45,
  BracketLeft: 46,
  Comma: 47,
  // Column 6
  Backslash: 48,
  BracketRight: 49,
  Quote: 50,
  Home: 51,
  ShiftRight: 52,
  Backquote: 53,
  PageUp: 54,
  Slash: 55,
  // Column 7
  Digit1: 56,
  Tab: 57,
  ControlLeft: 58,
  Digit2: 59,
  Space: 60,
  AltLeft: 61,
  KeyQ: 62,
  Escape: 63,
};

/** Select a subset of C64 matrix switches by browser KeyboardEvent.code. */
export function c64KeyboardMap(...codes: readonly string[]): Record<string, number> {
  const map: Record<string, number> = {};
  for (const code of codes) {
    const key = C64_KEY_MATRIX[code];
    if (key === undefined) {
      throw new Error(`Unknown C64 keyboard matrix code: ${code}`);
    }
    map[code] = key;
  }
  return map;
}

/** Mac-friendly mapping for C64 function keys (F1/F3/F5/F7 -> Q/W/E/R).
 * Avoids physical function keys, which macOS intercepts for system actions. */
export function c64FunctionKeys(): Record<string, number> {
  return {
    KeyQ: C64_KEY_MATRIX.F1!,
    KeyW: C64_KEY_MATRIX.F3!,
    KeyE: C64_KEY_MATRIX.F5!,
    KeyR: C64_KEY_MATRIX.F7!,
  };
}

const DEFAULT_KEYS: Readonly<Record<string, number>> = { Digit8: 27, Delete: 0 };

/** Host key names become active-low C64 pins only at this system boundary. */
export function c64ControlsFromBrowser(
  input: BrowserControls,
  keyMap: Readonly<Record<string, number>> = DEFAULT_KEYS,
): C64Controls {
  const pressed = new Set(input.pressed);
  let joystick = 255;
  for (const [code, bit] of [
    ['ArrowUp', 1],
    ['ArrowDown', 2],
    ['ArrowLeft', 4],
    ['ArrowRight', 8],
    ['Space', 16],
  ] as const) {
    if (pressed.has(code)) {
      joystick &= ~bit;
    }
  }
  // KeyZ is the standard Fire key across all systems (unless a game explicitly
  // maps KeyZ to the C64 letter Z switch 12).
  if (pressed.has('KeyZ') && keyMap.KeyZ !== 12) {
    joystick &= ~16;
  }
  const keys = new Set<number>();
  for (const [code, matrixKey] of Object.entries(keyMap)) {
    if (pressed.has(code)) {
      keys.add(matrixKey);
    }
  }
  return {
    joystick,
    keys: [...keys].sort((a, b) => a - b),
  };
}

export interface C64Controls {
  joystick: number;
  keys: number[];
}
export interface RecordedControls extends C64Controls {
  frame: number;
}
export const idleControls = (): C64Controls => ({ joystick: 255, keys: [] });

export const c64Input = (frame: number, keys: number[] = [], joystick = 255): RecordedControls => ({
  frame,
  keys,
  joystick,
});

/** Digital joystick pins and closed keyboard-matrix switches, independent of a
 * title's meaning for fire, skill shortcuts or menu keys. */
export function applyC64Controls(bus: C64SystemBus, input: C64Controls, port: 1 | 2 = 2): void {
  if (
    !Number.isInteger(input.joystick) ||
    input.joystick < 0 ||
    input.joystick > 255 ||
    input.keys.length > 64 ||
    input.keys.some((key) => !Number.isInteger(key) || key < 0 || key > 63)
  ) {
    throw new ExecutionGap(
      'input-profile',
      0xdc00,
      'Invalid C64 controller pins or keyboard switches.',
    );
  }
  if (port === 2) {
    bus.cia1.inputA = input.joystick;
  } else {
    bus.cia1.inputB = input.joystick;
  }
  bus.cia1.pressedKeys.clear();
  for (const key of input.keys) {
    bus.cia1.setKey(key >>> 3, key & 7, true);
  }
}

export function replayC64Controls(events: readonly RecordedControls[]) {
  let index = 0,
    current = idleControls();
  return (frame: number): C64Controls => {
    while (index < events.length && events[index]!.frame <= frame) {
      const event = events[index++]!;
      current = { joystick: event.joystick, keys: event.keys };
    }
    return current;
  };
}
