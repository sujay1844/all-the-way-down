// Expands registers into NAND latches and distributes the clock, leaving nothing but NAND gates and pins.
//
//   D latch (4 NANDs): transparent while E is 1        master latches open while the clock is low,
//     n1 = nand(D, E)   Q  = nand(n1, Qn)              slave latches while it is high, so a register
//     n2 = nand(n1, E)  Qn = nand(n2, Q)               changes only just after a rising edge.
//
// All 31 general registers receive the same data word, so they share one row of master latches. Each
// write enable has a master latch of its own.
export function toPhysical(net) {
  const g = { a: [...net.a], b: [...net.b], out: [...net.out], group: [...net.group], lane: [...net.lane], block: [...net.block] };
  const p = { ...net, ...g, latches: [] };
  p.blocks = [...net.blocks];
  const block = name => { const i = p.blocks.indexOf(name); return i >= 0 ? i : p.blocks.push(name) - 1; };
  const add = (a, b, blk, group, lane, out = p.nets++) => {
    p.a.push(a); p.b.push(b); p.out.push(out); p.group.push(group); p.lane.push(lane); p.block.push(blk);
    return out;
  };
  const latch = (D, E, blk, q) => {
    const base = p.groups;
    p.groups += 4;
    return D.map((d, i) => {
      const e = Array.isArray(E) ? E[i] : E, Q = q ? q[i] : p.nets++, Qn = p.nets++;
      const n1 = add(d, e, blk, base, i), n2 = add(n1, e, blk, base + 1, i);
      add(n1, Qn, blk, base + 2, i, Q);
      add(n2, Q, blk, base + 3, i, Qn);
      p.latches.push({ q: Q, qn: Qn });
      return Q;
    });
  };
  const inv = (a, blk, lane = 0) => add(a, a, blk, p.groups++, lane);

  const clk = net.pins.clk.bits[0];
  const masters = new Map(); // data word -> master latch outputs
  for (const r of net.regs) {
    const home = net.blocks[r.block], blk = block(r.name === 'pc' ? 'pc/register' : `${home}/${r.name}`);
    const key = r.d.join();
    if (!masters.has(key)) {
      const mb = block(`${home}/write latch`);
      const halves = [r.d.slice(0, 16), r.d.slice(16)].map(d => latch(d, inv(clk, mb), mb));
      masters.set(key, halves.flat());
      halves.flat().forEach((q, i) => p.names.set(q, `${r.name === 'pc' ? 'pc' : 'x'} master[${i}]`));
    }
    let enable;
    if (r.en[0] === 1) enable = inv(inv(clk, blk), blk);
    else {
      const eb = block(`${home}/enable`), lane = +r.name.slice(1);
      const [held] = latch(r.en, inv(clk, eb, lane), eb);
      enable = inv(add(clk, held, eb, p.groups++, lane), eb, lane);
    }
    p.names.set(enable, `clock ${r.name}`);
    latch(masters.get(key), enable, blk, r.q);
  }
  delete p.regs; delete p.cache; delete p.gateOf; delete p.scope;
  return p;
}
