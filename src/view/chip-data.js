// Unpacks assets/chip.bin.gz and answers geometric questions about the die.
import { cellOrigin, padRect } from '../phys/layout.js';
import { COLS, MARGIN, SLOT_W, SLOT_H, ROWS } from '../phys/floorplan.js';
import { PINS } from '../phys/cell.js';
import { DIE, MEM } from './world.js';

export class ChipData {
  constructor(bytes, phys, plan) {
    this.phys = phys;
    this.pads = plan.pads;
    const counts = new Uint32Array(bytes, 0, 9);
    let at = 36;
    const column = n => { const c = new Uint16Array(bytes.slice(at, at + 2 * n)); at += 2 * n; return c; };
    const sum = (a, b) => counts.subarray(a, b).reduce((x, y) => x + y, 0);
    const wires = sum(1, 5), vias = sum(5, 9), all = wires + vias;
    this.slots = column(counts[0]);
    this.net = column(all);
    const x = column(all), y = column(all), len = column(wires);
    this.gateAt = new Int32Array(COLS * ROWS).fill(-1);
    this.slots.forEach((s, g) => { this.gateAt[s] = g; });

    // Rectangles by drawing layer: wires on metal 2..5, vias 1..4, then the bus to memory
    this.layers = [];
    const rects = [];
    let i = 0;
    for (let l = 1; l <= 4; l++) {
      const first = rects.length / 5;
      for (let k = 0; k < counts[l]; k++, i++) {
        const h = l % 2 === 1;
        rects.push(x[i] + 0.25, y[i] + 0.25, x[i] + 0.75 + (h ? len[i] : 0), y[i] + 0.75 + (h ? 0 : len[i]), this.net[i]);
      }
      if (l === 2) for (const p of plan.pads) { const [, ...r] = padRect(p); rects.push(...r, p.net); }
      this.layers.push({ kind: `m${l + 1}`, first, count: rects.length / 5 - first });
    }
    for (let l = 0; l < 4; l++) {
      const first = rects.length / 5;
      for (let k = 0; k < counts[5 + l]; k++, i++) rects.push(x[i] + 0.3, y[i] + 0.3, x[i] + 0.7, y[i] + 0.7, this.net[i]);
      this.layers.push({ kind: `via${l + 1}`, first, count: counts[5 + l] });
    }
    const first = rects.length / 5;
    rects.push(...busRects(plan.pads));
    this.layers.push({ kind: 'bus', first, count: rects.length / 5 - first });
    this.rects = new Float32Array(rects);
  }

  gate(x, y) { // gate under a world point
    const cx = Math.floor((x - MARGIN) / SLOT_W), cy = Math.floor((y - MARGIN) / SLOT_H);
    return cx < 0 || cy < 0 || cx >= COLS || cy >= ROWS ? -1 : this.gateAt[cy * COLS + cx];
  }
  gateRect(g) { const o = cellOrigin(this.slots[g]); return { x: o.x, y: o.y, w: SLOT_W, h: SLOT_H, flipped: o.flipped }; }
  pinAt(g, pin) {
    const r = this.gateRect(g), { x, y: [a, b] } = PINS[pin], y = (a + b + 1) / 2;
    return [r.x + x + 0.5, r.y + (r.flipped ? 8 - y : y)];
  }
  // Net of the uppermost wire at a point, among the first `layers` metal layers
  wire(x, y, slack = 0, layers = 4) {
    this.index ??= this.buildIndex();
    let best = -1, bestLayer = -1;
    for (const i of this.index.get((y >> 4) * 1024 + (x >> 4)) ?? []) {
      const r = this.rects, o = 5 * i;
      if (x < r[o] - slack || y < r[o + 1] - slack || x > r[o + 2] + slack || y > r[o + 3] + slack) continue;
      const l = this.layers.findIndex(l => i >= l.first && i < l.first + l.count);
      if (l < layers && l > bestLayer) { best = r[o + 4]; bestLayer = l; }
    }
    return best;
  }
  buildIndex() {
    const index = new Map(), r = this.rects, last = this.layers[3].first + this.layers[3].count;
    for (let i = 0; i < last; i++) for (let ty = r[5 * i + 1] >> 4; ty <= r[5 * i + 3] >> 4; ty++) for (let tx = r[5 * i] >> 4; tx <= r[5 * i + 2] >> 4; tx++) {
      const k = ty * 1024 + tx;
      index.has(k) ? index.get(k).push(i) : index.set(k, [i]);
    }
    return index;
  }
}

// The off-chip bus: every pin runs to the memory beside the die, nested so that no two lines cross
function busRects(pads) {
  const out = [], P = 3, w = 0.5;
  for (const top of [true, false]) {
    const side = pads.filter(p => (p.y === 0) === top);
    side.forEach((p, i) => {
      const k = side.length - i, dir = top ? -1 : 1;
      const x = p.x + 0.5, edge = top ? -8 : DIE.h + 8, y1 = edge + dir * (14 + k * P), x2 = DIE.w + 34 + k * P;
      const y2 = top ? DIE.h / 2 - 12 - k * P * 1.6 : DIE.h / 2 + 12 + k * P * 1.6;
      const h = (xa, xb, y) => out.push(Math.min(xa, xb) - w, y - w, Math.max(xa, xb) + w, y + w, p.net);
      const v = (ya, yb, x) => out.push(x - w, Math.min(ya, yb) - w, x + w, Math.max(ya, yb) + w, p.net);
      out.push(x - 3, edge - 3, x + 3, edge + 3, p.net);
      v(edge, y1, x); h(x, x2, y1); v(y1, y2, x2); h(x2, MEM.x - 4, y2);
    });
  }
  return out;
}
