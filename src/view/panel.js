// The side panel: why a pixel is lit, and the source with a live line and an editor.
import { explain } from '../why.js';
import { FULL } from '../machine/runner.js';
import { S } from '../hw/sim.js';
import { cartridge } from './cartridge.js';
import { SCREEN, PIXEL } from './world.js';
import { Workbench } from './workbench.js';

const KEYS = ['left', 'right', 'up', 'down', 'A', 'B', 'Start'];
export const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter(k => k != null)); return e; };
const ago = clocks => { const s = clocks / FULL; return s < 0.0005 ? `${clocks.toLocaleString('en-US')} clocks` : s < 1 ? s < 0.01 ? `${(s * 1000).toFixed(1)} ms` : `${Math.round(s * 1000)} ms` : `${s.toFixed(1)} s`; };
const TOKENS = /(\/\/.*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\b(0x[\da-fA-F]+|\d+)\b|\b(if|else|while|for|do|return|break|continue|switch|case|default|static|const|struct|enum|typedef|sizeof|volatile)\b|\b(int|unsigned|char|short|void|signed)\b|(^\s*#.*$)/gm;

export function highlight(text) {
  const out = document.createDocumentFragment();
  let at = 0;
  for (const m of text.matchAll(TOKENS)) {
    out.append(text.slice(at, m.index), el('span', { className: `t${m.slice(1).findIndex(Boolean)}`, textContent: m[0] }));
    at = m.index + m[0].length;
  }
  out.append(text.slice(at));
  return out;
}

export class Panel {
  constructor(app, $) {
    Object.assign(this, { app, $, box: $('panel'), body: $('panel-body'), mode: null, file: 0 });
    $('panel-close').onclick = () => this.close();
  }
  open(mode, title) {
    this.leaveBench();
    this.mode = this.box.dataset.mode = mode;
    this.box.hidden = false;
    this.$('panel-title').textContent = title;
    for (const id of ['source', 'bench']) this.$(id).setAttribute('aria-pressed', mode === id);
    this.app.reframe();
    this.body.replaceChildren();
  }
  close() { this.leaveBench(); this.mode = null; this.box.hidden = true; for (const id of ['source', 'bench']) this.$(id).setAttribute('aria-pressed', false); this.app.mark = -1; this.app.reframe(); }
  toggle(mode) { this.mode === mode ? this.close() : this[mode](); }

  // ---- workbench ----
  bench() {
    const { app } = this, before = app.runner.speed.id;
    this.open('bench', 'Workbench');
    app.pick = -1;
    app.runner.startBench();
    this.before = before;
    this.tool = new Workbench(app);
    this.body.append(...this.tool.nodes);
    this.tool.feed();
    app.showSpeed();
    app.fly('cpu');
  }
  leaveBench() {
    const { runner } = this.app;
    if (!runner.bench) return;
    runner.stopBench();
    runner.delaysPerSecond = 40;
    this.app.setSpeed(this.before);
  }

  // ---- why ----
  async why(x, y) {
    const { app } = this, { runner } = app, before = runner.speed.id;
    app.setSpeed('pause');
    app.setAim(false, true);
    if (runner.machine.chip.holds.size) {
      this.open('why', 'Why this pixel?');
      this.body.append(el('p', { textContent: 'The explanation works by replaying the program on a sound processor, and this one is damaged. Repair it, let the game run on, and ask again.' }));
      return;
    }
    app.lit = { x, y };
    app.mark = 0xb000 + y * 160 + x;
    this.open('why', `Why pixel ${x}, ${y}?`);
    const status = el('p', { textContent: 'Walking back through what ran…' });
    this.body.append(status);
    const snaps = runner.snaps.slice(Math.max(0, runner.snaps.findLastIndex(s => s.edit))).map(s => ({ cycle: s.cycle, ram: s.ram, x: s.state.slice(S.X, S.X + 32), pc: s.state[S.PC] }));
    const r = await explain({
      x, y, snaps, end: runner.cycle, keyLog: runner.keyLog, words: cartridge.words, functions: cartridge.functions, deps: cartridge.dependence,
      pause: n => { status.textContent = `Walking back through what ran… ${(n / 1e6).toFixed(0)} million instructions`; return new Promise(done => setTimeout(done)); },
    });
    if (this.mode !== 'why') return;
    this.body.replaceChildren(...this.story(r, x, y, before));
  }
  story(r, x, y, before) {
    const { app } = this, { ram } = app.machine, value = ram[r.target], colour = [2, 1, 0].map(i => ram[0xfb00 + 4 * value + i]);
    const css = `rgb(${colour})`, now = app.runner.cycle;
    const swatch = el('div', { className: 'swatch' }, el('i'), el('p', { textContent: `Memory byte ${r.target.toString(16)} holds ${value}. Colour ${value} in the table is #${colour.map(c => c.toString(16).padStart(2, '0')).join('')}.` }));
    swatch.firstChild.style.background = css;
    const play = el('div', { className: 'row' }, el('button', { type: 'button', className: 'go', textContent: 'Resume', onclick: () => { this.close(); app.lit = null; app.setSpeed(before === 'pause' ? 'full' : before); app.fly('screen'); } }), el('button', { type: 'button', textContent: 'Pick another pixel', onclick: () => { this.close(); app.setAim(true); } }));
    if (!r.found) return [swatch, el('p', { textContent: `Nothing has written to it in the last ${ago(r.walked)}. It was drawn before that and has not changed since.` }), play];

    const steps = [], add = (events, note) => { const place = cartridge.at(events[0].pc); if (place) steps.push({ place, events, note }); };
    const path = r.key ? r.keyChain : [r.paint, ...r.direct];
    for (const e of path) {
      const place = cartridge.at(e.pc), last = steps.at(-1);
      if (!place) continue;
      if (last && last.place.file === place.file && last.place.line === place.line) last.events.push(e);
      else add([e]);
    }
    // Repeated visits to the same line (a loop, or one step per frame) collapse into one entry
    const shown = [];
    for (const s of steps) {
      const twin = shown.findLast(o => o.place.file === s.place.file && o.place.line === s.place.line);
      if (twin) { twin.times = (twin.times ?? 1) + 1; twin.last = s; } else shown.push(s);
    }
    const item = (s, i) => {
      const made = s.events.find(e => e.via === 'made' && cartridge.target(e)), name = made && cartridge.target(made), decided = s.events.some(e => e.via === 'decided');
      const e = s.events[0], when = now - e.cycle;
      const facts = [i === 0 ? 'Drew the pixel' : decided ? 'Decided that this would run' : name ? `${name} became ${made.op === 0x23 || made.value < 4096 && made.value > -4096 ? made.value : `0x${(made.value >>> 0).toString(16)}`}` : 'Supplied a value', `${ago(when)} ago`, s.times > 1 ? (ago(now - s.last.events[0].cycle) === ago(when) ? `${s.times} times` : `${s.times} times, back to ${ago(now - s.last.events[0].cycle)} ago`) : null].filter(Boolean).join(', ');
      const code = el('code');
      code.append(highlight(s.place.text));
      return el('li', {}, el('button', { type: 'button', className: 'place', textContent: `${s.place.name}, line ${s.place.line}, in ${cartridge.functionAt(e.pc) ?? 'startup'}`, onclick: () => this.source(s.place) }), code, el('p', { textContent: `${facts}.` }),
        el('button', { type: 'button', textContent: 'Go to this moment', onclick: () => this.visit(e) }));
    };
    const verdict = r.key
      ? `Because ${KEYS.filter((_, b) => (r.key.value >> b) & 1).join(' and ')} ${KEYS.filter((_, b) => (r.key.value >> b) & 1).length > 1 ? 'were' : 'was'} held ${ago(now - r.key.cycle)} ago.`
      : r.truncated || r.walked < now ? `No key press had a hand in it during the last ${ago(r.walked)}: the program decided by itself.` : 'No key press had a hand in it: the program decided by itself.';
    const MAX = 14, list = shown.length > MAX ? [...shown.slice(0, MAX - 3), null, ...shown.slice(-2)] : shown;
    return [swatch, el('p', { className: 'verdict', textContent: verdict }), play,
      el('p', { textContent: `Followed ${r.events.length.toLocaleString('en-US')} instructions out of ${r.walked.toLocaleString('en-US')} replayed. Newest first:` }),
      el('ol', { className: 'steps' }, ...list.map((s, i) => (s ? item(s, i) : el('li', { className: 'gap', textContent: `${shown.length - MAX + 1} more steps` })))),
      r.key ? el('p', { className: 'end', textContent: 'And that value came in through the wires from the buttons.' }) : null].filter(Boolean);
  }
  // Rewind to just before an instruction and watch it run on the chip
  visit(e) {
    const { app } = this;
    app.runner.seek(e.cycle);
    app.setSpeed('gates');
    app.fly('cpu');
  }

  // ---- source ----
  source(place) {
    if (place) this.file = place.file;
    this.open('source', 'Source');
    const tabs = el('div', { className: 'files', role: 'group' }, ...cartridge.files.map((f, i) => el('button', { type: 'button', textContent: f.name, ariaPressed: i === this.file, onclick: () => { this.keep(); this.file = i; this.source(); } })));
    const file = cartridge.files[this.file], text = this.draft?.[this.file] ?? file.text;
    this.area = el('textarea', { id: 'editor', value: text, spellcheck: false, wrap: 'off', ariaLabel: `Source of ${file.name}` });
    this.under = el('pre', { ariaHidden: true });
    this.gutter = el('pre', { className: 'gutter', ariaHidden: true });
    this.bar = el('i', { className: 'line', hidden: true });
    const paint = () => { this.under.replaceChildren(highlight(this.area.value), '\n'); this.gutter.textContent = this.area.value.split('\n').map((_, i) => i + 1).join('\n'); };
    this.area.oninput = () => { paint(); this.keep(); this.errors.textContent = 'Changed. Run it to see what it does.'; };
    this.area.onkeydown = e => {
      if (e.key === 'Tab') { e.preventDefault(); this.area.setRangeText('  ', this.area.selectionStart, this.area.selectionEnd, 'end'); this.area.oninput(); }
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); this.run(); }
    };
    paint();
    this.errors = el('div', { className: 'errors', role: 'status', textContent: 'Edit it and run: the compiler is part of this page.' });
    this.code = el('div', { className: 'code' }, el('div', { className: 'sheet' }, this.gutter, el('div', { className: 'text' }, this.bar, this.under, this.area)));
    this.body.append(tabs, this.code, this.errors, el('div', { className: 'row' },
      el('button', { type: 'button', className: 'go', textContent: 'Run', onclick: () => this.run() }),
      el('button', { type: 'button', textContent: 'Undo all changes', onclick: () => { this.draft = null; this.run(cartridge.original.map(f => ({ ...f }))); this.source(); } })));
    if (place) this.show(place.line, true);
  }
  keep() { if (this.mode === 'source') (this.draft ??= {})[this.file] = this.area.value; }
  run(files) {
    files ??= cartridge.files.map((f, i) => ({ name: f.name, text: this.draft?.[i] ?? f.text }));
    const t = performance.now(), ok = cartridge.build(files), ms = Math.round(performance.now() - t);
    if (!ok) {
      this.errors.replaceChildren(...cartridge.errors.slice(0, 6).map(e => el('button', { type: 'button', textContent: `${e.file}, line ${e.line}: ${e.msg}`, onclick: () => { this.keep(); this.source({ file: cartridge.files.findIndex(f => f.name === e.file), line: e.line }); } })));
      return;
    }
    this.draft = null;
    this.app.insert();
    this.errors.textContent = `Compiled in ${ms} ms to ${(cartridge.image.length / 1024).toFixed(1)} KB. Running.`;
  }
  show(line, scroll) {
    const h = 20;
    this.bar.hidden = false;
    this.bar.style.top = `${(line - 1) * h}px`;
    const { scrollTop, clientHeight } = this.code, y = (line - 1) * h;
    if (scroll || y < scrollTop + h || y > scrollTop + clientHeight - 2 * h) this.code.scrollTop = y - clientHeight / 2;
  }
  // Follow the running program when it is slow enough to read
  frame(place) {
    if (this.mode !== 'source' || !place || this.draft?.[this.file] !== undefined) return;
    if (place.file !== this.file) { if (document.activeElement === this.area) return; this.file = place.file; this.source(); }
    if (place.line !== this.line) { this.line = place.line; this.show(place.line); }
  }
}
export const pixelRect = ({ x, y }) => ({ x: SCREEN.x + x * PIXEL, y: SCREEN.y + y * PIXEL, w: PIXEL, h: PIXEL });
