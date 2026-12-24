// Rewrite the IR so that every instruction has a direct RV32 form: immediates are folded where they fit and otherwise
// loaded into a register, addresses are split into a base register and a 12-bit offset, division becomes a call.
// Afterwards an instruction with one argument where the operation needs two uses `imm` as the second.
import { Ins, analyse, constant, dominates, isLeaf, isPure } from './ir.js';
import { removeDead } from './opt.js';

const fixed = reg => Object.assign(new Ins('reg'), { reg, id: -1 - reg });
export const ZERO = fixed(0), SP = fixed(2), GP = fixed(3);

/** gp holds this fixed address, which puts everything in 0x800-0x17FF one instruction away; x0 covers 0-0x7FF. */
export const GP_VALUE = 0x1000;

export const fits12 = n => n >= -2048 && n < 2048;
export const splitHi = n => n + 0x800 & ~0xfff;
export const costOf = n => fits12(n) || fits12(n - GP_VALUE) || (n & 0xfff) === 0 ? 1 : 2;

const IMMEDIATE = new Set(['add', 'and', 'or', 'xor', 'slt', 'sltu']);

export function legalize(fn, builtins) {
  analyse(fn);
  // Global addresses are known by now.
  const link = v => v.op === 'gaddr' ? constant(v.sym.addr + v.imm) : v;
  const plainUses = new Set(); // values used other than as an address
  for (const b of fn.blocks) {
    for (const i of b.phis) { i.args = i.args.map(link); i.args.forEach(a => plainUses.add(a)); }
    for (const i of b.ins) {
      i.args = i.args.map(link);
      if (i.op !== 'dbg') i.args.forEach((a, k) => { if (k || (i.op !== 'load' && i.op !== 'store')) plainUses.add(a); });
    }
  }
  for (const b of fn.blocks) rewrite(b, (i, emit) => { if (i.op === 'load' || i.op === 'store') address(i, emit, plainUses); });
  removeDead(fn);
  for (const b of fn.blocks) rewrite(b, (i, emit, inReg) => operation(i, emit, inReg, builtins, b));
}

function rewrite(b, change) {
  const old = b.ins, pos = { now: 0 };
  b.ins = [];
  const emit = (op, args, imm = 0, extra) => {
    const i = Object.assign(new Ins(op, args, pos.now), { imm, block: b }, extra);
    b.ins.push(i);
    return i;
  };
  const inReg = v => v.op === 'const' ? v.imm ? emit('li', [], v.imm) : ZERO : v.op === 'faddr' ? emit('lea', [], v.imm, { slot: v.sym }) : v;
  for (const i of old) {
    pos.now = i.pos;
    if (i.op !== 'dbg') change(i, emit, inReg);
    b.ins.push(i);
  }
}

/** Choose base register and offset for a memory access. */
function address(i, emit, plainUses) {
  const [a] = i.args, set = (base, imm, slot = null) => { i.args[0] = base; i.imm = imm; i.slot = slot; };
  if (a.op === 'faddr') return set(SP, a.imm + i.imm, a.sym);
  if (a.op === 'const') {
    const at = a.imm + i.imm;
    if (fits12(at)) return set(ZERO, at);
    if (fits12(at - GP_VALUE)) return set(GP, at - GP_VALUE);
    return set(emit('li', [], splitHi(at)), at - splitHi(at));
  }
  if (a.op !== 'add' || plainUses.has(a)) return;
  const [x, c] = a.args;
  if (c.op === 'faddr' && c.sym.size + c.imm + i.imm < 2048) return set(emit('add', [x, SP]), c.imm + i.imm, c.sym);
  if (c.op !== 'const') return;
  const at = c.imm + i.imm;
  if (fits12(at)) return set(x, at);
  if (fits12(at - GP_VALUE)) return set(emit('add', [x, GP]), at - GP_VALUE);
  if (at !== splitHi(at) || i.imm) set(emit('add', [x, emit('li', [], splitHi(at))]), at - splitHi(at));
}

function operation(i, emit, inReg, builtins, b) {
  const [x, y] = i.args, c = y?.op === 'const' ? y.imm : null;
  const become = (op, args, imm = 0) => { i.op = op; i.args = args; i.imm = imm; };
  switch (i.op) {
    case 'phi': case 'jmp': case 'li': case 'lea': case 'param': return;
    case 'load': i.args[0] = inReg(x); return;
    case 'call': case 'ret':
      // Arguments are moved into place by the call itself; only costly constants are worth hoisting out of a loop.
      if (b.loop) i.args = i.args.map(a => a.op === 'const' && costOf(a.imm) > 1 ? inReg(a) : a);
      return;
    case 'div': case 'divu':
      i.sym = i.op === 'div' ? builtins.__divsi3 : builtins.__udivsi3;
      return become('call', i.args);
    case 'ext': {
      const n = 32 - i.size * 8;
      return become(i.signed ? 'sra' : 'srl', [emit('sll', [inReg(x)], n)], n);
    }
    case 'seq': case 'sne': {
      const diff = c === 0 ? inReg(x) : c !== null && fits12(-c) ? emit('add', [inReg(x)], -c) : emit('xor', [inReg(x), inReg(y)]);
      return i.op === 'seq' ? become('sltu', [diff], 1) : become('sltu', [ZERO, diff]);
    }
    case 'and': if (c > 2047 && (c & c + 1) === 0) {
      const n = Math.clz32(c);
      return become('srl', [emit('sll', [inReg(x)], n)], n);
    }
  }
  if (c !== null && (IMMEDIATE.has(i.op) && fits12(c) || i.op === 'sll' || i.op === 'srl' || i.op === 'sra')) return become(i.op, [inReg(x)], c);
  if (i.op === 'add' && x.op === 'const' && !x.imm) i.args.reverse();
  i.args = i.args.map(inReg);
}

/** Merge identical register-setting instructions when one dominates the other. */
export function dedupe(fn) {
  const table = new Map(), replaced = new Map(), now = v => replaced.get(v) ?? v;
  for (const b of analyse(fn)) b.ins = b.ins.filter(i => {
    if (i.op === 'dbg') return true;
    for (let k = 0; k < i.args.length; k++) i.args[k] = now(i.args[k]);
    if (!isPure(i)) return true;
    const key = `${i.op},${i.imm},${i.args.map(a => a.id)},${i.slot ? fn.slots.indexOf(i.slot) : ''}`, twin = table.get(key);
    if (!twin || !dominates(twin.block, b)) { table.set(key, i); return true; }
    replaced.set(i, twin);
    return false;
  });
  for (const b of fn.blocks) {
    for (const i of b.phis) i.args = i.args.map(now);
    for (const i of b.ins) if (i.op === 'dbg') i.args = i.args.map(now);
  }
}

export const isMaterialized = v => !isLeaf(v) && v.op !== 'reg';
