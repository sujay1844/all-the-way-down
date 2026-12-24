// Disassembler for RV32I + Zmmul, with the usual assembler abbreviations (li, mv, j, ret, beqz...).
import { INSTRUCTIONS } from './encode.js';

export const REGISTERS = ['zero', 'ra', 'sp', 'gp', 'tp', 't0', 't1', 't2', 's0', 's1', 'a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7',
  's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10', 's11', 't3', 't4', 't5', 't6'];

const key = (opcode, funct3 = 0, funct7 = 0) => opcode | funct3 << 7 | funct7 << 10;
const BY_CODE = new Map(Object.entries(INSTRUCTIONS).filter(([, d]) => d.form !== 'SYS').map(([name, d]) => [key(d.opcode, d.funct3, d.funct7), { name, ...d }]));

function find(word) {
  const opcode = word & 127, funct3 = word >> 12 & 7, funct7 = word >>> 25;
  const wide = BY_CODE.get(key(opcode)); // U and J forms have no funct fields
  if (wide && (wide.form === 'U' || wide.form === 'J')) return wide;
  const d = BY_CODE.get(key(opcode, funct3, funct7)), usesFunct7 = opcode === 0x33 || (opcode === 0x13 && (funct3 === 1 || funct3 === 5));
  return usesFunct7 ? d : BY_CODE.get(key(opcode, funct3));
}

/** Text of the instruction `word` at address `pc`; branch and jump targets are shown as absolute addresses. */
export function disasm(word, pc = 0) {
  word |= 0;
  if (word === 0x73) return 'ecall';
  if (word === 0x100073) return 'ebreak';
  const d = find(word);
  if (!d) return `.word 0x${(word >>> 0).toString(16).padStart(8, '0')}`;
  const { name } = d, rd = REGISTERS[word >> 7 & 31], rs1 = REGISTERS[word >> 15 & 31], rs2 = REGISTERS[word >> 20 & 31], imm = word >> 20;
  const at = offset => '0x' + (pc + offset >>> 0).toString(16);
  switch (d.form) {
    case 'R':
      if (name === 'sub' && rs1 === 'zero') return `neg ${rd}, ${rs2}`;
      if (name === 'sltu' && rs1 === 'zero') return `snez ${rd}, ${rs2}`;
      if (name === 'slt' && rs2 === 'zero') return `sltz ${rd}, ${rs1}`;
      if (name === 'slt' && rs1 === 'zero') return `sgtz ${rd}, ${rs2}`;
      return `${name} ${rd}, ${rs1}, ${rs2}`;
    case 'I':
      if (name === 'fence') return 'fence';
      if (word === 0x13) return 'nop';
      if (name === 'addi' && rs1 === 'zero') return `li ${rd}, ${imm}`;
      if (name === 'addi' && imm === 0) return `mv ${rd}, ${rs1}`;
      if (name === 'xori' && imm === -1) return `not ${rd}, ${rs1}`;
      if (name === 'sltiu' && imm === 1) return `seqz ${rd}, ${rs1}`;
      return `${name} ${rd}, ${rs1}, ${imm}`;
    case 'SH': return `${name} ${rd}, ${rs1}, ${imm & 31}`;
    case 'L':
      if (word === 0x8067) return 'ret';
      if (name === 'jalr') return `${rd === 'zero' ? 'jr' : rd === 'ra' ? 'jalr' : `jalr ${rd},`} ${imm ? `${imm}(${rs1})` : rs1}`;
      return `${name} ${rd}, ${imm}(${rs1})`;
    case 'S': return `${name} ${rs2}, ${word >> 25 << 5 | word >> 7 & 31}(${rs1})`;
    case 'B': {
      const target = at(word >> 31 << 12 | (word >> 7 & 1) << 11 | (word >> 25 & 63) << 5 | (word >> 8 & 15) << 1);
      if (rs1 === 'zero' && (name === 'blt' || name === 'bge') && (rs2 !== 'zero' || name === 'bge')) return `${name === 'blt' ? 'bgtz' : 'blez'} ${rs2}, ${target}`;
      if (rs2 === 'zero' && d.funct3 < 6) return `${name}z ${rs1}, ${target}`;
      return `${name} ${rs1}, ${rs2}, ${target}`;
    }
    case 'U': return `${name} ${rd}, 0x${(word >>> 12).toString(16)}`;
    case 'J': {
      const target = at(word >> 31 << 20 | (word >> 12 & 255) << 12 | (word >> 20 & 1) << 11 | (word >> 21 & 1023) << 1);
      return rd === 'zero' ? `j ${target}` : rd === 'ra' ? `jal ${target}` : `jal ${rd}, ${target}`;
    }
  }
}
