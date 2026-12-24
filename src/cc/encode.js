// RV32I + Zmmul instruction encoding. One table drives both the encoder and the disassembler.
const R = (funct7, funct3) => ({ form: 'R', opcode: 0x33, funct3, funct7 });
const I = (funct3, opcode = 0x13) => ({ form: 'I', opcode, funct3 });
const SH = (funct7, funct3) => ({ form: 'SH', opcode: 0x13, funct3, funct7 });
const S = funct3 => ({ form: 'S', opcode: 0x23, funct3 });
const B = funct3 => ({ form: 'B', opcode: 0x63, funct3 });

export const INSTRUCTIONS = {
  lui: { form: 'U', opcode: 0x37 }, auipc: { form: 'U', opcode: 0x17 },
  jal: { form: 'J', opcode: 0x6f }, jalr: { form: 'L', opcode: 0x67, funct3: 0 },
  beq: B(0), bne: B(1), blt: B(4), bge: B(5), bltu: B(6), bgeu: B(7),
  lb: { form: 'L', opcode: 3, funct3: 0 }, lh: { form: 'L', opcode: 3, funct3: 1 }, lw: { form: 'L', opcode: 3, funct3: 2 },
  lbu: { form: 'L', opcode: 3, funct3: 4 }, lhu: { form: 'L', opcode: 3, funct3: 5 },
  sb: S(0), sh: S(1), sw: S(2),
  addi: I(0), slti: I(2), sltiu: I(3), xori: I(4), ori: I(6), andi: I(7),
  slli: SH(0, 1), srli: SH(0, 5), srai: SH(32, 5),
  add: R(0, 0), sub: R(32, 0), sll: R(0, 1), slt: R(0, 2), sltu: R(0, 3), xor: R(0, 4), srl: R(0, 5), sra: R(32, 5), or: R(0, 6), and: R(0, 7),
  mul: R(1, 0), mulh: R(1, 1), mulhsu: R(1, 2), mulhu: R(1, 3),
  fence: I(0, 0x0f), ecall: { form: 'SYS', opcode: 0x73, imm: 0 }, ebreak: { form: 'SYS', opcode: 0x73, imm: 1 },
};

/** Encode one instruction. `imm` is a byte offset for branches and jumps, the full 32-bit value for lui/auipc. */
export function encode(name, rd = 0, rs1 = 0, rs2 = 0, imm = 0) {
  const d = INSTRUCTIONS[name], base = d.opcode | (d.funct3 ?? 0) << 12, dst = rd << 7, a = rs1 << 15, b = rs2 << 20;
  if ((rd | rs1 | rs2) >>> 5) throw new Error(`${name}: bad register`);
  const limit = { I: 2048, L: 2048, S: 2048, B: 4096, J: 1 << 20 }[d.form];
  if (limit && (imm < -limit || imm >= limit)) throw new Error(`${name}: immediate ${imm} out of range`);
  switch (d.form) {
    case 'R': return d.funct7 << 25 | b | a | base | dst;
    case 'I': case 'L': return imm << 20 | a | base | dst;
    case 'SH': return d.funct7 << 25 | (imm & 31) << 20 | a | base | dst;
    case 'S': return imm >> 5 << 25 | b | a | base | (imm & 31) << 7;
    case 'B': return (imm >> 12 & 1) << 31 | (imm >> 5 & 63) << 25 | b | a | base | (imm >> 1 & 15) << 8 | (imm >> 11 & 1) << 7;
    case 'U': return imm & 0xfffff000 | base | dst;
    case 'J': return (imm >> 20 & 1) << 31 | (imm >> 1 & 1023) << 21 | (imm >> 11 & 1) << 20 | (imm >> 12 & 255) << 12 | base | dst;
    case 'SYS': return d.imm << 20 | base;
  }
}
