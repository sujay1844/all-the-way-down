// Behavioural reference model of the machine in docs/SPEC.md. The gate-level CPU is checked against it.
export const RAM_SIZE = 0x10000, FB = 0xb000, PAL = 0xfb00, W = 160, H = 120, TICK = 32768;
export const MMIO = { KEYS: 0x10000, FRAME: 0x10004, CYCLE: 0x10008, TONE: 0x10010, PUTC: 0x10014 };

const mulhu = (a, b) => Number((BigInt(a >>> 0) * BigInt(b >>> 0)) >> 32n) | 0;

export class ISS {
  constructor(image) {
    this.ram = new Uint8Array(RAM_SIZE);
    this.ram.set(image);
    this.dv = new DataView(this.ram.buffer);
    this.x = new Int32Array(32);
    this.pc = 0;
    this.cycle = 0;
    this.keys = 0;
    this.tone = 0;
    this.out = '';
    this.halted = false;
  }
  load(addr) {
    const a = addr & ~3;
    if (a >= 0 && a < RAM_SIZE) return this.dv.getInt32(a, true);
    if (a === MMIO.KEYS) return this.keys;
    if (a === MMIO.FRAME) return Math.floor(this.cycle / TICK) | 0;
    if (a === MMIO.CYCLE) return this.cycle | 0;
    return 0;
  }
  store(addr, v, bytes) {
    if (addr >= 0 && addr < RAM_SIZE) {
      if (bytes === 1) this.ram[addr] = v;
      else if (bytes === 2) this.dv.setInt16(addr & ~1, v, true);
      else this.dv.setInt32(addr & ~3, v, true);
    } else if (addr === MMIO.TONE) this.tone = v;
    else if (addr === MMIO.PUTC) this.out += String.fromCharCode(v & 255);
  }
  step() {
    if (this.halted) return;
    const { x, pc } = this, i = this.load(pc);
    const op = i & 127, rd = (i >> 7) & 31, f3 = (i >> 12) & 7, a = x[(i >> 15) & 31], b = x[(i >> 20) & 31];
    let next = (pc + 4) | 0, r;
    if (op === 0x37) r = i & 0xfffff000;
    else if (op === 0x17) r = (pc + (i & 0xfffff000)) | 0;
    else if (op === 0x6f) {
      r = next;
      next = (pc + (((i >> 31) << 20) | (i & 0xff000) | ((i >> 9) & 0x800) | ((i >> 20) & 0x7fe))) | 0;
    } else if (op === 0x67) { r = next; next = (a + (i >> 20)) & ~1; }
    else if (op === 0x63) {
      const t = f3 & 4 ? (f3 & 2 ? a >>> 0 < b >>> 0 : a < b) : a === b;
      if (t !== !!(f3 & 1)) next = (pc + (((i >> 31) << 12) | ((i << 4) & 0x800) | ((i >> 20) & 0x7e0) | ((i >> 7) & 0x1e))) | 0;
    } else if (op === 0x03) {
      const ad = (a + (i >> 20)) | 0, w = this.load(ad);
      if ((f3 & 3) === 2) r = w;
      else {
        const n = f3 & 1 ? 16 : 24, s = w >> (f3 & 1 ? (ad & 2) * 8 : (ad & 3) * 8);
        r = f3 & 4 ? (s << n) >>> n : (s << n) >> n;
      }
    } else if (op === 0x23) this.store((a + (((i >> 25) << 5) | rd)) | 0, b, 1 << (f3 & 3));
    else if (op === 0x13 || op === 0x33) {
      const reg = op === 0x33, c = reg ? b : i >> 20, alt = (i >> 30) & 1;
      if (reg && (i >>> 25) === 1) {
        const h = mulhu(a, b);
        r = f3 === 0 ? Math.imul(a, b) : f3 === 3 ? h : f3 === 2 ? h - (a < 0 ? b : 0) : h - (a < 0 ? b : 0) - (b < 0 ? a : 0);
      } else r = [reg && alt ? a - c : a + c, a << (c & 31), +(a < c), +(a >>> 0 < c >>> 0), a ^ c,
        alt ? a >> (c & 31) : a >>> (c & 31), a | c, a & c][f3];
    } else if (op === 0x73) { this.halted = true; next = pc; }
    if (r !== undefined && rd) x[rd] = r;
    this.pc = next;
    this.cycle++;
  }
  run(n) { for (let k = 0; k < n && !this.halted; k++) this.step(); }
}
