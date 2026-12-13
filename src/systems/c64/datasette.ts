import type { TapImage } from '../../media/tap.js';
import type { Cia6526 } from './cia.js';

/** Cycle-accurate C64 Datasette (1530/1531) feeding `.tap` pulse falling edges
 * into CIA1 FLAG1 ($DC0D bit 4). Controlled by CPU port $01 bit 5 (motor,
 * active low) and exposing Play-button sense on $01 bit 4 (active low). */
export class C64Datasette {
  private index = 0;
  private remaining: number;
  private motorOn = false;
  playing = false;
  pulsesDelivered = 0;
  constructor(readonly tap: TapImage) {
    this.remaining = tap.pulses.length > 0 ? tap.pulses[0]! : 0;
  }
  get endOfTape(): boolean {
    return this.index >= this.tap.pulses.length;
  }
  get position(): number {
    return this.index;
  }
  get length(): number {
    return this.tap.pulses.length;
  }
  pressPlay(): void {
    if (!this.endOfTape) {
      this.playing = true;
    }
  }
  stop(): void {
    this.playing = false;
  }
  rewind(pulseIndex = 0): void {
    this.index = Math.max(0, Math.min(pulseIndex, this.tap.pulses.length));
    this.remaining = this.index < this.tap.pulses.length ? this.tap.pulses[this.index]! : 0;
  }
  setMotor(on: boolean): void {
    this.motorOn = on;
  }
  get motor(): boolean {
    return this.motorOn;
  }
  /** Active-low cassette switch sense line read on CPU port $01 bit 4. */
  get senseLow(): boolean {
    return this.playing && !this.endOfTape;
  }
  advance(cycles: number, cia1: Cia6526): void {
    if (!this.playing || !this.motorOn || this.endOfTape || cycles <= 0) {
      return;
    }
    let left = cycles;
    while (left > 0 && this.index < this.tap.pulses.length) {
      if (left < this.remaining) {
        this.remaining -= left;
        return;
      }
      left -= this.remaining;
      cia1.flag();
      this.pulsesDelivered++;
      this.index++;
      if (this.index < this.tap.pulses.length) {
        this.remaining = this.tap.pulses[this.index]!;
      } else {
        this.remaining = 0;
        this.playing = false;
      }
    }
  }
}
