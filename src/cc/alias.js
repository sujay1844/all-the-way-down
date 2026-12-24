// What a pointer may point to. Each address is traced through additions to a root: a global, a stack slot, or a fixed
// machine address (framebuffer, palette, devices). Objects whose address never "escapes" into memory, a call or a phi
// cannot be reached through pointers of unknown origin.
import { isLeaf } from './ir.js';

const FIXED = { fixed: true }; // stands for every address at or above the framebuffer

export function rootOf(v) {
  for (let depth = 0; depth < 12; depth++) {
    while (v.fwd) v = v.fwd;
    if (v.root) v = v.root;
    if (v.op === 'gaddr' || v.op === 'faddr') return v.sym;
    if (v.op === 'const') return v.imm >= 0xb000 && v.imm < 0x20000 ? FIXED : null;
    if (v.op === 'sub') { v = v.args[0]; continue; }
    if (v.op !== 'add') return null;
    const right = v.args[1].op === 'add' || isLeaf(v.args[1]) || v.args[1].root || v.args[1].fwd ? rootOf(v.args[1]) : null;
    if (right && right !== FIXED) return right;
    const left = rootOf(v.args[0]);
    return left ?? right;
  }
  return null;
}

/** Record objects whose address is used for anything but addressing, arithmetic and comparison. */
export function markEscapes(fn) {
  const escape = v => { const root = rootOf(v); if (root && root !== FIXED) root.escapes = true; };
  for (const b of fn.blocks) {
    for (const phi of b.phis) if (!phi.root) phi.args.forEach(escape);
    for (const i of b.ins) {
      if (i.op === 'store') escape(i.args[1]);
      else if (!['load', 'add', 'sub', 'br', 'seq', 'sne', 'sltu', 'slt', 'dbg'].includes(i.op)) i.args.forEach(escape);
    }
  }
}

/** A memory reference: `base` value plus constant `off`, its root, and `exact` offset within the root if known. */
export function refOf(i) {
  const base = i.args[0], root = rootOf(base);
  return { base, off: i.imm, size: i.size, root, exact: isLeaf(base) ? base.imm + i.imm : null };
}

const disjoint = (a, aSize, b, bSize) => a + aSize <= b || b + bSize <= a;

export function mayAlias(a, b) {
  if (a.base === b.base) return !disjoint(a.off, a.size, b.off, b.size);
  if (a.root && b.root) {
    if (a.root !== b.root) return false;
    return a.exact === null || b.exact === null || !disjoint(a.exact, a.size, b.exact, b.size);
  }
  const known = a.root ?? b.root;
  return !known || known === FIXED || !!known.escapes;
}

/** Effects of calling a function on memory: which globals it may store to, and whether it stores through other pointers. */
export const UNKNOWN_EFFECTS = { stores: new Set(), anywhere: true, pure: false };

export function summarize(fn) {
  const effects = { stores: new Set(), anywhere: false };
  for (const b of fn.blocks) for (const i of b.ins) {
    if (i.op === 'store') {
      const root = rootOf(i.args[0]);
      if (root?.kind) effects.stores.add(root);
      else if (!root || root === FIXED) effects.anywhere = true;
    } else if (i.op === 'call') {
      const inner = i.sym.effects ?? UNKNOWN_EFFECTS;
      if (inner === UNKNOWN_EFFECTS) effects.everything = true;
      if (inner.everything) effects.everything = true;
      effects.anywhere ||= inner.anywhere;
      for (const g of inner.stores) effects.stores.add(g);
    }
  }
  return effects;
}

export function callClobbers(call, ref) {
  const effects = call.sym.effects ?? UNKNOWN_EFFECTS, { root } = ref;
  if (root?.kind) return effects === UNKNOWN_EFFECTS || effects.everything || effects.stores.has(root) || (effects.anywhere && !!root.escapes);
  if (root && root !== FIXED) return root.escapes; // a stack slot of ours
  return effects === UNKNOWN_EFFECTS || effects.everything || effects.anywhere || (!root && effects.stores.size > 0);
}

/** May `i` (a store or call) change what is at `ref`? */
export const clobbers = (i, ref) => i.op === 'call' ? callClobbers(i, ref) : mayAlias(refOf(i), ref);

export const isConstant = ref => {
  let type = ref.root?.kind && ref.root.type;
  while (type && type.kind === 'array') type = type.of;
  return !!type && !!type.const;
};
