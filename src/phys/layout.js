// Reads the router's output and turns it into plain rectangles: the "mask set" of the chip.
import { L, NAND, RAIL, HALF, placeRect } from './cell.js';
import { COLS, ROWS, MARGIN, SLOT_W, SLOT_H } from './floorplan.js';

export function readLayout(buffer) {
  const u = new Uint32Array(buffer), [cells, wires, vias] = u;
  let at = 4;
  const slots = u.subarray(at, (at += cells)), W = u.subarray(at, (at += 4 * wires)), V = u.subarray(at, (at += 3 * vias));
  const point = v => [v & 0xffff, v >>> 16];
  return {
    slots,
    wires: Array.from({ length: wires }, (_, i) => ({ net: W[4 * i], layer: W[4 * i + 1], from: point(W[4 * i + 2]), to: point(W[4 * i + 3]) })),
    vias: Array.from({ length: vias }, (_, i) => ({ net: V[3 * i], layer: V[3 * i + 1], at: point(V[3 * i + 2]) })),
  };
}
export const cellOrigin = slot => ({ x: MARGIN + (slot % COLS) * SLOT_W, y: MARGIN + Math.floor(slot / COLS) * SLOT_H, flipped: Math.floor(slot / COLS) % 2 === 1 });

const METAL = [L.m1, L.m2, L.m3, L.m4, L.m5], VIA = [L.via1, L.via2, L.via3, L.via4];
const width = COLS * SLOT_W + 2 * MARGIN, height = ROWS * SLOT_H + 2 * MARGIN;

// Power: rails between rows alternate ground, supply; ground is joined on the left, supply on the right
export function powerRects() {
  const rects = [];
  for (let r = 0; r <= ROWS; r++) {
    const y = MARGIN + r * SLOT_H, ground = r % 2 === 0;
    rects.push([L.m1, ground ? 1 : MARGIN - 1, y - RAIL, ground ? width - MARGIN + 1 : width - 1, y + RAIL]);
  }
  rects.push([L.m1, 1, MARGIN - RAIL, 4, height - MARGIN + RAIL], [L.m1, width - 4, MARGIN - RAIL, width - 1, height - MARGIN + RAIL]);
  return rects;
}
export const powerLabels = [{ name: 'gnd', layer: L.m1, x: 2, y: height / 2 }, { name: 'vdd', layer: L.m1, x: width - 2, y: height / 2 }];
export const padRect = p => (p.y === 0 ? [L.m3, p.x + 0.25, -8, p.x + 0.75, 0.75] : [L.m3, p.x + 0.25, height - 0.75, p.x + 0.75, height + 8]);

// All shapes, with nothing to say which net or gate they belong to
export function* maskShapes(layout, pads) {
  for (const slot of layout.slots) {
    const { x, y, flipped } = cellOrigin(slot);
    for (const r of NAND) yield placeRect(r, x, y, flipped);
  }
  yield* powerRects();
  for (const p of pads) yield padRect(p);
  for (const { layer, from, to } of layout.wires) yield [METAL[layer], from[0] + 0.5 - HALF, from[1] + 0.5 - HALF, to[0] + 0.5 + HALF, to[1] + 0.5 + HALF];
  for (const { layer, at: [x, y] } of layout.vias) {
    const pad = [x + 0.5 - HALF, y + 0.5 - HALF, x + 0.5 + HALF, y + 0.5 + HALF];
    yield [METAL[layer], ...pad];
    yield [METAL[layer + 1], ...pad];
    yield [VIA[layer], x + 0.35, y + 0.35, x + 0.65, y + 0.65];
  }
}
