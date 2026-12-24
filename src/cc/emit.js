// Register-allocated IR -> machine instructions: frame layout, moves between blocks and around calls, branch selection,
// and a trace of which register holds which source variable where.
import { hasResult, isLeaf } from './ir.js';
import { fits12, splitHi, GP_VALUE } from './legalize.js';
import { A0, CALLEE_SAVED, CALLER_SAVED, RA, TP, clobbersOf } from './regalloc.js';
import { describe } from './lower.js';
import { typeName } from './types.js';

const SPREG = 2, GPREG = 3;
const IMMEDIATE = { add: 'addi', and: 'andi', or: 'ori', xor: 'xori', slt: 'slti', sltu: 'sltiu', sll: 'slli', srl: 'srli', sra: 'srai' };
const BRANCH = { eq: 'beq', ne: 'bne', lt: 'blt', ge: 'bge', ltu: 'bltu', geu: 'bgeu' };
const INVERSE = { eq: 'ne', ne: 'eq', lt: 'ge', ge: 'lt', ltu: 'geu', geu: 'ltu' };
const loadName = (size, signed) => size === 4 ? 'lw' : (size === 2 ? 'lh' : 'lb') + (signed ? '' : 'u');
const storeName = size => size === 4 ? 'sw' : size === 2 ? 'sh' : 'sb';
const registersIn = mask => { const list = []; for (let r = 0; r < 32; r++) if (mask >>> r & 1) list.push(r); return list; };

/** Returns { code, vars }; code items are { name, rd, rs1, rs2, imm, pos, target?: index into code, callee?: symbol }. */
export function emit(fn) {
  let e = new Emitter(fn, false);
  e.run();
  if (e.usedRa && !e.savesRa) { e = new Emitter(fn, true); e.run(); }
  fn.sym.clobbers = e.clobbers | 1 << TP | 1 << RA;
  return { code: e.code, vars: e.variables() };
}

class Emitter {
  constructor(fn, saveRa) {
    const calls = fn.blocks.some(b => b.ins.some(i => i.op === 'call'));
    Object.assign(this, { fn, code: [], pos: fn.sym.tok.pos, events: null, usedRa: false, savesRa: saveRa || calls, clobbers: fn.touched & CALLER_SAVED });
    this.saved = [...(this.savesRa ? [RA] : []), ...registersIn(fn.touched & CALLEE_SAVED)];
    let size = 0;
    for (const s of [...fn.slots].sort((a, b) => a.size - b.size)) { size = Math.ceil(size / s.align) * s.align; s.off = size; size += s.size; }
    this.saveArea = Math.ceil(size / 4) * 4;
    this.frame = this.saveArea + this.saved.length * 4;
  }

  put(name, rd, rs1, rs2, imm, extra) {
    this.code.push({ name, rd, rs1, rs2, imm, pos: this.pos, ...extra });
  }
  /** Record that from the next instruction on `place` (register number or slot) holds value v. */
  note(place, v) { this.events.push({ at: this.code.length, place, v }); }

  // ---- building blocks
  li(rd, n) {
    if (fits12(n)) return this.put('addi', rd, 0, 0, n);
    if (fits12(n - GP_VALUE)) return this.put('addi', rd, GPREG, 0, n - GP_VALUE);
    const hi = splitHi(n);
    this.put('lui', rd, 0, 0, hi);
    if (n !== hi) this.put('addi', rd, rd, 0, n - hi | 0);
  }
  /** A load or store at sp + off, through the scratch register when far away. */
  access(name, reg, base, off, store) {
    if (!fits12(off)) {
      const hi = splitHi(off);
      this.put('lui', TP, 0, 0, hi);
      this.put('add', TP, TP, base, 0);
      base = TP; off -= hi;
    }
    if (store) this.put(name, 0, base, reg, off); else this.put(name, reg, base, 0, off);
  }
  addSp(rd, off) {
    if (fits12(off)) return this.put('addi', rd, SPREG, 0, off);
    this.li(rd === SPREG ? TP : rd, off);
    this.put('add', rd, rd === SPREG ? TP : rd, SPREG, 0);
  }

  /** Where a value lives: register number, stack slot, or itself for a constant. */
  place(v) { return isLeaf(v) ? v : v.op === 'reg' ? v.reg : v.home ?? v.reg; }

  move(to, from, scratch) {
    const inSlot = typeof to !== 'number', reg = inSlot ? scratch : to;
    if (typeof from === 'number') {
      if (inSlot) this.access('sw', from, SPREG, to.off, true); else this.put('addi', to, from, 0, 0);
      return;
    }
    if (inSlot && scratch === RA) this.usedRa = true;
    if (from.op === 'const') {
      if (inSlot && !from.imm) return this.access('sw', 0, SPREG, to.off, true);
      this.li(reg, from.imm);
    } else if (from.op === 'faddr') this.addSp(reg, from.sym.off + from.imm);
    else this.access('lw', reg, SPREG, from.off);
    if (inSlot) this.access('sw', reg, SPREG, to.off, true);
  }

  /** Perform [to, from] moves as if simultaneously. */
  moves(list) {
    let todo = list.filter(([to, from]) => to !== from && to !== -1), scratch = TP;
    while (todo.length) {
      const k = todo.findIndex(([to], n) => !todo.some(([, from], m) => m !== n && from === to));
      if (k >= 0) {
        // Constants need no source register, so leave them for last.
        const plain = todo.findIndex(([to, from], n) => !from.op && !todo.some(([, f], m) => m !== n && f === to));
        const [[to, from]] = todo.splice(plain >= 0 ? plain : k, 1);
        this.move(to, from, scratch);
        if (typeof to === 'number') this.note(to, null);
        continue;
      }
      // Only cycles are left: free one location by moving it to the scratch register.
      const from = todo[0][1];
      this.move(TP, from, RA);
      scratch = RA;
      todo = todo.map(([to, f]) => [to, f === from ? TP : f]);
    }
  }

  edgeMoves(b) {
    const s = b.succs[0], k = s.preds.indexOf(b);
    return s.phis.map(p => [this.place(p), this.place(p.args[k])]).filter(([to, from]) => to !== from && to !== -1);
  }

  /**
   * Moves on the edge from a branch back into a loop would need a block of their own, with an extra jump. Find such an
   * edge whose moves can just as well be made before the branch because they do not disturb the other way out.
   */
  earlyMoves(b) {
    if (b.end.op !== 'br') return null;
    return b.succs.find((s, k) => {
      if (!s.loop || s.preds.length !== 1 || s.phis.length || s.ins.some(i => i.op !== 'dbg' && i.op !== 'jmp')) return false;
      const moves = this.edgeMoves(s), taken = b.succs[1 - k].liveRegs | b.end.args.reduce((m, a) => m | 1 << a.reg, 0);
      return moves.length && moves.every(([to]) => typeof to === 'number' && !(taken >>> to & 1));
    });
  }

  // ---- function
  run() {
    const { fn } = this, early = new Set();
    for (const b of fn.blocks) { b.early = this.earlyMoves(b); early.add(b.early); }
    const skipped = b => early.has(b) || b !== fn.blocks[0] && b.succs.length === 1 && b.succs[0] !== b && b.ins.every(i => i.op === 'dbg' || i.op === 'jmp') && !this.edgeMoves(b).length;
    const layout = fn.blocks.filter(b => !skipped(b)), start = new Map();
    const target = b => { for (let n = 0; skipped(b) && n < 1000; n++) b = b.succs[0]; return b; };

    for (const b of fn.blocks) b.events = [];
    this.events = fn.blocks[0].events;
    if (this.frame) this.addSp(SPREG, -this.frame);
    this.saved.forEach((r, k) => this.access('sw', r, SPREG, this.saveArea + 4 * k, true));
    fn.params.forEach((p, k) => this.note(A0 + k, p));
    this.moves(fn.params.map((p, k) => [this.place(p), A0 + k]));
    for (const p of fn.params) if (this.place(p) !== -1) this.note(this.place(p), p);

    layout.forEach((b, k) => {
      start.set(b, this.code.length);
      this.events = b.events;
      this.block(b, layout[k + 1], target);
    });
    for (const i of this.code) if (i.to) { i.target = start.get(i.to); i.to = undefined; }
    this.starts = start;
  }

  block(b, next, target) {
    for (const p of b.phis) if (this.place(p) !== -1) this.note(this.place(p), p);
    for (const i of b.ins) {
      if (i.pos >= 0) this.pos = i.pos;
      this.instruction(i, b, next, target);
    }
  }

  instruction(i, b, next, target) {
    const [x, y] = i.args, reg = i.reg;
    switch (i.op) {
      case 'dbg': this.events.push({ at: this.code.length, variable: i.sym, v: x }); return;
      case 'jmp': {
        this.moves(this.edgeMoves(b));
        const to = target(b.succs[0]), end = to.end;
        if (to === next) return;
        // Returning from here is as cheap as jumping to a return.
        if (end.op === 'ret' && to.ins.every(j => j.op === 'dbg' || j === end) && this.saved.length <= 2) { this.pos = end.pos; return this.ret(end); }
        return this.put('jal', 0, 0, 0, 0, { to });
      }
      case 'br': {
        if (b.early) this.moves(this.edgeMoves(b.early));
        const [yes, no] = b.succs.map(target);
        if (yes === next) return this.put(BRANCH[INVERSE[i.cc]], 0, x.reg, y.reg, 0, { to: no });
        this.put(BRANCH[i.cc], 0, x.reg, y.reg, 0, { to: yes });
        if (no !== next) this.put('jal', 0, 0, 0, 0, { to: no });
        return;
      }
      case 'ret': return this.ret(i);
      case 'call': {
        this.moves(i.args.map((a, k) => [A0 + k, this.place(a)]));
        this.put('jal', RA, 0, 0, 0, { callee: i.sym });
        const lost = clobbersOf(i);
        this.clobbers |= lost;
        for (const r of registersIn(lost)) this.note(r, null);
        if (!hasResult(i) || reg < 0) return;
        if (reg !== A0) this.put('addi', reg, A0, 0, 0);
        return this.note(reg, i);
      }
      case 'store': {
        this.access(storeName(i.size), y.reg, x.reg, i.imm + (i.slot?.off ?? 0), true);
        if (y.home === i.slot && i.slot) this.note(i.slot, y);
        return;
      }
      case 'load': this.access(loadName(i.size, i.signed), reg, x.reg, i.imm + (i.slot?.off ?? 0)); break;
      case 'li': this.li(reg, i.imm); break;
      case 'lea': this.addSp(reg, i.slot.off + i.imm); break;
      default:
        if (y) this.put(i.op, reg, x.reg, y.reg, 0); else this.put(IMMEDIATE[i.op], reg, x.reg, 0, i.imm);
    }
    if (reg > 0) this.note(reg, i);
  }

  ret(i) {
    if (i.args[0]) this.moves([[A0, this.place(i.args[0])]]);
    this.saved.forEach((r, k) => this.access('lw', r, SPREG, this.saveArea + 4 * k));
    if (this.frame) this.addSp(SPREG, this.frame);
    this.put('jalr', 0, RA, 0, 0);
  }

  // ---- debug information
  /**
   * Which locations hold which variables, over what instruction index ranges. A forward dataflow over two facts:
   * the value in each location, and the value each variable currently has (from `dbg` markers).
   */
  variables() {
    const { fn, code } = this, found = new Map();
    const report = (v, loc, from, to) => {
      const key = `${v.name}|${v.inlined ?? ''}|${JSON.stringify(loc)}`;
      if (!found.has(key)) found.set(key, { name: v.name, type: typeName(v.type), loc, ranges: [], ...(v.inlined && { inlined: v.inlined }) });
      found.get(key).ranges.push([from, to]);
    };
    const step = (state, e) => {
      if (e.variable) { if (e.v) state.vars.set(e.variable, e.v); else state.vars.delete(e.variable); } else state.held.set(e.place, e.v);
    };
    const copy = s => ({ held: new Map(s.held), vars: new Map(s.vars) });
    const meet = (a, b) => {
      let changed = false;
      for (const part of ['held', 'vars']) for (const [k, v] of a[part]) if (v !== null && b[part].get(k) !== v) { if (part === 'held') a[part].set(k, null); else a[part].delete(k); changed = true; }
      return changed;
    };
    const work = [fn.blocks[0]];
    fn.blocks[0].state = { held: new Map(), vars: new Map() };
    while (work.length) {
      const b = work.pop(), state = copy(b.state);
      for (const e of b.events) step(state, e);
      for (const s of b.succs) {
        if (!s.state) s.state = copy(state); else if (!meet(s.state, state)) continue;
        if (!work.includes(s)) work.push(s);
      }
    }

    const blocks = fn.blocks.filter(b => this.starts.has(b));
    blocks.forEach((b, k) => {
      const end = k + 1 < blocks.length ? this.starts.get(blocks[k + 1]) : code.length, state = b.state ?? { held: new Map(), vars: new Map() };
      const open = new Map(); // variable -> { place, from }
      const refresh = (variable, at) => {
        const v = state.vars.get(variable), was = open.get(variable);
        const place = !v || isLeaf(v) ? null : v.reg >= 0 && state.held.get(v.reg) === v ? v.reg : v.home && state.held.get(v.home) === v ? v.home : null;
        if (was && was.place === place) return;
        if (was && was.from < at) report(variable, typeof was.place === 'number' ? { reg: was.place } : { sp: was.place.off }, was.from, at);
        if (place === null) open.delete(variable); else open.set(variable, { place, from: at });
      };
      let at = k ? this.starts.get(b) : 0;
      const refreshAll = () => { for (const v of new Set([...open.keys(), ...state.vars.keys()])) refresh(v, at); };
      b.events.forEach((e, n) => {
        if (e.at !== at) { refreshAll(); at = e.at; }
        step(state, e);
      });
      refreshAll();
      state.vars.clear();
      at = end;
      refreshAll();
    });
    for (const b of fn.blocks) b.state = b.events = undefined;
    const vars = [...found.values()];
    for (const v of vars) {
      v.ranges.sort((a, b) => a[0] - b[0]);
      v.ranges = v.ranges.reduce((out, r) => { const last = out.at(-1); if (last && last[1] >= r[0]) last[1] = Math.max(last[1], r[1]); else out.push([...r]); return out; }, []);
    }
    for (const s of fn.slots) if (s.name && s.type) vars.push({ name: s.name, type: describe(s), loc: { sp: s.off }, ...(s.inlined && { inlined: s.inlined }) });
    return vars;
  }
}
