// Typed AST -> IR. Every local variable starts out as a stack slot; ssa.js then turns the simple ones into values.
import { Ins, Block, Slot, Fn, constant, gaddr, faddr, link } from './ir.js';
import { machineOp } from './ops.js';
import { isScalar, typeName } from './types.js';

const BRANCH = { slt: 'lt', sltu: 'ltu', seq: 'eq', sne: 'ne' };
const INVERSE = { eq: 'ne', ne: 'eq', lt: 'ge', ge: 'lt', ltu: 'geu', geu: 'ltu' };

export function lower(sym, builtins) {
  const fn = new Fn(sym), l = new Lowering(fn, builtins);
  l.place(new Block());
  sym.params.forEach((p, i) => {
    const param = new Ins('param', [], p.tok.pos);
    param.imm = i;
    fn.params.push(param);
    l.store(l.local(p), p.type, param, p.tok.pos);
  });
  l.statement(sym.body);
  l.pos = sym.end.pos;
  l.finish('ret', sym.type.ret.kind === 'void' ? [] : [constant(0)]);
  return fn;
}

class Lowering {
  constructor(fn, builtins) { Object.assign(this, { fn, builtins, block: null, pos: -1, breaks: [], continues: [], slots: new Map() }); }

  // ---- blocks
  place(block) { this.fn.blocks.push(block); this.block = block; }
  emit(op, args, fields) {
    const i = new Ins(op, args, this.pos);
    if (fields) Object.assign(i, fields);
    i.block = this.block;
    this.block.ins.push(i);
    return i;
  }
  /** End the block; whatever follows without a label is unreachable and is dropped later. */
  finish(op, args, succs = [], fields) {
    this.emit(op, args, fields);
    for (const s of succs) link(this.block, s);
    this.place(new Block());
  }
  jump(to) { this.finish('jmp', [], [to]); }
  branch(cc, a, b, yes, no) { yes === no ? this.jump(yes) : this.finish('br', [a, b], [yes, no], { cc }); }
  /** Continue with `block`, reached by falling out of the current one. */
  enter(block) {
    const last = this.block;
    this.emit('jmp', []);
    link(last, block);
    this.place(block);
  }
  /** Continue with `block`, reached only by explicit jumps; the current one is the empty leftover of finish(). */
  label(block) { this.fn.blocks.pop(); this.place(block); }

  // ---- storage
  local(sym) {
    let slot = this.slots.get(sym);
    if (!slot) {
      const { size, align } = sym.type;
      slot = size > 4 ? new Slot(sym.name, sym.type, Math.ceil(size / 4) * 4, 4) : new Slot(sym.name, sym.type, size, align);
      this.slots.set(sym, slot);
      this.fn.slots.push(slot);
    }
    return { base: faddr(slot), off: 0 };
  }
  load({ base, off }, type) { return this.emit('load', [base], { imm: off, size: type.size, signed: type.signed, vol: !!type.volatile }); }
  store({ base, off }, type, value) { return this.emit('store', [base, value], { imm: off, size: type.size, signed: type.signed, vol: !!type.volatile }); }

  /** The memory an lvalue names, as { base, off }. */
  addressOf(e) {
    if (e.k === 'var') return e.sym.global ? { base: gaddr(e.sym), off: 0 } : this.local(e.sym);
    if (e.k === 'deref') return { base: this.value(e.e), off: 0 };
    const place = this.addressOf(e.e);
    return { base: place.base, off: place.off + e.off };
  }

  // ---- expressions
  value(e) {
    if (e.k === 'num') return constant(e.v);
    const saved = this.pos;
    this.pos = e.at.pos;
    const v = this.compute(e);
    this.pos = saved;
    return v;
  }

  compute(e) {
    switch (e.k) {
      case 'var': case 'deref': case 'member': return isScalar(e.type) ? this.load(this.addressOf(e), e.type) : constant(0);
      case 'addr': { const { base, off } = this.addressOf(e.e); return off ? this.emit('add', [base, constant(off)]) : base; }
      case 'old': return e.held;
      case 'cast': {
        const v = this.value(e.e);
        return e.type.size < 4 && e.type.kind !== 'void' ? this.emit('ext', [v], { size: e.type.size, signed: e.type.signed }) : v;
      }
      case 'comma': this.value(e.l); return this.value(e.r);
      case 'assign': {
        const v = this.value(e.r);
        this.store(this.addressOf(e.l), e.type, v);
        return v;
      }
      case 'update': {
        // Like clang, evaluate the right operand before reading the left one.
        const place = this.addressOf(e.l), v = this.updated(e, place);
        this.store(place, e.type, v);
        return e.post ? e.old.held : v;
      }
      case 'binary': return this.binary(e);
      case 'machine': { const l = this.value(e.l); return this.emit(e.op, [l, this.value(e.r)]); }
      case 'offset': {
        const p = this.value(e.p), i = this.value(e.i);
        return this.emit('add', [p, this.emit('mul', [i, constant(e.scale)])]);
      }
      case '!': return this.emit('seq', [this.value(e.e), constant(0)]);
      case '&&': case '||': case 'cond': return this.choose(e);
      case 'call': return this.emit('call', e.args.map(a => this.value(a)), { sym: e.fn });
    }
    throw new Error(`cannot lower ${e.k}`);
  }

  /** The new value of `l op= r`. Its tree contains e.old where the left operand is read. */
  updated(e, place) {
    let node = e.value;
    while (node.k === 'cast') node = node.e;
    const right = node.k === 'offset' ? 'i' : 'r', r = this.value(node[right]);
    e.old.held = this.load(place, e.type);
    const saved = node[right];
    node[right] = { k: 'old', held: r, type: saved.type, at: saved.at };
    const v = this.value(e.value);
    node[right] = saved;
    return v;
  }

  binary(e) {
    const { op, swap, not } = machineOp(e.op, e.unsigned), l = this.value(e.l), r = this.value(e.r);
    const v = this.emit(op, swap ? [r, l] : [l, r], { nsw: !e.unsigned && (op === 'add' || op === 'sub' || op === 'mul') });
    return not ? this.emit('xor', [v, constant(1)]) : v;
  }

  /** An expression whose value depends on control flow. */
  choose(e) {
    const yes = new Block(), no = new Block(), join = new Block();
    const type = { size: 4, signed: true }, result = e.type.kind === 'void' ? null : this.local({ name: null, type: { size: 4, align: 4 } });
    this.condition(e.k === 'cond' ? e.c : e, yes, no);
    this.label(yes);
    const a = e.k === 'cond' ? this.value(e.a) : constant(1);
    if (result) this.store(result, type, a);
    this.jump(join);
    this.label(no);
    const b = e.k === 'cond' ? this.value(e.b) : constant(0);
    if (result) this.store(result, type, b);
    this.enter(join);
    return result && this.load(result, type);
  }

  /** Branch to `yes` or `no` on the truth of e. */
  condition(e, yes, no) {
    this.pos = e.at.pos;
    if (e.k === 'num') return this.jump(e.v ? yes : no);
    if (e.k === '!') return this.condition(e.e, no, yes);
    if (e.k === '&&' || e.k === '||') {
      const rest = new Block();
      if (e.k === '&&') this.condition(e.l, rest, no); else this.condition(e.l, yes, rest);
      this.label(rest);
      return this.condition(e.r, yes, no);
    }
    const m = e.k === 'binary' && machineOp(e.op, e.unsigned);
    if (!m || !BRANCH[m.op]) return this.branch('ne', this.value(e), constant(0), yes, no);
    const l = this.value(e.l), r = this.value(e.r), cc = BRANCH[m.op];
    this.pos = e.at.pos;
    this.branch(m.not ? INVERSE[cc] : cc, m.swap ? r : l, m.swap ? l : r, yes, no);
  }

  // ---- statements
  statement(s) {
    this.pos = s.at.pos;
    switch (s.k) {
      case 'block': for (const inner of s.body) this.statement(inner); return;
      case 'expr': this.value(s.e); return;
      case 'fill': return this.fill(s);
      case 'if': {
        const yes = new Block(), no = new Block(), join = s.other ? new Block() : no;
        this.condition(s.c, yes, no);
        this.label(yes);
        this.statement(s.then);
        if (s.other) { this.jump(join); this.label(no); this.statement(s.other); }
        return this.enter(join);
      }
      case 'loop': return this.loop(s);
      case 'switch': return this.switch(s);
      case 'case': return this.enter(s.block);
      case 'break': return this.jump(this.breaks.at(-1));
      case 'continue': return this.jump(this.continues.at(-1));
      case 'return': {
        const v = s.e && this.value(s.e);
        this.pos = s.at.pos;
        return this.finish('ret', v ? [v] : []);
      }
    }
    throw new Error(`cannot lower ${s.k}`);
  }

  /** Loops are rotated: the condition guards the entry and is tested again at the bottom, one branch per iteration. */
  loop(s) {
    if (s.init) this.statement(s.init);
    const body = new Block(), next = new Block(), exit = new Block();
    if (s.c && !s.bodyFirst) { const pre = new Block(); this.condition(s.c, pre, exit); this.label(pre); }
    this.enter(body);
    this.breaks.push(exit); this.continues.push(next);
    this.statement(s.body);
    this.breaks.pop(); this.continues.pop();
    this.enter(next);
    if (s.step) this.value(s.step);
    if (s.c) this.condition(s.c, body, exit); else { this.pos = s.at.pos; this.jump(body); }
    this.label(exit);
  }

  switch(s) {
    const v = this.value(s.value), exit = new Block(), other = s.cases.find(c => c.v === null);
    for (const c of s.cases) c.block = new Block();
    const cases = s.cases.filter(c => c.v !== null).sort((a, b) => a.v - b.v);
    const search = list => {
      if (list.length <= 3) {
        for (const c of list) { const rest = new Block(); this.branch('eq', v, constant(c.v), c.block, rest); this.label(rest); }
        return this.jump(other?.block ?? exit);
      }
      const mid = list.length >> 1, low = new Block(), high = new Block();
      this.branch('lt', v, constant(list[mid].v), low, high);
      this.label(low); search(list.slice(0, mid));
      this.label(high); search(list.slice(mid));
    };
    search(cases);
    this.breaks.push(exit);
    this.statement(s.body);
    this.breaks.pop();
    this.enter(exit);
  }

  /** Zero an aggregate, or copy its initial image. */
  fill({ to, from, size }) {
    const { base } = this.addressOf(to), words = Math.ceil(size / 4);
    if (from) return this.emit('call', [base, gaddr(from), constant(words)], { sym: this.builtins.__copy });
    if (words > 12) return this.emit('call', [base, constant(words)], { sym: this.builtins.__zero });
    for (let off = 0; off < size;) {
      const piece = size - off >= 4 ? 4 : size - off >= 2 ? 2 : 1;
      this.store({ base, off }, { size: piece }, constant(0));
      off += piece;
    }
  }
}

export const describe = slot => slot.type?.kind ? typeName(slot.type) : 'int';
