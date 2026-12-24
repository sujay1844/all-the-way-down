// Replace calls of small functions by their (already optimised) bodies. Instructions keep their original source line.
import { Block, Ins, Slot, analyse, faddr, isLeaf, link, val } from './ir.js';

const SINGLE_USE = 160, PER_LOOP = 8, MAX_CALLER = 1500;

export const sizeOf = fn => fn.blocks.reduce((n, b) => n + b.phis.length + b.ins.filter(i => i.op !== 'dbg').length, 0);

/** `callCounts`: function symbol -> number of call sites in the program. */
export function inlineCalls(fn, callCounts) {
  analyse(fn);
  let size = sizeOf(fn), changed = false;
  for (let k = 0; k < fn.blocks.length; k++) {
    const b = fn.blocks[k], at = b.ins.findIndex(i => i.op === 'call' && wanted(i, fn, callCounts, size));
    if (at < 0) continue;
    size += b.ins[at].sym.ir.inlineSize;
    splice(fn, b, at);
    changed = true;
  }
  return changed;
}

/** Memory is small, so copies are made only if they cost no more than the call itself, or a little more inside loops. */
function wanted(call, fn, callCounts, size) {
  const callee = call.sym.ir;
  if (!callee?.ready || callee === fn || callee.noInline) return false;
  const callCost = call.args.length + 2, depth = call.block.loop?.depth ?? 0;
  const limit = callCounts.get(call.sym) === 1 ? SINGLE_USE : callCost + PER_LOOP * Math.min(depth, 2);
  return callee.inlineSize <= limit && size + callee.inlineSize <= MAX_CALLER;
}

function splice(fn, b, at) {
  const call = b.ins[at], callee = call.sym.ir, map = new Map(), rest = new Block();
  rest.loop = b.loop;
  // Split the calling block; `rest` takes over everything after the call.
  rest.ins = b.ins.splice(at).slice(1);
  for (const i of rest.ins) i.block = rest;
  rest.succs = b.succs;
  for (const s of rest.succs) s.preds[s.preds.indexOf(b)] = rest;
  b.succs = [];

  callee.params.forEach((p, i) => map.set(p, call.args[i]));
  const slots = new Map(callee.slots.map(s => [s, Object.assign(new Slot(s.name, s.type, s.size, s.align), { escapes: s.escapes, inlined: s.inlined ?? callee.name })]));
  fn.slots.push(...slots.values());
  const variables = new Map();
  const variable = v => {
    if (!variables.has(v)) variables.set(v, { ...v, inlined: v.inlined ?? callee.name });
    return variables.get(v);
  };
  const blocks = new Map(callee.blocks.map(old => [old, new Block()]));
  const operand = v => {
    v = val(v);
    if (v.op === 'faddr') return faddr(slots.get(v.sym), v.imm);
    if (isLeaf(v)) return v;
    if (!map.has(v)) map.set(v, new Ins(v.op, [], v.pos));
    return map.get(v);
  };
  const copy = (i, block) => {
    const c = operand(i);
    const { op, pos, imm, size, signed, vol, sym, cc, nsw, range, root } = i;
    return Object.assign(c, { op, pos, imm, size, signed, vol, cc, nsw, range, block, args: i.args.map(operand),
      root: root && operand(root), sym: op === 'dbg' ? variable(sym) : sym });
  };
  const returned = [], order = [];
  for (const [old, block] of blocks) {
    block.loop = b.loop;
    order.push(block);
    block.phis = old.phis.map(i => copy(i, block));
    for (const i of old.ins) {
      if (i.op === 'param') continue;
      if (i.op !== 'ret') { block.ins.push(copy(i, block)); continue; }
      const jmp = Object.assign(new Ins('jmp', [], i.pos), { block });
      block.ins.push(jmp);
      link(block, rest);
      returned.push(i.args[0] && operand(i.args[0]));
    }
    if (old.succs.length) block.succs = old.succs.map(s => blocks.get(s));
    block.preds = old.preds.map(p => blocks.get(p));
  }
  b.ins.push(Object.assign(new Ins('jmp', [], call.pos), { block: b }));
  link(b, blocks.get(callee.blocks[0]));
  if (returned[0]) {
    const result = Object.assign(new Ins('phi', returned, call.pos), { block: rest });
    rest.phis.push(result);
    call.fwd = result;
  }
  fn.blocks.splice(fn.blocks.indexOf(b) + 1, 0, ...order, rest);
}
