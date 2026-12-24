// Register allocation by graph colouring (Chaitin-Briggs) directly on SSA form. Phis are coalesced with their arguments
// where possible; the copies that remain are made on the control-flow edges by the emitter. Calls do not use the full
// calling convention's clobber set but the registers the callee really touches, which is known because callees go first.
import { Ins, Slot, analyse, dominates, frequency, hasResult, isLeaf, isPure, splitEdge } from './ir.js';
import { SP, costOf, fits12 } from './legalize.js';

const mask = (...regs) => regs.reduce((m, r) => m | 1 << r, 0);
const TEMPS = [5, 6, 7, 28, 29, 30, 31], ARGS = [10, 11, 12, 13, 14, 15, 16, 17], SAVED = [8, 9, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27];
export const RA = 1, TP = 4, A0 = 10; // tp is never allocated: it is the scratch register for moves and far stack slots
export const CALLER_SAVED = mask(...TEMPS, ...ARGS), CALLEE_SAVED = mask(...SAVED);
const ALL = CALLER_SAVED | CALLEE_SAVED;
const ORDER = [...TEMPS, ...[...ARGS].reverse(), ...SAVED];
const popcount = n => { n -= n >>> 1 & 0x55555555; n = (n & 0x33333333) + (n >>> 2 & 0x33333333); return Math.imul(n + (n >>> 4) & 0x0f0f0f0f, 0x01010101) >>> 24; };

/** Registers a call overwrites, as seen by its caller. */
export const clobbersOf = call => (call.sym.clobbers ?? CALLER_SAVED) | mask(...ARGS.slice(0, Math.max(call.args.length, hasResult(call) ? 1 : 0)));

/** Give every value a register (`reg`) or a stack slot (`home`). */
export function allocate(fn) {
  analyse(fn);
  delayUpdates(fn);
  for (const b of [...fn.blocks]) if (b.succs.length > 1) for (const s of [...b.succs]) if (s.phis.length) {
    const mid = splitEdge(fn, b, s);
    let loop = s.loop;
    while (loop && !loop.blocks.has(b)) loop = loop.parent;
    mid.loop = loop;
  }
  for (let round = 0; ; round++) {
    const spilled = new Coloring(fn).run();
    if (!spilled.length) return;
    if (round > 20) throw new Error(`register allocation of ${fn.name} does not converge`);
    spill(fn, spilled);
  }
}

/**
 * Let a loop variable and its next value share a register: move `next = i + 1` below the last use of i in its block,
 * and where i is still an address after that, address relative to next.
 */
function delayUpdates(fn) {
  for (const b of fn.blocks) for (const s of b.succs) for (const phi of s.phis) {
    const next = phi.args[s.preds.indexOf(b)], at = next.block === b && isPure(next) && next.args.includes(phi) ? b.ins.indexOf(next) : -1;
    if (at < 0) continue;
    let to = at;
    for (let k = at + 1; k < b.ins.length; k++) {
      const i = b.ins[k];
      if (i.op === 'dbg') continue;
      if (i.args.includes(next)) break;
      if (i.args.includes(phi)) to = k;
    }
    if (to === b.ins.length - 1) continue;
    b.ins.splice(at, 1);
    b.ins.splice(to, 0, next);
  }
  const nextOf = new Map();
  for (const loop of fn.loops) for (const phi of loop.header.phis) for (const a of phi.args) if (a.op === 'add' && a.args.length === 1 && a.args[0] === phi) nextOf.set(phi, a);
  if (nextOf.size) for (const b of fn.blocks) for (const i of b.ins) {
    const next = (i.op === 'load' || i.op === 'store') && nextOf.get(i.args[0]);
    if (next && next.block !== b && dominates(next.block, b) && fits12(i.imm - next.imm)) { i.args[0] = next; i.imm -= next.imm; }
  }
}

/** Does the argument have to be in a register for instruction i? Moves into argument registers can come from anywhere. */
const flexible = i => i.op === 'call' || i.op === 'ret' || i.op === 'phi';
const inRegister = (i, a) => !isLeaf(a) && a.op !== 'reg' && !(flexible(i) && a.home);

class Coloring {
  constructor(fn) { this.fn = fn; }

  run() {
    this.number();
    this.liveness();
    this.buildGraph();
    this.coalesce();
    return this.color();
  }

  number() {
    const values = this.values = [], used = new Set(), { fn } = this;
    for (const b of fn.blocks) for (const list of [b.phis, b.ins]) for (const i of list) if (i.op !== 'dbg') for (const a of i.args) used.add(a);
    const add = i => {
      i.reg = -1; i.n = -1;
      if (!hasResult(i)) return;
      if (!used.has(i)) i.reg = i.op === 'load' ? 0 : -1; // a volatile load for its effect goes to x0
      else if (!i.home || (i.op !== 'phi' && i.op !== 'param')) { i.n = values.length; values.push(i); }
    };
    fn.params.forEach(add);
    for (const b of fn.blocks) { b.phis.forEach(add); b.ins.forEach(add); }
    this.words = values.length + 31 >> 5;
  }

  liveness() {
    const { fn, words } = this, { blocks } = fn;
    for (const b of blocks) {
      const gen = b.gen = new Uint32Array(words), kill = b.kill = new Uint32Array(words);
      b.liveOut = new Uint32Array(words);
      for (const p of b.phis) if (p.n >= 0) kill[p.n >> 5] |= 1 << p.n;
      for (const i of b.ins) {
        if (i.op === 'dbg') continue;
        for (const a of i.args) if (inRegister(i, a) && !(kill[a.n >> 5] >>> a.n & 1)) gen[a.n >> 5] |= 1 << a.n;
        if (i.n >= 0) kill[i.n >> 5] |= 1 << i.n;
      }
    }
    for (const b of blocks) for (const phi of b.phis) phi.args.forEach((a, k) => { if (inRegister(phi, a)) b.preds[k].liveOut[a.n >> 5] |= 1 << a.n; });
    for (const b of blocks) b.liveIn = b.gen.map((g, w) => g | b.liveOut[w] & ~b.kill[w]);
    for (let changed = true; changed;) {
      changed = false;
      for (let k = blocks.length - 1; k >= 0; k--) {
        const b = blocks[k];
        for (const s of b.succs) for (let w = 0; w < words; w++) {
          const more = s.liveIn[w] & ~b.liveOut[w];
          if (!more) continue;
          b.liveOut[w] |= more;
          const into = (b.gen[w] | b.liveOut[w] & ~b.kill[w]) >>> 0;
          if (into !== b.liveIn[w]) { b.liveIn[w] = into; changed = true; }
        }
      }
    }
  }

  connect(a, b) {
    if (a === b || this.linked(a, b)) return;
    this.matrix[a * this.words + (b >> 5)] |= 1 << b;
    this.matrix[b * this.words + (a >> 5)] |= 1 << a;
    this.adjacent[a].push(b);
    this.adjacent[b].push(a);
  }
  linked(a, b) { return this.matrix[a * this.words + (b >> 5)] >>> b & 1; }

  buildGraph() {
    const { fn, values, words } = this, n = values.length;
    this.matrix = new Uint32Array(n * words);
    this.adjacent = Array.from({ length: n }, () => []);
    this.forbidden = new Int32Array(n);
    this.weight = new Float64Array(n);
    this.hints = Array.from({ length: n }, () => []);
    this.copies = []; // [weight, value, value]

    // The live set, as a dense list with positions for O(1) insertion and removal.
    const list = new Int32Array(n), at = new Int32Array(n).fill(-1);
    let size = 0;
    const insert = v => { if (at[v] < 0) { at[v] = size; list[size++] = v; } };
    const remove = v => { const p = at[v]; if (p < 0) return; const last = list[--size]; list[p] = last; at[last] = p; at[v] = -1; };
    const define = v => { remove(v); for (let k = 0; k < size; k++) this.connect(v, list[k]); };
    const defineTogether = group => { group.forEach(insert); for (const v of group) for (let k = 0; k < size; k++) this.connect(v, list[k]); };

    for (const b of fn.blocks) {
      const freq = frequency(b);
      while (size) at[list[--size]] = -1;
      for (let w = 0; w < words; w++) for (let bits = b.liveOut[w]; bits; bits &= bits - 1) insert(w << 5 | 31 - Math.clz32(bits & -bits));
      for (let k = b.ins.length - 1; k >= 0; k--) {
        const i = b.ins[k];
        if (i.op === 'dbg') continue;
        if (i.n >= 0) { define(i.n); this.weight[i.n] += i.op === 'li' ? 0 : freq; }
        if (i.op === 'call') {
          const lost = clobbersOf(i);
          for (let q = 0; q < size; q++) this.forbidden[list[q]] |= lost;
          if (i.n >= 0) this.hints[i.n].push({ reg: A0, weight: freq });
        }
        i.args.forEach((a, q) => {
          if (!inRegister(i, a)) return;
          insert(a.n);
          this.weight[a.n] += freq * (a.op === 'li' ? costOf(a.imm) : 1);
          if (i.op === 'call' || i.op === 'ret') this.hints[a.n].push({ reg: A0 + q, weight: freq });
        });
      }
      defineTogether(b.phis.filter(p => p.n >= 0).map(p => p.n));
      for (const phi of b.phis) {
        if (phi.n >= 0) this.weight[phi.n] += freq;
        phi.args.forEach((a, k) => {
          if (!inRegister(phi, a)) return;
          const w = frequency(b.preds[k]);
          this.weight[a.n] += w;
          if (phi.n >= 0) this.copies.push([w, phi.n, a.n]);
        });
      }
      if (b === fn.blocks[0]) {
        defineTogether(fn.params.filter(p => p.n >= 0).map(p => p.n));
        for (const p of fn.params) if (p.n >= 0) { this.hints[p.n].push({ reg: A0 + p.imm, weight: 1 }); this.weight[p.n] += 1; }
      }
    }
    // Reloads and values that are stored right after being computed cannot be shortened further.
    values.forEach((v, k) => { if (v.home || v.short) this.weight[k] = Infinity; });
  }

  available(v) { return popcount(ALL & ~this.forbidden[v]); }

  coalesce() {
    const { values, adjacent } = this, parent = this.parent = values.map((_, k) => k);
    const find = this.find = v => { while (parent[v] !== v) v = parent[v] = parent[parent[v]]; return v; };
    this.degree = adjacent.map(list => list.length);
    this.members = values.map(v => [v]);
    this.copies.sort((x, y) => y[0] - x[0]);
    for (const [w, x, y] of this.copies) {
      let a = find(x), b = find(y);
      if (a === b || this.linked(a, b)) continue;
      if (adjacent[a].length < adjacent[b].length) [a, b] = [b, a];
      // Merge if the result is still easy to colour: few neighbours that are themselves hard (Briggs' test).
      const room = popcount(ALL & ~(this.forbidden[a] | this.forbidden[b]));
      let hard = 0;
      for (const n of adjacent[a]) if (find(n) === n && this.degree[n] - (this.linked(b, n) ? 1 : 0) >= this.available(n)) hard++;
      for (const n of adjacent[b]) if (find(n) === n && !this.linked(a, n) && this.degree[n] >= this.available(n)) hard++;
      if (hard >= room) { this.hints[a].push({ node: b, weight: w }); this.hints[b].push({ node: a, weight: w }); continue; }
      parent[b] = a;
      for (const n of adjacent[b]) {
        if (find(n) !== n) continue;
        if (this.linked(a, n)) this.degree[n]--; else { this.connect(a, n); this.degree[a]++; }
      }
      this.forbidden[a] |= this.forbidden[b];
      this.weight[a] += this.weight[b];
      this.hints[a].push(...this.hints[b]);
      this.members[a].push(...this.members[b]);
    }
  }

  color() {
    const { values, adjacent, degree, weight, find } = this;
    const nodes = values.map((_, k) => k).filter(k => find(k) === k), done = new Uint8Array(values.length), stack = [];
    nodes.sort((a, b) => weight[a] - weight[b]); // cheap ones leave the graph first and are coloured last
    let left = nodes.length;
    const easy = nodes.filter(v => degree[v] < this.available(v)).reverse(), queued = new Uint8Array(values.length);
    for (const v of easy) queued[v] = 1;
    while (left) {
      let v = easy.pop();
      if (v === undefined) {
        let best = Infinity;
        for (const n of nodes) if (!done[n] && (v === undefined || weight[n] / degree[n] < best)) { v = n; best = weight[n] / degree[n]; }
      }
      done[v] = 1; left--;
      stack.push(v);
      for (const n of adjacent[v]) {
        if (done[n] || find(n) !== n) continue;
        if (--degree[n] < this.available(n) && !queued[n]) { queued[n] = 1; easy.push(n); }
      }
    }

    const colors = new Int8Array(values.length).fill(-1), spilled = [];
    let touched = 0;
    while (stack.length) {
      const v = stack.pop();
      let free = ALL & ~this.forbidden[v];
      for (const n of adjacent[v]) if (colors[n] >= 0 && find(n) === n) free &= ~(1 << colors[n]);
      // Using one more callee-saved register costs a save and a restore; a value used less than that is better off in memory.
      const cheap = free & (CALLER_SAVED | touched);
      if (!free || (!cheap && weight[v] < 2)) { spilled.push(this.members[v]); continue; }
      const reg = this.choose(v, free, touched, colors);
      colors[v] = reg;
      touched |= 1 << reg;
    }
    if (spilled.length) return spilled;
    values.forEach((v, k) => { v.reg = colors[find(k)]; });
    this.fn.touched = touched;
    for (const b of this.fn.blocks) b.liveRegs = values.reduce((m, v, k) => b.liveIn[k >> 5] >>> k & 1 ? m | 1 << v.reg : m, 0);
    return spilled;
  }

  /** Prefer a register that saves a move, then one already in use, then the cheapest new one. */
  choose(v, free, touched, colors) {
    const score = new Map();
    for (const h of this.hints[v]) {
      const reg = h.reg ?? colors[this.find(h.node)];
      if (reg >= 0 && free >>> reg & 1) score.set(reg, (score.get(reg) ?? 0) + h.weight);
    }
    let best = -1;
    for (const [reg, s] of score) if (best < 0 || s > score.get(best)) best = reg;
    if (best >= 0) return best;
    for (const reg of ORDER) if ((free & touched) >>> reg & 1 && CALLER_SAVED >>> reg & 1) return reg;
    return ORDER.find(reg => free >>> reg & 1 && (CALLER_SAVED | touched) >>> reg & 1) ?? ORDER.find(reg => free >>> reg & 1);
  }
}

/** Move the given groups of values to memory: a store after each definition, a load before each use. */
function spill(fn, groups) {
  const again = new Set(); // recomputed at each use instead of stored
  for (const group of groups) {
    if (group.length === 1 && (group[0].op === 'li' || group[0].op === 'lea')) { again.add(group[0]); continue; }
    const slot = new Slot('(spilled)', null, 4, 4);
    fn.slots.push(slot);
    for (const v of group) v.home = slot;
  }
  for (const b of fn.blocks) {
    const old = b.ins;
    b.ins = [];
    const put = i => { i.block = b; b.ins.push(i); return i; };
    for (const i of old) {
      if (again.has(i)) continue;
      if (i.op !== 'dbg' && !(i.slot && i.slot === i.args[1]?.home)) { // leave the store that spills a value alone
        const fresh = new Map();
        i.args = i.args.map(a => {
          if (!again.has(a) && !(a.home && inRegister(i, a))) return a;
          if (again.has(a) && flexible(i)) { if (a.op === 'li') return Object.assign(new Ins('const'), { imm: a.imm }); }
          if (!fresh.has(a)) {
            const { op, imm, slot } = again.has(a) ? a : { op: 'load', imm: 0, slot: a.home };
            fresh.set(a, put(Object.assign(new Ins(op, op === 'load' ? [SP] : [], i.pos), { imm, slot, short: true, reloads: a })));
          }
          return fresh.get(a);
        });
      }
      put(i);
      if (i.home && !i.saved && i.op !== 'phi') {
        i.saved = true;
        put(Object.assign(new Ins('store', [SP, i], i.pos), { slot: i.home }));
      }
    }
    for (const phi of b.phis) phi.args = phi.args.map(a => again.has(a) ? Object.assign(new Ins(a.op === 'li' ? 'const' : 'faddr'), { imm: a.imm, sym: a.slot }) : a);
  }
}
