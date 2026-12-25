// The CPU: RV32I + Zmmul, one instruction per clock, described with src/hw/hdl.js.
import { Netlist, fill, splat } from './hdl.js';

export function buildCPU() {
  const n = new Netlist();
  const clk = n.input('clk', 1), rst = n.input('rst', 1);
  const instr = n.input('idata', 32), loaded = n.input('drdata', 32);
  void clk; // the clock only reaches the latches, which are expanded in physical.js

  const pc = n.in('pc', () => n.reg('pc', 30)); // the two low bits of an aligned PC are always 0
  const PC = [0, 0, ...pc.q];
  n.output('iaddr', PC);

  // ---- decode ----
  const d = n.in('decode', () => {
    const inv = n.not(instr);
    const is = (hi, lo, pattern) => n.all(Array.from({ length: hi - lo + 1 }, (_, i) => ((pattern >> i) & 1 ? instr : inv)[lo + i]));
    const op = p => is(6, 0, p);
    const f3 = p => is(14, 12, p);
    const lui = op(0x37), auipc = op(0x17), jal = op(0x6f), jalr = op(0x67), branch = op(0x63);
    const load = op(0x03), store = op(0x23), immOp = op(0x13), regOp = op(0x33), system = op(0x73);
    const F = Array.from({ length: 8 }, (_, i) => f3(i));
    const muldiv = n.and(regOp, is(31, 25, 1));
    const alu = n.or(immOp, n.and(regOp, n.not(is(31, 25, 1))));
    const addSub = n.and(alu, F[0]), slt = n.and(alu, n.or(F[2], F[3]));
    return {
      lui, auipc, jal, jalr, branch, load, store, system, F,
      rd: instr.slice(7, 12), rs1: instr.slice(15, 20), rs2: instr.slice(20, 25), f3: instr.slice(12, 15),
      useImm: n.any([...immOp, ...load, ...store, ...jalr]),
      subtract: n.any([...branch, ...slt, ...n.and(n.and(regOp, F[0]), [instr[30]])]),
      unsigned: n.or(n.and(branch, [instr[13]]), n.and(n.not(branch), F[3])),
      addr: n.any([...addSub]), slt,
      xor: n.and(alu, F[4]), or: n.and(alu, F[6]), and: n.and(alu, F[7]),
      shift: n.and(alu, n.or(F[1], F[5])), left: F[1], arith: [instr[30]],
      mulLow: n.and(muldiv, F[0]), mulHigh: n.and(muldiv, n.not(F[0])),
      aSigned: n.or(F[1], F[2]), bSigned: F[1],
      write: n.any([...lui, ...auipc, ...jal, ...jalr, ...load, ...immOp, ...regOp]),
    };
  });

  const imm = n.in('immediate', () => {
    const s = instr[31], I = instr;
    const iType = [...I.slice(20, 31), ...fill(21, s)];
    const sType = [...I.slice(7, 12), ...I.slice(25, 31), ...fill(21, s)];
    const bType = [0, ...I.slice(8, 12), ...I.slice(25, 31), I[7], ...fill(20, s)];
    const uType = [...fill(12, 0), ...I.slice(12, 32)];
    const jType = [0, ...I.slice(21, 31), I[20], ...I.slice(12, 20), ...fill(12, s)];
    return {
      alu: n.mux(d.store, iType, sType),
      pc: n.select([[d.branch, bType], [d.jal, jType], [d.auipc, uType]]),
      upper: uType,
    };
  });

  // ---- registers ----
  const writeback = fill(32, 0); // filled in at the end
  const regs = [];
  const { x1, x2 } = n.in('registers', () => {
    for (let i = 1; i < 32; i++) regs[i] = n.reg(`x${i}`, 32);
    const q = i => (i ? regs[i].q : fill(32, 0));
    const read = (port, sel) => n.in(port, () => {
      let level = Array.from({ length: 32 }, (_, i) => q(i));
      for (const s of sel) level = Array.from({ length: level.length / 2 }, (_, i) => n.mux(s, level[2 * i], level[2 * i + 1]));
      return level[0];
    });
    return { x1: n.name('rs1', read('read A', d.rs1)), x2: n.name('rs2', read('read B', d.rs2)) };
  });

  // ---- arithmetic ----
  const operand = n.in('alu/operand', () => n.mux(d.useImm, x2, imm.alu));
  const { sum, carry, aluOut, less } = n.in('alu', () => {
    const { sum, carry } = n.in('adder', () => n.add(x1, n.xor(operand, splat(d.subtract, 32)), d.subtract[0]));
    // a < b unsigned is "no carry out of a - b"; signed compares flip that when the signs differ
    const { less, logic } = n.in('logic', () => {
      const signsDiffer = n.xor([x1[31]], [operand[31]]);
      const below = n.not([carry]);
      return {
        less: n.xor(below, n.and(signsDiffer, n.not(d.unsigned))),
        logic: n.select([[d.xor, n.xor(x1, operand)], [d.or, n.or(x1, operand)], [d.and, n.and(x1, operand)]]),
      };
    });
    const shifted = n.in('shifter', () => {
      const flip = w => [...w].reverse();
      let v = n.mux(d.left, x1, flip(x1)); // shift left = reverse, shift right, reverse
      const sign = n.and(d.arith, [x1[31]]), top = n.and(sign, n.not(d.left));
      for (let k = 4; k >= 0; k--) v = n.mux(operand[k], v, [...v.slice(1 << k), ...fill(1 << k, top[0])]);
      return n.mux(d.left, v, flip(v));
    });
    const aluOut = n.in('logic', () => n.select([
      [d.addr, sum], [d.slt, [...less, ...fill(31, 0)]], [[1], logic], [d.shift, shifted],
    ]));
    return { sum, carry, aluOut, less };
  });
  void carry;

  // ---- multiplier: 32 rows of carry-save adders, each row finishing one low bit of the product ----
  const { low, high } = n.in('multiplier', () => {
    // Hold one operand at zero unless this is a multiplication. Without this the array would churn on
    // every instruction: 80,000 gate flips per clock instead of a few thousand.
    const y = n.and(x2, splat(n.or(d.mulLow, d.mulHigh), 32));
    let S = fill(32, 0), C = fill(32, 0);
    const low = [];
    for (let i = 0; i < 32; i++) {
      const { sum, carry } = n.fullAdd(S, C, n.and(x1, splat(y[i], 32)));
      low.push(sum[0]);
      S = [...sum.slice(1), 0];
      C = carry;
    }
    // The array multiplies unsigned. For signed operands subtract the other operand from the high word:
    // -v = ~v + 1, and the two +1s go in as carries.
    const fixA = n.nand(y, splat(n.and(d.aSigned, [x1[31]]), 32));
    const fixB = n.nand(x1, splat(n.and(d.bSigned, [y[31]]), 32));
    const r1 = n.fullAdd(S, C, fixA);
    const r2 = n.fullAdd(r1.sum, [1, ...r1.carry.slice(0, 31)], fixB);
    return { low, high: n.add(r2.sum, [1, ...r2.carry.slice(0, 31)]).sum };
  });

  // ---- memory port ----
  const loadValue = n.in('load store', () => {
    n.output('daddr', sum);
    const [half, word] = [d.f3[0], d.f3[1]], notHalf = n.not([half]), byte = n.and(notHalf, n.not([word]));
    const B = i => x2.slice(8 * i, 8 * i + 8);
    const lane1 = n.mux(byte, B(1), B(0)), upper = n.mux([word], [...B(0), ...lane1], [...B(2), ...B(3)]);
    n.output('dwdata', [...B(0), ...lane1, ...upper]);
    const [a0, a1] = sum, na0 = n.not([a0]), na1 = n.not([a1]);
    const pick = [n.and(na1, na0), n.and(na1, [a0]), n.and([a1], na0), n.and([a1], [a0])];
    const inHalf = [na1, na1, [a1], [a1]];
    const mask = pick.map((p, i) => n.any([...n.and(byte, p), ...n.and([half], inHalf[i]), word]));
    n.output('wmask', mask.map(m => n.and(m, n.and(d.store, n.not(rst)))[0]));

    const h = n.mux([a1], loaded.slice(0, 16), loaded.slice(16, 32));
    const b0 = n.mux([a0], h.slice(0, 8), h.slice(8, 16));
    const signed = n.not([d.f3[2]]);
    const byteSign = n.and(signed, [b0[7]]), halfSign = n.and(signed, [h[15]]);
    const l1 = n.mux(byte, h.slice(8, 16), splat(byteSign, 8));
    const ext = n.mux(byte, halfSign, byteSign);
    return [...n.mux([word], b0, loaded.slice(0, 8)), ...n.mux([word], l1, loaded.slice(8, 16)), ...n.mux([word], splat(ext, 16), loaded.slice(16, 32))];
  });

  // ---- next PC ----
  const { next, target } = n.in('pc', () => {
    const next = n.in('increment', () => {
      // +4: bit i flips when all lower bits are 1 (parallel-prefix AND)
      let P = [...pc.q];
      for (let k = 1; k < 30; k *= 2) P = n.and(P, [...fill(k, 1), ...P.slice(0, 30 - k)]);
      return [0, 0, ...n.xor(pc.q, [1, ...P.slice(0, 29)])];
    });
    const target = n.in('target', () => n.add(PC, imm.pc).sum);
    return { next, target };
  });
  n.in('pc', () => n.in('branch', () => {
    const differs = n.any(n.xor(x1, operand));
    const condition = n.mux([d.f3[2]], n.not(differs), less);
    const taken = n.and(d.branch, n.xor(condition, [d.f3[0]]));
    n.name('no branch', [n.a[n.gateOf.get(taken[0])]]);
    const relative = n.or(taken, d.jal), run = n.not(n.any([...relative, ...d.jalr, ...d.system]));
    const nextPC = n.select([[relative, target.slice(2)], [d.jalr, sum.slice(2)], [d.system, pc.q], [run, next.slice(2)]]);
    pc.d = n.and(nextPC, splat(n.not(rst), 30));
    pc.en = [1];
    n.output('halt', n.and(d.system, n.not(rst)));
  }));

  // ---- write back ----
  n.in('writeback', () => {
    const link = n.or(d.jal, d.jalr);
    const value = n.select([
      [[1], aluOut], [d.load, loadValue], [link, next], [d.auipc, target],
      [d.lui, imm.upper], [d.mulLow, low], [d.mulHigh, high],
    ]);
    n.name('result', value);
    value.forEach((bit, i) => (writeback[i] = bit));
    const inv = n.not(d.rd), enable = n.and(d.write, n.not(rst));
    for (let i = 1; i < 32; i++) {
      regs[i].d = writeback;
      regs[i].en = n.and(enable, n.all(d.rd.map((bit, k) => ((i >> k) & 1 ? bit : inv[k]))));
      n.name(`write x${i}`, regs[i].en);
    }
  });
  return prune(n);
}

// Drop gates whose output reaches neither a register nor an output pin.
function prune(n) {
  const live = new Uint8Array(n.nets), stack = [];
  const need = net => { if (!live[net]) { live[net] = 1; stack.push(net); } };
  for (const r of n.regs) [...r.d, ...r.en].forEach(need);
  for (const p of Object.values(n.pins)) if (p.dir === 'out') p.bits.forEach(need);
  while (stack.length) {
    const g = n.gateOf.get(stack.pop());
    if (g !== undefined) { need(n.a[g]); need(n.b[g]); }
  }
  const keep = n.out.map((o, g) => (live[o] ? g : -1)).filter(g => g >= 0);
  for (const k of ['a', 'b', 'out', 'group', 'lane', 'block']) n[k] = keep.map(g => n[k][g]);
  n.gateOf = new Map(n.out.map((o, g) => [o, g]));
  return n;
}
