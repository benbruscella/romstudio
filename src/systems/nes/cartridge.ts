import { Diagnostic } from '../../contracts.js';

export type Mirroring = 'horizontal' | 'vertical' | 'single-low' | 'single-high';
export interface CartridgeData {
  mapper: number;
  mirroring: Mirroring;
  prg: readonly number[] | Uint8Array;
  chr: readonly number[] | Uint8Array;
}
export interface MapperState {
  shift: number;
  control: number;
  chr0: number;
  chr1: number;
  prg: number;
  lastWrite: number;
}

export interface Mmc3State {
  bankSelect: number;
  bankData: number[];
  mirroring: number;
  ramProtect: number;
  irqLatch: number;
  irqCounter: number;
  irqReload: boolean;
  irqEnabled: boolean;
  irq: boolean;
}

export interface CartridgeSnapshot {
  mmc1: MapperState;
  mmc3: Mmc3State;
}

/** Cartridge wiring is independent of the PPU and the game's rules. Supports
 * NROM (mapper 0), MMC1 (mapper 1) and MMC3 (mapper 4); the raw chip or iNES
 * recipe supplies the board identity. */
export class NesCartridge {
  readonly prg: Uint8Array;
  readonly chr: Uint8Array;
  readonly chrRam: boolean;
  readonly ram = new Uint8Array(8192);
  readonly registers: MapperState;
  readonly ntBase = new Int32Array(4);
  /** Four 8 KiB PRG windows covering $8000, $A000, $C000, $E000. */
  readonly prgBases = new Int32Array(4);
  /** Eight 1 KiB CHR windows covering $0000..$1C00. */
  readonly chrBases = new Int32Array(8);
  /** MMC3 scanline IRQ line (mapper 4). */
  irq = false;
  private readonly prgBanks16k: number;
  private readonly prgBanks8k: number;
  private readonly chrBanks1k: number;
  private readonly chrLength: number;
  // MMC3 internal state.
  private mmc3Select = 0;
  private readonly mmc3Banks = new Uint8Array(8);
  private mmc3Mirror = 0;
  private mmc3RamProtect = 0x80;
  private mmc3IrqLatch = 0;
  private mmc3IrqCounter = 0;
  private mmc3IrqReload = false;
  private mmc3IrqEnabled = false;

  constructor(readonly data: CartridgeData) {
    if (![0, 1, 4].includes(data.mapper)) {
      throw new Diagnostic('NES_MAPPER', `Mapper ${data.mapper} is unsupported.`);
    }
    if (!['horizontal', 'vertical', 'single-low', 'single-high'].includes(data.mirroring)) {
      throw new Diagnostic('NES_MIRRORING', 'Unknown nametable wiring.');
    }
    if (
      !data.prg.length ||
      data.prg.length % 16384 ||
      data.prg.length > 524288 ||
      data.chr.length % 4096 ||
      data.chr.length > 262144 ||
      (data.mapper === 0 &&
        (![16384, 32768].includes(data.prg.length) || ![0, 8192].includes(data.chr.length)))
    ) {
      throw new Diagnostic('NES_CHIPS', 'Invalid PRG/CHR sizes for this board.');
    }
    this.prg = Uint8Array.from(data.prg);
    this.prgBanks16k = this.prg.length >>> 14;
    this.prgBanks8k = this.prg.length >>> 13;
    this.chrRam = data.chr.length === 0;
    this.chr = this.chrRam ? new Uint8Array(8192) : Uint8Array.from(data.chr);
    this.chrLength = this.chr.length;
    this.chrBanks1k = this.chrLength >>> 10;
    const sync = () => this.syncBanks();
    let shift = 0x10,
      control = 0x0c,
      chr0 = 0,
      chr1 = 0,
      prg = 0,
      lastWrite = -2;
    this.registers = {
      get shift() {
        return shift;
      },
      set shift(value: number) {
        shift = value;
      },
      get control() {
        return control;
      },
      set control(value: number) {
        control = value;
        sync();
      },
      get chr0() {
        return chr0;
      },
      set chr0(value: number) {
        chr0 = value;
        sync();
      },
      get chr1() {
        return chr1;
      },
      set chr1(value: number) {
        chr1 = value;
        sync();
      },
      get prg() {
        return prg;
      },
      set prg(value: number) {
        prg = value;
        sync();
      },
      get lastWrite() {
        return lastWrite;
      },
      set lastWrite(value: number) {
        lastWrite = value;
      },
    };
    this.mmc3Mirror = data.mirroring === 'horizontal' ? 1 : 0;
    this.syncBanks();
  }

  private setChr4k(slot: 0 | 1, baseOffset: number): void {
    const start = slot << 2;
    for (let i = 0; i < 4; i++) {
      this.chrBases[start + i] = baseOffset + (i << 10);
    }
  }

  private setPrg16k(slot: 0 | 1, bank16k: number): void {
    const base = bank16k << 14;
    const start = slot << 1;
    this.prgBases[start] = base;
    this.prgBases[start + 1] = base + 8192;
  }

  private syncBanks(): void {
    if (this.data.mapper === 0) {
      this.setPrg16k(0, 0);
      this.setPrg16k(1, this.prgBanks16k > 1 ? 1 : 0);
      this.setChr4k(0, 0);
      this.setChr4k(1, 4096);
      this.setMirroring(this.data.mirroring);
      return;
    }
    if (this.data.mapper === 4) {
      const pCount = this.prgBanks8k;
      const r6 = (this.mmc3Banks[6]! & 0x3f) % pCount;
      const r7 = (this.mmc3Banks[7]! & 0x3f) % pCount;
      const secondLast = pCount - 2;
      const last = pCount - 1;
      if (this.mmc3Select & 0x40) {
        this.prgBases[0] = secondLast << 13;
        this.prgBases[1] = r7 << 13;
        this.prgBases[2] = r6 << 13;
        this.prgBases[3] = last << 13;
      } else {
        this.prgBases[0] = r6 << 13;
        this.prgBases[1] = r7 << 13;
        this.prgBases[2] = secondLast << 13;
        this.prgBases[3] = last << 13;
      }
      const cCount = this.chrBanks1k;
      const c = (bank: number) => (bank % cCount) << 10;
      const r0 = this.mmc3Banks[0]! & 0xfe;
      const r1 = this.mmc3Banks[1]! & 0xfe;
      const r2 = this.mmc3Banks[2]!;
      const r3 = this.mmc3Banks[3]!;
      const r4 = this.mmc3Banks[4]!;
      const r5 = this.mmc3Banks[5]!;
      if (this.mmc3Select & 0x80) {
        this.chrBases[0] = c(r2);
        this.chrBases[1] = c(r3);
        this.chrBases[2] = c(r4);
        this.chrBases[3] = c(r5);
        this.chrBases[4] = c(r0);
        this.chrBases[5] = c(r0 + 1);
        this.chrBases[6] = c(r1);
        this.chrBases[7] = c(r1 + 1);
      } else {
        this.chrBases[0] = c(r0);
        this.chrBases[1] = c(r0 + 1);
        this.chrBases[2] = c(r1);
        this.chrBases[3] = c(r1 + 1);
        this.chrBases[4] = c(r2);
        this.chrBases[5] = c(r3);
        this.chrBases[6] = c(r4);
        this.chrBases[7] = c(r5);
      }
      this.setMirroring(this.mmc3Mirror & 1 ? 'horizontal' : 'vertical');
      return;
    }
    const count = this.prgBanks16k;
    const control = this.registers.control,
      prg = this.registers.prg,
      chr0 = this.registers.chr0,
      chr1 = this.registers.chr1;
    const mode = (control >>> 2) & 3;
    let b0: number, b1: number;
    if (mode < 2) {
      const pair = prg & 14;
      b0 = pair % count;
      b1 = (pair + 1) % count;
    } else if (mode === 2) {
      b0 = 0;
      b1 = (prg & 15) % count;
    } else {
      b0 = (prg & 15) % count;
      b1 = count - 1;
    }
    this.setPrg16k(0, b0);
    this.setPrg16k(1, b1);
    const chrLen = this.chrLength;
    if (control & 16) {
      this.setChr4k(0, (chr0 << 12) % chrLen);
      this.setChr4k(1, (chr1 << 12) % chrLen);
    } else {
      const pair = chr0 & 30;
      this.setChr4k(0, (pair << 12) % chrLen);
      this.setChr4k(1, ((pair + 1) << 12) % chrLen);
    }
    const mirror = control & 3;
    if (mirror === 0) {
      this.ntBase[0] = this.ntBase[1] = this.ntBase[2] = this.ntBase[3] = 0;
    } else if (mirror === 1) {
      this.ntBase[0] = this.ntBase[1] = this.ntBase[2] = this.ntBase[3] = 1024;
    } else if (mirror === 2) {
      this.ntBase[0] = 0;
      this.ntBase[1] = 1024;
      this.ntBase[2] = 0;
      this.ntBase[3] = 1024;
    } else {
      this.ntBase[0] = 0;
      this.ntBase[1] = 0;
      this.ntBase[2] = 1024;
      this.ntBase[3] = 1024;
    }
  }

  private setMirroring(mirroring: Mirroring): void {
    if (mirroring === 'vertical') {
      this.ntBase[0] = 0;
      this.ntBase[1] = 1024;
      this.ntBase[2] = 0;
      this.ntBase[3] = 1024;
    } else if (mirroring === 'horizontal') {
      this.ntBase[0] = 0;
      this.ntBase[1] = 0;
      this.ntBase[2] = 1024;
      this.ntBase[3] = 1024;
    } else {
      const page = mirroring === 'single-high' ? 1024 : 0;
      this.ntBase[0] = this.ntBase[1] = this.ntBase[2] = this.ntBase[3] = page;
    }
  }

  /** Clock MMC3 scanline IRQ counter (PPU A12 rising edge during rendering). */
  clockIrq(): void {
    if (this.data.mapper !== 4) {
      return;
    }
    if (this.mmc3IrqCounter === 0 || this.mmc3IrqReload) {
      this.mmc3IrqCounter = this.mmc3IrqLatch;
      this.mmc3IrqReload = false;
    } else {
      this.mmc3IrqCounter--;
    }
    if (this.mmc3IrqCounter === 0 && this.mmc3IrqEnabled) {
      this.irq = true;
    }
  }

  /** Direct MMC3 bank configuration helper for static build-time PRG enumeration. */
  setMmc3Prg(mode: 0 | 1, r6: number, r7: number): void {
    this.mmc3Select = (this.mmc3Select & ~0x40) | (mode ? 0x40 : 0);
    this.mmc3Banks[6] = r6 & 0x3f;
    this.mmc3Banks[7] = r7 & 0x3f;
    this.syncBanks();
  }

  prgOffset(address: number): number {
    return this.prgBases[(address >>> 13) & 3]! + (address & 0x1fff);
  }
  readCpu(address: number): number {
    if (address >= 0x8000) {
      return this.prg[this.prgBases[(address >>> 13) & 3]! + (address & 0x1fff)]!;
    }
    if (this.data.mapper === 4 && !(this.mmc3RamProtect & 0x80)) {
      return 0;
    }
    return this.ram[address & 8191]!;
  }
  writeCpu(address: number, value: number, cycle: number): void {
    const r = this.registers;
    if (address < 0x8000) {
      if (this.data.mapper === 1 && r.prg & 16) {
        return;
      }
      if (this.data.mapper === 4 && (!(this.mmc3RamProtect & 0x80) || this.mmc3RamProtect & 0x40)) {
        return;
      }
      this.ram[address & 8191] = value;
      return;
    }
    if (this.data.mapper === 0) {
      return;
    }
    if (this.data.mapper === 4) {
      const even = (address & 1) === 0;
      if (address < 0xa000) {
        if (even) {
          this.mmc3Select = value;
        } else {
          this.mmc3Banks[this.mmc3Select & 7] = value;
        }
        this.syncBanks();
      } else if (address < 0xc000) {
        if (even) {
          this.mmc3Mirror = value & 1;
          this.syncBanks();
        } else {
          this.mmc3RamProtect = value;
        }
      } else if (address < 0xe000) {
        if (even) {
          this.mmc3IrqLatch = value;
        } else {
          this.mmc3IrqCounter = 0;
          this.mmc3IrqReload = true;
        }
      } else {
        if (even) {
          this.mmc3IrqEnabled = false;
          this.irq = false;
        } else {
          this.mmc3IrqEnabled = true;
        }
      }
      return;
    }
    const previous = r.lastWrite;
    r.lastWrite = cycle;
    if (value & 128) {
      r.shift = 0x10;
      r.control |= 0x0c;
      return;
    }
    if (cycle === previous + 1) {
      return;
    } // Second write of an NMOS RMW.
    const complete = !!(r.shift & 1);
    r.shift = (r.shift >>> 1) | ((value & 1) << 4);
    if (!complete) {
      return;
    }
    const register = (address >>> 13) & 3;
    if (register === 0) {
      r.control = r.shift;
    } else if (register === 1) {
      r.chr0 = r.shift;
    } else if (register === 2) {
      r.chr1 = r.shift;
    } else {
      r.prg = r.shift;
    }
    r.shift = 0x10;
  }
  chrOffset(address: number): number {
    const a = address & 0x1fff;
    return this.chrBases[a >>> 10]! + (a & 0x3ff);
  }
  readChr(address: number): number {
    const a = address & 0x1fff;
    return this.chr[this.chrBases[a >>> 10]! + (a & 0x3ff)]!;
  }
  writeChr(address: number, value: number): void {
    if (this.chrRam) {
      const a = address & 0x1fff;
      this.chr[this.chrBases[a >>> 10]! + (a & 0x3ff)] = value;
    }
  }
  nametableOffset(address: number): number {
    return this.ntBase[(address >>> 10) & 3]! + (address & 1023);
  }
  snapshot(): CartridgeSnapshot {
    return {
      mmc1: { ...this.registers },
      mmc3: {
        bankSelect: this.mmc3Select,
        bankData: [...this.mmc3Banks],
        mirroring: this.mmc3Mirror,
        ramProtect: this.mmc3RamProtect,
        irqLatch: this.mmc3IrqLatch,
        irqCounter: this.mmc3IrqCounter,
        irqReload: this.mmc3IrqReload,
        irqEnabled: this.mmc3IrqEnabled,
        irq: this.irq,
      },
    };
  }
  restore(state: CartridgeSnapshot): void {
    Object.assign(this.registers, state.mmc1);
    this.mmc3Select = state.mmc3.bankSelect;
    this.mmc3Banks.set(state.mmc3.bankData);
    this.mmc3Mirror = state.mmc3.mirroring;
    this.mmc3RamProtect = state.mmc3.ramProtect;
    this.mmc3IrqLatch = state.mmc3.irqLatch;
    this.mmc3IrqCounter = state.mmc3.irqCounter;
    this.mmc3IrqReload = state.mmc3.irqReload;
    this.mmc3IrqEnabled = state.mmc3.irqEnabled;
    this.irq = state.mmc3.irq;
    this.syncBanks();
  }
}
