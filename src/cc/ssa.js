// Promote stack slots to SSA values. A slot is split into the pieces at which it is accessed (a scalar, or the fields of a
// struct); if every access is a plain load or store at a constant offset, each piece becomes an ordinary value.
import { Ins, analyse, constant, val } from './ir.js';
import { INT } from './types.js';

export function promote(fn) {
  analyse(fn);
  const pieces = findPieces(fn);
  if (!pieces.size) return;

  // First pass: resolve loads against earlier stores in the same block. The rest read the value on entry to the block.
  const pending = [];
  for (const b of fn.blocks) {
    const current = b.values = new Map(), out = [];
    b.entry = new Map();
    for (const i of b.ins) {
      const piece = (i.op === 'load' || i.op === 'store') && pieces.get(i.args[0].sym)?.get(i.args[0].imm + i.imm);
      if (!piece) { out.push(i); continue; }
      if (i.op === 'load') {
        const known = current.get(piece);
        if (known) i.fwd = known; else pending.push([i, b, piece]);
        continue;
      }
      let v = i.args[1];
      if (piece.size < 4) {
        v = Object.assign(new Ins('ext', [v], i.pos), { size: piece.size, signed: piece.signed, block: b });
        out.push(v);
      }
      current.set(piece, v);
      if (piece.name) out.push(marker(piece, v, i.pos, b));
    }
    b.ins = out;
  }

  const atEnd = (b, piece) => b.values.get(piece) ?? atEntry(b, piece);
  const atEntry = (b, piece) => {
    const known = b.entry.get(piece);
    if (known) return known;
    if (!b.preds.length) return constant(0); // read before any assignment
    if (b.preds.length === 1) {
      const v = atEnd(b.preds[0], piece);
      b.entry.set(piece, v);
      return v;
    }
    const phi = new Ins('phi', [], b.ins[0].pos);
    phi.block = b;
    b.entry.set(piece, phi);
    b.phis.push(phi);
    if (piece.name) b.ins.unshift(marker(piece, phi, phi.pos, b));
    phi.args = b.preds.map(p => atEnd(p, piece));
    return phi;
  };
  for (const [load, b, piece] of pending) load.fwd = atEntry(b, piece);
  for (const b of fn.blocks) {
    b.values = b.entry = undefined;
    for (const i of b.phis) i.args = i.args.map(val);
    for (const i of b.ins) for (let k = 0; k < i.args.length; k++) i.args[k] = val(i.args[k]);
    // A pointer to a variable that no longer has an address points nowhere.
    for (const i of b.ins) if (i.op === 'dbg' && i.args[0]?.op === 'faddr' && pieces.has(i.args[0].sym)) i.args = [];
  }
  fn.slots = fn.slots.filter(s => !pieces.has(s));
}

const marker = (variable, v, pos, block) => Object.assign(new Ins('dbg', [v], pos), { sym: variable, block });

/** slot -> offset -> { name, type, size, signed } for every slot that can be promoted. */
function findPieces(fn) {
  const pieces = new Map(fn.slots.map(s => [s, new Map()]));
  const reject = v => { if (v.op === 'faddr') pieces.delete(v.sym); };
  for (const b of fn.blocks) {
    for (const phi of b.phis) phi.args.forEach(reject);
    for (const i of b.ins) {
      if (i.op === 'dbg') continue;
      const memory = (i.op === 'load' || i.op === 'store') && i.args[0].op === 'faddr';
      for (let k = memory ? 1 : 0; k < i.args.length; k++) reject(i.args[k]);
      const found = memory && pieces.get(i.args[0].sym);
      if (!found) continue;
      const off = i.args[0].imm + i.imm, piece = found.get(off);
      if (!piece) found.set(off, { ...fieldAt(i.args[0].sym, off), size: i.size, signed: i.signed, vol: i.vol });
      else if (piece.size !== i.size || (piece.signed !== i.signed && i.size < 4)) pieces.delete(i.args[0].sym);
      if (i.vol) pieces.delete(i.args[0].sym);
    }
  }
  for (const [slot, found] of pieces) {
    const sorted = [...found].sort((a, b) => a[0] - b[0]);
    if (sorted.some(([off, p], k) => off < 0 || off + p.size > (sorted[k + 1]?.[0] ?? slot.size))) pieces.delete(slot);
  }
  return pieces;
}

/** Source-level name and type of the scalar at an offset in a slot, such as `pos.x` or `v[2]`. */
function fieldAt(slot, off) {
  let { name, type } = slot;
  if (!name) return { name: null, type: INT };
  for (; ;) {
    if (type.kind === 'struct') {
      const field = [...type.fields.values()].findLast(f => f.off <= off);
      name += '.' + field.name; type = field.type; off -= field.off;
    } else if (type.kind === 'array') {
      const k = Math.floor(off / type.of.size);
      name += `[${k}]`; off -= k * type.of.size; type = type.of;
    } else return { name, type, inlined: slot.inlined };
  }
}
