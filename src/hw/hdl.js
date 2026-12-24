// A hardware description language with one primitive: the two-input NAND gate.
// A word is an array of net ids, least significant bit first. Net 0 is constant 0 and net 1 constant 1;
// both are optimised away as gates are created, so no gate in the finished netlist touches them.

export class Netlist {
  constructor() {
    this.nets = 2;
    this.a = [];        // gate inputs
    this.b = [];
    this.out = [];      // gate output net
    this.group = [];    // gates created by one word-wide operation share a group...
    this.lane = [];     // ...and are told apart by bit position
    this.block = [];    // index into blocks: which part of the CPU this gate belongs to
    this.blocks = [];
    this.groups = 0;
    this.regs = [];     // state: { name, d, en, q, block }
    this.pins = {};     // name -> { dir, bits }
    this.names = new Map(); // net -> readable name
    this.gateOf = new Map(); // net -> gate driving it
    this.cache = new Map();
    this.scope = [];
  }

  input(name, width) {
    const bits = Array.from({ length: width }, () => this.nets++);
    this.pins[name] = { dir: 'in', bits };
    return this.name(name, bits);
  }
  output(name, bits) {
    this.pins[name] = { dir: 'out', bits };
    this.name(name, bits);
  }
  name(name, bits) {
    bits.forEach((n, i) => n > 1 && !this.names.has(n) && this.names.set(n, bits.length > 1 ? `${name}[${i}]` : name));
    return bits;
  }
  in(block, build) {
    this.scope.push(block);
    const result = build();
    this.scope.pop();
    return result;
  }
  currentBlock() {
    const path = this.scope.join('/');
    const i = this.blocks.indexOf(path);
    return i >= 0 ? i : this.blocks.push(path) - 1;
  }

  // ---- the primitive ----
  nand(a, b) {
    const group = this.groups++;
    return a.map((x, i) => this.gate(x, b[i], group, i));
  }
  gate(a, b, group, lane) {
    if (a > b) [a, b] = [b, a];
    if (a === 0) return 1;
    if (a === 1) { if (b === 1) return 0; a = b; }
    if (a === b) { // an inverter; two in a row cancel
      const g = this.gateOf.get(a);
      if (g !== undefined && this.a[g] === this.b[g]) return this.a[g];
    }
    const key = a * 0x100000 + b;
    const seen = this.cache.get(key);
    if (seen) return seen;
    const out = this.nets++;
    this.gateOf.set(out, this.a.length);
    this.cache.set(key, out);
    this.a.push(a); this.b.push(b); this.out.push(out);
    this.group.push(group); this.lane.push(lane); this.block.push(this.currentBlock());
    return out;
  }

  // Registers sample d on the rising clock edge when en is 1. q must exist before d does.
  reg(name, width) {
    const r = { name, q: Array.from({ length: width }, () => this.nets++), d: null, en: null, block: this.currentBlock() };
    this.name(name, r.q);
    this.regs.push(r);
    return r;
  }

  // ---- everything else is built from it ----
  not(a) { return this.nand(a, a); }
  and(a, b) { return this.not(this.nand(a, b)); }
  or(a, b) { return this.nand(this.not(a), this.not(b)); }
  xor(a, b) {
    const n = this.nand(a, b);
    return this.nand(this.nand(a, n), this.nand(b, n));
  }
  mux(sel, zero, one) {
    const s = splat(sel, zero.length);
    return this.nand(this.nand(one, s), this.nand(zero, this.not(s)));
  }
  // AND / OR over all bits of one word
  all(bits) { return this.reduce(bits, (x, y) => this.and(x, y)); }
  any(bits) { return this.reduce(bits, (x, y) => this.or(x, y)); }
  reduce(bits, op) {
    while (bits.length > 1) {
      const half = bits.length >> 1;
      bits = [...op(bits.slice(0, half), bits.slice(half, 2 * half)), ...bits.slice(2 * half)];
    }
    return bits;
  }
  // One-hot select: OR of (word AND select) over all cases
  select(cases) {
    let terms = cases.map(([sel, word]) => this.nand(word, splat(sel, word.length)));
    let low = true; // terms are active low after the first NAND
    while (terms.length > 1) {
      const next = [];
      for (let i = 0; i < terms.length; i += 2) {
        if (i + 1 === terms.length) next.push(low ? this.not(terms[i]) : terms[i]);
        else next.push(low ? this.nand(terms[i], terms[i + 1]) : this.or(terms[i], terms[i + 1]));
      }
      terms = next;
      low = false;
    }
    return low ? this.not(terms[0]) : terms[0];
  }
  // Two-output full adder: nine NANDs
  fullAdd(a, b, c) {
    const n = this.nand(a, b), x = this.nand(this.nand(a, n), this.nand(b, n));
    const m = this.nand(x, c), s = this.nand(this.nand(x, m), this.nand(c, m));
    return { sum: s, carry: this.nand(n, m) };
  }
  // Kogge-Stone parallel-prefix adder: carries for all bits in log2(width) steps
  add(a, b, cin = 0) {
    const w = a.length, nG0 = this.nand(a, b);
    const half = this.nand(this.nand(a, nG0), this.nand(b, nG0));
    let nG = nG0, P;
    if (cin) nG = [...this.and(this.nand([half[0]], [cin]), [nG[0]]), ...nG.slice(1)];
    P = [0, ...half.slice(1)];
    let G = this.not(nG);
    for (let d = 1; d < w; d *= 2) {
      const Gd = [...fill(d, 0), ...G.slice(0, w - d)], Pd = [...fill(d, 0), ...P.slice(0, w - d)];
      G = this.nand(nG, this.nand(P, Gd));
      nG = this.not(G);
      P = this.and(P, Pd);
    }
    return { sum: this.xor(half, [cin, ...G.slice(0, w - 1)]), carry: G[w - 1] };
  }
}

export const fill = (n, net) => Array(n).fill(net);
export const splat = (net, width) => fill(width, Array.isArray(net) ? net[0] : net);
