// Damage: wires of the finished chip held at 0 or 1, expressed as a change to the design it was made from,
// so that the fast simulator can be rebuilt with the damage in it.

// Returns the damaged design, or null if a held wire is inside a latch or the clock, which it cannot express.
export function damage(net, phys, holds) {
  const a = [...net.a], b = [...net.b], fixed = new Map(), pins = { a, b };
  // Wires added by the layout (copies of busy signals) reach some of the gates that read the original
  const spread = (wire, v) => {
    if (wire < net.nets) { fixed.set(wire, v); return wire !== net.pins.clk.bits[0]; }
    for (let g = 0; g < phys.a.length; g++) {
      if (phys.a[g] !== wire && phys.b[g] !== wire) continue;
      if (g < a.length) { for (const pin of ['a', 'b']) if (phys[pin][g] === wire) pins[pin][g] = v; continue; }
      if (phys.a[g] !== phys.b[g]) return false;
      if (!holds.has(phys.out[g]) && !spread(phys.out[g], 1 ^ v)) return false;
    }
    return true;
  };
  for (const [wire, v] of holds) if (!spread(wire, v)) return null;
  const fix = bits => bits.map(n => fixed.get(n) ?? n);
  return {
    ...net, a: fix(a), b: fix(b),
    pins: Object.fromEntries(Object.entries(net.pins).map(([k, p]) => [k, p.dir === 'out' ? { ...p, bits: fix(p.bits) } : p])),
    regs: net.regs.map(r => ({ ...r, en: fix(r.en), d: r.d.map((n, i) => fixed.get(r.q[i]) ?? fixed.get(n) ?? n) })),
  };
}
