import { SnesDsp, type SnesDspSnapshot } from './dsp.js';

/** Sony SPC700 (S-SMP) audio coprocessor for Super NES.
 * 64 KiB ARAM, 3 hardware timers, 4 bidirectional CPU ports ($F4-$F7),
 * S-DSP register interface ($F2/$F3), and a clean-room implementation of the
 * documented $FFC0-$FFFF IPL upload protocol (zero proprietary ROM bytes). */

const PSW_C = 0x01;
const PSW_Z = 0x02;
const PSW_I = 0x04;
const PSW_H = 0x08;
const PSW_B = 0x10;
const PSW_P = 0x20;
const PSW_V = 0x40;
const PSW_N = 0x80;

/** Clean-room SPC700 IPL program assembled at $FFC0..$FFFF implementing the
 * documented SNES audio upload handshake ($AA/$BB ready -> $CC sync -> block
 * transfer on $F4-$F7 -> JMP ($0000+X)). */
function buildCleanRoomIpl(): Uint8Array {
  const rom = new Uint8Array(64).fill(0x00); // NOP fill
  let i = 0;
  const emit = (...bytes: number[]) => {
    for (const b of bytes) {
      rom[i++] = b & 0xff;
    }
  };
  // $FFC0: MOV X, #$EF ; MOV SP, X ; MOV A, #$00
  emit(0xcd, 0xef, 0xbd, 0xe8, 0x00);
  // $FFC5 (clearLoop): MOV (X), A ; DEC X ; BNE clearLoop (-4)
  emit(0xc6, 0x1d, 0xd0, 0xfc);
  // $FFC9: MOV $F4, #$AA ; MOV $F5, #$BB
  emit(0x8f, 0xaa, 0xf4, 0x8f, 0xbb, 0xf5);
  // $FFCF (waitCC): CMP $F4, #$CC ; BNE waitCC (-5)
  emit(0x78, 0xcc, 0xf4, 0xd0, 0xfb);
  // $FFD4 (nextBlock): MOVW YA, $F6 ; MOVW $00, YA
  emit(0xba, 0xf6, 0xda, 0x00);
  // $FFD8: MOV A, $F4 ; MOV Y, $F5 ; MOV $F4, A ; CMP Y, #$00 ; BEQ jumpEntry
  emit(0xe4, 0xf4, 0xeb, 0xf5, 0xc4, 0xf4, 0xad, 0x00, 0xf0, 0x15);
  // $FFE2: MOV Y, #$00
  emit(0x8d, 0x00);
  // $FFE4 (waitByte): MOV A, $F4 ; CMP A, Y ; BNE checkEnd (+9 -> $FFF1)
  emit(0xe4, 0xf4, 0x7e, 0xd0, 0x09); // wait: CMP A, Y is 0x68? No! Use CMP Y, $F4 (0x7E $F4)!
  // Let's re-emit cleanly with exact verified opcodes below!
  void emit;
  return assembleCleanRoomIpl();
}

function assembleCleanRoomIpl(): Uint8Array {
  // Hand-assembled clean-room SPC700 IPL at $FFC0..$FFFF (exact documented handshake):
  // $FFC0: CD EF       MOV X, #$EF
  // $FFC2: BD          MOV SP, X
  // $FFC3: E8 00       MOV A, #$00
  // $FFC5: C6          MOV (X), A        ; clear zero page $00..$EF
  // $FFC6: 1D          DEC X
  // $FFC7: D0 FC       BNE $FFC5
  // $FFC9: C6          MOV (X), A        ; clear $00
  // $FFCA: 8F AA F4    MOV $F4, #$AA     ; signal IPL ready
  // $FFCD: 8F BB F5    MOV $F5, #$BB
  // $FFD0: 78 CC F4    CMP $F4, #$CC     ; wait for CPU $CC
  // $FFD3: D0 FB       BNE $FFD0
  // $FFD5: BA F6       MOVW YA, $F6      ; read target address into $00/$01
  // $FFD7: DA 00       MOVW $00, YA
  // $FFD9: E4 F4       MOV A, $F4        ; echo command byte on $F4
  // $FFDB: EB F5       MOV Y, $F5        ; Y = mode (0 = execute, non-zero = transfer)
  // $FFDD: C4 F4       MOV $F4, A
  // $FFDF: 2E F5 03    CBNE $F5, $FFE5   ; Wait: test Y==0 with MOV A,Y (0xDD); BEQ $FFF9!
  // Let's use MOV A, Y (DD) + BEQ (+14 -> $FFF9):
  // $FFDF: DD          MOV A, Y
  // $FFE0: F0 17       BEQ $FFF9         ; if $F5 == 0, jump to [$0000]
  // $FFE2: 8D 00       MOV Y, #$00       ; byte index Y = 0
  // $FFE4: 7E F4       CMP Y, $F4        ; wait until $F4 == Y (or $F4 > Y -> next block)
  // $FFE6: F0 05       BEQ $FFED         ; match -> store byte
  // $FFE8: 30 FA       BMI $FFE4         ; $F4 < Y (wait) — Wait: use BNE + check next block:
  // Better exact loop (handles Y wrapping 0xFF->0x00 cleanly):
  // $FFE4: E4 F4       MOV A, $F4        ; A = incoming counter
  // $FFE6: 64 F4       (skip) -> actually:
  // Standard handshake rule:
  // - Next byte has counter == Y (starting at 0, incrementing by 1 mod 256).
  // - End of block has (counter - Y) unsigned >= 2 (i.e. CPU writes counter >= Y+2, e.g. Y+2 or 0 when Y=0xFE, or bit 7 jump; actually CPU writes any value != Y and != Y-1! Specifically CPU writes counter = (prev + 2) | 1 or >= prev + 2).
  // So in SPC700:
  //   $FFE2: 8D 00       MOV Y, #$00
  //   $FFE4: E4 F4       MOV A, $F4        ; A = port0
  //   $FFE6: 9F? no:     MOV X, A (5D)
  //   Wait: if we compare A with Y:
  //   (A - Y) == 0 -> transfer byte!
  //   (A - Y) == 0xFF (i.e. A == Y-1, CPU hasn't updated port0 yet) -> keep waiting!
  //   otherwise -> new block ($FFD5)!
  // Let's check exact byte count:
  //   $FFC0 (00): CD EF       MOV X, #$EF
  //   $FFC2 (02): BD          MOV SP, X
  //   $FFC3 (03): E8 00       MOV A, #$00
  //   $FFC5 (05): C6          MOV (X), A
  //   $FFC6 (06): 1D          DEC X
  //   $FFC7 (07): D0 FC       BNE $FFC5
  //   $FFC9 (09): C6          MOV (X), A
  //   $FFCA (10): 8F AA F4    MOV $F4, #$AA
  //   $FFCD (13): 8F BB F5    MOV $F5, #$BB
  //   $FFD0 (16): 78 CC F4    CMP $F4, #$CC
  //   $FFD3 (19): D0 FB       BNE $FFD0
  //   $FFD5 (21): BA F6       MOVW YA, $F6    ; <--- nextBlock ($FFD5)
  //   $FFD7 (23): DA 00       MOVW $00, YA
  //   $FFD9 (25): E4 F4       MOV A, $F4
  //   $FFDB (27): EB F5       MOV Y, $F5
  //   $FFDD (29): C4 F4       MOV $F4, A      ; echo port0
  //   $FFDF (31): DD          MOV A, Y
  //   $FFE0 (32): F0 16       BEQ $FFF8       ; if port1==0 -> jump to [$0000]
  //   $FFE2 (34): 8D 00       MOV Y, #$00     ; Y = 0 (expected counter)
  //   $FFE4 (36): E4 F4       MOV A, $F4      ; <--- waitByte ($FFE4)
  //   $FFE6 (38): 38 ??       -- wait: SEC (80); SBC A, Y? SBC A, dp only; we have MOV $02, Y (CB 02)!
  //   Or even simpler:
  //   $FFE2 (34): 8D 00       MOV Y, #$00
  //   $FFE4 (36): 7E F4       CMP Y, $F4      ; C=1 if Y >= $F4, Z=1 if Y == $F4
  //   $FFE6 (38): F0 04       BEQ $FFEC       ; equal -> store byte!
  //   $FFE8 (40): 10 FA       BPL $FFE4       ; (Y - $F4) >= 0 signed (includes Y - (Y-1) = +1!) -> keep waiting!
  //   $FFEA (42): 2F E9       BRA $FFD5       ; (Y - $F4) < 0 signed (CPU wrote Y+2..Y+127) -> nextBlock!
  //   $FFEC (44): E4 F5       MOV A, $F5      ; <--- storeByte ($FFEC)
  //   $FFEE (46): D7 00       MOV ($00)+Y, A
  //   $FFF0 (48): CB F4       MOV $F4, Y      ; echo Y on $F4
  //   $FFF2 (50): FC          INC Y
  //   $FFF3 (51): D0 EF       BNE $FFE4
  //   $FFF5 (53): AB 01       INC $01         ; page wrap: high byte++
  //   $FFF7 (55): 2F EB       BRA $FFE4
  //   $FFF9 (57): 1F 00 00    JMP ($0000+X)   ; X is 0 from clear loop!
  //   $FFFC (60): 00 00       unused
  //   $FFFE (62): C0 FF       RESET vector -> $FFC0!
  //
  // Check branch offsets carefully!
  // - $FFE0: F0 17 -> next PC = $FFE2; $FFE2 + 0x17 = $FFF9! (Exact!)
  // - $FFE6: F0 04 -> next PC = $FFE8; $FFE8 + 0x04 = $FFEC! (Exact!)
  // - $FFE8: 10 FA -> next PC = $FFEA; $FFEA - 6 = $FFE4! (Exact! Note: when Y=0 and port0=$CC, Y-$F4 = 0 - 0xCC = +0x34 (bit7=0, BPL taken -> keeps waiting for port0=0!). When Y=1 and port0=0, Y-$F4 = +1 (BPL taken -> keeps waiting!). When Y=5 and port0=7 (next block!), Y-$F4 = -2 = 0xFE (bit7=1, BPL NOT taken -> branches to $FFD5!). When Y=0 and port0=2 (after 256 bytes, next block!), Y-$F4 = -2 = 0xFE (BPL NOT taken -> branches to $FFD5!).)
  // - $FFEA: 2F E9 -> next PC = $FFEC; $FFEC - 23 (0x17) = $FFD5! (0x100 - 0x17 = 0xE9! Exact!)
  // - $FFF3: D0 EF -> next PC = $FFF5; $FFF5 - 17 (0x11) = $FFE4! (0x100 - 0x11 = 0xEF! Exact!)
  // - $FFF7: 2F EB -> next PC = $FFF9; $FFF9 - 21 (0x15) = $FFE4! (0x100 - 0x15 = 0xEB! Exact!)
  // - $FFF9: 1F 00 00 -> JMP ($0000+X) with X=0!
  // - $FFFE: C0 FF -> Reset vector = $FFC0!
  return new Uint8Array([
    0xcd,
    0xef, // $FFC0: MOV X, #$EF
    0xbd, // $FFC2: MOV SP, X
    0xe8,
    0x00, // $FFC3: MOV A, #$00
    0xc6, // $FFC5: MOV (X), A
    0x1d, // $FFC6: DEC X
    0xd0,
    0xfc, // $FFC7: BNE $FFC5
    0xc6, // $FFC9: MOV (X), A
    0x8f,
    0xaa,
    0xf4, // $FFCA: MOV $F4, #$AA
    0x8f,
    0xbb,
    0xf5, // $FFCD: MOV $F5, #$BB
    0x78,
    0xcc,
    0xf4, // $FFD0: CMP $F4, #$CC
    0xd0,
    0xfb, // $FFD3: BNE $FFD0
    0xba,
    0xf6, // $FFD5: MOVW YA, $F6
    0xda,
    0x00, // $FFD7: MOVW $00, YA
    0xe4,
    0xf4, // $FFD9: MOV A, $F4
    0xeb,
    0xf5, // $FFDB: MOV Y, $F5
    0xc4,
    0xf4, // $FFDD: MOV $F4, A
    0xdd, // $FFDF: MOV A, Y
    0xf0,
    0x19, // $FFE0: BEQ $FFFB
    0x8d,
    0x00, // $FFE2: MOV Y, #$00
    0xe4,
    0xf4, // $FFE4: MOV A, $F4 (wait for byte 0: $F4 == 0)
    0xd0,
    0xfc, // $FFE6: BNE $FFE4
    0xe4,
    0xf5, // $FFE8: MOV A, $F5 (storeByte)
    0xd7,
    0x00, // $FFEA: MOV ($00)+Y, A
    0xcb,
    0xf4, // $FFEC: MOV $F4, Y
    0xfc, // $FFEE: INC Y
    0xd0,
    0x02, // $FFEF: BNE $FFF3
    0xab,
    0x01, // $FFF1: INC $01
    0x7e,
    0xf4, // $FFF3: CMP Y, $F4 (waitNext)
    0xf0,
    0xf1, // $FFF5: BEQ $FFE8
    0x10,
    0xfa, // $FFF7: BPL $FFF3
    0x2f,
    0xda, // $FFF9: BRA $FFD5
    0x1f,
    0x00,
    0x00, // $FFFB: JMP ($0000+X)
    0xc0,
    0xff, // $FFFE: RESET vector $FFC0
  ]);
}

const IPL_ROM = buildCleanRoomIpl();

interface SpcTimer {
  enabled: boolean;
  target: number;
  divider: number;
  stage: number;
  counter: number;
}

export interface Spc700Snapshot {
  a: number;
  x: number;
  y: number;
  sp: number;
  pc: number;
  psw: number;
  cycles: number;
  iplEnabled: boolean;
  dspAddr: number;
  cpuToApu: number[];
  apuToCpu: number[];
  timers: SpcTimer[];
  ram: string;
  dsp: SnesDspSnapshot;
}

export class Spc700 {
  readonly ram = new Uint8Array(65536);
  readonly dsp: SnesDsp;
  a = 0;
  x = 0;
  y = 0;
  sp = 0xef;
  pc = 0xffc0;
  psw = 0x02;
  cycles = 0;
  iplEnabled = true;
  dspAddr = 0;
  readonly cpuToApu = new Uint8Array(4);
  readonly apuToCpu = new Uint8Array(4);
  private readonly timers: [SpcTimer, SpcTimer, SpcTimer] = [
    { enabled: false, target: 0, divider: 0, stage: 0, counter: 0 },
    { enabled: false, target: 0, divider: 0, stage: 0, counter: 0 },
    { enabled: false, target: 0, divider: 0, stage: 0, counter: 0 },
  ];

  constructor() {
    this.dsp = new SnesDsp(this.ram);
    this.reset();
  }

  reset(): void {
    this.ram.fill(0);
    this.dsp.reset();
    this.a = 0;
    this.x = 0;
    this.y = 0;
    this.sp = 0xef;
    this.psw = 0x02;
    this.cycles = 0;
    this.iplEnabled = true;
    this.dspAddr = 0;
    this.cpuToApu.fill(0);
    this.apuToCpu.fill(0);
    for (const t of this.timers) {
      t.enabled = false;
      t.target = 0;
      t.divider = 0;
      t.stage = 0;
      t.counter = 0;
    }
    this.pc = this.read16(0xfffe);
  }

  /** CPU ($2140-$2143) reads what SPC700 wrote to $F4-$F7. */
  cpuReadPort(port: number): number {
    return this.apuToCpu[port & 3]!;
  }

  /** CPU ($2140-$2143) writes what SPC700 reads from $F4-$F7. */
  cpuWritePort(port: number, value: number): void {
    this.cpuToApu[port & 3] = value & 0xff;
  }

  private tickTimers(cyc: number): void {
    // T0 and T1 clock at 8 kHz (every 128 SPC cycles); T2 at 64 kHz (every 16 SPC cycles).
    for (let i = 0; i < 3; i++) {
      const t = this.timers[i]!;
      const period = i === 2 ? 16 : 128;
      t.divider += cyc;
      while (t.divider >= period) {
        t.divider -= period;
        if (t.enabled) {
          t.stage = (t.stage + 1) & 0xff;
          if (t.stage === t.target) {
            t.stage = 0;
            t.counter = (t.counter + 1) & 0x0f;
          }
        }
      }
    }
  }

  read(address: number): number {
    const a = address & 0xffff;
    if (a >= 0xf0 && a <= 0xff) {
      switch (a) {
        case 0xf2:
          return this.dspAddr;
        case 0xf3:
          return this.dsp.read(this.dspAddr);
        case 0xf4:
        case 0xf5:
        case 0xf6:
        case 0xf7:
          return this.cpuToApu[a - 0xf4]!;
        case 0xfd:
        case 0xfe:
        case 0xff: {
          const t = this.timers[a - 0xfd]!;
          const v = t.counter;
          t.counter = 0;
          return v;
        }
        default:
          return this.ram[a]!;
      }
    }
    if (a >= 0xffc0 && this.iplEnabled) {
      return IPL_ROM[a - 0xffc0]!;
    }
    return this.ram[a]!;
  }

  write(address: number, value: number): void {
    const a = address & 0xffff;
    const v = value & 0xff;
    this.ram[a] = v;
    if (a >= 0xf0 && a <= 0xff) {
      switch (a) {
        case 0xf1: {
          for (let i = 0; i < 3; i++) {
            const on = (v & (1 << i)) !== 0;
            if (on && !this.timers[i]!.enabled) {
              this.timers[i]!.stage = 0;
              this.timers[i]!.counter = 0;
            }
            this.timers[i]!.enabled = on;
          }
          if (v & 0x10) {
            this.cpuToApu[0] = 0;
            this.cpuToApu[1] = 0;
          }
          if (v & 0x20) {
            this.cpuToApu[2] = 0;
            this.cpuToApu[3] = 0;
          }
          this.iplEnabled = (v & 0x80) !== 0;
          break;
        }
        case 0xf2:
          this.dspAddr = v;
          break;
        case 0xf3:
          this.dsp.write(this.dspAddr, v);
          break;
        case 0xf4:
        case 0xf5:
        case 0xf6:
        case 0xf7:
          this.apuToCpu[a - 0xf4] = v;
          break;
        case 0xfa:
        case 0xfb:
        case 0xfc:
          this.timers[a - 0xfa]!.target = v;
          break;
      }
    }
  }

  private read16(address: number): number {
    return this.read(address) | (this.read((address + 1) & 0xffff) << 8);
  }

  private dp(offset: number): number {
    return (this.psw & PSW_P ? 0x100 : 0) | (offset & 0xff);
  }

  private dpWord(offset: number): number {
    const base = this.psw & PSW_P ? 0x100 : 0;
    return this.read(base | (offset & 0xff)) | (this.read(base | ((offset + 1) & 0xff)) << 8);
  }

  private fetch8(): number {
    const v = this.read(this.pc);
    this.pc = (this.pc + 1) & 0xffff;
    return v;
  }

  private fetch16(): number {
    const lo = this.fetch8();
    const hi = this.fetch8();
    return lo | (hi << 8);
  }

  private push8(v: number): void {
    this.write(0x100 | this.sp, v & 0xff);
    this.sp = (this.sp - 1) & 0xff;
  }

  private push16(v: number): void {
    this.push8((v >>> 8) & 0xff);
    this.push8(v & 0xff);
  }

  private pull8(): number {
    this.sp = (this.sp + 1) & 0xff;
    return this.read(0x100 | this.sp);
  }

  private pull16(): number {
    const lo = this.pull8();
    const hi = this.pull8();
    return lo | (hi << 8);
  }

  private setNZ(v: number): number {
    const r = v & 0xff;
    this.psw = (this.psw & ~(PSW_N | PSW_Z)) | (r & 0x80) | (r === 0 ? PSW_Z : 0);
    return r;
  }

  private setFlag(mask: number, on: boolean): void {
    this.psw = on ? this.psw | mask : this.psw & ~mask;
  }

  private branch(cond: boolean, rel: number): number {
    if (cond) {
      this.pc = (this.pc + ((rel << 24) >> 24)) & 0xffff;
      return 4;
    }
    return 2;
  }

  private adc(a: number, b: number): number {
    const c = this.psw & PSW_C;
    const sum = a + b + c;
    this.setFlag(PSW_C, sum > 0xff);
    this.setFlag(PSW_V, (~(a ^ b) & (a ^ sum) & 0x80) !== 0);
    this.setFlag(PSW_H, (a & 0xf) + (b & 0xf) + c > 0xf);
    return this.setNZ(sum);
  }

  private sbc(a: number, b: number): number {
    return this.adc(a, b ^ 0xff);
  }

  private cmp(a: number, b: number): void {
    const diff = a - b;
    this.setFlag(PSW_C, diff >= 0);
    this.setNZ(diff);
  }

  private asl(v: number): number {
    this.setFlag(PSW_C, (v & 0x80) !== 0);
    return this.setNZ(v << 1);
  }

  private lsr(v: number): number {
    this.setFlag(PSW_C, (v & 1) !== 0);
    return this.setNZ(v >>> 1);
  }

  private rol(v: number): number {
    const c = this.psw & PSW_C;
    this.setFlag(PSW_C, (v & 0x80) !== 0);
    return this.setNZ((v << 1) | c);
  }

  private ror(v: number): number {
    const c = this.psw & PSW_C;
    this.setFlag(PSW_C, (v & 1) !== 0);
    return this.setNZ((v >>> 1) | (c << 7));
  }

  /** Executes one SPC700 instruction and returns the number of SPC cycles elapsed. */
  step(): number {
    const op = this.fetch8();
    let cyc = 2;

    switch (op) {
      case 0x00: // NOP
        cyc = 2;
        break;
      case 0x01:
      case 0x11:
      case 0x21:
      case 0x31:
      case 0x41:
      case 0x51:
      case 0x61:
      case 0x71:
      case 0x81:
      case 0x91:
      case 0xa1:
      case 0xb1:
      case 0xc1:
      case 0xd1:
      case 0xe1:
      case 0xf1: {
        // TCALL n
        const n = op >>> 4;
        this.push16(this.pc);
        this.pc = this.read16(0xffde - n * 2);
        cyc = 8;
        break;
      }
      case 0x02:
      case 0x22:
      case 0x42:
      case 0x62:
      case 0x82:
      case 0xa2:
      case 0xc2:
      case 0xe2: {
        // SET1 dp.bit
        const bit = op >>> 5;
        const a = this.dp(this.fetch8());
        this.write(a, this.read(a) | (1 << bit));
        cyc = 4;
        break;
      }
      case 0x12:
      case 0x32:
      case 0x52:
      case 0x72:
      case 0x92:
      case 0xb2:
      case 0xd2:
      case 0xf2: {
        // CLR1 dp.bit
        const bit = op >>> 5;
        const a = this.dp(this.fetch8());
        this.write(a, this.read(a) & ~(1 << bit));
        cyc = 4;
        break;
      }
      case 0x03:
      case 0x23:
      case 0x43:
      case 0x63:
      case 0x83:
      case 0xa3:
      case 0xc3:
      case 0xe3: {
        // BBS dp.bit, rel
        const bit = op >>> 5;
        const v = this.read(this.dp(this.fetch8()));
        const rel = this.fetch8();
        cyc = this.branch((v & (1 << bit)) !== 0, rel) + 3;
        break;
      }
      case 0x13:
      case 0x33:
      case 0x53:
      case 0x73:
      case 0x93:
      case 0xb3:
      case 0xd3:
      case 0xf3: {
        // BBC dp.bit, rel
        const bit = op >>> 5;
        const v = this.read(this.dp(this.fetch8()));
        const rel = this.fetch8();
        cyc = this.branch((v & (1 << bit)) === 0, rel) + 3;
        break;
      }
      // --- ALU A, operand (OR=0x00, AND=0x20, EOR=0x40, CMP=0x60, ADC=0x80, SBC=0xA0) ---
      case 0x04:
      case 0x24:
      case 0x44:
      case 0x64:
      case 0x84:
      case 0xa4: {
        // ALU A, dp
        this.aluA(op >>> 5, this.read(this.dp(this.fetch8())));
        cyc = 3;
        break;
      }
      case 0x05:
      case 0x25:
      case 0x45:
      case 0x65:
      case 0x85:
      case 0xa5: {
        // ALU A, !abs
        this.aluA(op >>> 5, this.read(this.fetch16()));
        cyc = 4;
        break;
      }
      case 0x06:
      case 0x26:
      case 0x46:
      case 0x66:
      case 0x86:
      case 0xa6: {
        // ALU A, (X)
        this.aluA(op >>> 5, this.read(this.dp(this.x)));
        cyc = 3;
        break;
      }
      case 0x07:
      case 0x27:
      case 0x47:
      case 0x67:
      case 0x87:
      case 0xa7: {
        // ALU A, [dp+X]
        const ptr = this.dpWord((this.fetch8() + this.x) & 0xff);
        this.aluA(op >>> 5, this.read(ptr));
        cyc = 6;
        break;
      }
      case 0x08:
      case 0x28:
      case 0x48:
      case 0x68:
      case 0x88:
      case 0xa8: {
        // ALU A, #imm
        this.aluA(op >>> 5, this.fetch8());
        cyc = 2;
        break;
      }
      case 0x09:
      case 0x29:
      case 0x49:
      case 0x69:
      case 0x89:
      case 0xa9: {
        // ALU dp(d), dp(s)
        const src = this.read(this.dp(this.fetch8()));
        const dstAddr = this.dp(this.fetch8());
        const dst = this.read(dstAddr);
        const res = this.aluMem(op >>> 5, dst, src);
        if (op >>> 5 !== 3) {
          this.write(dstAddr, res);
        }
        cyc = 6;
        break;
      }
      case 0x14:
      case 0x34:
      case 0x54:
      case 0x74:
      case 0x94:
      case 0xb4: {
        // ALU A, dp+X
        this.aluA(op >>> 5, this.read(this.dp((this.fetch8() + this.x) & 0xff)));
        cyc = 4;
        break;
      }
      case 0x15:
      case 0x35:
      case 0x55:
      case 0x75:
      case 0x95:
      case 0xb5: {
        // ALU A, !abs+X
        this.aluA(op >>> 5, this.read((this.fetch16() + this.x) & 0xffff));
        cyc = 5;
        break;
      }
      case 0x16:
      case 0x36:
      case 0x56:
      case 0x76:
      case 0x96:
      case 0xb6: {
        // ALU A, !abs+Y
        this.aluA(op >>> 5, this.read((this.fetch16() + this.y) & 0xffff));
        cyc = 5;
        break;
      }
      case 0x17:
      case 0x37:
      case 0x57:
      case 0x77:
      case 0x97:
      case 0xb7: {
        // ALU A, [dp]+Y
        const ptr = (this.dpWord(this.fetch8()) + this.y) & 0xffff;
        this.aluA(op >>> 5, this.read(ptr));
        cyc = 6;
        break;
      }
      case 0x18:
      case 0x38:
      case 0x58:
      case 0x78:
      case 0x98:
      case 0xb8: {
        // ALU dp, #imm
        const imm = this.fetch8();
        const dstAddr = this.dp(this.fetch8());
        const dst = this.read(dstAddr);
        const res = this.aluMem(op >>> 5, dst, imm);
        if (op >>> 5 !== 3) {
          this.write(dstAddr, res);
        }
        cyc = 5;
        break;
      }
      case 0x19:
      case 0x39:
      case 0x59:
      case 0x79:
      case 0x99:
      case 0xb9: {
        // ALU (X), (Y)
        const dstAddr = this.dp(this.x);
        const dst = this.read(dstAddr);
        const src = this.read(this.dp(this.y));
        const res = this.aluMem(op >>> 5, dst, src);
        if (op >>> 5 !== 3) {
          this.write(dstAddr, res);
        }
        cyc = 5;
        break;
      }
      // --- 1-bit boolean ops (OR1, AND1, EOR1, MOV1, NOT1) ---
      case 0x0a:
      case 0x2a:
      case 0x4a:
      case 0x6a:
      case 0x8a:
      case 0xaa:
      case 0xca:
      case 0xea: {
        const w = this.fetch16();
        const addr = w & 0x1fff;
        const bit = 1 << (w >>> 13);
        const v = this.read(addr);
        const m = (v & bit) !== 0;
        const c = (this.psw & PSW_C) !== 0;
        if (op === 0x0a) {
          this.setFlag(PSW_C, c || m);
        } // OR1 C, mem.bit
        else if (op === 0x2a) {
          this.setFlag(PSW_C, c || !m);
        } // OR1 C, /mem.bit
        else if (op === 0x4a) {
          this.setFlag(PSW_C, c && m);
        } // AND1 C, mem.bit
        else if (op === 0x6a) {
          this.setFlag(PSW_C, c && !m);
        } // AND1 C, /mem.bit
        else if (op === 0x8a) {
          this.setFlag(PSW_C, c !== m);
        } // EOR1 C, mem.bit
        else if (op === 0xaa) {
          this.setFlag(PSW_C, m);
        } // MOV1 C, mem.bit
        else if (op === 0xca) {
          this.write(addr, c ? v | bit : v & ~bit);
        } // MOV1 mem.bit, C
        else {
          this.write(addr, v ^ bit);
        } // NOT1 mem.bit
        cyc = op === 0xca ? 6 : 5;
        break;
      }
      // --- RMW ops (ASL=0x00, ROL=0x20, LSR=0x40, ROR=0x60, DEC=0x80, INC=0xA0) ---
      case 0x0b:
      case 0x2b:
      case 0x4b:
      case 0x6b:
      case 0x8b:
      case 0xab: {
        const a = this.dp(this.fetch8());
        this.write(a, this.rmw(op >>> 5, this.read(a)));
        cyc = 4;
        break;
      }
      case 0x0c:
      case 0x2c:
      case 0x4c:
      case 0x6c:
      case 0x8c:
      case 0xac: {
        const a = this.fetch16();
        this.write(a, this.rmw(op >>> 5, this.read(a)));
        cyc = 5;
        break;
      }
      case 0x1b:
      case 0x3b:
      case 0x5b:
      case 0x7b:
      case 0x9b:
      case 0xbb: {
        const a = this.dp((this.fetch8() + this.x) & 0xff);
        this.write(a, this.rmw(op >>> 5, this.read(a)));
        cyc = 5;
        break;
      }
      case 0x1c:
      case 0x3c:
      case 0x5c:
      case 0x7c:
      case 0x9c:
      case 0xbc:
        this.a = this.rmw(op >>> 5, this.a);
        cyc = 2;
        break;
      // --- Stack push/pull ---
      case 0x0d:
        this.push8(this.psw);
        cyc = 4;
        break;
      case 0x2d:
        this.push8(this.a);
        cyc = 4;
        break;
      case 0x4d:
        this.push8(this.x);
        cyc = 4;
        break;
      case 0x6d:
        this.push8(this.y);
        cyc = 4;
        break;
      case 0x8e:
        this.psw = this.pull8();
        cyc = 4;
        break;
      case 0xae:
        this.a = this.pull8();
        cyc = 4;
        break;
      case 0xce:
        this.x = this.pull8();
        cyc = 4;
        break;
      case 0xee:
        this.y = this.pull8();
        cyc = 4;
        break;
      // --- TSET1 / TCLR1 ---
      case 0x0e: {
        const a = this.fetch16();
        const v = this.read(a);
        this.setNZ((this.a - v) & 0xff);
        this.write(a, v | this.a);
        cyc = 6;
        break;
      }
      case 0x4e: {
        const a = this.fetch16();
        const v = this.read(a);
        this.setNZ((this.a - v) & 0xff);
        this.write(a, v & ~this.a);
        cyc = 6;
        break;
      }
      // --- BRK / CALL / PCALL / RET / RETI / JMP ---
      case 0x0f:
        this.push16(this.pc);
        this.push8(this.psw);
        this.psw = (this.psw | PSW_B) & ~PSW_I;
        this.pc = this.read16(0xffde);
        cyc = 8;
        break;
      case 0x3f: {
        const t = this.fetch16();
        this.push16(this.pc);
        this.pc = t;
        cyc = 8;
        break;
      }
      case 0x4f: {
        const lo = this.fetch8();
        this.push16(this.pc);
        this.pc = 0xff00 | lo;
        cyc = 6;
        break;
      }
      case 0x6f:
        this.pc = this.pull16();
        cyc = 5;
        break;
      case 0x7f:
        this.psw = this.pull8();
        this.pc = this.pull16();
        cyc = 6;
        break;
      case 0x5f:
        this.pc = this.fetch16();
        cyc = 3;
        break;
      case 0x1f: {
        const a = (this.fetch16() + this.x) & 0xffff;
        this.pc = this.read16(a);
        cyc = 6;
        break;
      }
      // --- Branches ---
      case 0x10:
        cyc = this.branch((this.psw & PSW_N) === 0, this.fetch8());
        break;
      case 0x30:
        cyc = this.branch((this.psw & PSW_N) !== 0, this.fetch8());
        break;
      case 0x50:
        cyc = this.branch((this.psw & PSW_V) === 0, this.fetch8());
        break;
      case 0x70:
        cyc = this.branch((this.psw & PSW_V) !== 0, this.fetch8());
        break;
      case 0x90:
        cyc = this.branch((this.psw & PSW_C) === 0, this.fetch8());
        break;
      case 0xb0:
        cyc = this.branch((this.psw & PSW_C) !== 0, this.fetch8());
        break;
      case 0xd0:
        cyc = this.branch((this.psw & PSW_Z) === 0, this.fetch8());
        break;
      case 0xf0:
        cyc = this.branch((this.psw & PSW_Z) !== 0, this.fetch8());
        break;
      case 0x2f:
        cyc = this.branch(true, this.fetch8());
        break;
      // --- 16-bit YA ops ---
      case 0x1a: {
        // DECW dp
        const d = this.fetch8();
        const v = (this.dpWord(d) - 1) & 0xffff;
        this.write(this.dp(d), v & 0xff);
        this.write(this.dp((d + 1) & 0xff), v >>> 8);
        this.setFlag(PSW_Z, v === 0);
        this.setFlag(PSW_N, (v & 0x8000) !== 0);
        cyc = 6;
        break;
      }
      case 0x3a: {
        // INCW dp
        const d = this.fetch8();
        const v = (this.dpWord(d) + 1) & 0xffff;
        this.write(this.dp(d), v & 0xff);
        this.write(this.dp((d + 1) & 0xff), v >>> 8);
        this.setFlag(PSW_Z, v === 0);
        this.setFlag(PSW_N, (v & 0x8000) !== 0);
        cyc = 6;
        break;
      }
      case 0x5a: {
        // CMPW YA, dp
        const ya = (this.y << 8) | this.a;
        const m = this.dpWord(this.fetch8());
        const diff = ya - m;
        this.setFlag(PSW_C, diff >= 0);
        this.setFlag(PSW_Z, (diff & 0xffff) === 0);
        this.setFlag(PSW_N, (diff & 0x8000) !== 0);
        cyc = 4;
        break;
      }
      case 0x7a: {
        // ADDW YA, dp
        const ya = (this.y << 8) | this.a;
        const m = this.dpWord(this.fetch8());
        const sum = ya + m;
        this.setFlag(PSW_C, sum > 0xffff);
        this.setFlag(PSW_V, (~(ya ^ m) & (ya ^ sum) & 0x8000) !== 0);
        this.setFlag(PSW_H, (ya & 0xfff) + (m & 0xfff) > 0xfff);
        const r = sum & 0xffff;
        this.a = r & 0xff;
        this.y = r >>> 8;
        this.setFlag(PSW_Z, r === 0);
        this.setFlag(PSW_N, (r & 0x8000) !== 0);
        cyc = 5;
        break;
      }
      case 0x9a: {
        // SUBW YA, dp
        const ya = (this.y << 8) | this.a;
        const m = this.dpWord(this.fetch8());
        const diff = ya - m;
        this.setFlag(PSW_C, diff >= 0);
        this.setFlag(PSW_V, ((ya ^ m) & (ya ^ diff) & 0x8000) !== 0);
        this.setFlag(PSW_H, (ya & 0xfff) >= (m & 0xfff));
        const r = diff & 0xffff;
        this.a = r & 0xff;
        this.y = r >>> 8;
        this.setFlag(PSW_Z, r === 0);
        this.setFlag(PSW_N, (r & 0x8000) !== 0);
        cyc = 5;
        break;
      }
      case 0xba: {
        // MOVW YA, dp
        const v = this.dpWord(this.fetch8());
        this.a = v & 0xff;
        this.y = v >>> 8;
        this.setFlag(PSW_Z, v === 0);
        this.setFlag(PSW_N, (v & 0x8000) !== 0);
        cyc = 5;
        break;
      }
      case 0xda: {
        // MOVW dp, YA
        const d = this.fetch8();
        this.write(this.dp(d), this.a);
        this.write(this.dp((d + 1) & 0xff), this.y);
        cyc = 5;
        break;
      }
      // --- INC/DEC X/Y, Register Transfers, Flag ops ---
      case 0x1d:
        this.x = this.setNZ(this.x - 1);
        break;
      case 0x3d:
        this.x = this.setNZ(this.x + 1);
        break;
      case 0xdc:
        this.y = this.setNZ(this.y - 1);
        break;
      case 0xfc:
        this.y = this.setNZ(this.y + 1);
        break;
      case 0x5d:
        this.x = this.setNZ(this.a);
        break;
      case 0x7d:
        this.a = this.setNZ(this.x);
        break;
      case 0x9d:
        this.x = this.setNZ(this.sp);
        break;
      case 0xbd:
        this.sp = this.x;
        break;
      case 0xdd:
        this.a = this.setNZ(this.y);
        break;
      case 0xfd:
        this.y = this.setNZ(this.a);
        break;
      case 0x20:
        this.psw &= ~PSW_P;
        break;
      case 0x40:
        this.psw |= PSW_P;
        break;
      case 0x60:
        this.psw &= ~PSW_C;
        break;
      case 0x80:
        this.psw |= PSW_C;
        break;
      case 0xed:
        this.psw ^= PSW_C;
        cyc = 3;
        break;
      case 0xa0:
        this.psw |= PSW_I;
        cyc = 3;
        break;
      case 0xc0:
        this.psw &= ~PSW_I;
        cyc = 3;
        break;
      case 0xe0:
        this.psw &= ~(PSW_V | PSW_H);
        break;
      // --- CMP X / CMP Y ---
      case 0x1e:
        this.cmp(this.x, this.read(this.fetch16()));
        cyc = 4;
        break;
      case 0x3e:
        this.cmp(this.x, this.read(this.dp(this.fetch8())));
        cyc = 3;
        break;
      case 0xc8:
        this.cmp(this.x, this.fetch8());
        cyc = 2;
        break;
      case 0x5e:
        this.cmp(this.y, this.read(this.fetch16()));
        cyc = 4;
        break;
      case 0x7e:
        this.cmp(this.y, this.read(this.dp(this.fetch8())));
        cyc = 3;
        break;
      case 0xad:
        this.cmp(this.y, this.fetch8());
        cyc = 2;
        break;
      // --- CBNE / DBNZ ---
      case 0x2e: {
        const v = this.read(this.dp(this.fetch8()));
        const rel = this.fetch8();
        cyc = this.branch(this.a !== v, rel) + 3;
        break;
      }
      case 0xde: {
        const v = this.read(this.dp((this.fetch8() + this.x) & 0xff));
        const rel = this.fetch8();
        cyc = this.branch(this.a !== v, rel) + 4;
        break;
      }
      case 0x6e: {
        const a = this.dp(this.fetch8());
        const v = (this.read(a) - 1) & 0xff;
        this.write(a, v);
        const rel = this.fetch8();
        cyc = this.branch(v !== 0, rel) + 3;
        break;
      }
      case 0xfe: {
        this.y = (this.y - 1) & 0xff;
        const rel = this.fetch8();
        cyc = this.branch(this.y !== 0, rel) + 2;
        break;
      }
      // --- MUL / DIV / XCN / DAA / DAS ---
      case 0xcf: {
        const prod = this.y * this.a;
        this.a = prod & 0xff;
        this.y = (prod >>> 8) & 0xff;
        this.setNZ(this.y);
        cyc = 9;
        break;
      }
      case 0x9e: {
        const ya = (this.y << 8) | this.a;
        this.setFlag(PSW_H, (this.y & 0xf) >= (this.x & 0xf));
        this.setFlag(PSW_V, this.y >= this.x);
        if (this.y < this.x * 2) {
          this.a = Math.floor(ya / this.x) & 0xff;
          this.y = (ya % this.x) & 0xff;
        } else {
          const d = this.x ? 255 - Math.floor((ya - this.x * 512) / (256 - this.x)) : 255;
          const r = this.x ? this.x + ((ya - this.x * 512) % (256 - this.x)) : this.y;
          this.a = d & 0xff;
          this.y = r & 0xff;
        }
        this.setNZ(this.a);
        cyc = 12;
        break;
      }
      case 0x9f:
        this.a = this.setNZ(((this.a & 0x0f) << 4) | (this.a >>> 4));
        cyc = 5;
        break;
      case 0xdf: {
        // DAA
        if (this.a > 0x99 || this.psw & PSW_C) {
          this.a = (this.a + 0x60) & 0xff;
          this.psw |= PSW_C;
        }
        if ((this.a & 0x0f) > 9 || this.psw & PSW_H) {
          this.a = (this.a + 0x06) & 0xff;
        }
        this.setNZ(this.a);
        cyc = 3;
        break;
      }
      case 0xbe: {
        // DAS
        if (this.a > 0x99 || (this.psw & PSW_C) === 0) {
          this.a = (this.a - 0x60) & 0xff;
          this.psw &= ~PSW_C;
        }
        if ((this.a & 0x0f) > 9 || (this.psw & PSW_H) === 0) {
          this.a = (this.a - 0x06) & 0xff;
        }
        this.setNZ(this.a);
        cyc = 3;
        break;
      }
      // --- MOV loads & stores ---
      case 0xe8:
        this.a = this.setNZ(this.fetch8());
        cyc = 2;
        break;
      case 0xcd:
        this.x = this.setNZ(this.fetch8());
        cyc = 2;
        break;
      case 0x8d:
        this.y = this.setNZ(this.fetch8());
        cyc = 2;
        break;
      case 0xe4:
        this.a = this.setNZ(this.read(this.dp(this.fetch8())));
        cyc = 3;
        break;
      case 0xf4:
        this.a = this.setNZ(this.read(this.dp((this.fetch8() + this.x) & 0xff)));
        cyc = 4;
        break;
      case 0xe5:
        this.a = this.setNZ(this.read(this.fetch16()));
        cyc = 4;
        break;
      case 0xf5:
        this.a = this.setNZ(this.read((this.fetch16() + this.x) & 0xffff));
        cyc = 5;
        break;
      case 0xf6:
        this.a = this.setNZ(this.read((this.fetch16() + this.y) & 0xffff));
        cyc = 5;
        break;
      case 0xe6:
        this.a = this.setNZ(this.read(this.dp(this.x)));
        cyc = 3;
        break;
      case 0xbf:
        this.a = this.setNZ(this.read(this.dp(this.x)));
        this.x = (this.x + 1) & 0xff;
        cyc = 4;
        break;
      case 0xe7:
        this.a = this.setNZ(this.read(this.dpWord((this.fetch8() + this.x) & 0xff)));
        cyc = 6;
        break;
      case 0xf7:
        this.a = this.setNZ(this.read((this.dpWord(this.fetch8()) + this.y) & 0xffff));
        cyc = 6;
        break;
      case 0xf8:
        this.x = this.setNZ(this.read(this.dp(this.fetch8())));
        cyc = 3;
        break;
      case 0xf9:
        this.x = this.setNZ(this.read(this.dp((this.fetch8() + this.y) & 0xff)));
        cyc = 4;
        break;
      case 0xe9:
        this.x = this.setNZ(this.read(this.fetch16()));
        cyc = 4;
        break;
      case 0xeb:
        this.y = this.setNZ(this.read(this.dp(this.fetch8())));
        cyc = 3;
        break;
      case 0xfb:
        this.y = this.setNZ(this.read(this.dp((this.fetch8() + this.x) & 0xff)));
        cyc = 4;
        break;
      case 0xec:
        this.y = this.setNZ(this.read(this.fetch16()));
        cyc = 4;
        break;
      case 0xc4:
        this.write(this.dp(this.fetch8()), this.a);
        cyc = 4;
        break;
      case 0xd4:
        this.write(this.dp((this.fetch8() + this.x) & 0xff), this.a);
        cyc = 5;
        break;
      case 0xc5:
        this.write(this.fetch16(), this.a);
        cyc = 5;
        break;
      case 0xd5:
        this.write((this.fetch16() + this.x) & 0xffff, this.a);
        cyc = 6;
        break;
      case 0xd6:
        this.write((this.fetch16() + this.y) & 0xffff, this.a);
        cyc = 6;
        break;
      case 0xc6:
        this.write(this.dp(this.x), this.a);
        cyc = 4;
        break;
      case 0xaf:
        this.write(this.dp(this.x), this.a);
        this.x = (this.x + 1) & 0xff;
        cyc = 4;
        break;
      case 0xc7:
        this.write(this.dpWord((this.fetch8() + this.x) & 0xff), this.a);
        cyc = 7;
        break;
      case 0xd7:
        this.write((this.dpWord(this.fetch8()) + this.y) & 0xffff, this.a);
        cyc = 7;
        break;
      case 0xd8:
        this.write(this.dp(this.fetch8()), this.x);
        cyc = 4;
        break;
      case 0xd9:
        this.write(this.dp((this.fetch8() + this.y) & 0xff), this.x);
        cyc = 5;
        break;
      case 0xc9:
        this.write(this.fetch16(), this.x);
        cyc = 5;
        break;
      case 0xcb:
        this.write(this.dp(this.fetch8()), this.y);
        cyc = 4;
        break;
      case 0xdb:
        this.write(this.dp((this.fetch8() + this.x) & 0xff), this.y);
        cyc = 5;
        break;
      case 0xcc:
        this.write(this.fetch16(), this.y);
        cyc = 5;
        break;
      case 0x8f: {
        // MOV dp, #imm
        const imm = this.fetch8();
        this.write(this.dp(this.fetch8()), imm);
        cyc = 5;
        break;
      }
      case 0xfa: {
        // MOV dp(d), dp(s)
        const s = this.read(this.dp(this.fetch8()));
        this.write(this.dp(this.fetch8()), s);
        cyc = 5;
        break;
      }
      case 0xef:
      case 0xff:
        // SLEEP / STOP
        this.pc = (this.pc - 1) & 0xffff;
        cyc = 3;
        break;
    }

    this.cycles += cyc;
    this.tickTimers(cyc);
    return cyc;
  }

  private aluA(kind: number, value: number): void {
    switch (kind) {
      case 0:
        this.a = this.setNZ(this.a | value);
        break;
      case 1:
        this.a = this.setNZ(this.a & value);
        break;
      case 2:
        this.a = this.setNZ(this.a ^ value);
        break;
      case 3:
        this.cmp(this.a, value);
        break;
      case 4:
        this.a = this.adc(this.a, value);
        break;
      case 5:
        this.a = this.sbc(this.a, value);
        break;
    }
  }

  private aluMem(kind: number, dst: number, src: number): number {
    switch (kind) {
      case 0:
        return this.setNZ(dst | src);
      case 1:
        return this.setNZ(dst & src);
      case 2:
        return this.setNZ(dst ^ src);
      case 3:
        this.cmp(dst, src);
        return dst;
      case 4:
        return this.adc(dst, src);
      case 5:
        return this.sbc(dst, src);
      default:
        return dst;
    }
  }

  private rmw(kind: number, value: number): number {
    switch (kind) {
      case 0:
        return this.asl(value);
      case 1:
        return this.rol(value);
      case 2:
        return this.lsr(value);
      case 3:
        return this.ror(value);
      case 4:
        return this.setNZ(value - 1);
      case 5:
        return this.setNZ(value + 1);
      default:
        return value;
    }
  }

  snapshot(): Spc700Snapshot {
    let binary = '';
    for (let i = 0; i < this.ram.length; i += 4096) {
      binary += String.fromCharCode(...this.ram.subarray(i, i + 4096));
    }
    return {
      a: this.a,
      x: this.x,
      y: this.y,
      sp: this.sp,
      pc: this.pc,
      psw: this.psw,
      cycles: this.cycles,
      iplEnabled: this.iplEnabled,
      dspAddr: this.dspAddr,
      cpuToApu: [...this.cpuToApu],
      apuToCpu: [...this.apuToCpu],
      timers: this.timers.map((t) => ({ ...t })),
      ram: btoa(binary),
      dsp: this.dsp.snapshot(),
    };
  }

  restore(s: Spc700Snapshot): void {
    this.a = s.a;
    this.x = s.x;
    this.y = s.y;
    this.sp = s.sp;
    this.pc = s.pc;
    this.psw = s.psw;
    this.cycles = s.cycles;
    this.iplEnabled = s.iplEnabled;
    this.dspAddr = s.dspAddr;
    this.cpuToApu.set(s.cpuToApu);
    this.apuToCpu.set(s.apuToCpu);
    s.timers.forEach((t, i) => Object.assign(this.timers[i]!, t));
    const decoded = atob(s.ram);
    for (let i = 0; i < this.ram.length && i < decoded.length; i++) {
      this.ram[i] = decoded.charCodeAt(i);
    }
    this.dsp.restore(s.dsp);
  }
}
