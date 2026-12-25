// Drives the machine in (scaled) real time, remembers enough to go back, and keeps the light levels of
// every wire and memory byte up to date for the viewer.
import { TICK, RAM_SIZE } from '../iss.js';
import { S } from '../hw/sim.js';
import { EventSim } from '../hw/eventsim.js';
import { Probe } from './probe.js';

export const FULL = 60 * TICK; // 1.966 MHz
export const SPEEDS = [
  { id: 'pause', label: 'Paused' },
  { id: 'gates', label: 'Gate by gate' },
  { id: 'step', label: 'Step by step', hz: 5 },
  { id: 'full', label: 'Full speed', hz: FULL },
];
const SNAP = 32 * TICK, KEEP = 220; // about half a second apart, about two minutes
const SAMPLES = 8;

export class Runner {
  constructor(machine, phys, regs, image) {
    Object.assign(this, { machine, phys, image });
    this.probe = new Probe(phys, regs);
    this.nets = phys.nets;
    this.light = new Uint8Array(4 * 256 * Math.ceil(phys.nets / 256)); // r: level, g: recent activity
    this.heat = new Float32Array(phys.nets);
    this.memHeat = new Uint8Array(2 * RAM_SIZE); // r: written, g: read or executed
    this.lastRam = new Uint8Array(RAM_SIZE);
    this.speed = SPEEDS.at(-1);
    this.delaysPerSecond = 40;
    this.gate = null;
    this.reset(image);
  }
  reset(image = this.image) {
    this.image = image;
    const { machine } = this;
    machine.reset(image);
    if (machine.chip.holds.size) machine.chip = { ...machine.chip, sound: { ...machine.save(), chip: machine.chip.sound.chip } };
    this.imprint();
    this.debt = 0;
    this.keyLog = [{ cycle: 0, keys: 0 }];
    this.snaps = [{ cycle: 0, ...this.machine.save() }];
    this.end = 0;
    this.gate = null;
    this.lastRam.set(this.machine.ram);
    this.halted = false;
  }
  get cycle() { return this.machine.cycle; }
  get oldest() { return this.snaps[0].cycle; }

  setSpeed(id) {
    this.speed = SPEEDS.find(s => s.id === id);
    this.until = Infinity; // clock at which gate-by-gate mode stops ticking
    this.debt = 0;
    if (id !== 'gates') { if (this.gate) this.gate = null; } else this.startGates();
  }
  setKeys(keys) {
    if (keys === this.machine.keys || this.bench) return;
    this.forgetFuture();
    this.machine.keys = keys;
    this.keyLog.push({ cycle: this.cycle, keys });
  }
  // The past as far back as nobody interfered, in the form that explain() replays
  history() {
    const { snaps } = this;
    return snaps.slice(Math.max(0, snaps.findLastIndex(s => s.edit)));
  }
  // Playing on from a rewound point replaces what came after
  forgetFuture() {
    if (this.cycle >= this.end) return;
    this.keyLog = this.keyLog.filter(k => k.cycle < this.cycle);
    this.snaps = this.snaps.filter(s => s.cycle <= this.cycle);
    this.end = this.cycle;
  }
  // Something outside the program changed the machine: remember it, so that replaying passes through it
  mark() {
    this.forgetFuture();
    this.snaps = this.snaps.filter(s => s.cycle < this.cycle);
    this.snaps.push({ cycle: this.cycle, edit: true, ...this.machine.save() });
    this.keyLog.push({ cycle: this.cycle, keys: this.machine.keys });
    this.end = this.cycle;
    this.showDamage();
  }
  // Put in a chip with different damage and carry on from here. It remembers how things were before any damage
  swap(chip) {
    const { machine, gate, bench } = this, old = machine.chip;
    this.forgetFuture();
    machine.chip = { ...chip, sound: old.holds.size ? old.sound : bench?.saved ?? machine.save() };
    this.imprint();
    if (gate) {
      for (const net of old.holds.keys()) if (!chip.holds.has(net)) gate.sim.release(net);
      for (const [net, v] of chip.holds) gate.sim.hold(net, v);
    }
    bench ? this.showDamage() : this.mark();
  }
  // A register bit whose wire is held cannot hold anything else
  imprint() { for (const { slot, pc, bits } of this.probe.regs) bits.forEach((net, i) => { const v = this.machine.chip.holds.get(net); if (v !== undefined) this.setBit(slot, i + 2 * pc, v); }); }
  setBit(slot, i, v) { const { state } = this.machine; state[slot] = v ? state[slot] | 1 << i : state[slot] & ~(1 << i); }
  // Return to the moment before the first damage
  undo() {
    this.machine.restore(this.machine.chip.sound);
    this.mark();
    if (this.gate) this.startGates();
  }
  // Flip one bit of a register, on the chip as well as in the count
  flip(net) {
    const r = this.probe.regs.find(r => r.bits.includes(net)), i = r.bits.indexOf(net), v = 1 ^ this.machine.state[r.slot] >>> i + 2 * r.pc & 1;
    this.forgetFuture();
    this.setBit(r.slot, i + 2 * r.pc, v);
    if (this.gate) this.setLatch(net, v);
    if (!this.bench) this.mark();
  }
  // The workbench: the clock stands still while someone else chooses the instruction and the numbers in a0 and a1
  startBench() {
    const saved = this.machine.save();
    this.setSpeed('gates');
    this.bench = { saved };
  }
  feed(instruction, a, b) {
    const { machine, gate, probe } = this, { state } = machine;
    machine.words[machine.pc >>> 2 & 0x3fff] = instruction;
    gate.sim.setWord(this.phys.pins.idata.bits, instruction);
    [a, b].forEach((word, k) => {
      const { slot, bits } = probe.regs.find(r => r.slot === S.X + 10 + k);
      state[slot] = word;
      bits.forEach((q, i) => this.setLatch(q, word >>> i & 1));
    });
    this.imprint();
    gate.delay = 0;
  }
  stopBench() {
    const { saved } = this.bench, { chip } = this.machine;
    this.bench = this.gate = null;
    this.machine.restore({ ...saved, chip });
    this.imprint();
    if (chip !== saved.chip) this.mark();
  }
  setLatch(q, v) { this.gate.sim.set(q, v); this.gate.sim.set(this.probe.partner(q), 1 ^ v); }
  showDamage() {
    const { holds } = this.machine.chip;
    this.probe.damage(holds);
    for (let n = 0; n < this.nets; n++) this.light[4 * n + 2] = holds.has(n) ? 255 : 0;
  }
  // Run while stopping at snapshot points, changes from outside and recorded key changes
  advance(clocks) {
    const { machine } = this, stop = this.cycle + clocks;
    while (this.cycle < stop && !machine.halted) {
      const at = this.cycle;
      let next = Math.min(stop, (Math.floor(at / SNAP) + 1) * SNAP);
      if (at < this.end) {
        const edit = this.snaps.find(s => s.edit && s.cycle === at), ahead = this.snaps.find(s => s.edit && s.cycle > at);
        if (edit) { machine.restore(edit); this.showDamage(); }
        if (ahead) next = Math.min(next, ahead.cycle);
        const k = this.keyLog.findLast(k => k.cycle <= at);
        machine.keys = k.keys;
        const after = this.keyLog.find(k => k.cycle > at);
        if (after) next = Math.min(next, after.cycle);
      }
      machine.run(next - at);
      if (this.cycle % SNAP === 0 && this.cycle > this.snaps.at(-1).cycle) {
        this.snaps.push({ cycle: this.cycle, ...machine.save() });
        if (this.snaps.length > KEEP) this.snaps.shift();
      }
    }
    this.end = Math.max(this.end, this.cycle);
  }
  seek(cycle) {
    cycle = Math.max(this.oldest, Math.min(this.end, Math.round(cycle)));
    const snap = this.snaps.findLast(s => s.cycle <= cycle), end = this.end;
    this.machine.restore(snap);
    this.showDamage();
    this.gate = null;
    this.advance(cycle - snap.cycle);
    this.end = end;
    if (this.speed.id === 'gates') this.startGates();
  }
  get replaying() { return this.cycle < this.end; }

  // ---- gate by gate ----
  startGates() {
    const sim = new EventSim(this.phys);
    sim.value.set(this.probe.read(this.machine));
    sim.value[1] = 1;
    for (const [net, v] of this.machine.chip.holds) sim.hold(net, v);
    this.gate = { sim, clk: 0, delay: 0, debt: 0 };
  }
  stepGate() {
    const { gate, machine } = this, { sim } = gate, pins = this.phys.pins;
    if (!sim.now.length) {
      if (this.bench || (!gate.clk && this.cycle >= this.until)) return;
      gate.clk ^= 1;
      if (gate.clk) { if (machine.halted) return; this.advance(1); gate.delay = 0; }
      sim.set(pins.clk.bits[0], gate.clk);
    }
    const changed = sim.step();
    for (const net of changed) this.heat[net] = 1;
    // memory answers the moment an address changes
    sim.setWord(pins.idata.bits, machine.fetch(sim.word(pins.iaddr.bits)));
    sim.setWord(pins.drdata.bits, machine.load(sim.word(pins.daddr.bits)));
    gate.delay++;
  }

  // Advance by wall-clock time and refresh light levels
  frame(ms) {
    const { machine, probe, heat, light, speed } = this;
    const fade = Math.exp(-ms / (speed.id === 'gates' ? 450 : 160));
    let samples = 0, level = this.level ??= new Float32Array(this.nets);
    if (this.gate) {
      this.gate.debt = Math.min(this.gate.debt + ms / 1000 * this.delaysPerSecond, 12);
      while (this.gate.debt >= 1) { this.stepGate(); this.gate.debt--; }
      const v = this.gate.sim.value;
      for (let n = 2; n < this.nets; n++) { heat[n] *= fade; light[4 * n] = v[n] * 255; light[4 * n + 1] = heat[n] * 255; }
    } else {
      this.debt = Math.min(this.debt + ms / 1000 * (speed.hz ?? 0), FULL / 12); // after a stall, slow down rather than race
      const clocks = Math.floor(this.debt);
      this.debt -= clocks;
      const watch = Math.min(SAMPLES, clocks);
      this.advance(clocks - watch);
      this.before ??= new Uint8Array(this.nets);
      level.fill(0);
      for (let i = 0; i <= watch; i++) {
        const v = probe.read(machine);
        samples++;
        for (let n = 2; n < this.nets; n++) { level[n] += v[n]; if (v[n] !== this.before[n]) { heat[n] += (1 - heat[n]) * 0.5; this.before[n] = v[n]; } }
        this.touchMemory();
        if (i < watch) this.advance(1);
      }
      for (let n = 2; n < this.nets; n++) { heat[n] *= fade; light[4 * n] = level[n] / samples * 255; light[4 * n + 1] = heat[n] * 255; }
    }
    this.fadeMemory(fade);
    this.halted = machine.halted;
  }
  touchMemory() {
    const pc = this.machine.pc, a = this.probe.address, load = (this.probe.instruction & 127) === 3;
    for (let i = 0; i < 4; i++) { this.memHeat[2 * (pc + i & 0xffff) + 1] = 255; if (load && a >>> 0 < RAM_SIZE) this.memHeat[2 * ((a & ~3) + i) + 1] = 255; }
  }
  fadeMemory(fade) {
    const { memHeat, lastRam, machine: { ram, words } } = this, seen = this.lastWords ??= new Int32Array(lastRam.buffer), f = Math.round(fade * 256);
    for (let w = 0; w < words.length; w++) if (words[w] !== seen[w]) {
      for (let i = 4 * w; i < 4 * w + 4; i++) if (ram[i] !== lastRam[i]) memHeat[2 * i] = 255;
      seen[w] = words[w];
    }
    for (let i = 0; i < memHeat.length; i++) if (memHeat[i]) memHeat[i] = (memHeat[i] * f) >> 8;
  }
}
