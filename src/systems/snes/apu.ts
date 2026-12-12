import { Spc700, type Spc700Snapshot } from './spc700.js';

/** SNES S-APU coordinator: clocks the 1.024 MHz SPC700 and 32 kHz S-DSP in
 * lockstep with main CPU cycles and produces stereo PCM at the host rate. */
export interface SnesApuSnapshot {
  spc: Spc700Snapshot;
  spcPhase: number;
  dspCycles: number;
}

export class SnesApu {
  readonly spc = new Spc700();
  private spcPhase = 0;
  private dspCycles = 0;
  private outputRate = 0;
  private resamplePhase = 0;
  private samples: number[] = [];
  /** Optional raw 32 kHz stereo sample hook for deterministic PCM verification. */
  onSample: ((left: number, right: number) => void) | undefined;

  /** Ratio of SPC700 clock (1.024 MHz) to CPU clock (~3.58 MHz NTSC / ~3.55 MHz PAL). */
  constructor(private readonly cpuClockHz: number) {}

  reset(): void {
    this.spc.reset();
    this.spcPhase = 0;
    this.dspCycles = 0;
    this.resamplePhase = 0;
    this.samples.length = 0;
  }

  enableAudio(sampleRate: number): void {
    this.outputRate = sampleRate;
  }

  takeAudio(): Float32Array {
    if (this.samples.length === 0) {
      return new Float32Array(0);
    }
    const out = Float32Array.from(this.samples);
    this.samples.length = 0;
    return out;
  }

  cpuRead(port: number): number {
    return this.spc.cpuReadPort(port);
  }

  cpuWrite(port: number, value: number): void {
    this.spc.cpuWritePort(port, value);
  }

  /** Advance the S-APU by `cpuCycles` of the 65C816 CPU clock. */
  advance(cpuCycles: number): void {
    this.spcPhase += (cpuCycles * 1024000) / this.cpuClockHz;
    while (this.spcPhase >= 1) {
      const cyc = this.spc.step();
      this.spcPhase -= cyc;
      this.dspCycles += cyc;
      while (this.dspCycles >= 32) {
        this.dspCycles -= 32;
        const [left, right] = this.spc.dsp.stepSample();
        this.onSample?.(left, right);
        if (this.outputRate > 0) {
          this.resamplePhase += this.outputRate / 32000;
          while (this.resamplePhase >= 1) {
            this.samples.push(left, right);
            this.resamplePhase -= 1;
          }
        }
      }
    }
  }

  snapshot(): SnesApuSnapshot {
    return {
      spc: this.spc.snapshot(),
      spcPhase: this.spcPhase,
      dspCycles: this.dspCycles,
    };
  }

  restore(s: SnesApuSnapshot): void {
    this.spc.restore(s.spc);
    this.spcPhase = s.spcPhase;
    this.dspCycles = s.dspCycles;
  }
}
