/** Standard browser Gamepad snapshot shape (subset of DOM Gamepad). */
export interface GamepadLike {
  readonly connected: boolean;
  readonly axes: readonly number[];
  readonly buttons: readonly { readonly pressed: boolean; readonly value?: number }[];
}

export interface AnalogStick {
  readonly x: number;
  readonly y: number;
}

/** Applies a radial deadzone and rescales smoothly into [-max, +max], inverting
 * Y so pushing up yields positive N64 stickY. */
export function scaleAnalogStick(
  rawX: number,
  rawY: number,
  deadzone = 0.14,
  max = 80,
): AnalogStick {
  const x = Number.isFinite(rawX) ? rawX : 0;
  const y = Number.isFinite(rawY) ? rawY : 0;
  const magnitude = Math.hypot(x, y);
  if (magnitude <= deadzone) {
    return { x: 0, y: 0 };
  }
  const scaled = Math.min(1, (magnitude - deadzone) / (1 - deadzone)) * max;
  return {
    x: Math.round((x / magnitude) * scaled) || 0,
    y: Math.round((-y / magnitude) * scaled) || 0,
  };
}

/** Maps a standard-layout browser Gamepad (Xbox, DualSense, Switch Pro, 8BitDo)
 * onto ROM Studio's N64 key codes and analog stick range [-80, 80]. */
export function sampleN64Gamepad(pad: GamepadLike): {
  pressed: string[];
  stickX: number;
  stickY: number;
} {
  const pressed: string[] = [];
  const stick = scaleAnalogStick(pad.axes[0] ?? 0, pad.axes[1] ?? 0);
  const buttonMap: readonly (readonly [number, string])[] = [
    [0, 'Space'], // A / Cross -> N64 A
    [1, 'KeyX'], // B / Circle -> N64 B
    [2, 'KeyX'], // X / Square -> N64 B
    [3, 'KeyI'], // Y / Triangle -> C-Up
    [4, 'KeyQ'], // LB / L1 -> N64 L
    [5, 'ShiftRight'], // RB / R1 -> N64 R
    [6, 'ShiftLeft'], // LT / L2 -> N64 Z
    [7, 'ShiftLeft'], // RT / R2 -> N64 Z
    [9, 'Enter'], // Start / Options -> N64 Start
    [12, 'ArrowUp'],
    [13, 'ArrowDown'],
    [14, 'ArrowLeft'],
    [15, 'ArrowRight'],
  ];
  for (const [index, code] of buttonMap) {
    if (pad.buttons[index]?.pressed && !pressed.includes(code)) {
      pressed.push(code);
    }
  }
  // Right analog stick -> N64 C-buttons.
  const cX = pad.axes[2] ?? 0;
  const cY = pad.axes[3] ?? 0;
  if (cY < -0.45 && !pressed.includes('KeyI')) {
    pressed.push('KeyI');
  }
  if (cY > 0.45 && !pressed.includes('KeyK')) {
    pressed.push('KeyK');
  }
  if (cX < -0.45 && !pressed.includes('KeyJ')) {
    pressed.push('KeyJ');
  }
  if (cX > 0.45 && !pressed.includes('KeyL')) {
    pressed.push('KeyL');
  }
  return { pressed, stickX: stick.x, stickY: stick.y };
}
