// Event-driven unit-delay simulator: every gate takes one time step to respond, so ripples and glitches
// are visible, and circuits with feedback (the latches) work. Knows nothing but gates and nets.
export class EventSim {
  constructor({ nets, a, b, out }) {
    this.a = Int32Array.from(a); this.b = Int32Array.from(b); this.out = Int32Array.from(out);
    this.value = new Uint8Array(nets);
    this.held = new Int8Array(nets).fill(-1); // damage: level a wire is stuck at, or -1
    const count = new Int32Array(nets + 1);
    const each = f => { for (let g = 0; g < a.length; g++) { f(a[g], g); if (b[g] !== a[g]) f(b[g], g); } };
    each(net => count[net + 1]++);
    for (let i = 0; i < nets; i++) count[i + 1] += count[i];
    this.first = count;
    this.users = new Int32Array(count[nets]);
    const at = count.slice();
    each((net, g) => { this.users[at[net]++] = g; });
    this.queued = new Uint8Array(a.length);
    this.now = []; this.time = 0; this.toggles = 0;
    this.driver = new Int32Array(nets).fill(-1);
    out.forEach((o, g) => { this.driver[o] = g; });
  }
  touch(net) {
    for (let i = this.first[net]; i < this.first[net + 1]; i++) {
      const g = this.users[i];
      if (!this.queued[g]) { this.queued[g] = 1; this.now.push(g); }
    }
  }
  set(net, v) { if (this.held[net] < 0 && this.value[net] !== v) { this.value[net] = v; this.touch(net); } }
  hold(net, v) { this.held[net] = -1; this.set(net, v); this.held[net] = v; }
  release(net) {
    this.held[net] = -1;
    const g = this.driver[net];
    if (g >= 0 && !this.queued[g]) { this.queued[g] = 1; this.now.push(g); }
  }
  setWord(bits, word) { bits.forEach((net, i) => net > 1 && this.set(net, (word >>> i) & 1)); }
  word(bits) { return bits.reduce((w, net, i) => w | ((net > 1 ? this.value[net] : net) << i), 0); }
  // Power-up. With perfectly equal gates every latch would oscillate for ever (both halves switch in
  // lockstep); in silicon some gate is always faster. Settling them one at a time breaks the ties.
  powerUp() {
    const { a, b, out, value } = this;
    for (let pass = 0; pass < 4; pass++) for (let g = 0; g < a.length; g++) value[out[g]] = 1 ^ (value[a[g]] & value[b[g]]);
    for (let g = 0; g < a.length; g++) if (!this.queued[g]) { this.queued[g] = 1; this.now.push(g); }
  }
  // One gate delay. Returns the nets that changed.
  step() {
    const { a, b, out, value, queued, held } = this, gates = this.now, changed = [];
    this.now = [];
    for (const g of gates) {
      queued[g] = 0;
      if ((value[a[g]] & value[b[g]]) === value[out[g]] && held[out[g]] < 0) changed.push(out[g]);
    }
    for (const net of changed) value[net] ^= 1;
    for (const net of changed) this.touch(net);
    this.time++; this.toggles += changed.length;
    return changed;
  }
  settle(limit = 5000) {
    let steps = 0;
    while (this.now.length) { this.step(); if (++steps > limit) throw new Error('does not settle'); }
    return steps;
  }
}

// The board around the bare CPU: clock, reset, RAM and I/O, all acting through the pins.
export class Board {
  constructor(sim, pins, memory) {
    Object.assign(this, { sim, pins, memory });
    sim.powerUp();
    for (const rst of [1, 1, 0]) {
      sim.set(pins.rst.bits[0], rst);
      this.low();
      if (rst) this.high();
    }
    memory.cycle = 0; // the cycle counter is held during reset
    this.answer();
  }
  // Let logic and memory answer each other until quiet; returns gate delays taken
  answer() {
    const { sim, pins, memory } = this;
    let delay = 0;
    for (let i = 0; i < 8; i++) {
      delay += sim.settle();
      const pc = sim.word(pins.iaddr.bits);
      sim.setWord(pins.idata.bits, memory.fetch ? memory.fetch(pc) : memory.load(pc));
      sim.setWord(pins.drdata.bits, memory.load(sim.word(pins.daddr.bits)));
      if (!sim.now.length) return delay;
    }
    throw new Error('memory loop does not settle');
  }
  low() { this.sim.set(this.pins.clk.bits[0], 0); return this.answer(); }
  high() {
    const { sim, pins, memory } = this;
    if (sim.word(pins.halt.bits)) return 0;
    const mask = sim.word(pins.wmask.bits), addr = sim.word(pins.daddr.bits), data = sim.word(pins.dwdata.bits);
    if (mask) {
      const i = Math.log2(mask & -mask), bytes = mask === 15 ? 4 : mask === 3 || mask === 12 ? 2 : 1;
      memory.store((addr & ~3) + i, data >>> (8 * i), bytes);
    }
    memory.cycle++;
    sim.set(pins.clk.bits[0], 1);
    return this.answer();
  }
  // One full clock, starting and ending just before a rising edge
  clock() { const up = this.high(); return up + this.low(); }
}
