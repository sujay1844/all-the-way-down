// The intermediate representation: functions of basic blocks holding SSA instructions.
//
// An instruction is its own result value. Constants and addresses (`const`, `gaddr`, `faddr`) are leaves that belong to no
// block, so they are available everywhere. Memory is only touched by `load`/`store` (address in args[0], plus `imm`).
// `dbg` markers record "from here on, source variable `name` holds args[0]"; they never influence the generated code.
let nextId = 0;

export class Ins {
  constructor(op, args = [], pos = -1) {
    this.op = op;
    this.args = args;
    this.pos = pos;        // file << 20 | line
    this.imm = 0;          // constant, offset, or immediate second operand
    this.id = nextId++;
    this.block = null;
    this.fwd = null;       // replaced by this value
    this.size = 4; this.signed = false; this.vol = false; // loads, stores and `ext`
    this.sym = null;       // gaddr: global; call: function; faddr: stack slot; dbg: variable
    this.cc = '';          // br: eq ne lt ge ltu geu
    this.nsw = false;      // signed arithmetic: C promises that it does not overflow
    this.range = null;     // [lo, hi] known from how the value was made
    this.root = null;      // pointer phis made by the optimiser: the leaf they point into
    this.reg = -1;         // set by register allocation
    this.home = null;      // stack slot of a spilled value
    this.slot = null;      // legalised loads, stores and `lea`: the stack slot whose offset is added to imm
  }
}

/** Follow replacements to the value now standing for v. */
export const val = v => { while (v.fwd) v = v.fwd; return v; };

export class Block {
  constructor() {
    this.id = nextId++;
    this.phis = [];
    this.ins = [];         // ends with exactly one terminator: br, jmp or ret
    this.preds = []; this.succs = []; // phi args are in the order of preds; br succs are [taken, not taken]
    this.order = -1; this.idom = null; this.loop = null; this.din = this.dout = 0;
  }
  get end() { return this.ins[this.ins.length - 1]; }
}

export class Slot {
  constructor(name, type, size, align) { Object.assign(this, { name, type, size, align, escapes: false, off: 0 }); }
}

export class Fn {
  constructor(sym) {
    this.sym = sym; this.name = sym.name;
    this.params = []; this.slots = [];
    this.blocks = [];      // in source order, which is also the final layout
  }
}

let constants = new Map();
export const constant = n => {
  n |= 0;
  let c = constants.get(n);
  if (!c) { c = new Ins('const'); c.imm = n; constants.set(n, c); }
  return c;
};
const address = op => (sym, off = 0) => {
  const cache = sym.leaves ??= new Map();
  let leaf = cache.get(off);
  if (!leaf) { leaf = new Ins(op); leaf.sym = sym; leaf.imm = off; cache.set(off, leaf); }
  return leaf;
};
export const gaddr = address('gaddr'), faddr = address('faddr');
export const isLeaf = v => v.op === 'const' || v.op === 'gaddr' || v.op === 'faddr';

/** Forget per-compilation state. */
export function resetIR() { constants = new Map(); nextId = 0; }

const PURE = new Set(['add', 'sub', 'and', 'or', 'xor', 'sll', 'srl', 'sra', 'slt', 'sltu', 'seq', 'sne', 'mul', 'mulh', 'mulhu',
  'div', 'divu', 'rem', 'remu', 'ext', 'li', 'lea']);
export const isPure = i => PURE.has(i.op);
export const hasResult = i => PURE.has(i.op) || i.op === 'load' || i.op === 'phi' || i.op === 'param' ||
  (i.op === 'call' && i.sym.type.ret.kind !== 'void');
export const isLive = i => i.op === 'store' || i.op === 'call' || i.op === 'br' || i.op === 'jmp' || i.op === 'ret' || i.vol;

// ---- control-flow edits
export function link(from, to) { from.succs.push(to); to.preds.push(from); }

export function unlink(from, to) {
  const i = to.preds.indexOf(from);
  to.preds.splice(i, 1);
  for (const p of to.phis) p.args.splice(i, 1);
  from.succs.splice(from.succs.indexOf(to), 1);
}

/** Put a new empty block on the edge from -> to, laid out after `after`. */
export function splitEdge(fn, from, to, after = from) {
  const mid = new Block();
  mid.ins.push(new Ins('jmp', [], from.end.pos));
  mid.ins[0].block = mid;
  mid.preds.push(from); mid.succs.push(to);
  from.succs[from.succs.indexOf(to)] = mid;
  to.preds[to.preds.indexOf(from)] = mid;
  fn.blocks.splice(fn.blocks.indexOf(after) + 1, 0, mid);
  return mid;
}

// ---- analyses
/** Number blocks in reverse post-order (returned), dropping unreachable ones, and compute dominators and loops. */
export function analyse(fn) {
  const rpo = [], seen = new Set([fn.blocks[0]]), stack = [[fn.blocks[0], 0]];
  while (stack.length) {
    const top = stack[stack.length - 1], b = top[0];
    if (top[1] < b.succs.length) {
      const s = b.succs[b.succs.length - 1 - top[1]++];
      if (!seen.has(s)) { seen.add(s); stack.push([s, 0]); }
    } else { rpo.push(b); stack.pop(); }
  }
  rpo.reverse();
  if (seen.size < fn.blocks.length) {
    for (const b of fn.blocks) if (!seen.has(b)) for (const s of [...b.succs]) unlink(b, s);
    fn.blocks = fn.blocks.filter(b => seen.has(b));
  }
  rpo.forEach((b, i) => { b.order = i; b.idom = null; b.loop = null; });

  // Dominators (Cooper, Harvey, Kennedy), then an interval numbering for O(1) queries.
  const entry = rpo[0];
  entry.idom = entry;
  for (let changed = true; changed;) {
    changed = false;
    for (const b of rpo) {
      if (b === entry) continue;
      let dom = null;
      for (let p of b.preds) {
        if (!p.idom) continue;
        if (!dom) { dom = p; continue; }
        while (p !== dom) if (p.order > dom.order) p = p.idom; else dom = dom.idom;
      }
      if (b.idom !== dom) { b.idom = dom; changed = true; }
    }
  }
  const kids = new Map(rpo.map(b => [b, []]));
  for (const b of rpo) if (b !== entry) kids.get(b.idom).push(b);
  let clock = 0;
  const walk = [[entry, 0]];
  entry.din = clock++;
  while (walk.length) {
    const top = walk[walk.length - 1], kid = kids.get(top[0])[top[1]++];
    if (kid) { kid.din = clock++; walk.push([kid, 0]); } else { top[0].dout = clock++; walk.pop(); }
  }

  // Natural loops, inner ones first because their headers come later in the order.
  fn.loops = [];
  for (let i = rpo.length - 1; i >= 0; i--) {
    const header = rpo[i], latches = header.preds.filter(p => dominates(header, p));
    if (!latches.length) continue;
    const loop = { header, latches, blocks: new Set([header]), parent: null, depth: 1 };
    const work = [...latches];
    while (work.length) {
      const b = work.pop();
      if (loop.blocks.has(b)) continue;
      loop.blocks.add(b);
      work.push(...b.preds);
    }
    for (const b of loop.blocks) {
      let inner = b.loop;
      if (!inner) { b.loop = loop; continue; }
      while (inner.parent && inner.parent !== loop) inner = inner.parent;
      if (inner !== loop) inner.parent = loop;
    }
    fn.loops.push(loop);
  }
  for (const l of [...fn.loops].reverse()) l.depth = l.parent ? l.parent.depth + 1 : 1;
  return rpo;
}

export const dominates = (a, b) => a.din <= b.din && a.dout >= b.dout;
export const frequency = b => b.loop ? 8 ** Math.min(b.loop.depth, 6) : 1;

/** The single block that enters the loop from outside and goes nowhere else; created if missing. */
export function preheader(fn, loop) {
  if (loop.pre) return loop.pre;
  const { header } = loop, outside = header.preds.filter(p => !loop.blocks.has(p));
  let pre = outside[0];
  if (outside.length > 1) {
    pre = new Block();
    pre.ins.push(new Ins('jmp', [], header.ins[0].pos));
    pre.ins[0].block = pre;
    for (const phi of header.phis) {
      const merged = new Ins('phi', outside.map(p => phi.args[header.preds.indexOf(p)]), phi.pos);
      Object.assign(merged, { block: pre, root: phi.root });
      pre.phis.push(merged);
      phi.args = [...phi.args.filter((_, i) => loop.blocks.has(header.preds[i])), merged];
    }
    for (const p of outside) { p.succs[p.succs.indexOf(header)] = pre; pre.preds.push(p); }
    header.preds = [...header.preds.filter(p => loop.blocks.has(p)), pre];
    pre.succs.push(header);
    fn.blocks.splice(fn.blocks.indexOf(header), 0, pre);
  } else if (pre.succs.length > 1) pre = splitEdge(fn, pre, header, fn.blocks[fn.blocks.indexOf(header) - 1] ?? pre);
  else return loop.pre = pre;
  // Give the new block its place in the analyses.
  pre.loop = loop.parent;
  for (let l = loop.parent; l; l = l.parent) l.blocks.add(pre);
  pre.idom = header.idom; header.idom = pre;
  pre.din = header.din - .5; pre.dout = header.dout + .5; pre.order = header.order - .5;
  return loop.pre = pre;
}

/** Human-readable dump, for debugging the compiler. */
export function dump(fn) {
  const name = v => v.op === 'const' ? `${v.imm}` : v.op === 'gaddr' ? `&${v.sym.name}+${v.imm}` : v.op === 'faddr' ? `&[${v.sym.name}]+${v.imm}` : `%${v.id}${v.reg >= 0 ? `:x${v.reg}` : ''}`;
  const show = i => `  %${i.id}${i.reg >= 0 ? `:x${i.reg}` : ''} = ${i.op}${i.cc && '.' + i.cc}${i.op === 'load' || i.op === 'store' || i.op === 'ext' ? (i.signed ? 's' : 'u') + i.size : ''} ${i.args.map(v => name(val(v))).join(', ')} #${i.imm}${i.sym ? ` <${i.sym.name}>` : ''}  ; ${i.pos & 0xfffff}`;
  return `${fn.name}:\n` + fn.blocks.map(b => `B${b.id}: <- ${b.preds.map(p => p.id)} -> ${b.succs.map(p => p.id)}${b.loop ? ` loop ${b.loop.header.id}` : ''}\n${[...b.phis, ...b.ins].map(show).join('\n')}`).join('\n');
}
