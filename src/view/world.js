// Where everything is. One flat world, measured in routing tracks (0.4 micrometres), from a hand-held
// console 10 cm wide down to the 0.12 micrometre gate of a transistor.
import { COLS, ROWS, SLOT_W, SLOT_H, MARGIN } from '../phys/floorplan.js';

export const MICRON = 0.4; // one track
export const DIE = { x: 0, y: 0, w: COLS * SLOT_W + 2 * MARGIN, h: ROWS * SLOT_H + 2 * MARGIN };

// Memory: 160 bytes to a row, like the screen, so the framebuffer shows up as the picture. The
// first row starts 64 bytes in, which puts the screen's left edge at the left. A byte is 4 x 2 bits.
export const BIT = 1.5, MEM_COLS = 160, MEM_SHIFT = 64, MEM_ROWS = Math.ceil((65536 + MEM_SHIFT) / MEM_COLS);
export const MEM = { x: DIE.w + 360, y: DIE.h / 2 - MEM_ROWS * BIT, w: MEM_COLS * 4 * BIT, h: MEM_ROWS * 2 * BIT };
export const byteRect = a => ({ x: MEM.x + ((a + MEM_SHIFT) % MEM_COLS) * 4 * BIT, y: MEM.y + Math.floor((a + MEM_SHIFT) / MEM_COLS) * 2 * BIT, w: 4 * BIT, h: 2 * BIT });
export const byteAt = (x, y) => Math.floor((y - MEM.y) / (2 * BIT)) * MEM_COLS + Math.floor((x - MEM.x) / (4 * BIT)) - MEM_SHIFT;

export const CHIP = { x: (MEM.x + MEM.w) / 2, y: DIE.h / 2 }; // centre of the package
export const PACKAGE = { x: CHIP.x - 5200, y: CHIP.y - 3600, w: 10400, h: 7200 };
export const CAVITY = { x: CHIP.x - 1530, y: CHIP.y - 930, w: 3060, h: 1860 };

const at = (x, y, w, h) => ({ x: CHIP.x + x, y: CHIP.y + y, w, h });
export const DEVICE = at(-125000, -114000, 250000, 134000);
export const SCREEN = at(-60000, -106000, 120000, 90000);
export const WINDOW = at(-44000, -9500, 88000, 21000);
export const PIXEL = SCREEN.w / 160;
export const BUTTONS = [ // bit in the KEYS register
  { bit: 0, label: 'left', x: -105000, y: -61000 }, { bit: 1, label: 'right', x: -77000, y: -61000 },
  { bit: 2, label: 'up', x: -91000, y: -75000 }, { bit: 3, label: 'down', x: -91000, y: -47000 },
  { bit: 4, label: 'A', x: 105000, y: -70000, round: true }, { bit: 5, label: 'B', x: 82000, y: -52000, round: true },
  { bit: 6, label: 'start', x: 92000, y: -16000, pill: true },
].map(b => ({ ...b, x: CHIP.x + b.x, y: CHIP.y + b.y }));
export const inside = (r, x, y) => x >= r.x && y >= r.y && x <= r.x + r.w && y <= r.y + r.h;
export const centre = r => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
