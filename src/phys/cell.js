// The one standard cell: a CMOS NAND2 on a 4 x 8 track grid. Two PMOS in parallel pull the output up,
// two NMOS in series pull it down. Rectangles are [layer, x0, y0, x1, y1] in tracks.
export const LAYERS = ['ndiff', 'pdiff', 'poly', 'contact', 'm1', 'via1', 'm2', 'via2', 'm3', 'via3', 'm4', 'via4', 'm5', 'nwell'];
export const L = Object.fromEntries(LAYERS.map((name, i) => [name, i]));
export const PINS = { A: { x: 0, y: [2, 5] }, B: { x: 2, y: [1, 4] }, Y: { x: 3, y: [1, 5] } };

const contact = (x, y) => [L.contact, x - 0.15, y - 0.15, x + 0.15, y + 0.15];
export const NAND = [
  [L.nwell, 0, 4.3, 4, 8],
  [L.ndiff, 0.2, 1.1, 3.8, 2.3],
  [L.pdiff, 0.2, 5.2, 3.8, 6.9],
  [L.poly, 1.1, 0.8, 1.4, 7.2], [L.poly, 0.25, 3.25, 1.4, 3.75], // A
  [L.poly, 2.6, 0.8, 2.9, 7.2], [L.poly, 2.25, 3.25, 2.9, 3.75], // B
  contact(0.5, 1.5), contact(3.5, 1.5),                         // ground, output
  contact(0.5, 6.5), contact(2, 5.5), contact(3.5, 6.5),        // supply, output, supply
  contact(0.5, 3.5), contact(2.5, 3.5),                         // gates A and B
  [L.m1, 0.25, 0, 0.75, 1.75],                                  // ground stub
  [L.m1, 0.25, 6.25, 0.75, 8], [L.m1, 3.25, 6.25, 3.75, 8],     // supply stubs
  [L.m1, 0.25, 2.25, 0.75, 5.75],                               // pin A
  [L.m1, 2.25, 1.25, 2.75, 4.75],                               // pin B
  [L.m1, 3.25, 1.25, 3.75, 5.75], [L.m1, 1.75, 5.25, 3.75, 5.75], // pin Y
];
export const RAIL = 0.4, HALF = 0.25; // half widths of power rails and signal wires

// Every other row is upside down so that neighbouring rows share a power rail
export const placeRect = ([layer, x0, y0, x1, y1], ox, oy, flipped) =>
  flipped ? [layer, ox + x0, oy + 8 - y1, ox + x1, oy + 8 - y0] : [layer, ox + x0, oy + y0, ox + x1, oy + y1];
