// Memory layout: startup code at 0, then globals (small ones first, within reach of a single instruction), then functions.
import { encode, INSTRUCTIONS } from './encode.js';
import { GP_VALUE } from './legalize.js';
import { disasm } from './disasm.js';

export const MEMORY_END = 0xb000;
const STARTUP_WORDS = 4;

/** Assign an address to every referenced global; returns the first free address. */
export function placeGlobals(globals) {
  let at = STARTUP_WORDS * 4;
  for (const g of [...globals].sort((a, b) => a.type.size - b.type.size)) {
    const align = g.type.size >= 4 ? 4 : g.type.align;
    g.addr = at = Math.ceil(at / align) * align;
    at += g.type.size;
  }
  return Math.ceil(at / 4) * 4;
}

/** Turn functions' code into the final image and the per-word debug tables. `units`: [{ sym, code, vars }]. */
export function link(units, globals, codeStart, main) {
  let at = codeStart;
  for (const u of units) {
    u.start = u.sym.addr = at;
    u.addresses = relax(u.code).map(offset => u.start + offset);
    at = u.end = u.addresses.at(-1);
  }
  const image = new Uint8Array(at), view = new DataView(image.buffer), words = at / 4;
  const lines = new Int32Array(words).fill(-1), asm = new Array(words);
  let pc = 0;
  const put = (pos, note, ...instruction) => {
    const word = encode(...instruction);
    view.setInt32(pc, word, true);
    lines[pc >> 2] = pos;
    asm[pc >> 2] = disasm(word, pc) + note;
    pc += 4;
  };
  put(-1, '', 'lui', 3, 0, 0, GP_VALUE);
  put(-1, '', 'lui', 2, 0, 0, MEMORY_END);
  put(-1, ' <main>', 'jal', 1, 0, 0, main.addr - pc);
  put(-1, '', 'ebreak');

  for (const g of globals) {
    if (!g.data) continue;
    image.set(g.data, g.addr);
    for (const r of g.relocs) view.setInt32(g.addr + r.off, r.sym.addr + r.add, true);
  }
  for (pc = STARTUP_WORDS * 4; pc < codeStart; pc += 4) asm[pc >> 2] = `.word 0x${view.getUint32(pc, true).toString(16).padStart(8, '0')}`;

  for (const { code, addresses } of units) code.forEach((i, k) => {
    const { name, rd, rs1, rs2, imm, pos, callee } = i, to = callee ? callee.addr : i.target === undefined ? null : addresses[i.target];
    if (to === null) return put(pos, '', name, rd, rs1, rs2, imm);
    const far = addresses[k + 1] - addresses[k] === 8;
    if (far) put(pos, '', INVERTED[name], 0, rs1, rs2, 8);
    put(pos, callee ? ` <${callee.name}>` : '', far ? 'jal' : name, rd, rs1, rs2, to - pc);
  });
  return { image, lines, asm };
}

const INVERTED = { beq: 'bne', bne: 'beq', blt: 'bge', bge: 'blt', bltu: 'bgeu', bgeu: 'bltu' };

/** Byte offset of each instruction (and of the end). A conditional branch beyond +-4 KB takes two words. */
function relax(code) {
  const size = code.map(() => 4), offsets = new Array(code.length + 1);
  for (let changed = true; changed;) {
    changed = false;
    offsets[0] = 0;
    code.forEach((_, k) => { offsets[k + 1] = offsets[k] + size[k]; });
    code.forEach((i, k) => {
      if (INSTRUCTIONS[i.name].form !== 'B' || size[k] === 8) return;
      const distance = offsets[i.target] - offsets[k];
      if (distance < -4096 || distance >= 4096) { size[k] = 8; changed = true; }
    });
  }
  return offsets;
}
