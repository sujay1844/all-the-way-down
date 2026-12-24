// Decides where on the die each part of the CPU may go. The annealer then places every gate inside its
// allowed rectangle. Bit positions line up in columns, so a register is a row you can read off the die.
export const COLS = 320, ROWS = 124, SLOT_W = 4, SLOT_H = 8, MARGIN = 8;
export const REG = { x: 0, w: 128 }, CORE = { x: 128, w: 64 }, MUL = { x: 192, w: 128 };

// Core blocks from top to bottom
const STACK = ['pc', 'decode', 'immediate', 'alu/operand', 'alu/adder', 'alu/logic', 'alu/shifter', 'load store', 'writeback'];
const family = name => STACK.find(s => name === s || name.startsWith(s + '/'));

export function floorplan(p) {
  const size = new Map(), groupSize = new Map(), mulGroups = [];
  const names = p.block.map(b => p.blocks[b]);
  names.forEach((name, g) => {
    groupSize.set(p.group[g], (groupSize.get(p.group[g]) ?? 0) + 1);
    const f = family(name);
    if (f) size.set(f, (size.get(f) ?? 0) + 1);
    else if (name === 'multiplier' && !mulGroups.includes(p.group[g])) mulGroups.push(p.group[g]);
  });
  const total = [...size.values()].reduce((a, b) => a + b, 0), bands = new Map();
  let y = 0;
  for (const f of STACK) { const h = size.get(f) / total * ROWS; bands.set(f, [y, y + h]); y += h; }
  mulGroups.sort((a, b) => a - b);
  // Row bands in the multiplier are proportional to the number of gates before each group
  const mulCount = names.filter(n => n === 'multiplier').length, start = new Map();
  let seen = 0;
  for (const m of mulGroups) { start.set(m, seen / mulCount * ROWS); seen += groupSize.get(m); }

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v)));
  const rect = (x0, x1, y0, y1, box) => [clamp(x0, box.x, box.x + box.w - 1), clamp(x1, box.x, box.x + box.w - 1), clamp(y0, 0, ROWS - 1), clamp(y1, 0, ROWS - 1)];
  const allowed = names.map((name, g) => {
    const lane = p.lane[g], wide = groupSize.get(p.group[g]) >= 8;
    if (name.startsWith('registers')) {
      const column = REG.w - 4 * (lane + 1), reg = /\/x(\d+)$/.exec(name);
      if (reg) { const r = 4 * (reg[1] - 1); return wide ? rect(column, column + 3, r, r + 3, REG) : rect(56, 72, r, r + 3, REG); }
      if (name.endsWith('enable')) return rect(REG.w - 24, REG.w - 1, 4 * (lane - 1), 4 * lane + 3, REG);
      if (name.endsWith('write latch')) return wide ? rect(column, column + 3, 0, ROWS, REG) : rect(0, REG.w, 0, ROWS, REG);
      return wide ? rect(column - 1, column + 4, 0, ROWS, REG) : rect(0, REG.w, 0, ROWS, REG);
    }
    if (name === 'multiplier') {
      const x = MUL.x + 4 * lane, y = start.get(p.group[g]) ?? ROWS / 2;
      return wide ? rect(x - 2, x + 5, y - 5, y + 6, MUL) : rect(MUL.x, MUL.x + MUL.w, y - 12, y + 12, MUL);
    }
    const [y0, y1] = bands.get(family(name));
    return rect(CORE.x, CORE.x + CORE.w, y0 - 3, y1 + 3, CORE);
  });

  // Pins sit on the top and bottom edges, in the routing grid's coordinates, on the first vertical layer
  const width = COLS * SLOT_W + 2 * MARGIN, height = ROWS * SLOT_H + 2 * MARGIN;
  const spread = (names, y) => {
    const bits = names.flatMap(name => p.pins[name].bits.map((net, bit) => ({ name, bit, net }))).filter(b => b.net > 1);
    return bits.map((b, i) => ({ ...b, x: Math.round((i + 0.5) / bits.length * (width - 40)) + 20, y }));
  };
  const pads = [...spread(['iaddr', 'clk', 'rst', 'halt', 'idata'], 0), ...spread(['daddr', 'dwdata', 'wmask', 'drdata'], height - 1)];
  return { allowed, pads, width, height, bands: [...bands] };
}
