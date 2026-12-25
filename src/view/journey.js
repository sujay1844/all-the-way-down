// Follows one key press through the machine: from the button to the pixel it changed.
import { effect } from '../machine/effect.js';
import { compileNetlist, Machine } from '../hw/sim.js';
import { FULL } from '../machine/runner.js';
import { cartridge } from './cartridge.js';
import { ABI, hex } from './labels.js';
import { byteRect } from './world.js';
import { PAL } from '../iss.js';
import { el, highlight, pixelRect, KEYS } from './panel.js';

const STORE = 0x23, WAIT = 350; // ms to let a press take effect before following it
const NOTHING = 'Press one of the console\u2019s buttons, or the arrow keys, Z, X or Enter. The next press that changes the picture will be followed all the way through the machine.';

export class Journey {
  constructor(app, $) { Object.assign(this, { app, $, active: false, waiting: false, box: $('caption') }); }
  // Newest first, from the part of the past that can be replayed
  presses() {
    const { runner } = this.app, from = runner.history()[0]?.cycle ?? Infinity;
    return runner.keyLog.flatMap((k, i, log) => { const fresh = k.keys & ~(log[i - 1]?.keys ?? 0); return fresh && k.cycle >= from ? [{ cycle: k.cycle, bit: fresh & -fresh }] : []; }).reverse();
  }
  get ready() { const p = this.presses()[0]; return !!p && !this.active && this.app.runner.end - p.cycle > FULL * WAIT / 1000; }

  async start() {
    const { app } = this, { runner, machine } = app;
    this.stop();
    app.panel.close();
    app.pick = app.mark = -1;
    app.fly('console');
    if (machine.chip.holds.size) return this.say('Repair the chip first', 'Following a press means replaying it, and that takes a sound processor.', [['Repair', () => { app.tinker.repair(); this.stop(); }]]);
    if (!this.presses().length) return this.wait('Press a key');
    app.setSpeed('pause');
    this.say('Finding what it did', 'Running the game twice from that moment, once without your press, to see what is different.');
    this.twins ??= await Promise.all([0, 1].map(() => Machine.create(compileNetlist(app.net), cartridge.image)));
    const turn = this.turn = {}, program = { words: cartridge.words, functions: cartridge.functions, deps: cartridge.dependence };
    const pause = () => new Promise(done => setTimeout(done));
    await pause();
    let found = null;
    for (const p of this.presses().slice(0, 4)) if (this.turn === turn && !found) found = await effect(p, { runner, twins: this.twins, program, pause });
    if (this.turn !== turn) return;
    if (!found) { app.setSpeed('full'); return this.wait('That changed nothing'); }
    this.stops = this.plan(found);
    this.go(0);
  }
  wait(title) { this.waiting = true; this.say(title, NOTHING); }
  // The game must see the press; the journey starts once it has had time to act on it
  pressed() {
    if (!this.waiting) return this.stop();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.waiting && this.start(), WAIT + 100);
  }

  plan({ x, y, press, chain, end, was }) {
    const { app } = this, { phys, chip, runner, machine } = app, bit = Math.log2(press.bit), key = KEYS[bit];
    const load = chain[0], paint = chain.at(-1), after = e => { const ms = (e.cycle - press.cycle) / FULL * 1000; return ms < 0.1 ? `${Math.round(ms * 1000)} microseconds` : `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`; };
    const wire = phys.pins.drdata.bits[bit], gate = phys.a.findIndex((a, g) => a === wire || phys.b[g] === wire);
    const cell = g => { const r = chip.gateRect(g); return [r.x + 2, r.y + 4]; }, near = (r, z) => app.cam.at(r.x + r.w / 2, r.y + r.h / 2, z);
    const value = (net, e) => { runner.seek(e.cycle); return runner.probe.read(machine)[net]; };
    const [a, b, out] = [phys.a[gate], phys.b[gate], phys.out[gate]].map(net => value(net, load)), high = [a, b].filter(Boolean).length;
    const rd = cartridge.words[load.pc >> 2] >> 7 & 31, q = app.net.regs.find(r => r.name === `x${rd}`).q[bit];
    const decided = chain.find(e => e.via === 'decided' && e.moved), branch = [...phys.names].find(([, n]) => n === 'no branch')[0];
    const stores = chain.slice(0, -1).filter(e => e.op === STORE && e.cycle > (decided?.cycle ?? load.cycle) && cartridge.target(e));
    const result = stores.findLast(e => !cartridge.target(e).includes('[')) ?? stores.at(-1);
    return [
      { cycle: press.cycle + 1, view: 'console', title: `You pressed ${key}`, body: 'A wire from that button went to 1. So far nothing has happened. A button cannot tell a computer anything; the program has to come and look.' },
      { at: load, view: 'chip', pick: wire, title: 'The program looks', body: `${after(load)} later it reached this line. The state of the buttons comes back along the lit wire, and it says 1: ${key} is down.` },
      { at: load, view: () => app.cam.at(...cell(gate), app.view('gate').z), pick: wire, title: 'The first gate', body: `The 1 enters the processor here, at a NAND gate. Its inputs are ${a} and ${b}, so its output is ${out}. The whole processor is ${app.gates.toLocaleString('en-US')} of these and nothing else.` },
      { at: load, view: () => app.cam.at(...cell(gate), app.view('transistor').z), pick: wire, title: 'As far down as it goes', body: `Four switches of silicon. ${high === 2 ? 'Both green ones are closed, which connects the output to ground' : 'An orange one is closed, which connects the output to the supply'}. This is your key press, as electricity.` },
      { at: load, extra: 1, view: () => app.cam.at(...cell(app.tinker.driver.get(q)), 20), pick: q, title: 'Caught', body: `One clock later the 1 is held in register ${ABI[rd]}, by gates wired in a loop. The wire can change now. The processor has it.` },
      decided && { at: decided, view: () => app.cam.at(...cell(app.tinker.driver.get(branch)), 13), pick: branch, title: 'A decision', body: `Because of that 1, the program goes one way here and not the other. It comes down to this one wire, now ${1 ^ decided.value}, which chooses the next instruction.` },
      result && { at: result, extra: 1, view: () => near(byteRect(result.addr), 26), mark: result.addr, title: `${cartridge.target(result)} becomes ${result.value}`, body: `That is what your press meant to the game: a different number at address ${hex(result.addr, 4)}. Everything since the button was about getting here.` },
      { at: paint, extra: 1, view: () => near(byteRect(paint.addr), 26), mark: paint.addr, title: 'Painting it', body: paint.addr >= PAL ? `This byte is in the table of colours, and it becomes ${hex(paint.value & 255, 2)}. Every pixel that uses that entry changes with it, without being redrawn.` : `The game redraws, and byte ${hex(paint.addr, 4)} gets colour ${hex(paint.value & 255, 2)}. Without your press it would have been ${hex(was, 2)}. The screen is a window onto these bytes.` },
      { cycle: end, view: 'screen', lit: { x, y }, title: 'And there it is', body: `${after(paint)} after you pressed ${key}, the marked pixel changed. In between the processor ran ${(paint.cycle - press.cycle).toLocaleString('en-US')} instructions, and ${chain.length} of them carried your press.` },
    ].filter(Boolean);
  }
  go(i) {
    const { app } = this, { runner } = app, s = this.stops[i], { at, extra = 0 } = s, cycle = at ? at.cycle + extra : s.cycle;
    this.active = true;
    // Arrive one clock early, so that the change can be seen spreading, and hold it there
    app.setSpeed('pause');
    runner.seek(at ? cycle - 1 : cycle);
    if (at) { app.setSpeed('gates'); runner.until = cycle; }
    app.pick = s.pick ?? -1;
    app.mark = s.mark ?? -1;
    app.lit = s.lit ?? null;
    if (s.lit) app.mark = 0;
    app.fly(typeof s.view === 'function' ? s.view() : s.view);
    const place = at && cartridge.at(at.pc), last = i === this.stops.length - 1;
    this.say(s.title, s.body, [...(i ? [['Back', () => this.go(i - 1)]] : []), last ? ['Play on', () => this.stop()] : ['Next', () => this.go(i + 1)]], place, `${i + 1} of ${this.stops.length}`);
  }
  say(title, body, buttons = [], place = null, count = '') {
    this.active = true;
    this.$('follow').textContent = 'Stop following';
    this.$('follow').setAttribute('aria-pressed', true);
    this.box.querySelector('h1').textContent = title;
    this.box.querySelector('p').textContent = body;
    this.box.querySelector('.steps')?.remove();
    const code = place && el('code', { title: `${place.name}, line ${place.line}` });
    code?.append(highlight(place.text));
    this.box.append(el('div', { className: 'steps' }, code, el('span', { textContent: count }), ...buttons.map(([textContent, onclick], i) => el('button', { type: 'button', textContent, onclick, className: i === buttons.length - 1 ? 'go' : '' }))));
  }
  // Back to the present, playing
  stop() {
    this.turn = null;
    this.waiting = false;
    if (!this.active) return;
    const { app } = this;
    this.active = false;
    this.$('follow').textContent = 'Follow a key press';
    this.$('follow').setAttribute('aria-pressed', false);
    this.box.querySelector('.steps')?.remove();
    app.pick = app.mark = -1;
    app.lit = null;
    app.runner.seek(app.runner.end);
    app.setSpeed('full');
  }
}
