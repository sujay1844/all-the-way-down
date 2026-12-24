// Scalar optimisation. One pass over the blocks in reverse post-order does constant folding, algebraic simplification,
// copy propagation, global value numbering, strength reduction of division, load/store forwarding and branch folding.
import { Ins, analyse, constant, dominates, faddr, gaddr, isLeaf, isLive, isPure, unlink, val } from './ir.js';
import { ALU, COMMUTES, extend } from './ops.js';
import { range } from './range.js';
import { callClobbers, isConstant, mayAlias, refOf } from './alias.js';

const isConst = v => v.op === 'const';
export const small = n => n >= -2048 && n < 2048;
const isBool = v => { const [lo, hi] = range(v, 2); return lo >= 0 && hi <= 1; };
const log2 = n => n > 0 && (n & n - 1) === 0 ? 31 - Math.clz32(n) : n === MIN ? 31 : -1;
const MIN = -0x80000000;
const FLIP = { eq: 'ne', ne: 'eq', lt: 'ge', ge: 'lt', ltu: 'geu', geu: 'ltu' };
const COMPARE = { seq: 'eq', sne: 'ne', slt: 'lt', sltu: 'ltu' };

export function simplify(fn) {
  for (let round = 0; round < 6; round++) {
    const changed = new ValueNumbering(fn).run();
    removeDead(fn);
    if (!cleanCfg(fn) && !changed) break;
  }
}

export class ValueNumbering {
  constructor(fn) { this.fn = fn; this.table = new Map(); this.changed = false; }

  run() {
    const { fn } = this, reached = new Set([fn.blocks[0]]);
    for (const b of analyse(fn)) {
      // Folding a branch may have cut off this block; a loop without an entry must not feed on its own values.
      if (!reached.has(b) && !b.preds.some(p => reached.has(p))) {
        for (const s of [...b.succs]) unlink(b, s);
        fn.blocks.splice(fn.blocks.indexOf(b), 1);
        continue;
      }
      reached.add(b);
      this.block = b;
      this.memory = this.memoryAtEntry(b);
      for (const phi of b.phis) this.phi(phi);
      b.phis = b.phis.filter(p => !p.fwd);
      const old = b.ins;
      b.ins = [];
      for (const i of old) this.visit(i);
      b.memory = this.memory;
    }
    for (const b of fn.blocks) {
      b.memory = null;
      for (const i of b.phis) i.args = i.args.map(val);
      for (const i of b.ins) for (let k = 0; k < i.args.length; k++) i.args[k] = val(i.args[k]);
    }
    return this.changed;
  }

  phi(phi) {
    const args = phi.args = phi.args.map(val);
    let same = null;
    for (const a of args) if (a !== phi && a !== same) { if (same) { same = undefined; break; } same = a; }
    if (same) return this.replace(phi, same);
    const key = args.reduce((k, a) => `${k},${a.id}`, `phi${this.block.id}`), twin = this.table.get(key);
    if (twin) this.replace(phi, twin); else this.table.set(key, phi);
  }

  replace(i, v) {
    i.fwd = v;
    this.changed = true;
  }

  push(i) { i.block = this.block; this.block.ins.push(i); return i; }

  visit(i) {
    const { args } = i;
    for (let k = 0; k < args.length; k++) args[k] = val(args[k]);
    this.pos = i.pos;
    this.self = null;
    if (isPure(i) && i.op !== 'li' && i.op !== 'lea') {
      this.self = i;
      const v = i.op === 'ext' ? this.ext(args[0], i.size, i.signed) : this.make(i.op, args[0], args[1], i.nsw);
      if (v !== i) this.replace(i, v);
      return;
    }
    switch (i.op) {
      case 'load': return this.load(i);
      case 'store': return this.store(i);
      case 'br': return this.branch(i);
      case 'call':
        for (const [key, entry] of this.memory) if (!isConstant(entry.ref) && callClobbers(i, entry.ref)) this.memory.delete(key);
    }
    this.push(i);
  }

  // ---- pure operations
  /** The value `a op b`, reusing or simplifying where possible. */
  make(op, a, b, nsw = false) {
    if (isConst(a) && isConst(b)) return constant(ALU[op](a.imm, b.imm));
    if (COMMUTES.has(op) && (isLeaf(a) ? !isLeaf(b) || (isConst(a) && !isConst(b)) : !isLeaf(b) && a.id > b.id)) [a, b] = [b, a];
    return this.algebra(op, a, b, isConst(b) ? b.imm : null, nsw) ?? this.unique(op, a, b, nsw);
  }

  unique(op, a, b, nsw = false) {
    const key = `${op},${a.id},${b.id}`, twin = this.table.get(key), { self } = this;
    if (twin && twin !== self && dominates(twin.block, this.block)) {
      if (!nsw) twin.nsw = false;
      return twin;
    }
    // Reuse the instruction being visited when this is its final form, so that references to it stay valid.
    const i = self ?? new Ins(op, [], this.pos);
    if (i === self) { this.self = null; if (i.op !== op) this.changed = true; }
    i.op = op; i.args = [a, b]; i.nsw = nsw;
    this.table.set(key, i);
    return this.push(i);
  }

  /** An intermediate value on the way to the one being made. */
  step(op, a, b, nsw) {
    const { self } = this;
    this.self = null;
    const v = this.make(op, a, typeof b === 'number' ? constant(b) : b, nsw);
    this.self = self;
    return v;
  }

  ext(a, size, signed) {
    if (isConst(a)) return constant(extend(a.imm, size, signed));
    const [lo, hi] = range(a), limit = 2 ** (size * 8 - +signed);
    if (lo >= (signed ? -limit : 0) && hi < limit) return a;
    if (a.op === 'ext' && a.size >= size) return this.ext(a.args[0], size, signed);
    if (a.op === 'and' && isConst(a.args[1]) && extend(a.args[1].imm, size, true) === -1) return this.ext(a.args[0], size, signed);
    if (size === 1 && !signed) return this.make('and', a, constant(255));
    const key = `ext${size}${signed},${a.id}`, twin = this.table.get(key), { self } = this;
    if (twin && twin !== self && dominates(twin.block, this.block)) return twin;
    const i = self ?? new Ins('ext', [], this.pos);
    Object.assign(i, { op: 'ext', args: [a], size, signed });
    this.self = null;
    this.table.set(key, i);
    return this.push(i);
  }

  algebra(op, a, b, c, nsw) {
    const isC = v => v.op === 'const', inner = a.args[1];
    switch (op) {
      case 'add':
        if (c === 0) return a;
        if (isC(b) && a.op === 'gaddr') return gaddr(a.sym, a.imm + c);
        if (isC(b) && a.op === 'faddr') return faddr(a.sym, a.imm + c);
        // Small constants drift outwards, where they fold into load and store offsets.
        if (a.op === 'add' && isC(inner) && (c !== null || small(inner.imm))) {
          return c !== null ? this.make('add', a.args[0], constant(inner.imm + c), nsw && a.nsw && inner.imm > 0 === c > 0)
            : this.make('add', this.step('add', a.args[0], b), inner);
        }
        if (b.op === 'add' && isC(b.args[1]) && small(b.args[1].imm)) return this.make('add', this.step('add', a, b.args[0]), b.args[1]);
        if (b.op === 'sub' && b.args[1] === a) return b.args[0];
        if (a.op === 'sub' && inner === b) return a.args[0];
        if (b.op === 'sub' && isC(b.args[0]) && !b.args[0].imm) return this.make('sub', a, b.args[1]);
        if (a.op === 'sub' && isC(a.args[0]) && !a.args[0].imm) return this.make('sub', b, inner);
        break;
      case 'sub':
        if (a === b) return constant(0);
        if (c !== null) return this.make('add', a, constant(-c), nsw && c !== MIN);
        if (a.op === 'add' && isC(inner) && small(inner.imm)) return this.make('add', this.step('sub', a.args[0], b), inner);
        if (b.op === 'add' && isC(b.args[1]) && small(b.args[1].imm)) return this.make('add', this.step('sub', a, b.args[0]), constant(-b.args[1].imm));
        if (a.op === 'add' && inner === b) return a.args[0];
        if (a.op === 'add' && a.args[0] === b) return inner;
        if (b.op === 'sub' && isC(b.args[0]) && !b.args[0].imm) return this.make('add', a, b.args[1]);
        break;
      case 'and': {
        if (a === b || c === -1) return a;
        if (c === 0) return b;
        if (c === null) break;
        if (a.op === 'and' && isC(inner)) return this.make('and', a.args[0], constant(inner.imm & c));
        const [lo, hi] = range(a);
        if (lo >= 0 && (c & c + 1) === 0 && (hi <= c || c < 0)) return a;
        if (a.op === 'ext' && c > 0 && c < 2 ** (a.size * 8)) return this.make('and', a.args[0], b);
        break;
      }
      case 'or': case 'xor':
        if (c === 0) return a;
        if (a === b) return op === 'or' ? a : constant(0);
        if (c === null) break;
        if (op === 'or' && c === -1) return b;
        if (a.op === op && isC(inner)) return this.make(op, a.args[0], constant(op === 'or' ? inner.imm | c : inner.imm ^ c));
        if (op === 'xor' && c === 1 && (a.op === 'seq' || a.op === 'sne')) return this.make(a.op === 'seq' ? 'sne' : 'seq', a.args[0], inner);
        break;
      case 'sll': case 'srl': case 'sra': {
        if (isC(a) && !a.imm) return a;
        if (c === null) break;
        const n = c & 31;
        if (n === 0) return a;
        if (n !== c) return this.make(op, a, constant(n));
        if (op === 'sll') {
          if (a.op === 'sll' && isC(inner)) return inner.imm + n > 31 ? constant(0) : this.make('sll', a.args[0], constant(inner.imm + n));
          if (a.op === 'add' && isC(inner) && small(inner.imm << n)) return this.make('add', this.step('sll', a.args[0], n), constant(inner.imm << n));
          if ((a.op === 'srl' || a.op === 'sra') && isC(inner) && inner.imm === n && n < 12) return this.make('and', a.args[0], constant(-1 << n));
          break;
        }
        const [lo, hi] = range(a);
        if (op === 'sra' && lo >= 0) return this.make('srl', a, b);
        if (lo >= 0 && hi >>> n === 0) return constant(0);
        if (a.op === op && isC(inner)) return inner.imm + n > 31 ? op === 'srl' ? constant(0) : this.make('sra', a.args[0], constant(31)) : this.make(op, a.args[0], constant(inner.imm + n));
        if (a.op === 'sll' && isC(inner) && inner.imm <= n) { // the bits shifted out may be known already
          const [low, high] = range(a.args[0]), room = 2 ** (32 - inner.imm);
          if (op === 'srl' ? low >= 0 && high < room : low >= -room / 2 && high < room / 2) return this.make(op, a.args[0], constant(n - inner.imm));
        }
        break;
      }
      case 'mul': {
        if (c === null) break;
        if (c === 0) return b;
        if (c === 1) return a;
        if (c === -1) return this.make('sub', constant(0), a);
        if (log2(c) > 0) return this.make('sll', a, constant(log2(c)));
        if (a.op === 'add' && isC(inner) && small(inner.imm * c)) return this.make('add', this.step('mul', a.args[0], c), constant(Math.imul(inner.imm, c)));
        if (a.op === 'mul' && isC(inner)) return this.make('mul', a.args[0], constant(Math.imul(inner.imm, c)));
        if (a.op === 'sll' && isC(inner)) return this.make('mul', a.args[0], constant(c << inner.imm));
        break;
      }
      case 'mulh': case 'mulhu': if (c === 0) return b; break;
      case 'seq': case 'sne': {
        if (a === b) return constant(+(op === 'seq'));
        const [alo, ahi] = range(a), [blo, bhi] = range(b);
        if (ahi < blo || bhi < alo) return constant(+(op === 'sne'));
        if (c === 0 && isBool(a)) return op === 'sne' ? a : this.make('xor', a, constant(1));
        if (c === 1 && isBool(a)) return op === 'seq' ? a : this.make('xor', a, b);
        if (c === 0 && (a.op === 'sub' || a.op === 'xor')) return this.make(op, a.args[0], inner);
        break;
      }
      case 'slt': case 'sltu': {
        const known = this.decide(op === 'slt' ? 'lt' : 'ltu', a, b);
        if (known !== null) return constant(+known);
        if (op === 'sltu' && c === 1) return this.make('seq', a, constant(0));
        if (op === 'sltu' && isC(a) && a.imm === 0) return this.make('sne', b, a);
        break;
      }
      case 'div': case 'divu': case 'rem': case 'remu': return this.divide(op, a, b, c);
    }
    return null;
  }

  /** Division: exact constants become multiplications; the rest is left as `div`/`divu`, later a call. */
  divide(op, a, b, c) {
    if (isConst(a) && !a.imm) return a;
    const [lo, hi] = range(a), [blo, bhi] = range(b), signed = op === 'div' || op === 'rem';
    if (signed && lo >= 0 && blo > 0) return this.make(op + 'u', a, b);
    if (op === 'rem' || op === 'remu') {
      const div = signed ? 'div' : 'divu', k = c === null || signed && c === MIN ? -1 : log2(signed ? Math.abs(c) : c);
      if (!signed && k >= 0) return this.make('and', a, constant(c - 1));
      const r = this.make('sub', a, k > 0 ? this.step('sll', this.step('sra', this.bias(a, k), k), k) : this.step('mul', this.step(div, a, b), b));
      if (r.op === 'sub' && blo > 0) r.range = signed ? [lo >= 0 ? 0 : 1 - bhi, bhi - 1] : [0, bhi - 1];
      return r;
    }
    if (c === null || c === 0) return null;
    if (c === 1) return a;
    if (!signed) {
      if (log2(c) > 0) return this.make('srl', a, constant(log2(c)));
      const d = BigInt(c >>> 0), limit = lo >= 0 ? BigInt(hi) + 1n : 1n << 32n;
      for (let s = 0; s < 32; s++) {
        const p = 1n << BigInt(32 + s), m = p / d + 1n;
        if (m >> 32n) break;
        if ((m * d - p) * limit <= p) return this.make('srl', this.step('mulhu', a, Number(m)), constant(s));
      }
      const s = 32 - Math.clz32(c - 1), m = (1n << BigInt(32 + s)) / d + 1n, t = this.step('mulhu', a, Number(m - (1n << 32n)));
      return this.make('srl', this.step('add', this.step('srl', this.step('sub', a, t), 1), t), constant(s - 1));
    }
    if (c === -1) return this.make('sub', constant(0), a);
    if (c === MIN) return this.make('seq', a, b);
    const k = log2(Math.abs(c));
    let q;
    if (k > 0) q = this.step('sra', this.bias(a, k), k);
    else {
      const d = BigInt(Math.abs(c));
      for (let s = 0; ; s++) {
        const p = 1n << BigInt(32 + s), m = p / d + 1n;
        if (m * d - p > 1n << BigInt(s + 1)) continue;
        q = this.step('mulh', a, Number(m) | 0);
        if (m >> 31n) q = this.step('add', q, a);
        q = this.step('sub', this.step('sra', q, s), this.step('sra', a, 31));
        break;
      }
    }
    return c < 0 ? this.make('sub', constant(0), q) : q;
  }
  /** Adjust a negative dividend so that shifting right by k rounds towards zero. */
  bias(a, k) { return this.step('add', this.step('srl', this.step('sra', a, 31), 32 - k), a); }

  // ---- branches
  decide(cc, a, b) {
    if (cc === 'ne' || cc === 'ge' || cc === 'geu') { const r = this.decide(FLIP[cc], a, b); return r === null ? null : !r; }
    if (a === b) return cc === 'eq';
    const [alo, ahi] = range(a), [blo, bhi] = range(b);
    if (cc === 'eq') return ahi < blo || bhi < alo ? false : alo === ahi && blo === bhi ? true : null;
    if (cc === 'ltu') {
      if (isConst(b) && !b.imm) return false;
      if (alo < 0 !== ahi < 0 || blo < 0 !== bhi < 0) return null;
      if (alo < 0 !== blo < 0) return blo < 0;
    }
    return ahi < blo ? true : alo >= bhi ? false : null;
  }

  branch(i) {
    let { cc, args: [a, b] } = i;
    for (; ;) {
      if (isConst(a) && !isConst(b) && (cc === 'eq' || cc === 'ne')) [a, b] = [b, a];
      const zero = isConst(b) && b.imm === 0 && (cc === 'eq' || cc === 'ne');
      if (zero && COMPARE[a.op]) cc = cc === 'ne' ? COMPARE[a.op] : FLIP[COMPARE[a.op]];
      else if (zero && a.op === 'xor' && isConst(a.args[1]) && a.args[1].imm === 1 && isBool(a.args[0])) { cc = FLIP[cc]; [a] = a.args; continue; }
      else if (zero && (a.op === 'sub' || a.op === 'xor')) /* compare the operands */;
      else break;
      [a, b] = a.args;
    }
    if (isConst(b) && b.imm === 1 && (cc === 'lt' || cc === 'ge')) { cc = FLIP[cc]; [a, b] = [constant(0), a]; }
    if (cc !== i.cc || a !== i.args[0] || b !== i.args[1]) this.changed = true;
    Object.assign(i, { cc, args: [a, b] });
    const known = this.decide(cc, a, b);
    if (known !== null) {
      unlink(this.block, this.block.succs[known ? 1 : 0]);
      Object.assign(i, { op: 'jmp', args: [], cc: '' });
      this.changed = true;
    }
    this.push(i);
  }

  // ---- memory
  /** What is known to be in memory on entry to a block: facts all predecessors agree on, minus what a loop may overwrite. */
  memoryAtEntry(b) {
    const facts = new Map(), known = b.preds.filter(p => p.memory);
    if (!known.length || (known.length < b.preds.length && b.loop?.header !== b)) return facts;
    let writes = [];
    if (b.loop?.header === b) for (const inner of b.loop.blocks) for (const i of inner.ins) if (i.op === 'store' || i.op === 'call') writes.push(i);
    if (writes.length > 40) return facts;
    writes = writes.map(i => i.op === 'call' ? ref => callClobbers(i, ref) : (w => ref => mayAlias(w, ref))(refOf(i)));
    for (const [key, entry] of known[0].memory) {
      if (known.every(p => { const e = p.memory.get(key); return e && val(e.v) === val(entry.v) && e.signed === entry.signed; }) &&
        (isConstant(entry.ref) || !writes.some(hits => hits(entry.ref)))) facts.set(key, entry);
    }
    return facts;
  }

  /** Constant parts of an address go into the leaf if it is one, else into the instruction's offset. */
  foldAddress(i) {
    let [a] = i.args;
    const total = a.op === 'add' && isConst(a.args[1]) ? a.args[1].imm + i.imm : null;
    if (total !== null && total >= -2048 && total < 2040) { a = i.args[0] = a.args[0]; i.imm = total; }
    if (isLeaf(a) && i.imm) { i.args[0] = isConst(a) ? constant(a.imm + i.imm) : (a.op === 'gaddr' ? gaddr : faddr)(a.sym, a.imm + i.imm); i.imm = 0; }
  }

  load(i) {
    this.foldAddress(i);
    if (i.vol) return this.push(i);
    const ref = refOf(i), key = `${i.args[0].id},${i.imm},${i.size}`, entry = this.memory.get(key);
    if (entry && (entry.stored || dominates(entry.v.block ?? this.fn.blocks[0], this.block))) {
      this.self = null;
      return this.replace(i, i.size < 4 ? this.ext(val(entry.v), i.size, i.signed) : val(entry.v));
    }
    const { data, relocs } = ref.root ?? {};
    if (data && ref.exact !== null && ref.exact >= 0 && ref.exact + i.size <= data.length && isConstant(ref) && !relocs.some(r => r.off < ref.exact + i.size && r.off + 4 > ref.exact)) {
      let v = 0;
      for (let k = i.size - 1; k >= 0; k--) v = v << 8 | data[ref.exact + k];
      return this.replace(i, constant(extend(v, i.size, i.signed)));
    }
    this.push(i);
    this.memory.set(key, { ref, v: i, signed: i.signed });
  }

  store(i) {
    this.foldAddress(i);
    let v = i.args[1]; // a narrow store ignores the upper bits
    while (i.size < 4 && (v.op === 'ext' && v.size >= i.size || v.op === 'and' && isConst(v.args[1]) && extend(v.args[1].imm, i.size, true) === -1)) v = i.args[1] = v.args[0];
    this.push(i);
    const ref = refOf(i);
    for (const [key, entry] of this.memory) if (mayAlias(ref, entry.ref)) this.memory.delete(key);
    if (!i.vol) this.memory.set(`${i.args[0].id},${i.imm},${i.size}`, { ref, v, stored: true });
  }
}

/** Remove instructions without effect, including unused cycles through phis. */
export function removeDead(fn) {
  const live = new Set(), work = [], read = new Set(), stores = [];
  const need = v => {
    if (v.op === 'faddr') read.add(v.sym);
    if (!isLeaf(v) && !live.has(v)) { live.add(v); work.push(v); }
  };
  for (const b of fn.blocks) for (const i of b.ins) {
    // A store into a local that nothing ever reads is dead.
    if (i.op === 'store' && !i.vol && i.args[0].op === 'faddr' && !i.args[0].sym.escapes) stores.push(i);
    else if (isLive(i)) { live.add(i); i.args.forEach(need); }
  }
  for (let grew = true; grew;) {
    while (work.length) work.pop().args.forEach(need);
    grew = false;
    for (const s of stores) if (read.has(s.args[0].sym) && !live.has(s)) { live.add(s); s.args.forEach(need); grew = true; }
  }
  for (const b of fn.blocks) {
    b.phis = b.phis.filter(i => live.has(i));
    b.ins = b.ins.filter(i => i.op === 'dbg' || live.has(i));
  }
}

/** Merge straight-line blocks and skip empty ones. Returns whether anything changed. */
export function cleanCfg(fn) {
  let changed = false;
  analyse(fn);
  const gone = new Set();
  for (const b of fn.blocks) {
    if (gone.has(b)) continue;
    // Absorb a successor that has no other predecessor.
    for (let s; b.succs.length === 1 && (s = b.succs[0]).preds.length === 1 && s !== b && s !== fn.blocks[0];) {
      for (const phi of s.phis) phi.fwd = val(phi.args[0]);
      b.ins.pop();
      for (const i of s.ins) { i.block = b; b.ins.push(i); }
      b.succs = s.succs;
      for (const t of new Set(s.succs)) t.preds[t.preds.indexOf(s)] = b;
      gone.add(s);
      changed = true;
    }
  }
  fn.blocks = fn.blocks.filter(b => !gone.has(b));
  gone.clear();
  for (const b of fn.blocks) {
    if (b === fn.blocks[0] || b.phis.length || b.succs.length !== 1 || b.succs[0] === b || b.ins.some(i => i.op !== 'dbg' && i.op !== 'jmp')) continue;
    const to = b.succs[0], at = to.preds.indexOf(b);
    if (to.phis.length && b.preds.some(p => to.preds.includes(p))) continue;
    // Keep one copy of the markers: they hold on this path only, so past the join the variable is unknown.
    const markers = b.ins.filter(i => i.op === 'dbg' && !to.ins.some(j => j.op === 'dbg' && j.sym === i.sym));
    const preds = [...b.preds];
    for (const p of preds) {
      if (to.preds.includes(p)) { // both arms of a branch lead to the same place
        p.succs.splice(p.succs.indexOf(b), 1);
        Object.assign(p.end, { op: 'jmp', args: [], cc: '' });
        continue;
      }
      p.succs[p.succs.indexOf(b)] = to;
      to.preds.push(p);
      for (const phi of to.phis) phi.args.push(phi.args[at]);
    }
    to.preds.splice(at, 1);
    for (const phi of to.phis) phi.args.splice(at, 1);
    to.ins.unshift(...markers.map(m => Object.assign(new Ins('dbg', [], m.pos), { sym: m.sym, block: to })));
    b.preds = []; b.succs = [];
    gone.add(b);
    changed = true;
  }
  fn.blocks = fn.blocks.filter(b => !gone.has(b));
  if (changed) for (const b of fn.blocks) {
    for (const i of b.phis) i.args = i.args.map(val);
    for (const i of b.ins) for (let k = 0; k < i.args.length; k++) i.args[k] = val(i.args[k]);
  }
  return changed;
}
