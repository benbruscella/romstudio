import type { Wdc65816Bus } from '../../runtime/wdc65816.js';
import type { SnesMapping } from '../../media/snes.js';
import { SnesPpu, type SnesPpuSnapshot } from './ppu.js';
import { SnesApu, type SnesApuSnapshot } from './apu.js';

const DMA_OFFSETS: readonly (readonly number[])[] = [
  [0],
  [0, 1],
  [0, 0],
  [0, 0, 1, 1],
  [0, 1, 2, 3],
  [0, 1, 0, 1],
  [0, 0],
  [0, 0, 1, 1],
];

interface DmaChannel {
  dmap: number;
  bbad: number;
  a1t: number;
  a1b: number;
  das: number;
  dasb: number;
  a2a: number;
  nltr: number;
  unused: number;
  hdmaActive: boolean;
  hdmaDoTransfer: boolean;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 4096) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 4096));
  }
  return btoa(binary);
}

function fromBase64(encoded: string, target: Uint8Array): void {
  const decoded = atob(encoded);
  for (let i = 0; i < target.length && i < decoded.length; i++) {
    target[i] = decoded.charCodeAt(i);
  }
}

export interface SnesBusSnapshot {
  wram: string;
  sram: string;
  wmAddr: number;
  nmitimen: number;
  wrio: number;
  wrmpya: number;
  wrdiv: number;
  rddiv: number;
  rdmpy: number;
  htime: number;
  vtime: number;
  hdmaen: number;
  rdnmi: number;
  timeup: number;
  hvbjoy: number;
  joy1: number;
  joy2: number;
  joyLatch: boolean;
  joyShift1: number;
  joyShift2: number;
  channels: DmaChannel[];
  ppu: SnesPpuSnapshot;
  apu: SnesApuSnapshot;
}

export class SnesBus implements Wdc65816Bus {
  readonly wram = new Uint8Array(0x20000); // 128 KiB Work RAM
  readonly sram: Uint8Array;
  readonly ppu: SnesPpu;
  readonly apu: SnesApu;

  wmAddr = 0;
  nmitimen = 0;
  wrio = 0xff;
  wrmpya = 0xff;
  wrdiv = 0xffff;
  rddiv = 0;
  rdmpy = 0;
  htime = 0x1ff;
  vtime = 0x1ff;
  hdmaen = 0;
  rdnmi = 0x02; // CPU version 2
  timeup = 0;
  hvbjoy = 0;

  /** Current 16-bit SNES controller state (bit 15=B, 14=Y, 13=Sel, 12=Start, 11=Up, 10=Down, 9=Left, 8=Right, 7=A, 6=X, 5=L, 4=R). */
  joy1 = 0;
  joy2 = 0;
  private joyLatch = false;
  private joyShift1 = 0;
  private joyShift2 = 0;
  dmaCycles = 0;
  onSramWrite: ((sram: Uint8Array) => void) | undefined;

  private readonly channels: DmaChannel[] = Array.from({ length: 8 }, () => ({
    dmap: 0xff,
    bbad: 0xff,
    a1t: 0xffff,
    a1b: 0xff,
    das: 0xffff,
    dasb: 0xff,
    a2a: 0xffff,
    nltr: 0xff,
    unused: 0xff,
    hdmaActive: false,
    hdmaDoTransfer: false,
  }));

  constructor(
    readonly rom: Uint8Array,
    readonly mapping: SnesMapping,
    sramBytes: number,
    readonly pal: boolean,
  ) {
    this.sram = new Uint8Array(sramBytes);
    this.ppu = new SnesPpu(pal);
    this.apu = new SnesApu(pal ? 3546895 : 3579545);
  }

  reset(): void {
    this.wram.fill(0);
    this.ppu.reset();
    this.apu.reset();
    this.wmAddr = 0;
    this.nmitimen = 0;
    this.wrio = 0xff;
    this.wrmpya = 0xff;
    this.wrdiv = 0xffff;
    this.rddiv = 0;
    this.rdmpy = 0;
    this.htime = 0x1ff;
    this.vtime = 0x1ff;
    this.hdmaen = 0;
    this.rdnmi = 0x02;
    this.timeup = 0;
    this.hvbjoy = 0;
    this.joy1 = 0;
    this.joy2 = 0;
    this.joyLatch = false;
    this.joyShift1 = 0;
    this.joyShift2 = 0;
    this.dmaCycles = 0;
    for (const ch of this.channels) {
      ch.dmap = 0xff;
      ch.bbad = 0xff;
      ch.a1t = 0xffff;
      ch.a1b = 0xff;
      ch.das = 0xffff;
      ch.dasb = 0xff;
      ch.a2a = 0xffff;
      ch.nltr = 0xff;
      ch.unused = 0xff;
      ch.hdmaActive = false;
      ch.hdmaDoTransfer = false;
    }
  }

  /** Maps a 24-bit LoROM or HiROM address into a ROM byte offset. */
  romOffset(bank: number, addr: number): number {
    if (this.mapping === 'hirom') {
      return (((bank & 0x3f) << 16) | addr) % this.rom.length;
    }
    return (((bank & 0x7f) << 15) | (addr & 0x7fff)) % this.rom.length;
  }

  private isSramAddress(bank: number, addr: number): boolean {
    if (this.sram.length === 0) {
      return false;
    }
    if (this.mapping === 'lorom') {
      const b = bank & 0x7f;
      return b >= 0x70 && b <= 0x7d && addr < 0x8000;
    }
    const b = bank & 0x7f;
    return b >= 0x20 && b <= 0x3f && addr >= 0x6000 && addr < 0x8000;
  }

  private sramIndex(bank: number, addr: number): number {
    if (this.mapping === 'lorom') {
      return ((((bank & 0x7f) - 0x70) << 15) | (addr & 0x7fff)) & (this.sram.length - 1);
    }
    return ((((bank & 0x7f) - 0x20) << 13) | (addr & 0x1fff)) & (this.sram.length - 1);
  }

  peek(address: number): number {
    const bank = (address >>> 16) & 0xff;
    const addr = address & 0xffff;
    if (bank === 0x7e || bank === 0x7f) {
      return this.wram[((bank & 1) << 16) | addr]!;
    }
    if (this.isSramAddress(bank, addr)) {
      return this.sram[this.sramIndex(bank, addr)]!;
    }
    if ((bank & 0x7f) < 0x40) {
      if (addr < 0x2000) {
        return this.wram[addr]!;
      }
      if (addr >= 0x8000) {
        return this.rom[this.romOffset(bank, addr)]!;
      }
      return 0;
    }
    return this.rom[this.romOffset(bank, addr)]!;
  }

  read(address: number): number {
    const bank = (address >>> 16) & 0xff;
    const addr = address & 0xffff;
    if (bank === 0x7e || bank === 0x7f) {
      return this.wram[((bank & 1) << 16) | addr]!;
    }
    if (this.isSramAddress(bank, addr)) {
      return this.sram[this.sramIndex(bank, addr)]!;
    }
    if ((bank & 0x7f) < 0x40) {
      if (addr < 0x2000) {
        return this.wram[addr]!;
      }
      if (addr >= 0x2100 && addr <= 0x21ff) {
        return this.readBBus(addr);
      }
      if (addr === 0x4016) {
        const bit = (this.joyShift1 >>> 15) & 1;
        this.joyShift1 = ((this.joyShift1 << 1) | 1) & 0xffff;
        return bit;
      }
      if (addr === 0x4017) {
        const bit = (this.joyShift2 >>> 15) & 1;
        this.joyShift2 = ((this.joyShift2 << 1) | 1) & 0xffff;
        return bit | 0x1c;
      }
      if (addr >= 0x4200 && addr <= 0x437f) {
        return this.readCpuIo(addr);
      }
      if (addr >= 0x8000) {
        return this.rom[this.romOffset(bank, addr)]!;
      }
      return 0;
    }
    return this.rom[this.romOffset(bank, addr)]!;
  }

  write(address: number, value: number): void {
    const bank = (address >>> 16) & 0xff;
    const addr = address & 0xffff;
    const v = value & 0xff;
    if (bank === 0x7e || bank === 0x7f) {
      this.wram[((bank & 1) << 16) | addr] = v;
      return;
    }
    if (this.isSramAddress(bank, addr)) {
      const idx = this.sramIndex(bank, addr);
      if (this.sram[idx] !== v) {
        this.sram[idx] = v;
        this.onSramWrite?.(this.sram);
      }
      return;
    }
    if ((bank & 0x7f) < 0x40) {
      if (addr < 0x2000) {
        this.wram[addr] = v;
        return;
      }
      if (addr >= 0x2100 && addr <= 0x21ff) {
        this.writeBBus(addr, v);
        return;
      }
      if (addr === 0x4016) {
        const latch = (v & 1) !== 0;
        if (this.joyLatch && !latch) {
          this.joyShift1 = this.joy1;
          this.joyShift2 = this.joy2;
        }
        this.joyLatch = latch;
        return;
      }
      if (addr >= 0x4200 && addr <= 0x437f) {
        this.writeCpuIo(addr, v);
      }
    }
  }

  private readBBus(addr: number): number {
    if (addr >= 0x2140 && addr <= 0x217f) {
      return this.apu.cpuRead(addr & 3);
    }
    if (addr === 0x2180) {
      const v = this.wram[this.wmAddr]!;
      this.wmAddr = (this.wmAddr + 1) & 0x1ffff;
      return v;
    }
    return this.ppu.readRegister(addr);
  }

  private writeBBus(addr: number, v: number): void {
    if (addr >= 0x2140 && addr <= 0x217f) {
      this.apu.cpuWrite(addr & 3, v);
      return;
    }
    if (addr === 0x2180) {
      this.wram[this.wmAddr] = v;
      this.wmAddr = (this.wmAddr + 1) & 0x1ffff;
      return;
    }
    if (addr === 0x2181) {
      this.wmAddr = (this.wmAddr & 0x1ff00) | v;
      return;
    }
    if (addr === 0x2182) {
      this.wmAddr = (this.wmAddr & 0x100ff) | (v << 8);
      return;
    }
    if (addr === 0x2183) {
      this.wmAddr = (this.wmAddr & 0x0ffff) | ((v & 1) << 16);
      return;
    }
    this.ppu.writeRegister(addr, v);
  }

  private readCpuIo(addr: number): number {
    switch (addr) {
      case 0x4210: {
        const v = this.rdnmi;
        this.rdnmi &= ~0x80;
        return v;
      }
      case 0x4211: {
        const v = this.timeup;
        this.timeup = 0;
        return v;
      }
      case 0x4212:
        return this.hvbjoy;
      case 0x4213:
        return this.wrio;
      case 0x4214:
        return this.rddiv & 0xff;
      case 0x4215:
        return (this.rddiv >>> 8) & 0xff;
      case 0x4216:
        return this.rdmpy & 0xff;
      case 0x4217:
        return (this.rdmpy >>> 8) & 0xff;
      case 0x4218:
        return this.joy1 & 0xff;
      case 0x4219:
        return (this.joy1 >>> 8) & 0xff;
      case 0x421a:
        return this.joy2 & 0xff;
      case 0x421b:
        return (this.joy2 >>> 8) & 0xff;
      case 0x421c:
      case 0x421d:
      case 0x421e:
      case 0x421f:
        return 0;
    }
    if (addr >= 0x4300 && addr <= 0x437f) {
      const ch = this.channels[(addr >>> 4) & 7]!;
      switch (addr & 0x0f) {
        case 0:
          return ch.dmap;
        case 1:
          return ch.bbad;
        case 2:
          return ch.a1t & 0xff;
        case 3:
          return (ch.a1t >>> 8) & 0xff;
        case 4:
          return ch.a1b;
        case 5:
          return ch.das & 0xff;
        case 6:
          return (ch.das >>> 8) & 0xff;
        case 7:
          return ch.dasb;
        case 8:
          return ch.a2a & 0xff;
        case 9:
          return (ch.a2a >>> 8) & 0xff;
        case 10:
          return ch.nltr;
        case 11:
        case 15:
          return ch.unused;
      }
    }
    return 0;
  }

  private writeCpuIo(addr: number, v: number): void {
    switch (addr) {
      case 0x4200:
        this.nmitimen = v;
        if ((v & 0x30) === 0) {
          this.timeup = 0;
        }
        return;
      case 0x4201:
        this.wrio = v;
        return;
      case 0x4202:
        this.wrmpya = v;
        return;
      case 0x4203:
        this.rdmpy = (this.wrmpya * v) & 0xffff;
        return;
      case 0x4204:
        this.wrdiv = (this.wrdiv & 0xff00) | v;
        return;
      case 0x4205:
        this.wrdiv = (this.wrdiv & 0x00ff) | (v << 8);
        return;
      case 0x4206:
        if (v === 0) {
          this.rddiv = 0xffff;
          this.rdmpy = this.wrdiv;
        } else {
          this.rddiv = Math.floor(this.wrdiv / v) & 0xffff;
          this.rdmpy = this.wrdiv % v;
        }
        return;
      case 0x4207:
        this.htime = (this.htime & 0x100) | v;
        return;
      case 0x4208:
        this.htime = (this.htime & 0x0ff) | ((v & 1) << 8);
        return;
      case 0x4209:
        this.vtime = (this.vtime & 0x100) | v;
        return;
      case 0x420a:
        this.vtime = (this.vtime & 0x0ff) | ((v & 1) << 8);
        return;
      case 0x420b:
        this.runGeneralDma(v);
        return;
      case 0x420c:
        this.hdmaen = v;
        return;
    }
    if (addr >= 0x4300 && addr <= 0x437f) {
      const ch = this.channels[(addr >>> 4) & 7]!;
      switch (addr & 0x0f) {
        case 0:
          ch.dmap = v;
          break;
        case 1:
          ch.bbad = v;
          break;
        case 2:
          ch.a1t = (ch.a1t & 0xff00) | v;
          break;
        case 3:
          ch.a1t = (ch.a1t & 0x00ff) | (v << 8);
          break;
        case 4:
          ch.a1b = v;
          break;
        case 5:
          ch.das = (ch.das & 0xff00) | v;
          break;
        case 6:
          ch.das = (ch.das & 0x00ff) | (v << 8);
          break;
        case 7:
          ch.dasb = v;
          break;
        case 8:
          ch.a2a = (ch.a2a & 0xff00) | v;
          break;
        case 9:
          ch.a2a = (ch.a2a & 0x00ff) | (v << 8);
          break;
        case 10:
          ch.nltr = v;
          break;
        case 11:
        case 15:
          ch.unused = v;
          break;
      }
    }
  }

  private runGeneralDma(mask: number): void {
    for (let i = 0; i < 8; i++) {
      if ((mask & (1 << i)) === 0) {
        continue;
      }
      const ch = this.channels[i]!;
      const offsets = DMA_OFFSETS[ch.dmap & 7]!;
      const bToA = (ch.dmap & 0x80) !== 0;
      const fixed = (ch.dmap & 0x08) !== 0;
      const step = fixed ? 0 : ch.dmap & 0x10 ? -1 : 1;
      let count = ch.das === 0 ? 0x10000 : ch.das;
      let idx = 0;
      this.dmaCycles += count + 8;
      while (count > 0) {
        const aAddr = (ch.a1b << 16) | ch.a1t;
        const bAddr = 0x2100 | ((ch.bbad + offsets[idx % offsets.length]!) & 0xff);
        if (bToA) {
          this.write(aAddr, this.readBBus(bAddr));
        } else {
          this.writeBBus(bAddr, this.read(aAddr));
        }
        ch.a1t = (ch.a1t + step) & 0xffff;
        count--;
        idx++;
      }
      ch.das = 0;
    }
  }

  initHdma(): void {
    for (let i = 0; i < 8; i++) {
      const ch = this.channels[i]!;
      ch.hdmaActive = (this.hdmaen & (1 << i)) !== 0;
      ch.hdmaDoTransfer = false;
      if (!ch.hdmaActive) {
        continue;
      }
      ch.a2a = ch.a1t;
      ch.nltr = this.read((ch.a1b << 16) | ch.a2a);
      ch.a2a = (ch.a2a + 1) & 0xffff;
      if (ch.nltr === 0) {
        ch.hdmaActive = false;
        continue;
      }
      if (ch.dmap & 0x40) {
        const lo = this.read((ch.a1b << 16) | ch.a2a);
        ch.a2a = (ch.a2a + 1) & 0xffff;
        const hi = this.read((ch.a1b << 16) | ch.a2a);
        ch.a2a = (ch.a2a + 1) & 0xffff;
        ch.das = lo | (hi << 8);
      }
      ch.hdmaDoTransfer = true;
    }
  }

  stepHdma(): void {
    for (let i = 0; i < 8; i++) {
      const ch = this.channels[i]!;
      if (!ch.hdmaActive || (this.hdmaen & (1 << i)) === 0) {
        continue;
      }
      const indirect = (ch.dmap & 0x40) !== 0;
      const bToA = (ch.dmap & 0x80) !== 0;
      const offsets = DMA_OFFSETS[ch.dmap & 7]!;

      if (ch.hdmaDoTransfer) {
        for (const off of offsets) {
          const bAddr = 0x2100 | ((ch.bbad + off) & 0xff);
          if (indirect) {
            const aAddr = (ch.dasb << 16) | ch.das;
            if (bToA) {
              this.write(aAddr, this.readBBus(bAddr));
            } else {
              this.writeBBus(bAddr, this.read(aAddr));
            }
            ch.das = (ch.das + 1) & 0xffff;
          } else {
            const aAddr = (ch.a1b << 16) | ch.a2a;
            if (bToA) {
              this.write(aAddr, this.readBBus(bAddr));
            } else {
              this.writeBBus(bAddr, this.read(aAddr));
            }
            ch.a2a = (ch.a2a + 1) & 0xffff;
          }
        }
      }

      const count = ((ch.nltr & 0x7f) - 1) & 0x7f;
      ch.nltr = (ch.nltr & 0x80) | count;
      ch.hdmaDoTransfer = (ch.nltr & 0x80) !== 0;

      if (count === 0) {
        ch.nltr = this.read((ch.a1b << 16) | ch.a2a);
        ch.a2a = (ch.a2a + 1) & 0xffff;
        if (ch.nltr === 0) {
          ch.hdmaActive = false;
          continue;
        }
        if (indirect) {
          const lo = this.read((ch.a1b << 16) | ch.a2a);
          ch.a2a = (ch.a2a + 1) & 0xffff;
          const hi = this.read((ch.a1b << 16) | ch.a2a);
          ch.a2a = (ch.a2a + 1) & 0xffff;
          ch.das = lo | (hi << 8);
        }
        ch.hdmaDoTransfer = true;
      }
    }
  }

  snapshot(): SnesBusSnapshot {
    return {
      wram: toBase64(this.wram),
      sram: toBase64(this.sram),
      wmAddr: this.wmAddr,
      nmitimen: this.nmitimen,
      wrio: this.wrio,
      wrmpya: this.wrmpya,
      wrdiv: this.wrdiv,
      rddiv: this.rddiv,
      rdmpy: this.rdmpy,
      htime: this.htime,
      vtime: this.vtime,
      hdmaen: this.hdmaen,
      rdnmi: this.rdnmi,
      timeup: this.timeup,
      hvbjoy: this.hvbjoy,
      joy1: this.joy1,
      joy2: this.joy2,
      joyLatch: this.joyLatch,
      joyShift1: this.joyShift1,
      joyShift2: this.joyShift2,
      channels: this.channels.map((c) => ({ ...c })),
      ppu: this.ppu.snapshot(),
      apu: this.apu.snapshot(),
    };
  }

  restore(s: SnesBusSnapshot): void {
    fromBase64(s.wram, this.wram);
    fromBase64(s.sram, this.sram);
    this.wmAddr = s.wmAddr;
    this.nmitimen = s.nmitimen;
    this.wrio = s.wrio;
    this.wrmpya = s.wrmpya;
    this.wrdiv = s.wrdiv;
    this.rddiv = s.rddiv;
    this.rdmpy = s.rdmpy;
    this.htime = s.htime;
    this.vtime = s.vtime;
    this.hdmaen = s.hdmaen;
    this.rdnmi = s.rdnmi;
    this.timeup = s.timeup;
    this.hvbjoy = s.hvbjoy;
    this.joy1 = s.joy1;
    this.joy2 = s.joy2;
    this.joyLatch = s.joyLatch;
    this.joyShift1 = s.joyShift1;
    this.joyShift2 = s.joyShift2;
    s.channels.forEach((c, i) => Object.assign(this.channels[i]!, c));
    this.ppu.restore(s.ppu);
    this.apu.restore(s.apu);
  }
}
