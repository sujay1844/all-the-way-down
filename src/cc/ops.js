// Integer operator semantics on int32 values, shared by the parser's and the optimiser's constant folding.
const u = x => x >>> 0, big = x => BigInt(x >>> 0);
export const mulhu = (a, b) => Number(big(a) * big(b) >> 32n) | 0;

export const ALU = {
  add: (a, b) => a + b | 0, sub: (a, b) => a - b | 0, and: (a, b) => a & b, or: (a, b) => a | b, xor: (a, b) => a ^ b,
  sll: (a, b) => a << b, srl: (a, b) => a >>> b | 0, sra: (a, b) => a >> b,
  slt: (a, b) => +(a < b), sltu: (a, b) => +(u(a) < u(b)), seq: (a, b) => +(a === b), sne: (a, b) => +(a !== b),
  mul: Math.imul, mulhu, mulh: (a, b) => Number(BigInt(a) * BigInt(b) >> 32n) | 0,
  div: (a, b) => b ? a / b | 0 : -1, divu: (a, b) => b ? u(a) / u(b) | 0 : -1,
  rem: (a, b) => b ? a % b | 0 : a, remu: (a, b) => b ? u(a) % u(b) | 0 : a,
};
export const COMMUTES = new Set(['add', 'and', 'or', 'xor', 'mul', 'mulh', 'mulhu', 'seq', 'sne']);

/** Truncate or extend an int32 to a narrower integer type. */
export const extend = (v, size, signed) => size === 4 ? v : signed ? v << 32 - size * 8 >> 32 - size * 8 : v & (1 << size * 8) - 1;

/** C binary operator -> machine operation: { op, swap: exchange operands, not: invert the 0/1 result }. */
export function machineOp(op, unsigned) {
  const pick = (s, us) => unsigned ? us : s, less = pick('slt', 'sltu');
  switch (op) {
    case '+': return { op: 'add' };
    case '-': return { op: 'sub' };
    case '*': return { op: 'mul' };
    case '/': return { op: pick('div', 'divu') };
    case '%': return { op: pick('rem', 'remu') };
    case '&': return { op: 'and' };
    case '|': return { op: 'or' };
    case '^': return { op: 'xor' };
    case '<<': return { op: 'sll' };
    case '>>': return { op: pick('sra', 'srl') };
    case '==': return { op: 'seq' };
    case '!=': return { op: 'sne' };
    case '<': return { op: less };
    case '>': return { op: less, swap: true };
    case '>=': return { op: less, not: true };
    case '<=': return { op: less, swap: true, not: true };
  }
}

export function evalBinary(op, a, b, unsigned) {
  const m = machineOp(op, unsigned), r = m.swap ? ALU[m.op](b, a) : ALU[m.op](a, b);
  return m.not ? r ^ 1 : r;
}
