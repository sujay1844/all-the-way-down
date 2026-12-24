// Interval analysis on demand: a conservative [lo, hi] for the signed value of an instruction.
import { val } from './ir.js';

const MIN = -(2 ** 31), MAX = 2 ** 31 - 1, FULL = [MIN, MAX];
const fits = (lo, hi) => lo >= MIN && hi <= MAX;
const bitsAbove = n => 2 ** (32 - Math.clz32(n)) - 1; // smallest 2^k-1 that is >= n

const narrow = (size, signed) => size === 4 ? FULL : signed ? [-(2 ** (size * 8 - 1)), 2 ** (size * 8 - 1) - 1] : [0, 2 ** (size * 8) - 1];

/** Exact when it fits; clamped when C says overflow cannot happen; otherwise unknown. */
const bounded = (corners, noWrap) => {
  const lo = Math.min(...corners), hi = Math.max(...corners);
  return fits(lo, hi) ? [lo, hi] : noWrap ? [Math.min(MAX, Math.max(lo, MIN)), Math.max(MIN, Math.min(hi, MAX))] : FULL;
};

export function range(v, depth = 5) {
  v = val(v);
  if (v.op === 'const') return [v.imm, v.imm];
  if (v.range) return v.range;
  if (!depth) return v.op === 'load' ? narrow(v.size, v.signed) : FULL;
  const of = k => range(v.args[k], depth - 1);
  const c = v.args[1]?.op === 'const' ? v.args[1].imm : null;
  switch (v.op) {
    case 'load': return narrow(v.size, v.signed);
    case 'gaddr': case 'faddr': return [1, 0xffff];
    case 'ext': {
      const [lo, hi] = of(0), n = narrow(v.size, v.signed);
      return lo >= n[0] && hi <= n[1] ? [lo, hi] : n;
    }
    case 'slt': case 'sltu': case 'seq': case 'sne': return [0, 1];
    case 'and': {
      const a = of(0), b = of(1);
      return a[0] >= 0 && b[0] >= 0 ? [0, Math.min(a[1], b[1])] : a[0] >= 0 ? [0, a[1]] : b[0] >= 0 ? [0, b[1]] : FULL;
    }
    case 'or': case 'xor': {
      const a = of(0), b = of(1);
      return a[0] >= 0 && b[0] >= 0 ? [0, bitsAbove(Math.max(a[1], b[1]))] : FULL;
    }
    case 'srl': case 'sra': {
      const [lo, hi] = of(0);
      if (c === null) return lo >= 0 ? [0, hi] : v.op === 'sra' ? [lo, Math.max(hi, 0)] : FULL;
      return v.op === 'sra' || lo >= 0 ? [lo >> c, hi >> c] : c ? [0, 2 ** (32 - c) - 1] : FULL;
    }
    case 'sll': {
      const [lo, hi] = of(0);
      return c === null ? FULL : bounded([lo * 2 ** c, hi * 2 ** c]);
    }
    case 'add': { const a = of(0), b = of(1); return bounded([a[0] + b[0], a[1] + b[1]], v.nsw); }
    case 'sub': { const a = of(0), b = of(1); return bounded([a[0] - b[1], a[1] - b[0]], v.nsw); }
    case 'mul': { const a = of(0), b = of(1); return bounded([a[0] * b[0], a[0] * b[1], a[1] * b[0], a[1] * b[1]], v.nsw); }
    case 'phi': {
      let lo = MAX, hi = MIN;
      for (let a of v.args) {
        a = val(a);
        if (a === v) continue;
        // A signed counter that only ever steps one way never passes back over its starting value.
        const step = a.op === 'add' && a.nsw && val(a.args[0]) === v && a.args[1].op === 'const' ? a.args[1].imm : 0;
        const r = range(a, depth > 2 ? 2 : depth - 1);
        lo = Math.min(lo, step > 0 ? MAX : r[0]);
        hi = Math.max(hi, step < 0 ? MIN : step > 0 ? MAX : r[1]);
      }
      return lo <= hi ? [lo, hi] : FULL;
    }
  }
  return FULL;
}
