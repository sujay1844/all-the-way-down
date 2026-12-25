// Works out the level of every wire on the die for the instant just before the next clock edge, given
// only the architectural state of the running machine. Used to light the chip.
import { S } from '../hw/sim.js';

export class Probe {
  constructor(phys, regs) {
    this.value = new Uint8Array(phys.nets);
    this.value[1] = 1;
    this.stuck = new Int8Array(phys.nets).fill(-1);
    this.regs = regs.map(r => ({ pc: r.name === 'pc', slot: r.name === 'pc' ? S.PC : S.X + +r.name.slice(1), bits: Int32Array.from(r.q) }));
    this.pins = Object.fromEntries(Object.entries(phys.pins).map(([k, p]) => [k, Int32Array.from(p.bits)]));

    // Latches are loops, so gates cannot simply be sorted. With the clock low a register latch holds its
    // value (known), and a master latch is transparent: its output follows its data input.
    const registerBits = new Set(regs.flatMap(r => r.q)), driver = new Map(phys.out.map((o, g) => [o, g]));
    const other = (g, net) => (phys.a[g] === net ? phys.b[g] : phys.a[g]);
    const held = [], isLatch = new Uint8Array(phys.a.length), copies = [];
    for (const { q, qn } of phys.latches) {
      const gq = driver.get(q), gqn = driver.get(qn);
      isLatch[gq] = isLatch[gqn] = 1;
      if (registerBits.has(q)) held.push([q, qn]);
      else {
        // The data input is the input of the first NAND that is not the enable it shares with the second
        const n1 = driver.get(other(gq, qn)), n2 = driver.get(other(gqn, q));
        copies.push({ from: [phys.a[n2], phys.b[n2]].includes(phys.a[n1]) ? phys.b[n1] : phys.a[n1], q, qn });
      }
    }
    this.held = Int32Array.from(held.flat());

    // Order: [gate a, b, out] or [copy: data, -1, q, qn], split into the parts before each memory answer
    const waiting = new Int32Array(phys.a.length), users = new Map(), use = (net, item) => users.has(net) ? users.get(net).push(item) : users.set(net, [item]);
    phys.a.forEach((a, g) => {
      if (isLatch[g]) return;
      waiting[g] = a === phys.b[g] ? 1 : 2;
      use(a, g);
      if (a !== phys.b[g]) use(phys.b[g], g);
    });
    copies.forEach(c => use(c.from, c));
    const program = [];
    const settle = nets => {
      const stack = [...nets];
      while (stack.length) for (const item of users.get(stack.pop()) ?? []) {
        if (typeof item === 'object') { program.push(item.from, item.from, item.qn, item.qn, item.qn, item.q); stack.push(item.q, item.qn); }
        else if (--waiting[item] === 0) { program.push(phys.a[item], phys.b[item], phys.out[item]); stack.push(phys.out[item]); }
      }
      return program.length;
    };
    this.cuts = [settle([...held.flat(), ...phys.pins.rst.bits, ...phys.pins.clk.bits]), settle(phys.pins.idata.bits), settle(phys.pins.drdata.bits)];
    this.sound = Int32Array.from(program);
    this.program = this.sound.slice();
    if (waiting.some(w => w > 0)) throw new Error('unordered gates');
  }
  // Take on damage: whatever drives a held wire now computes a constant
  damage(holds) {
    this.stuck.fill(-1);
    for (const [net, v] of holds) this.stuck[net] = v;
    const { sound, program: p, stuck } = this;
    p.set(sound);
    for (let i = 2; i < p.length; i += 3) if (stuck[p[i]] >= 0) p[i - 1] = p[i - 2] = 1 ^ stuck[p[i]];
  }
  partner(q) { return this.held[this.held.indexOf(q) + 1]; } // the opposite output of a register's latch
  put(bits, word) { for (let i = 0; i < bits.length; i++) this.value[bits[i]] = this.stuck[bits[i]] >= 0 ? this.stuck[bits[i]] : (word >>> i) & 1; }
  word(bits) { let w = 0; for (let i = 0; i < bits.length; i++) w |= (bits[i] > 1 ? this.value[bits[i]] : bits[i]) << i; return w; }
  part(from, to) {
    const { program: p, value: v } = this;
    for (let i = from; i < to; i += 3) v[p[i + 2]] = 1 ^ (v[p[i]] & v[p[i + 1]]);
  }
  read(machine) {
    const { value, held, regs, pins, cuts } = this, { state } = machine;
    for (const r of regs) this.put(r.bits, r.pc ? state[r.slot] >>> 2 : state[r.slot]);
    for (let i = 0; i < held.length; i += 2) value[held[i + 1]] = 1 ^ value[held[i]];
    this.part(0, cuts[0]);
    this.instruction = machine.fetch(this.word(pins.iaddr));
    this.put(pins.idata, this.instruction);
    this.part(cuts[0], cuts[1]);
    this.address = this.word(pins.daddr);
    this.put(pins.drdata, machine.load(this.address));
    this.part(cuts[1], cuts[2]);
    return value;
  }
}
