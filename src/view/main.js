import { buildCPU } from '../hw/cpu.js';
import { compileNetlist, Machine } from '../hw/sim.js';
import { toPhysical } from '../hw/physical.js';
import { floorplan } from '../phys/floorplan.js';
import { FB, PAL } from '../iss.js';
import { Runner, SPEEDS, FULL } from '../machine/runner.js';
import { Camera } from './camera.js';
import { ChipData } from './chip-data.js';
import { DieView } from './die.js';
import { drawDevice } from './device.js';
import { Labels, TINTS, family } from './labels.js';
import { DIE, MEM, SCREEN, DEVICE, BUTTONS, CAVITY, PIXEL, inside, byteRect } from './world.js';
import { cartridge } from './cartridge.js';
import { describe, LEVELS } from './captions.js';
import { Journey } from './journey.js';
import { Panel, pixelRect } from './panel.js';
import { Tinker } from './tinker.js';

const $ = id => document.getElementById(id);
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

const READABLE = new Set(['pause', 'gates', 'step']); // speeds at which single instructions can be followed

async function unpack(base64) {
  const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

async function boot() {
  if (!cartridge.build()) throw new Error(cartridge.errors.map(e => `${e.file}:${e.line} ${e.msg}`).join('; '));
  const net = buildCPU(), phys = toPhysical(net), plan = floorplan(phys);
  const [bytes, machine] = await Promise.all([unpack(CHIP_DATA), Machine.create(compileNetlist(net), cartridge.image)]);
  const chip = new ChipData(bytes, phys, plan), runner = new Runner(machine, phys, net.regs, cartridge.image);
  const gl = $('chip').getContext('webgl2', { antialias: true, premultipliedAlpha: true });
  if (!gl) throw new Error('This page needs WebGL 2, which this browser does not offer.');
  const tint = Object.fromEntries(Object.entries(TINTS).map(([k, c]) => [k, [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16) / 255)]));
  const die = new DieView(gl, chip, phys, g => tint[family(phys.blocks[phys.block[g]])]);
  const canvas = new OffscreenCanvas(160, 120), paint = canvas.getContext('2d'), image = paint.createImageData(160, 120);
  const app = {
    phys, chip, runner, machine, die, cam: new Camera(), labels: new Labels(chip, phys), net,
    screen: { canvas, rgb: image.data }, pick: -1, mark: -1, aim: false, keys: 0, held: new Map(), time: 0, sections: cartridge.sections(),
    calm, gates: phys.a.length,
  };
  app.view = name => LEVELS.find(l => l.id === name).view(app);
  app.fly = (to, opts) => app.cam.fly(typeof to === 'string' ? app.view(to) : to, { still: calm, ...opts });
  app.setSpeed = id => { if (runner.bench) app.panel.close(); runner.setSpeed(id); showSpeed(); app.reframe(); };
  app.panel = new Panel(app, $);
  app.journey = new Journey(app, $);
  app.tinker = new Tinker(app);

  // ---- layout ----
  const back = $('back').getContext('2d'), front = $('front').getContext('2d');
  let dpr = 1;
  const resize = () => {
    dpr = Math.min(2, devicePixelRatio || 1);
    const w = innerWidth, h = innerHeight;
    for (const id of ['back', 'chip', 'front']) for (const [k, v] of [['width', w], ['height', h]]) if ($(id)[k] !== Math.floor(v * dpr)) $(id)[k] = v * dpr; // setting it clears it
    const bar = $('bar').offsetHeight, wide = w > 1000, strip = w > 1250 && READABLE.has(runner.speed.id) ? 74 : 0, right = $('panel').hidden ? 14 : $('panel').offsetWidth + 30;
    // Text lives in a column on the left when there is room, so views are framed in what remains
    app.cam.resize(w, h, wide ? { l: 316, t: 14, r: right, b: bar + 14 + strip } : { l: 8, t: w > 760 ? 14 : 60, r: 8, b: bar + 170 });
    $('now').style.left = `${(316 + w - right) / 2}px`;
    $('now').style.width = `${Math.min(620, w - right - 330)}px`;
    app.labels.bottom = bar;
    app.labels.inset = wide ? 316 : 0;
  };
  // The free area changed: keep what was in the middle there, and everything that was visible
  let shift = null;
  app.reframe = () => {
    const { cam } = app, { focus, z, free: before } = cam, from = { x: cam.x, y: cam.y, z };
    resize();
    const now = cam.free, rw = now.w / before.w, rh = now.h / before.h;
    if (rw === 1 && rh === 1) return;
    // Undoing the last change (a panel closed again) goes back to exactly the view before it
    const back = shift && shift.z === z && shift.free.w === now.w && shift.free.h === now.h && shift.from;
    const to = back || cam.at(focus.x, focus.y, z > 8 ? z : z * (rw < 1 || rh < 1 ? Math.min(rw, rh) : Math.max(rw, rh)));
    shift = { from, free: before, z: to.z };
    app.fly(to, { ms: 450 });
  };
  // Put a newly compiled program into the console
  app.insert = () => { app.journey.twins = null; runner.reset(cartridge.image); app.sections = cartridge.sections(); app.setSpeed('full'); };
  addEventListener('resize', resize);

  // ---- controls ----
  $('ladder').innerHTML = LEVELS.map(l => `<button type="button" data-id="${l.id}">${l.name}</button>`).join('');
  $('ladder').onclick = e => { const id = e.target.dataset.id; if (id) { app.journey.stop(); app.fly(id); } };
  $('speeds').innerHTML = SPEEDS.map(s => `<button type="button" data-id="${s.id}">${s.label}</button>`).join('');
  const showSpeed = app.showSpeed = () => { for (const b of $('speeds').children) b.setAttribute('aria-pressed', b.dataset.id === runner.speed.id); };
  $('speeds').onclick = e => { if (e.target.dataset.id) app.journey.stop(); if (e.target.dataset.id) app.setSpeed(e.target.dataset.id); };
  showSpeed();
  resize(); // only now does the bar have its final height
  app.cam.set(app.view('console'));
  document.fonts.ready.then(app.reframe);
  let resume = null;
  $('timeline').oninput = e => {
    app.journey.stop();
    resume ??= runner.speed.id;
    if (runner.speed.id !== 'pause') app.setSpeed('pause');
    runner.seek(runner.oldest + (runner.end - runner.oldest) * e.target.value / 1000);
  };
  $('timeline').onchange = () => { if (resume) app.setSpeed(resume); resume = null; };
  $('follow').onclick = () => app.journey.active ? app.journey.stop() : app.journey.start();
  $('why').onclick = () => app.setAim(!app.aim);
  $('source').onclick = () => { app.journey.stop(); app.panel.toggle('source'); };
  $('bench').onclick = () => { app.journey.stop(); app.panel.toggle('bench'); };
  $('mini').onclick = () => { app.journey.stop(); app.fly('screen'); };
  app.setAim = (on, stay) => { app.aim = on; if (on) app.panel.close(); $('why').setAttribute('aria-pressed', on); $('front').classList.toggle('aim', on); if (on) { app.journey.stop(); app.fly('screen'); } if (!stay) app.lit = null; };

  // ---- playing ----
  const KEYMAP = { ArrowLeft: 0, ArrowRight: 1, ArrowUp: 2, ArrowDown: 3, KeyZ: 4, KeyX: 5, Enter: 6, KeyA: 0, KeyD: 1, KeyW: 2, KeyS: 3 };
  const TAP = 40; // ms: the game looks at its buttons once a frame, so a quicker tap would go unseen
  const press = (who, bit) => { app.journey.pressed(); app.held.set(who, { bit, at: performance.now() }); update(); };
  const release = who => {
    const h = app.held.get(who), left = h && h.at + TAP - performance.now();
    if (left > 0) return setTimeout(() => app.held.get(who) === h && release(who), left);
    if (app.held.delete(who)) update();
  };
  const update = () => { app.keys = [...app.held.values()].reduce((k, { bit }) => k | 1 << bit, 0); runner.setKeys(app.keys); };
  const typing = e => /INPUT|TEXTAREA/.test(e.target.tagName) && e.target.id !== 'timeline';
  addEventListener('keydown', e => {
    if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.code in KEYMAP) { if (e.code === 'Enter' && e.target.tagName === 'BUTTON') return; e.preventDefault(); if (!e.repeat) press(e.code, KEYMAP[e.code]); return; }
    if (e.code === 'Space' && e.target.tagName !== 'BUTTON') { e.preventDefault(); app.setSpeed(runner.speed.id === 'pause' ? 'full' : 'pause'); }
    if (e.code === 'Escape') { app.pick = app.mark = -1; app.setAim(false); app.journey.stop(); app.panel.close(); }
    const level = LEVELS[+e.key - 1];
    if (level) { app.journey.stop(); app.fly(level.id); }
    if (e.key === '+' || e.key === '=') app.cam.zoomAt(app.cam.w / 2, app.cam.h / 2, 1.4);
    if (e.key === '-') app.cam.zoomAt(app.cam.w / 2, app.cam.h / 2, 1 / 1.4);
  });
  addEventListener('keyup', e => release(e.code));
  addEventListener('blur', () => { app.held.clear(); update(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { app.held.clear(); update(); } });

  // ---- moving about ----
  const surface = $('front'), pointers = new Map();
  let moved = 0, pinch = 0;
  const buttonAt = (x, y) => { const [wx, wy] = app.cam.toWorld(x, y); return BUTTONS.find(b => Math.hypot(b.x - wx, b.y - wy) < (b.pill ? 7500 : 9000)); };
  surface.addEventListener('wheel', e => {
    e.preventDefault();
    app.cam.zoomAt(e.clientX, e.clientY, Math.exp(-Math.max(-60, Math.min(60, e.deltaY * (e.deltaMode ? 20 : 1))) * (e.ctrlKey ? 0.012 : 0.0042)));
  }, { passive: false });
  surface.addEventListener('pointerdown', e => {
    surface.focus({ preventScroll: true });
    surface.setPointerCapture(e.pointerId);
    const b = !app.aim && buttonAt(e.clientX, e.clientY);
    if (b) return press(`p${e.pointerId}`, b.bit);
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    moved = 0;
  });
  surface.addEventListener('pointermove', e => {
    app.pointer = [e.clientX, e.clientY];
    const last = pointers.get(e.pointerId);
    if (!last) { surface.classList.toggle('press', !!buttonAt(e.clientX, e.clientY)); return; }
    const [dx, dy] = [e.clientX - last[0], e.clientY - last[1]];
    moved += Math.hypot(dx, dy);
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    if (moved < 4) return;
    surface.classList.add('drag');
    if (pointers.size === 1) return app.cam.pan(dx, dy);
    const [a, b] = [...pointers.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
    if (pinch) app.cam.zoomAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, d / pinch);
    app.cam.pan(dx / 2, dy / 2);
    pinch = d;
  });
  const up = e => {
    release(`p${e.pointerId}`);
    if (!pointers.delete(e.pointerId)) return;
    pinch = 0;
    surface.classList.remove('drag');
    if (moved < 4 && e.type === 'pointerup') click(e.clientX, e.clientY);
  };
  surface.addEventListener('pointerup', up);
  surface.addEventListener('pointercancel', up);
  surface.addEventListener('dblclick', e => { const [x, y] = app.cam.toWorld(e.clientX, e.clientY); app.fly({ x, y, z: app.cam.z * 4 }, { ms: 700 }); });
  const click = (px, py) => {
    if (app.journey.active) return;
    const [x, y] = app.cam.toWorld(px, py);
    if (app.aim && inside(SCREEN, x, y)) return app.panel.why(Math.floor((x - SCREEN.x) / PIXEL), Math.floor((y - SCREEN.y) / PIXEL));
    if (!inside(DIE, x, y)) { app.pick = -1; return; }
    const see = DieView.visibility(app.cam.z, 0), layers = see.m5 > 0.3 ? 4 : see.m4 > 0.3 ? 3 : see.m3 > 0.3 ? 2 : see.m2 > 0.3 ? 1 : 0;
    if (app.cam.z > 26 && chip.gate(x, y) >= 0) { // close up, the inputs of a gate are switches
      const g = chip.gate(x, y), at = x - chip.gateRect(g).x, net = at < 1.9 ? phys.a[g] : at < 3.1 ? phys.b[g] : phys.out[g];
      if (at < 3.1) app.tinker.toggle(net);
      app.pick = at >= 3.1 && net === app.pick ? -1 : net;
      return;
    }
    const wire = app.cam.z > 1.5 ? chip.wire(x, y, 1.5 / app.cam.z, layers) : -1, g = chip.gate(x, y);
    const hit = app.tinker.wire(wire >= 0 ? wire : g >= 0 && app.cam.z > 0.5 ? phys.out[g] : -1);
    app.pick = hit === app.pick ? -1 : hit;
  };

  // ---- touch buttons ----
  if (matchMedia('(pointer: coarse)').matches) {
    $('touch').hidden = false;
    $('touch').innerHTML = [[0, 'Left', 'left:14px;top:56px'], [1, 'Right', 'left:130px;top:56px'], [2, 'Up', 'left:72px;top:0'], [3, 'Down', 'left:72px;top:112px'], [4, 'A', 'right:14px;top:20px'], [5, 'B', 'right:82px;top:66px'], [6, 'Start', 'right:14px;top:112px']]
      .map(([bit, name, at]) => `<button type="button" data-bit="${bit}" style="${at}">${name}</button>`).join('');
    for (const b of $('touch').children) {
      b.onpointerdown = e => { e.preventDefault(); b.setPointerCapture(e.pointerId); b.classList.add('down'); press(`t${b.dataset.bit}`, +b.dataset.bit); };
      b.onpointerup = b.onpointercancel = () => { b.classList.remove('down'); release(`t${b.dataset.bit}`); };
    }
  }

  // ---- what is running, when it is slow enough to read ----
  let shownPc = -1;
  const showNow = () => {
    const on = READABLE.has(runner.speed.id) && !runner.bench && !app.journey.active, pc = machine.pc;
    $('now').hidden = !on;
    if (!on) { shownPc = -1; return; }
    const place = cartridge.at(pc);
    app.panel.frame(place);
    if (pc !== shownPc) {
      shownPc = pc;
      $('now-c').textContent = place ? place.text : '';
      $('now-place').textContent = place ? `${place.name}, line ${place.line}` : 'startup';
      $('now-asm').textContent = cartridge.instruction(pc);
    }
    $('now-delay').textContent = runner.gate ? `${runner.gate.delay} gate delays into this clock` : `clock ${machine.cycle.toLocaleString('en-US')}`;
  };

  // ---- things to do with what is in view ----
  const offer = (box, list, note = '') => {
    const key = note + list.map(o => o[0]).join() + app.pick;
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    box.hidden = !list.length;
    box.replaceChildren(note, ...list.map(([textContent, onclick, className = '']) => Object.assign(document.createElement('button'), { type: 'button', textContent, onclick, className })));
  };
  const mini = $('mini').firstElementChild.getContext('2d');

  // ---- each frame ----
  const palette = new DataView(machine.ram.buffer, PAL, 1024);
  let last = performance.now(), captionKey = '';
  const frame = now => {
    const ms = Math.min(100, now - last);
    last = now;
    app.time += ms;
    app.cam.step(ms);
    runner.frame(ms);
    const px = image.data, { ram } = machine;
    for (let i = 0; i < 19200; i++) { const c = palette.getUint32(4 * ram[FB + i], true); px[4 * i] = c >> 16; px[4 * i + 1] = (c >> 8) & 255; px[4 * i + 2] = c & 255; px[4 * i + 3] = 255; }
    paint.putImageData(image, 0, 0);
    app.labels.ram = ram;

    back.setTransform(dpr, 0, 0, dpr, 0, 0);
    front.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawDevice(back, app.cam, { screen: app.screen, keys: machine.keys, gates: app.gates });
    die.draw(app.cam, dpr, { runner, pick: app.pick, mark: app.mark });
    front.clearRect(0, 0, app.cam.w, app.cam.h);
    app.labels.draw(front, app.cam, app);
    if (app.mark >= 0 && app.lit) outline(front, app.cam, pixelRect(app.lit));
    showNow();

    const about = describe(app), cap = app.journey.active ? null : about;
    if (cap && cap.title + cap.body !== captionKey) {
      captionKey = cap.title + cap.body;
      $('caption').querySelector('h1').textContent = cap.title;
      $('caption').querySelector('p').textContent = cap.body;
    }
    if (!cap) captionKey = '';
    const level = LEVELS.findLast(l => app.cam.z >= l.from(app)) ?? LEVELS[0];
    for (const b of $('ladder').children) b.setAttribute('aria-current', b.dataset.id === (about.level ?? level.id));
    if (document.activeElement !== $('timeline') || !resume) $('timeline').value = runner.end > runner.oldest ? 1000 * (runner.cycle - runner.oldest) / (runner.end - runner.oldest) : 1000;
    offer($('acts'), app.tinker.offers(about.level ?? level.id));
    const held = machine.chip.holds.size;
    offer($('repairs'), app.tinker.repairs(), held ? `${held} wire${held > 1 ? 's' : ''} held` : '');
    $('mini').hidden = app.cam.w <= 1000 || !$('panel').hidden || app.cam.z < app.view('cpu').z * 0.8;
    if (!$('mini').hidden) mini.drawImage(canvas, 0, 0);
    if (runner.bench) app.panel.tool.frame();
    const behind = (runner.end - runner.cycle) / FULL;
    $('when').textContent = runner.halted ? 'Halted' : behind > 0.02 ? `${behind.toFixed(1)} s ago` : runner.speed.id === 'pause' ? 'Paused' : 'Live';
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  $('boot').classList.add('gone');
  window.atwd = app; // for the curious
}
function outline(ctx, cam, r) {
  const [x, y] = cam.toScreen(r.x, r.y), w = r.w * cam.z;
  if (w > cam.w) return;
  ctx.lineWidth = 3; ctx.strokeStyle = '#1d1723'; ctx.strokeRect(x - 5, y - 5, w + 10, w + 10);
  ctx.lineWidth = 2; ctx.strokeStyle = '#fff6e8'; ctx.strokeRect(x - 5, y - 5, w + 10, w + 10);
}
boot().catch(e => { $('boot').firstElementChild.textContent = e.message; console.error(e); });
