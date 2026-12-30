/** Browser intent mapped onto the standard N64 controller, sampled by SI.
 * Short press/release pairs survive until two actual controller polls see
 * them. Worker scheduling cannot turn a quick tap into a missing input. */
export interface N64Input {
  pressed: readonly string[];
  stickX?: number;
  stickY?: number;
}

/** One step of a recorded route: from controller poll `poll` on, hold `input`. */
export interface N64RouteEvent {
  poll: number;
  input: N64Input;
}

export class N64Controls {
  private held = new Set<string>();
  private readonly latched = new Map<string, number>();
  private x = 0;
  private y = 0;
  private route: readonly N64RouteEvent[] | undefined;
  private routeIndex = 0;
  polls = 0;

  clear(): void {
    this.held.clear();
    this.latched.clear();
    this.x = this.y = 0;
  }

  /** Replay a route keyed by controller poll, so every run gives the game the
   * same inputs at the same guest frames regardless of host speed. Browser
   * input is ignored while a route is active. */
  setRoute(route: readonly N64RouteEvent[]): void {
    for (let i = 0; i < route.length; i++) {
      const event = route[i]!;
      if (
        !Number.isInteger(event.poll) ||
        event.poll < 0 ||
        (i > 0 && event.poll < route[i - 1]!.poll) ||
        !Array.isArray(event.input?.pressed)
      ) {
        throw new Error('A route needs input events in poll order.');
      }
    }
    this.clear();
    this.route = route;
    this.routeIndex = 0;
  }

  get routeActive(): boolean {
    return this.route !== undefined;
  }

  update(input: N64Input): void {
    if (this.route) {
      return;
    }
    this.apply(input);
  }

  private apply(input: N64Input): void {
    const next = new Set(input.pressed);
    for (const code of next) {
      if (!this.held.has(code)) {
        this.latched.set(code, this.polls + 2);
      }
    }
    this.held = next;
    this.x = Math.max(-80, Math.min(80, Math.round(input.stickX ?? 0)));
    this.y = Math.max(-80, Math.min(80, Math.round(input.stickY ?? 0)));
  }
  sample() {
    this.polls++;
    if (this.route) {
      while (
        this.routeIndex < this.route.length &&
        this.route[this.routeIndex]!.poll <= this.polls
      ) {
        this.apply(this.route[this.routeIndex++]!.input);
      }
    }
    const keys = new Set(this.held);
    for (const [code, until] of this.latched) {
      if (this.polls <= until) {
        keys.add(code);
      } else {
        this.latched.delete(code);
      }
    }
    let buttons = 0;
    for (const [code, bit] of [
      ['Space', 0x8000],
      ['KeyZ', 0x8000],
      ['KeyX', 0x4000],
      ['KeyA', 0x2000],
      ['ShiftLeft', 0x2000],
      ['Enter', 0x1000],
      ['KeyQ', 0x20],
      ['KeyW', 0x10],
      ['ShiftRight', 0x10],
      ['KeyI', 8],
      ['KeyK', 4],
      ['KeyJ', 2],
      ['KeyL', 1],
    ] as const) {
      if (keys.has(code)) {
        buttons |= bit;
      }
    }
    return {
      buttons,
      stickX: keys.has('ArrowLeft') ? -80 : keys.has('ArrowRight') ? 80 : this.x,
      stickY: keys.has('ArrowUp') ? 80 : keys.has('ArrowDown') ? -80 : this.y,
    };
  }
}
