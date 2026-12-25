// The ladder of zoom levels, and a sentence or two on whatever is in the middle of the view.
import { DEVICE, SCREEN, CAVITY, DIE, MEM, PIXEL, inside, byteAt } from './world.js';
import { family, hex } from './labels.js';

const gateOf = (app, net) => app.phys.out.indexOf(net);
// A gate worth looking at: bit 0 of the ALU adder's sum
const star = app => app.star ??= app.chip.gateRect(gateOf(app, app.phys.pins.daddr.bits[2]));
const atStar = (app, dy, z) => app.cam.at(star(app).x + 2, star(app).y + dy, z);
const cpuFit = cam => cam.fit({ ...DIE, x: DIE.x - 190 * (cam.w > 1000), w: DIE.w + 190 * (cam.w > 1000) });
export const LEVELS = [
  { id: 'console', name: 'Console', from: () => 0, view: ({ cam }) => cam.fit(cam.w < cam.h ? { ...SCREEN, x: SCREEN.x - 3000, w: SCREEN.w + 6000 } : DEVICE, 0.98) },
  { id: 'screen', name: 'Screen', from: ({ cam }) => cam.fit(SCREEN).z * 0.85, view: ({ cam }) => cam.fit(SCREEN, 0.93) },
  { id: 'chip', name: 'Chip', from: () => 0.05, view: ({ cam }) => cam.fit(CAVITY, 0.94) },
  { id: 'cpu', name: 'Processor', from: ({ cam }) => cpuFit(cam).z * 0.8, view: ({ cam }) => cpuFit(cam) },
  { id: 'wires', name: 'Wires', from: () => 3, view: app => atStar(app, 4, 11) },
  { id: 'gate', name: 'NAND gate', from: () => 26, view: app => atStar(app, 4, Math.min(app.cam.free.w / 7, 58)) },
  { id: 'transistor', name: 'Transistor', from: () => 62, view: app => atStar(app, 4, Math.min(app.cam.free.w / 4.4, app.cam.free.h / 9)) },
];

const BLOCKS = {
  registers: ['Registers', 'Thirty-one numbers of 32 bits, one per row, the lowest bit on the right. Each bit is held by four NAND gates wired in a loop. Beside each row is what it holds right now. Click a bit to change it.'],
  multiplier: ['Multiplier', 'Long multiplication in hardware: 32 rows of adders, one for each bit. Each row finishes one digit of the answer and hands the rest down.'],
  pc: ['Program counter', 'Holds the address of the current instruction. Most of the time it just adds four. When a branch is taken it jumps.'],
  decode: ['Decoder', 'Looks at the seven lowest bits of the instruction and raises the control wires that tell the rest of the chip what to do.'],
  immediate: ['Immediates', 'Some instructions carry a number inside them, with its bits shuffled. This puts them back in order.'],
  'alu/operand': ['Second operand', 'Chooses between a register and a number inside the instruction.'],
  'alu/adder': ['Adder', 'Adds 32 bits in five steps instead of 32 by working out carries in pairs, then fours, then eights. Subtraction and memory addresses use it too.'],
  'alu/logic': ['Logic and compare', 'AND, OR, XOR, and the answer to "is this less than that?"'],
  'alu/shifter': ['Shifter', 'Five layers of switches that move a number by 16, 8, 4, 2 and 1 places.'],
  'load store': ['Load and store', 'Lines up bytes on their way to and from memory.'],
  writeback: ['Write back', 'Chooses which result goes back into the registers: a sum, a product, a loaded value or a return address.'],
};

export function describe(app) {
  const { cam, chip, phys, runner, pick } = app, { z } = cam, { x, y } = cam.focus, count = app.gates.toLocaleString('en-US');
  if (app.aim) return { title: 'Why is it that colour?', body: 'Click any pixel on the screen. The page walks backwards through the instructions that ran, to the line of code that drew it and to what caused it.', level: 'screen' };
  if (pick >= 0) {
    const g = gateOf(app, pick), users = phys.a.reduce((n, a, i) => n + (a === pick || phys.b[i] === pick), 0), v = runner.light[4 * pick];
    const name = phys.names.get(pick), where = g >= 0 ? (BLOCKS[family(phys.blocks[phys.block[g]])] ?? ['the chip'])[0].toLowerCase() : 'outside the chip';
    return { title: name ? `Wire: ${name}` : `Wire ${pick}`, body: `Driven from ${where}, read by ${users} gate input${users === 1 ? '' : 's'}. ${app.machine.chip.holds.has(pick) ? `Held at ${app.machine.chip.holds.get(pick)}, whatever its gate says.` : `Now ${v > 250 ? '1' : v < 5 ? '0' : 'changing'}.`}${app.tinker.holdable(pick) ? '' : ' It is part of the clock or the inside of a latch, which cannot be held here.'}` };
  }
  if (inside(SCREEN, x, y) && z * PIXEL > 30) return { title: 'A pixel', body: 'Red, green and blue strips. Their brightness comes from one byte of memory, looked up in a table of 256 colours.', level: 'screen' };
  if (z < 0.012) return z < LEVELS[1].from(app)
    ? { title: 'A game, and everything under it', body: `Press a key to play: arrows, Z and X, Enter. Then scroll into the little window. The chip in there is running the game: ${count} NAND gates, their logic worked out afresh on every clock.` }
    : { title: 'The screen', body: 'Arrows to move, Z for A, X for B, Enter for Start. The picture is 160 by 120 bytes of the memory on the chip below.' };
  if (inside(MEM, x, y)) {
    const a = byteAt(x, y), s = app.sections.find(s => a >= s.from && a < s.to);
    if (z > 9 && a >= 0 && a < 65536) return { title: `Address ${hex(a, 4)}`, body: `${s?.about ?? 'Unused.'} Each square is one bit, eight to a byte. Blue flashes are reads, red are writes.`, level: 'chip' };
    return { title: 'Memory', body: 'All 65,536 bytes, live. The lower part is the picture on the screen, because the screen is just memory. Program and variables are at the top. Blue flashes are reads, red are writes. (The memory is modelled as an array, not as gates.)', level: 'chip' };
  }
  if (z < cpuFit(cam).z * 0.8 || !inside(DIE, x, y)) return { title: 'The chip', body: 'The processor on the left, its memory on the right, and the wires between them. Zoom into the memory and you can find the game\u2019s picture in it.' };
  if (z > 26) {
    const g = chip.gate(x, y);
    if (g < 0) return { title: 'Bare silicon', body: 'An empty slot, left free so that wires could get through.' };
    const [a, b, o] = [phys.a[g], phys.b[g], phys.out[g]].map(n => (runner.light[4 * n] > 127 ? 1 : 0)), block = (BLOCKS[family(phys.blocks[phys.block[g]])] ?? ['the chip'])[0].toLowerCase();
    if (z > 62) return { title: 'Four transistors', body: `Two PMOS (orange) each connect the output to the supply when their input is 0. Two NMOS (green), one after the other, connect it to ground when both inputs are 1. Now A is ${a} and B is ${b}, so Y is ${o}. Charge moves only while Y changes. Click A or B to flip it.` };
    return { title: `NAND gate ${g.toLocaleString('en-US')} of ${count}`, body: `Its output is 0 only when both inputs are 1. This one is in the ${block}. The whole processor is this one shape, copied ${count} times and wired up. Click A or B to flip it.` };
  }
  if (z > 3) return { title: 'Wires', body: 'Four layers of metal, alternating across and up. Bright is 1, dark is 0. No two wires touch: the circuit read back from these shapes matches the design exactly. Click a wire to take hold of it.' };
  const area = z > 0.75 && app.labels.areas.find(r => inside(r, x, y));
  if (area) { const [title, body] = BLOCKS[area.key]; return { title, body, level: 'cpu' }; }
  return { title: 'The processor', level: 'cpu', body: `${count} NAND gates, coloured by job and lit by what they carry at this moment. It runs RISC-V code, one instruction per clock. Click any gate or register bit to interfere with it, or give the chip a sum of your own.` };
}
