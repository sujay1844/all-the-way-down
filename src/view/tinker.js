// Laying hands on the chip: holding wires, flipping bits, and the buttons that offer it.
import { compileNetlist } from '../hw/sim.js';
import { damage } from '../hw/faults.js';

// Wires that leave the game running but visibly wrong, chosen from what scripts/breakable.js finds
const SPECTACULAR = [[12509, 1], [2495, 0], [3327, 1], [5052, 0], [7160, 0], [11763, 0], [24321, 1], [6616, 1], [11356, 1], [10057, 1],
  [10019, 0], [10078, 1], [9409, 0], [6885, 0], [3458, 1], [9868, 1], [3452, 0], [8643, 1], [5757, 0]];

export class Tinker {
  constructor(app) {
    this.app = app;
    const { phys, net } = app, driver = this.driver = new Map(phys.out.map((o, g) => [o, g]));
    // The four gates of a register latch all stand for the bit it keeps
    this.bits = new Set(net.regs.flatMap(r => r.q));
    this.bitOf = new Map(phys.latches.filter(l => this.bits.has(l.q)).flatMap(({ q }) => [-2, -1, 0, 1].map(k => [phys.out[driver.get(q) + k], q])));
    this.queue = Promise.resolve();
    this.can = new Map();
  }
  get holds() { return this.app.machine.chip.holds; }
  wire(net) { return this.bitOf.get(net) ?? net; }
  level(net) { return this.app.runner.light[4 * net] > 127 ? 1 : 0; }
  holdable(net) {
    if (!this.can.has(net)) this.can.set(net, !!damage(this.app.net, this.app.phys, new Map([[net, 0]])));
    return this.can.get(net);
  }
  change(edit) {
    return this.queue = this.queue.then(async () => {
      const { net, phys, machine, runner } = this.app, holds = new Map(this.holds);
      edit(holds);
      runner.swap(await machine.build(compileNetlist(damage(net, phys, holds)), holds));
    });
  }
  hold(net, v) { return this.change(h => h.set(net, v)); }
  release(net) { return this.change(h => h.delete(net)); }
  toggle(net) { if (this.holdable(net)) this.hold(net, 1 ^ (this.holds.get(net) ?? this.level(net))); }
  breakOne() {
    const left = SPECTACULAR.filter(([w]) => !this.holds.has(w)), [wire, v] = left[Math.floor(Math.random() * left.length)] ?? SPECTACULAR[0];
    this.app.pick = wire;
    this.hold(wire, v);
  }
  visit(g) { const r = this.app.chip.gateRect(g); this.app.fly(this.app.cam.at(r.x + 2, r.y + 4, this.app.view('gate').z)); }

  // What can be done about the thing in view: [label, action]
  offers(level) {
    const { app } = this, { pick, cam, chip, phys } = app;
    if (app.tour.active || app.aim) return [];
    if (pick >= 0) {
      const v = this.holds.get(pick), g = this.driver.get(pick), next = phys.a.findIndex((a, i) => a === pick || phys.b[i] === pick);
      return [
        ...(!this.holdable(pick) ? [] : v === undefined ? [0, 1].map(b => [`Hold at ${b}`, () => this.hold(pick, b)]) : [['Let go', () => this.release(pick)], [`Hold at ${1 ^ v}`, () => this.hold(pick, 1 ^ v)]]),
        ...(this.bits.has(pick) && v === undefined ? [['Flip this bit', () => app.runner.flip(pick)]] : []),
        ...(g === undefined ? [] : [['See its gate', () => this.visit(g)]]),
        ...(next < 0 ? [] : [['Next gate', () => { app.pick = this.wire(phys.out[next]); this.visit(next); }]]),
      ];
    }
    if (cam.z > 26) {
      const g = chip.gate(cam.focus.x, cam.focus.y);
      return g < 0 ? [] : [['A', phys.a[g]], ['B', phys.b[g]]].filter(([, n]) => this.holdable(n)).map(([pin, n]) => [`Flip ${pin}`, () => this.toggle(n)]);
    }
    if (level === 'console' || level === 'screen') return [];
    return [...(app.runner.bench ? [] : [['Open the workbench', () => app.panel.bench()]]), ['Break a wire', () => this.breakOne()]];
  }
  // Always on show while the chip is damaged
  repairs() {
    const n = this.holds.size;
    if (!n) return [];
    return [['Repair', () => this.change(h => h.clear())], ...(this.app.runner.bench ? [] : [['Rewind to before', () => this.app.runner.undo()]])];
  }
}
