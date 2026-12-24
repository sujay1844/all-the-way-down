// Loop optimisations: reassociation of address sums, loop-invariant code motion, and strength reduction of induction variables.
import { Ins, analyse, constant, dominates, isLeaf, isPure, preheader, val } from './ir.js';
import { rootOf, mayAlias, callClobbers, isConstant, refOf } from './alias.js';
import { small } from './opt.js';
import { range } from './range.js';

const isConst = v => v.op === 'const';
const inside = (loop, v) => !!v.block && loop.blocks.has(v.block);
const depthOf = v => v.block?.loop?.depth ?? 0;

function countUses(fn) {
  const uses = new Map();
  for (const b of fn.blocks) for (const list of [b.phis, b.ins]) for (const i of list) if (i.op !== 'dbg') for (const a of i.args) uses.set(a, (uses.get(a) ?? 0) + 1);
  return uses;
}

/** Order each sum so that what changes least is added first: the invariant part then moves out of the loop as a whole. */
export function reassociate(fn) {
  analyse(fn);
  const uses = countUses(fn);
  for (const b of fn.blocks) {
    if (!b.loop) continue;
    const out = [];
    const make = (op, x, y, pos) => { const i = Object.assign(new Ins(op, [x, y], pos), { block: b }); out.push(i); return i; };
    const inner = new Set(); // sums that are part of a larger one
    for (const i of b.ins) if (i.op === 'add' || i.op === 'sll') for (const a of i.args) if (a.op === 'add' && uses.get(a) === 1 && a.block === b) inner.add(a);
    for (const i of b.ins) {
      if (i.op !== 'add' || inner.has(i)) { out.push(i); continue; }
      const terms = [], collect = (v, shift) => {
        if (v === i || (v.op === 'add' && inner.has(v))) { collect(v.args[0], shift); collect(v.args[1], shift); return; }
        if (v.op === 'sll' && isConst(v.args[1]) && uses.get(v) === 1 && inner.has(v.args[0])) {
          const mark = terms.length;
          collect(v.args[0], shift + v.args[1].imm);
          // Distributing the shift pays only if a single changing term needs shifting.
          if (terms.slice(mark).filter(t => depthOf(t.v) === b.loop.depth).length > 1) { terms.length = mark; terms.push({ v, shift }); }
          return;
        }
        terms.push({ v, shift });
      };
      collect(i, 0);
      const rank = t => isConst(t.v) && small(t.v.imm) ? 99 : depthOf(t.v), ranks = terms.map(rank);
      if (terms.length < 3 || Math.min(...ranks) === Math.max(...ranks)) { out.push(i); continue; }
      const sorted = terms.map((t, k) => ({ ...t, r: ranks[k], k })).sort((x, y) => x.r - y.r || x.k - y.k);
      if (sorted.every((t, k) => t.k === k) && i.args[0].op === 'add') { out.push(i); continue; }
      const parts = sorted.map(({ v, shift }) => shift ? make('sll', v, constant(shift), i.pos) : v);
      const last = parts.pop();
      i.args = [parts.reduce((x, y) => make('add', x, y, i.pos)), last];
      i.nsw = false;
      out.push(i);
    }
    b.ins = out;
  }
}

/** Move invariant computations and loads to the outermost loop preheader they can go to. */
export function hoist(fn, moveLoads = true) {
  const rpo = analyse(fn), writes = new Map();
  if (!fn.loops.length) return;
  if (moveLoads) for (const loop of fn.loops) writes.set(loop, [...loop.blocks].flatMap(b => b.ins.filter(i => i.op === 'store' || i.op === 'call')).map(i => i.op === 'call' ? i : refOf(i)));
  for (const b of rpo) {
    if (!b.loop) continue;
    const kept = [];
    for (const i of b.ins) {
      const load = moveLoads && i.op === 'load' && !i.vol, ref = load && refOf(i);
      let target = null;
      if (load || isPure(i)) for (let loop = b.loop; loop; loop = loop.parent) {
        if (i.args.some(a => inside(loop, a))) break;
        // Division is a call in disguise: do not run it when the loop body might not have.
        if ((i.op === 'div' || i.op === 'divu') && !loop.latches.every(l => dominates(b, l))) break;
        if (load && !isConstant(ref) && (writes.get(loop).length > 60 || writes.get(loop).some(w => w.op ? callClobbers(w, ref) : mayAlias(w, ref)))) break;
        target = loop;
      }
      if (!target) { kept.push(i); continue; }
      const pre = preheader(fn, target);
      i.block = pre;
      pre.ins.splice(pre.ins.length - 1, 0, i);
    }
    b.ins = kept;
  }
}

/**
 * `while (n--)` tests the old value of n, which then has to live alongside the new one. Start such a counter one step
 * earlier and step it at the top of the loop instead, so that a single register serves both.
 */
export function shiftCounters(fn) {
  analyse(fn);
  const uses = countUses(fn);
  for (const loop of fn.loops) {
    if (loop.latches.length !== 1) continue;
    const { header } = loop, latch = loop.latches[0], back = header.preds.indexOf(latch);
    for (const iv of header.phis) {
      const next = iv.args[back];
      if (header.preds.length !== 2 || next.op !== 'add' || next.args[0] !== iv || !isConst(next.args[1]) || uses.get(next) !== 1 || !latch.end.args.includes(iv)) continue;
      const pre = preheader(fn, loop), start = Object.assign(new Ins('sub', [iv.args[1 - back], next.args[1]], next.pos), { block: pre });
      pre.ins.splice(pre.ins.length - 1, 0, start);
      for (const b of fn.blocks) for (const list of [b.phis, b.ins]) for (const i of list) if (i !== next) i.args = i.args.map(a => a === iv ? next : a);
      iv.args[1 - back] = start;
      iv.args[back] = next;
      next.nsw = false;
      next.block.ins.splice(next.block.ins.indexOf(next), 1);
      next.block = header;
      header.ins.unshift(next);
    }
  }
}

/** Turn `base + i * scale` addresses into pointers that step along with i, and drop i if only the exit test still needs it. */
export function reduceStrength(fn) {
  analyse(fn);
  let uses = countUses(fn);
  for (const loop of fn.loops) {
    if (loop.latches.length !== 1) continue;
    const { header } = loop, latch = loop.latches[0], back = header.preds.indexOf(latch);
    for (const iv of [...header.phis]) {
      const next = iv.args[back];
      if (header.preds.length !== 2 || next.op !== 'add' || next.args[0] !== iv || !isConst(next.args[1]) || !inside(loop, next)) continue;
      if (reduceVariable(fn, loop, iv, next, iv.args[1 - back], uses)) uses = countUses(fn);
    }
  }
}

function reduceVariable(fn, loop, iv, next, init, uses) {
  const { header } = loop, latch = loop.latches[0], step = next.args[1].imm;
  const scaleOf = v => v === iv ? 1 : inside(loop, v) && v.args[0] === iv && v.args.length === 2 && isConst(v.args[1])
    ? v.op === 'sll' ? 2 ** v.args[1].imm : v.op === 'mul' ? v.args[1].imm : 0 : 0;

  // Group the addresses by scale and base.
  const groups = new Map(), scaled = new Map();
  for (const b of loop.blocks) for (const i of b.ins) {
    const at = i.args[0];
    if ((i.op !== 'load' && i.op !== 'store') || at.op !== 'add' || !inside(loop, at)) continue;
    let [x, base] = at.args;
    if (inside(loop, base)) [x, base] = [base, x];
    const scale = scaleOf(x);
    if (!scale || inside(loop, base)) continue;
    const key = `${scale},${base.id}`, group = groups.get(key) ?? { scale, base, sites: [], sums: new Set(), always: false, pos: i.pos };
    group.sites.push(i); group.sums.add(at);
    group.always ||= dominates(at.block, latch);
    groups.set(key, group);
    if (x !== iv) scaled.set(x, (scaled.get(x) ?? new Set()).add(at));
  }
  if (!groups.size || [...groups.values()].some(g => !g.always)) return false;

  // Would the scaled index, and the counter itself, be dead afterwards?
  const sums = new Set([...groups.values()].flatMap(g => [...g.sums]));
  const sitesOf = sum => [...groups.values()].reduce((n, g) => n + g.sites.filter(s => s.args[0] === sum).length, 0);
  if ([...sums].some(s => uses.get(s) !== sitesOf(s))) return false;
  const deadScaled = [...scaled].filter(([x, by]) => uses.get(x) === by.size).length;
  const ivUses = uses.get(iv) - 1 - scaled.size - [...sums].filter(s => s.args.includes(iv)).length;
  const exit = deadScaled === scaled.size && ivUses === 0 ? exitTest(loop, next, init, step, uses) : null;
  if (deadScaled + (exit ? 1 : 0) + sums.size <= groups.size) return false;

  const pre = preheader(fn, loop), back = header.preds.indexOf(latch);
  const before = (op, a, b, pos) => {
    const i = Object.assign(new Ins(op, [a, b], pos), { block: pre });
    pre.ins.splice(pre.ins.length - 1, 0, i);
    return i;
  };
  const at = (base, v, scale, pos) => before('add', base, scale === 1 ? v : before('mul', v, constant(scale), pos), pos);
  let limit = null, pointerNext = null;
  for (const { scale, base, sites, pos } of groups.values()) {
    const p = Object.assign(new Ins('phi', [], pos), { block: header });
    p.root = leafOf(base);
    const bump = Object.assign(new Ins('add', [p, constant(step * scale)], next.pos), { block: next.block });
    p.args[back] = bump; p.args[1 - back] = at(base, val(iv.args[1 - back]), scale, pos);
    header.phis.push(p);
    next.block.ins.splice(next.block.ins.indexOf(next) + 1, 0, bump);
    for (const s of sites) s.args[0] = p;
    if (exit && !limit) { limit = at(base, exit.last, scale, exit.test.pos); pointerNext = bump; }
  }
  if (exit) Object.assign(exit.test, { cc: exit.test.cc === 'eq' || exit.leaveWhenTaken ? 'eq' : 'ne', args: [pointerNext, limit] });
  return true;
}

const leafOf = v => {
  v = val(v);
  if (v.root) return v.root;
  if (isLeaf(v)) return rootOf(v) ? v : null;
  if (v.op !== 'add') return null;
  return leafOf(v.args[1]) ?? leafOf(v.args[0]);
};

/** If the loop runs until the counter reaches a value known on entry, return { test, last }, so that `last` can be tested with !=. */
function exitTest(loop, next, init, step, uses) {
  const latch = loop.latches[0], test = latch.end;
  if (test.op !== 'br' || uses.get(next) !== 2 || test.args[0] !== next) return null;
  const n = test.args[1], leaveWhenTaken = !loop.blocks.has(latch.succs[0]);
  if (inside(loop, n)) return null;
  const cc = leaveWhenTaken ? { eq: 'ne', ne: 'eq', lt: 'ge', ge: 'lt', ltu: 'geu', geu: 'ltu' }[test.cc] : test.cc; // stay while cc
  if (cc === 'ne') return { test, last: n, leaveWhenTaken };
  if (cc !== 'lt' && cc !== 'ltu') return null;
  if (isConst(init) && isConst(n) && step > 0 && init.imm >= 0 && n.imm > init.imm) {
    return { test, last: constant(init.imm + Math.ceil((n.imm - init.imm) / step) * step), leaveWhenTaken };
  }
  return step === 1 && (cc === 'lt' && range(init)[1] < range(n)[0] || guarded(loop, cc, init, n)) ? { test, last: n, leaveWhenTaken } : null;
}

/** Is the loop only entered when `init cc n`? */
function guarded(loop, cc, init, n) {
  let b = loop.pre ?? loop.header.preds.find(p => !loop.blocks.has(p));
  for (let k = 0; k < 6 && b; k++) {
    if (b.preds.length !== 1) return false;
    const p = b.preds[0], e = p.end;
    if (e.op === 'br' && e.args[0] === init && e.args[1] === n && (p.succs[0] === b ? e.cc : { lt: 'ge', ge: 'lt', ltu: 'geu', geu: 'ltu' }[e.cc]) === cc) return true;
    b = p;
  }
  return false;
}
