import { ExecutionGap, Machine } from '../../runtime/mos6502.js';
import type { AddressSpace } from '../../memory.js';
import { C64RecoveryBus } from '../c64.js';
import { Cia6526 } from './cia.js';
import { VicII } from './vic.js';
import { KernalServices, vicStartupRegisters } from './kernal.js';
import type { C64Datasette } from './datasette.js';

export interface C64CartridgeMapping {
  exrom: boolean;
  game: boolean;
  romL: Uint8Array;
  romH?: Uint8Array;
}

export interface C64SystemOptions {
  chargen?: Uint8Array;
  basic?: Uint8Array;
  kernal?: Uint8Array;
  cartridge?: C64CartridgeMapping;
  datasette?: C64Datasette;
  /** Execute the supplied KERNAL ROM directly instead of KernalServices traps. */
  useRealKernal?: boolean;
}

export interface SidVoice3State {
  phase: number;
  noise: number;
  envelope: number;
  stage: 'attack' | 'decay' | 'release';
  gate: boolean;
  cycle: number;
}

const VOICE3_PHASE = 0x1000000;
const VOICE3_ATTACK = [2, 8, 16, 24, 38, 56, 68, 80, 100, 250, 500, 800, 1000, 3000, 5000, 8000];
const VOICE3_RELEASE = [
  6, 24, 48, 72, 114, 168, 204, 240, 300, 750, 1500, 2400, 3000, 9000, 15000, 24000,
];

export class C64SystemBus extends C64RecoveryBus {
  cpuCycle: ((cycle: number, write: boolean) => number) | undefined;
  readonly vic = new VicII();
  readonly cia1 = new Cia6526(0xdc00);
  readonly cia2 = new Cia6526(0xdd00);
  readonly colour = new Uint8Array(1024);
  readonly sid = new Uint8Array(32);
  sidWriteCount = 0;
  sidBusValue = 0;
  sidWriteObserver: ((register: number, value: number, cycle: number) => void) | undefined;
  readonly kernal = new KernalServices();
  readonly chargen: Uint8Array | undefined;
  readonly basicRom: Uint8Array | undefined;
  readonly kernalRom: Uint8Array | undefined;
  readonly cartridge: C64CartridgeMapping | undefined;
  datasette: C64Datasette | undefined;
  readonly useRealKernal: boolean;
  clock = 0;
  irqEntries = 0;
  defaultIrqCalls = 0;
  nmiLine = false;
  readonly voice3: SidVoice3State = {
    phase: 0,
    noise: 0x7fffff,
    envelope: 0,
    stage: 'attack',
    gate: false,
    cycle: 0,
  };
  constructor(space: AddressSpace, options: C64SystemOptions = {}) {
    super(space);
    this.chargen = options.chargen;
    this.basicRom = options.basic;
    this.kernalRom = options.kernal;
    this.cartridge = options.cartridge;
    this.datasette = options.datasette;
    this.useRealKernal = Boolean(options.useRealKernal && options.kernal);
    if (!this.useRealKernal) {
      this.seed(0x288, 4); // Explicit post-BASIC screen-page launch precondition.
      this.seed(0x2a6, 1); // PAL launch recipe.
      for (const address of [0xa0, 0xa1, 0xa2]) {
        this.seed(address, 0);
      } // Explicit jiffy-clock epoch.
    }
  }
  seed(address: number, value: number): void {
    if (!this.known[address]) {
      this.bytes[address] = value;
      this.known[address] = 1;
    }
  }
  private get isUltimax(): boolean {
    return Boolean(this.cartridge && this.cartridge.exrom && !this.cartridge.game);
  }
  isIo(address: number): boolean {
    if (address < 0xd000 || address >= 0xe000) {
      return false;
    }
    if (this.isUltimax) {
      return true;
    }
    const port = this.bytes[1]!;
    return Boolean(port & 3) && Boolean(port & 4);
  }
  /** Resolve a mapped ROM byte under the PLA banking lines ($01, EXROM, GAME). */
  private readMappedRom(address: number): number | undefined {
    const port = this.bytes[1]!;
    const loram = (port & 1) !== 0;
    const hiram = (port & 2) !== 0;
    const charen = (port & 4) !== 0;
    const cart = this.cartridge;
    if (this.isUltimax) {
      if (address >= 0x8000 && address < 0xa000) {
        return cart!.romL[address - 0x8000];
      }
      if (address >= 0xe000 && cart!.romH) {
        return cart!.romH[address - 0xe000];
      }
      return undefined;
    }
    if (address >= 0x8000 && address < 0xa000) {
      if (cart && !cart.exrom && ((loram && hiram) || (!cart.game && hiram))) {
        return cart.romL[address - 0x8000];
      }
      return undefined;
    }
    if (address >= 0xa000 && address < 0xc000) {
      if (cart && !cart.exrom && !cart.game && cart.romH && hiram && loram) {
        return cart.romH[address - 0xa000];
      }
      if (loram && hiram && this.basicRom) {
        return this.basicRom[address - 0xa000];
      }
      return undefined;
    }
    if (address >= 0xd000 && address < 0xe000) {
      if ((loram || hiram) && !charen && this.chargen) {
        return this.chargen[address - 0xd000];
      }
      return undefined;
    }
    if (address >= 0xe000) {
      if (hiram && this.kernalRom) {
        return this.kernalRom[address - 0xe000];
      }
      if (hiram && !this.useRealKernal) {
        if (address >= 0xecb9 && address <= 0xece7) {
          return vicStartupRegisters()[address - 0xecb9]!;
        }
        if (address >= 0xecf0 && address < 0xed09) {
          return ((address - 0xecf0) * 40) & 255;
        }
      }
    }
    return undefined;
  }
  private advanceVoice3To(cycle: number): void {
    const v = this.voice3;
    const elapsed = cycle - v.cycle;
    if (elapsed <= 0) {
      v.cycle = cycle;
      return;
    }
    const r = this.sid;
    const base = 14;
    const control = r[base + 4]!;
    const frequency = r[base]! | (r[base + 1]! << 8);
    if (control & 8) {
      v.phase = 0;
      v.noise = 0x7fffff;
    } else {
      const before = v.phase;
      const after = before + frequency * elapsed;
      // Cap LFSR shift steps on huge idle spans; noise is maximal-length 23-bit.
      const rawEdges =
        Math.floor((after + 0x80000) / 0x100000) - Math.floor((before + 0x80000) / 0x100000);
      const edges = Math.min(rawEdges, 1024);
      for (let edge = 0; edge < edges; edge++) {
        v.noise = ((v.noise << 1) | (((v.noise >>> 22) ^ (v.noise >>> 17)) & 1)) & 0x7fffff;
      }
      v.phase = after % VOICE3_PHASE;
    }
    const ms = elapsed / 1000;
    if (!v.gate) {
      v.stage = 'release';
    }
    if (v.stage === 'attack') {
      v.envelope = Math.min(1, v.envelope + ms / VOICE3_ATTACK[r[base + 5]! >>> 4]!);
      if (v.envelope === 1) {
        v.stage = 'decay';
      }
    } else {
      const sustain = v.stage === 'release' ? 0 : (r[base + 6]! >>> 4) / 15;
      const rate = v.stage === 'release' ? r[base + 6]! & 15 : r[base + 5]! & 15;
      if (v.envelope > sustain) {
        v.envelope = Math.max(sustain, v.envelope * Math.exp((-ms * 5) / VOICE3_RELEASE[rate]!));
      }
      if (v.envelope < 1 / 65536) {
        v.envelope = 0;
      }
    }
    v.cycle = cycle;
  }
  private readVoice3Osc(): number {
    this.advanceVoice3To(this.clock);
    const v = this.voice3;
    const r = this.sid;
    const control = r[18]!;
    if (!(control & 0xf0) || control & 8) {
      return 0;
    }
    const phase = Math.floor(v.phase);
    let wave = 4095;
    if (control & 16) {
      const top = phase >>> 23;
      wave &= ((top ? ~phase : phase) >>> 11) & 4095;
    }
    if (control & 32) {
      wave &= phase >>> 12;
    }
    if (control & 64) {
      wave &= phase >>> 12 >= (r[16]! | ((r[17]! & 15) << 8)) ? 4095 : 0;
    }
    if (control & 128) {
      const n = v.noise;
      wave &=
        ((((n >>> 22) & 1) << 7) |
          (((n >>> 20) & 1) << 6) |
          (((n >>> 16) & 1) << 5) |
          (((n >>> 13) & 1) << 4) |
          (((n >>> 11) & 1) << 3) |
          (((n >>> 7) & 1) << 2) |
          (((n >>> 4) & 1) << 1) |
          ((n >>> 2) & 1)) <<
        4;
    }
    return (wave >>> 4) & 255;
  }
  private readVoice3Env(): number {
    this.advanceVoice3To(this.clock);
    return Math.round(this.voice3.envelope * 255) & 255;
  }
  override read(address: number): number {
    if (address === 1 && this.datasette) {
      const ddr = this.bytes[0]!;
      let value = this.bytes[1]!;
      // Bit 4 is cassette switch sense (0 = Play pressed, 1 = no key pressed) when input.
      if (!(ddr & 0x10)) {
        value = this.datasette.senseLow ? value & ~0x10 : value | 0x10;
      }
      return value;
    }
    const romByte = this.readMappedRom(address);
    if (romByte !== undefined) {
      return romByte;
    }
    if (!this.isIo(address)) {
      return super.read(address);
    }
    if (address < 0xd400) {
      return this.vic.read(address & 63);
    }
    if (address < 0xd800) {
      const r = address & 31;
      if (r === 0x19 || r === 0x1a) {
        return 255;
      } // Open paddle inputs: joystick-only launch profile.
      if (r === 0x1b) {
        return this.readVoice3Osc();
      }
      if (r === 0x1c) {
        return this.readVoice3Env();
      }
      return this.sidBusValue; // Write-only register bus latch; analogue decay is not modelled.
    }
    if (address < 0xdc00) {
      return this.colour[address & 1023]! | 0xf0;
    }
    if (address < 0xdd00) {
      return this.cia1.read(address & 15);
    }
    if (address < 0xde00) {
      return this.cia2.read(address & 15);
    }
    if (this.useRealKernal) {
      return 0xff; // Open expansion I/O ($DE00-$DFFF) with no expansion cartridge.
    }
    throw new ExecutionGap('expansion-io', address, 'Expansion I/O is not implemented.');
  }
  override peek(address: number): number {
    const romByte = this.readMappedRom(address);
    if (romByte !== undefined) {
      return romByte;
    }
    if (this.isIo(address)) {
      throw new ExecutionGap(
        'device-execution',
        address,
        'Executing instructions from I/O is unsupported.',
      );
    }
    return this.read(address);
  }
  override write(address: number, value: number): void {
    value &= 255;
    if (address === 0 && (this.datasette || this.cartridge || this.useRealKernal)) {
      this.known[0] = 1;
      this.bytes[0] = value;
      return;
    }
    if (address === 1 && this.datasette) {
      this.datasette.setMotor((value & 0x20) === 0);
    }
    if (!this.isIo(address)) {
      super.write(address, value);
      return;
    }
    this.ioWrites.push({ address, value, pc: this.writerPc });
    if (this.ioWrites.length > 64) {
      this.ioWrites.shift();
    }
    if (address < 0xd400) {
      this.vic.write(address & 63, value);
      return;
    }
    if (address < 0xd800) {
      const reg = address & 31;
      if (reg >= 14 && reg <= 20) {
        this.advanceVoice3To(this.clock);
        if (reg === 18) {
          const gate = (value & 1) !== 0;
          if (gate !== this.voice3.gate) {
            this.voice3.gate = gate;
            this.voice3.stage = gate ? 'attack' : 'release';
          }
          if (value & 8) {
            this.voice3.phase = 0;
            this.voice3.noise = 0x7fffff;
          }
        }
      }
      this.sidWriteObserver?.(reg, value, this.clock);
      this.sid[reg] = value;
      this.sidBusValue = value;
      this.sidWriteCount++;
      return;
    }
    if (address < 0xdc00) {
      this.colour[address & 1023] = value & 15;
      return;
    }
    if (address < 0xdd00) {
      this.cia1.write(address & 15, value);
      return;
    }
    if (address < 0xde00) {
      this.cia2.write(address & 15, value);
      return;
    }
    if (this.useRealKernal) {
      return; // Ignore writes to unpopulated expansion I/O ($DE00-$DFFF).
    }
    throw new ExecutionGap('expansion-io', address, 'Expansion I/O is not implemented.');
  }
  advanceTo(cycles: number): void {
    const elapsed = cycles - this.clock;
    if (elapsed < 0) {
      throw new Error('C64 clock cannot run backwards.');
    }
    this.vic.advance(elapsed);
    this.cia1.advance(elapsed);
    this.cia2.advance(elapsed);
    this.datasette?.advance(elapsed, this.cia1);
    this.clock = cycles;
  }
  boundary(s: Machine): boolean {
    this.advanceTo(s.cycles);
    if (!this.useRealKernal) {
      if (s.pc === 0xea31 && this.bytes[1]! & 2) {
        // Functional clock/keyboard IRQ contract. Character input is a recorded
        // host queue; cursor animation and scan-loop cycle parity remain unverified.
        const ticks = (s.read(0xa0) << 16) | (s.read(0xa1) << 8) | s.read(0xa2);
        const next = (ticks + 1) % 5184000;
        s.write(0xa0, next >>> 16);
        s.write(0xa1, (next >>> 8) & 255);
        s.write(0xa2, next & 255);
        if (this.cia1.space || this.cia1.pressedKeys.size) {
          throw new ExecutionGap(
            'keyboard-scan',
            s.pc,
            'Default IRQ matrix scanning with held keys is not implemented.',
          );
        }
        // No-key path through EA87/EB42. Restore column 7 after scanning so a
        // preceding paddle probe cannot leave joystick lines driven low.
        s.write(0x28d, 0);
        s.write(0xcb, 0x40);
        s.write(0xc5, 0x40);
        s.write(0x28e, 0);
        s.write(0xdc00, 0x7f);
        s.read(0xdc0d);
        s.pc = 0xea81;
        s.cycles += 80;
        this.defaultIrqCalls++;
        return true;
      }
      if (s.pc === 0xea81 && this.bytes[1]! & 2) {
        s.y = s.nz(s.pop());
        s.x = s.nz(s.pop());
        s.a = s.nz(s.pop());
        s.p = (s.pop() | 32) & 239;
        s.pc = s.pop() | (s.pop() << 8);
        s.cycles += 22;
        s.instructions += 6;
        return true;
      }
      if (this.bytes[1]! & 2 && this.kernal.dispatch(s)) {
        return true;
      }
    }
    if (this.cia2.irq) {
      if (!this.nmiLine) {
        this.nmiLine = true;
        s.push(s.pc >>> 8);
        s.push(s.pc & 255);
        s.push(s.p & 239);
        s.flag(4, true);
        s.cycles += 7;
        if (!this.useRealKernal && this.bytes[1]! & 2) {
          s.pc = s.word(0x318);
        } else {
          s.pc = s.word(0xfffa);
        }
        return true;
      }
    } else {
      this.nmiLine = false;
    }
    if (!(s.p & 4) && (this.vic.irq || this.cia1.irq)) {
      s.push(s.pc >>> 8);
      s.push(s.pc & 255);
      s.push(s.p & 239);
      s.flag(4, true);
      s.cycles += 7;
      if (!this.useRealKernal && this.bytes[1]! & 2) {
        // Stock KERNAL IRQ entry ($FF48): save A/X/Y, inspect BRK and dispatch
        // through the writable IRQ vector. This also supports nested raster IRQs.
        s.push(s.a);
        s.a = s.nz(s.x);
        s.push(s.a);
        s.a = s.nz(s.y);
        s.push(s.a);
        s.x = s.nz(s.sp);
        s.a = s.nz(s.read(0x100 + s.x + 4));
        s.a = s.nz(s.a & 16);
        s.pc = s.word(s.a ? 0x316 : 0x314);
        s.cycles += s.a ? 28 : 29;
        s.instructions += 10;
      } else {
        s.pc = s.word(0xfffe);
      }
      this.irqEntries++;
      return true;
    }
    if (this.useRealKernal && this.peek(s.pc) === 0x00) {
      // Standard NMOS 6510 BRK instruction: push PC+2 and P|0x30, set I, jump via $FFFE.
      const ret = (s.pc + 2) & 0xffff;
      s.push(ret >>> 8);
      s.push(ret & 0xff);
      s.push(s.p | 0x30);
      s.flag(4, true);
      s.pc = s.word(0xfffe);
      s.cycles += 7;
      s.instructions += 1;
      this.irqEntries++;
      return true;
    }
    return false;
  }
}
