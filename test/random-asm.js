// Random but well-behaved RV32IM programs: aligned accesses inside a data window, forward branches.
export const random = seed => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return (t ^ (t >>> 14)) >>> 0;
};
const R = (f7, rs2, rs1, f3, rd, op) => (f7 << 25) | (rs2 << 20) | (rs1 << 15) | (f3 << 12) | (rd << 7) | op;
const I = (imm, rs1, f3, rd, op) => (imm << 20) | (rs1 << 15) | (f3 << 12) | (rd << 7) | op;
const Sx = (imm, rs2, rs1, f3) => ((imm >> 5) << 25) | (rs2 << 20) | (rs1 << 15) | (f3 << 12) | ((imm & 31) << 7) | 0x23;
const Bx = (o, rs2, rs1, f3) => ((o >> 12) << 31) | (((o >> 5) & 63) << 25) | (rs2 << 20) | (rs1 << 15) | (f3 << 12) | (((o >> 1) & 15) << 8) | (((o >> 11) & 1) << 7) | 0x63;
const J = (o, rd) => ((o >> 20) << 31) | (((o >> 1) & 0x3ff) << 21) | (((o >> 11) & 1) << 20) | (((o >> 12) & 255) << 12) | (rd << 7) | 0x6f;

export function randomProgram(rnd, length) {
  const pick = n => rnd() % n, special = [0, 1, -1, 0x80000000, 0x7fffffff, 0x8000, 0xff, 31];
  const words = [];
  const constant = (rd, v) => { // lui + addi
    words.push((((v + 0x800) & 0xfffff000) | (rd << 7) | 0x37) | 0, I(v & 0xfff, rd, 0, rd, 0x13));
  };
  for (let i = 1; i < 29; i++) constant(i, pick(3) ? rnd() : special[pick(8)]);
  // never written again: jump base, data window, I/O base
  constant(29, 0x800);
  constant(30, 0x8000);
  constant(31, 0x10000);
  while (words.length < length) {
    const rd = pick(29), a = pick(32), b = pick(32), f3 = pick(8), left = length - words.length;
    const skip = 4 * (1 + pick(Math.min(6, left + 1)));
    switch (pick(12)) {
      case 0: case 1: case 2: words.push(R((f3 === 0 || f3 === 5) && pick(2) ? 32 : 0, b, a, f3, rd, 0x33)); break;
      case 3: words.push(R(1, b, a, pick(4), rd, 0x33)); break;
      case 4: case 5: words.push(I(f3 === 1 ? pick(32) : f3 === 5 ? pick(32) | (pick(2) << 10) : pick(4096), a, f3, rd, 0x13)); break;
      case 6: { const f = [0, 1, 2, 4, 5][pick(5)]; words.push(I(pick(1024) & ~((1 << (f & 3)) - 1), 30, f, rd, 0x03)); break; }
      case 7: { const size = pick(3); words.push(Sx(pick(1024) & ~((1 << size) - 1), b, 30, size)); break; }
      case 8: words.push(Bx(skip, pick(3) ? b : a, a, [0, 1, 4, 5, 6, 7][pick(6)])); break;
      case 9: words.push(pick(2) ? J(skip, rd) : (rnd() & 0xfffff000) | (rd << 7) | (pick(2) ? 0x37 : 0x17)); break;
      case 10: words.push(I((4 * words.length + skip + pick(2) - 0x800) & 0xfff, 29, 0, rd, 0x67)); break;
      case 11: words.push(pick(2) ? I(4 * pick(3), 31, 2, rd, 0x03) : Sx(0x10, b, 31, 2)); break;
    }
  }
  for (let i = 0; i < 12; i++) words.push(0x100073); // ebreak pad for forward jumps
  return new Uint8Array(new Int32Array(words).buffer);
}
