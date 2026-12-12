import { nesTiming, type NesTimingSpec } from './hardware.js';

/** PAL 2A07 / NTSC 2A03 frame divider, in CPU cycles (APU clock = CPU/2).
 * Four-step: Q, QH, Q, then three IRQ edges around the final QH.
 * Five-step: Q, QH, Q, idle, QH; no frame IRQ.
 * Reference: NESdev APU Frame Counter. Reset phase is an explicit cold fixture. */
export class NesApuFrame {
  cycle = 0;
  fiveStep = false;
  inhibit = false;
  irq = false;
  resetAt = -1;
  quarterClocks = 0;
  halfClocks = 0;
  private readonly q1: number;
  private readonly q2: number;
  private readonly q3: number;
  private readonly irqStart: number;
  private readonly q4: number;
  private readonly wrap4: number;
  private readonly q5: number;
  private readonly wrap5: number;
  private nextMark: number;

  constructor(timing: NesTimingSpec = nesTiming('pal-2a07')) {
    const [q1, q2, q3, irqStart, q4, wrap4, q5, wrap5] = timing.frameSteps;
    this.q1 = q1;
    this.q2 = q2;
    this.q3 = q3;
    this.irqStart = irqStart;
    this.q4 = q4;
    this.wrap4 = wrap4;
    this.q5 = q5;
    this.wrap5 = wrap5;
    this.nextMark = q1;
  }

  private computeNextMark(): number {
    const c = this.cycle;
    if (c < this.q1) {
      return this.q1;
    }
    if (c < this.q2) {
      return this.q2;
    }
    if (c < this.q3) {
      return this.q3;
    }
    if (this.fiveStep) {
      return c < this.q5 ? this.q5 : c < this.wrap5 ? this.wrap5 : -1;
    }
    if (c < this.irqStart) {
      return this.irqStart;
    }
    if (c < this.q4) {
      return this.q4;
    }
    return c < this.wrap4 ? this.wrap4 : -1;
  }

  write(value: number, cpuCycle: number): void {
    this.fiveStep = !!(value & 128);
    this.inhibit = !!(value & 64);
    if (this.inhibit) {
      this.irq = false;
    }
    this.resetAt = cpuCycle + (cpuCycle & 1 ? 4 : 3);
    this.nextMark = this.computeNextMark();
  }
  tick(cpuCycle: number, quarter: () => void, half: () => void): void {
    if (cpuCycle !== this.resetAt) {
      if (++this.cycle !== this.nextMark) {
        return;
      }
      const c = this.cycle;
      let quarterClock = false,
        halfClock = false;
      if (c === this.q1) {
        quarterClock = true;
        this.nextMark = this.q2;
      } else if (c === this.q2) {
        quarterClock = halfClock = true;
        this.nextMark = this.q3;
      } else if (c === this.q3) {
        quarterClock = true;
        this.nextMark = this.fiveStep ? this.q5 : this.irqStart;
      } else if (this.fiveStep) {
        if (c === this.q5) {
          quarterClock = halfClock = true;
          this.nextMark = this.wrap5;
        } else {
          this.cycle = 0;
          this.nextMark = this.q1;
        }
      } else {
        if (!this.inhibit) {
          this.irq = true;
        }
        if (c === this.irqStart) {
          this.nextMark = this.q4;
        } else if (c === this.q4) {
          quarterClock = halfClock = true;
          this.nextMark = this.wrap4;
        } else {
          this.cycle = 0;
          this.nextMark = this.q1;
        }
      }
      if (quarterClock) {
        this.quarterClocks++;
        quarter();
      }
      if (halfClock) {
        this.halfClocks++;
        half();
      }
      return;
    }
    this.resetAt = -1;
    this.cycle = 0;
    this.nextMark = this.q1;
    if (this.fiveStep) {
      this.quarterClocks++;
      quarter();
      this.halfClocks++;
      half();
    }
  }
  snapshot() {
    return {
      cycle: this.cycle,
      fiveStep: this.fiveStep,
      inhibit: this.inhibit,
      irq: this.irq,
      resetAt: this.resetAt,
      quarterClocks: this.quarterClocks,
      halfClocks: this.halfClocks,
    };
  }
  restore(state: ReturnType<NesApuFrame['snapshot']>): void {
    this.cycle = state.cycle;
    this.fiveStep = state.fiveStep;
    this.inhibit = state.inhibit;
    this.irq = state.irq;
    this.resetAt = state.resetAt;
    this.quarterClocks = state.quarterClocks;
    this.halfClocks = state.halfClocks;
    this.nextMark = this.computeNextMark();
  }
}
