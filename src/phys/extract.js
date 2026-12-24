// Recovers a circuit from bare shapes. Input: rectangles on layers, and a few labelled points (the pins).
// It has no access to the netlist, the placement or net names. Also checks spacing rules on the way.
import { L } from './cell.js';

const UNIT = 20;    // integer grid: 1/20 of a track
const TILE = 160;   // spatial hash: 8 tracks
const SPACING = { [L.ndiff]: 0.4, [L.pdiff]: 0.4, [L.poly]: 0.5, [L.m1]: 0.45, [L.m2]: 0.5, [L.m3]: 0.5, [L.m4]: 0.5, [L.m5]: 0.5 };
const JOINS = { [L.contact]: [L.m1, L.poly, L.ndiff, L.pdiff], [L.via1]: [L.m1, L.m2], [L.via2]: [L.m2, L.m3], [L.via3]: [L.m3, L.m4], [L.via4]: [L.m4, L.m5] };

class Shapes {
  constructor() { this.r = []; this.tiles = new Map(); }
  add(layer, x0, y0, x1, y1) {
    const id = this.r.length;
    this.r.push({ layer, x0, y0, x1, y1 });
    for (let ty = Math.floor(y0 / TILE); ty <= Math.floor(y1 / TILE); ty++) for (let tx = Math.floor(x0 / TILE); tx <= Math.floor(x1 / TILE); tx++) {
      const key = ((ty + 100) * 4096 + tx + 100) * 16 + layer, tile = this.tiles.get(key);
      if (tile) tile.push(id); else this.tiles.set(key, [id]);
    }
    return id;
  }
  // Calls f for shapes on a layer within `gap` of the box (may repeat)
  near(layer, { x0, y0, x1, y1 }, gap, f) {
    for (let ty = Math.floor((y0 - gap) / TILE); ty <= Math.floor((y1 + gap) / TILE); ty++) for (let tx = Math.floor((x0 - gap) / TILE); tx <= Math.floor((x1 + gap) / TILE); tx++) {
      const tile = this.tiles.get(((ty + 100) * 4096 + tx + 100) * 16 + layer);
      if (tile) for (const id of tile) { const s = this.r[id]; if (s.x0 <= x1 + gap && s.x1 >= x0 - gap && s.y0 <= y1 + gap && s.y1 >= y0 - gap) f(id, s); }
    }
  }
}

export function extract(rects, labels) {
  const shapes = new Shapes(), poly = new Shapes(), diffusion = [];
  for (const [layer, ...box] of rects) {
    const [x0, y0, x1, y1] = box.map(v => Math.round(v * UNIT));
    if (layer === L.nwell) continue;
    if (layer === L.ndiff || layer === L.pdiff) { diffusion.push({ layer, x0, y0, x1, y1 }); continue; }
    shapes.add(layer, x0, y0, x1, y1);
    if (layer === L.poly) poly.add(layer, x0, y0, x1, y1);
  }
  // A transistor is where polysilicon crosses diffusion; the diffusion is cut into source and drain there
  const channels = [];
  for (const d of diffusion) {
    const cuts = [];
    poly.near(L.poly, d, 0, (_, p) => { if (p.y0 <= d.y0 && p.y1 >= d.y1 && !cuts.some(c => c.x0 === p.x0)) cuts.push(p); });
    cuts.sort((a, b) => a.x0 - b.x0);
    let x = d.x0, left = -1;
    for (const c of [...cuts, { x0: d.x1, x1: null }]) {
      const id = shapes.add(d.layer, x, d.y0, c.x0, d.y1);
      if (left >= 0) Object.assign(channels.at(-1), { source: left, drain: id });
      left = id;
      if (c.x1 !== null) { channels.push({ p: d.layer === L.pdiff, gate: { x0: c.x0, x1: c.x1, y0: d.y0, y1: d.y1 } }); x = c.x1; }
    }
  }

  // Connectivity by union-find over touching shapes
  const parent = Int32Array.from(shapes.r.keys());
  const find = i => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const join = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[a] = b; };
  shapes.r.forEach((s, id) => {
    for (const layer of JOINS[s.layer] ?? [s.layer]) shapes.near(layer, s, 0, other => other !== id && join(id, other));
  });
  let violations = 0;
  shapes.r.forEach((s, id) => {
    const rule = SPACING[s.layer] * UNIT;
    if (rule) shapes.near(s.layer, s, rule - 1, (other, o) => {
      const dx = Math.max(o.x0 - s.x1, s.x0 - o.x1, 0), dy = Math.max(o.y0 - s.y1, s.y0 - o.y1, 0);
      if (other > id && find(id) !== find(other) && dx * dx + dy * dy < rule * rule && !sameDevice(s, o)) violations++;
    });
  });
  const number = new Map();
  const net = id => { const root = find(id); if (!number.has(root)) number.set(root, number.size); return number.get(root); };

  const named = {};
  for (const { name, layer, x, y } of labels) {
    const at = { x0: x * UNIT, x1: x * UNIT, y0: y * UNIT, y1: y * UNIT };
    shapes.near(layer, at, 0, id => { named[name] = net(id); });
    if (named[name] === undefined) throw new Error(`label ${name} touches nothing`);
  }
  const transistors = channels.map(c => {
    let gate = -1;
    shapes.near(L.poly, c.gate, 0, id => { gate = net(id); });
    return { p: c.p, gate, source: net(c.source), drain: net(c.drain) };
  });
  return { transistors, named, violations, shapes: shapes.r.length, nets: () => number.size };
}
// Source and drain of one transistor sit a channel apart by design
const sameDevice = (s, o) => (s.layer === L.ndiff || s.layer === L.pdiff) && s.y0 === o.y0 && Math.min(Math.abs(s.x1 - o.x0), Math.abs(o.x1 - s.x0)) === 6;

// Group transistors into gates (channel-connected through anything but the supplies) and find each gate's
// function by trying every input combination on its switches.
export function recogniseGates({ transistors, named: { vdd, gnd } }) {
  const parent = new Map();
  const find = i => { if (!parent.has(i)) parent.set(i, i); while (parent.get(i) !== i) i = parent.get(i); return i; };
  const supply = n => n === vdd || n === gnd;
  for (const t of transistors) if (!supply(t.source) && !supply(t.drain)) parent.set(find(t.source), find(t.drain));
  const parts = new Map();
  for (const t of transistors) {
    const key = find(supply(t.source) ? t.drain : t.source);
    if (!parts.has(key)) parts.set(key, []);
    parts.get(key).push(t);
  }
  const gates = { a: [], b: [], out: [] };
  for (const switches of parts.values()) {
    const inputs = [...new Set(switches.map(t => t.gate))], touches = p => new Set(switches.filter(t => t.p === p).flatMap(t => [t.source, t.drain]).filter(n => !supply(n)));
    const up = touches(true), outputs = [...touches(false)].filter(n => up.has(n));
    if (outputs.length !== 1 || inputs.length > 2 || switches.length !== 4) throw new Error(`unrecognised gate: ${JSON.stringify(switches)}`);
    for (let combo = 0; combo < 1 << inputs.length; combo++) {
      const high = new Set(inputs.filter((_, i) => (combo >> i) & 1));
      const on = switches.filter(t => high.has(t.gate) !== t.p);
      const reach = from => { const seen = new Set([from]); for (let k = 0; k < 4; k++) for (const t of on) { if (seen.has(t.source)) seen.add(t.drain); else if (seen.has(t.drain)) seen.add(t.source); } return seen.has(outputs[0]); };
      const [one, zero] = [reach(vdd), reach(gnd)];
      if (one === zero) throw new Error('output floats or is shorted');
      if (one === (high.size === inputs.length)) throw new Error('not a NAND');
    }
    gates.a.push(inputs[0]); gates.b.push(inputs[1] ?? inputs[0]); gates.out.push(outputs[0]);
  }
  return gates;
}
