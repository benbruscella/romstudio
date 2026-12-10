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

/** Cartridge wiring is independent of the PPU and the game's rules. Only NROM
 * and MMC1 are supported; the raw chip recipe supplies the board identity. */
export class NesCartridge {
  readonly prg: Uint8Array;
  readonly chr: Uint8Array;
  readonly chrRam: boolean;
  readonly ram = new Uint8Array(8192);
  readonly registers: MapperState;
  readonly ntBase = new Int32Array(4);
  prgBase0 = 0;
  prgBase1 = 0;
  chrBase0 = 0;
  chrBase1 = 0;
  private readonly prgBanks: number;
  private readonly chrLength: number;

  constructor(readonly data: CartridgeData) {
    if (![0, 1].includes(data.mapper)) {
      throw new Diagnostic('NES_MAPPER', `Mapper ${data.mapper} is unsupported.`);
    }
    if (!['horizontal', 'vertical', 'single-low', 'single-high'].includes(data.mirroring)) {
      throw new Diagnostic('NES_MIRRORING', 'Unknown nametable wiring.');
    }
    if (
      !data.prg.length ||
      data.prg.length % 16384 ||
      data.prg.length > 262144 ||
      data.chr.length % 4096 ||
      data.chr.length > 131072 ||
      (data.mapper === 0 &&
        (![16384, 32768].includes(data.prg.length) || ![0, 8192].includes(data.chr.length)))
    ) {
      throw new Diagnostic('NES_CHIPS', 'Invalid PRG/CHR sizes for this board.');
    }
    this.prg = Uint8Array.from(data.prg);
    this.prgBanks = this.prg.length >>> 14;
    this.chrRam = data.chr.length === 0;
    this.chr = this.chrRam ? new Uint8Array(8192) : Uint8Array.from(data.chr);
    this.chrLength = this.chr.length;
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
    this.syncBanks();
  }

  private syncBanks(): void {
    const count = this.prgBanks;
    if (this.data.mapper === 0) {
      this.prgBase0 = 0;
      this.prgBase1 = count > 1 ? 16384 : 0;
      this.chrBase0 = 0;
      this.chrBase1 = 4096;
      this.setMirroring(this.data.mirroring);
      return;
    }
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
    this.prgBase0 = b0 << 14;
    this.prgBase1 = b1 << 14;
    const chrLen = this.chrLength;
    if (control & 16) {
      this.chrBase0 = (chr0 << 12) % chrLen;
      this.chrBase1 = (chr1 << 12) % chrLen;
    } else {
      const pair = chr0 & 30;
      this.chrBase0 = (pair << 12) % chrLen;
      this.chrBase1 = ((pair + 1) << 12) % chrLen;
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

  prgOffset(address: number): number {
    return (address < 0xc000 ? this.prgBase0 : this.prgBase1) + (address & 0x3fff);
  }
  readCpu(address: number): number {
    if (address >= 0x8000) {
      return this.prg[(address < 0xc000 ? this.prgBase0 : this.prgBase1) + (address & 0x3fff)]!;
    }
    return this.ram[address & 8191]!;
  }
  writeCpu(address: number, value: number, cycle: number): void {
    const r = this.registers;
    if (address < 0x8000) {
      if (this.data.mapper !== 1 || !(r.prg & 16)) {
        this.ram[address & 8191] = value;
      }
      return;
    }
    if (this.data.mapper === 0) {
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
    return (address < 0x1000 ? this.chrBase0 : this.chrBase1) + (address & 0xfff);
  }
  readChr(address: number): number {
    return this.chr[(address < 0x1000 ? this.chrBase0 : this.chrBase1) + (address & 0xfff)]!;
  }
  writeChr(address: number, value: number): void {
    if (this.chrRam) {
      this.chr[(address < 0x1000 ? this.chrBase0 : this.chrBase1) + (address & 0xfff)] = value;
    }
  }
  nametableOffset(address: number): number {
    return this.ntBase[(address >>> 10) & 3]! + (address & 1023);
  }
}
