// Compiles the NAND netlist to WebAssembly. Every logic gate is evaluated on
// every clock. The speed comes from bit-parallelism: up to 32 gates created by one word-wide operation
// are evaluated by one 32-bit `and` followed by an `xor`.
import { RAM_SIZE, TICK } from '../iss.js';

export const STATE = RAM_SIZE; // layout of machine state after RAM, in words
export const S = { X: 0, PC: 32, CYCLE: 33, KEYS: 34, TONE: 35, HALT: 36, RST: 37, OUTN: 38, OUT: 64 };
const OUT_BYTES = 1024;

const op = { block: 2, loop: 3, if: 4, else: 5, end: 11, br: 12, brIf: 13, get: 0x20, set: 0x21, tee: 0x22, load: 0x28, store: 0x36,
  store8: 0x3a, const: 0x41, eqz: 0x45, eq: 0x46, ltu: 0x49, geu: 0x4f, add: 0x6a, sub: 0x6b, mul: 0x6c, and: 0x71, or: 0x72, xor: 0x73, shl: 0x74, shru: 0x76, select: 0x1b };
const I32 = 0x7f, VOID = 0x40;
const uleb = v => { const o = []; do { const b = v & 127; v >>>= 7; o.push(v ? b | 128 : b); } while (v); return o; };
const sleb = v => { const o = []; for (;;) { const b = v & 127; v >>= 7; if ((v === 0 && !(b & 64)) || (v === -1 && b & 64)) return [...o, b]; o.push(b | 128); } };

// Order groups so that inputs come first. Lanes of one group may depend on each other through other
// groups; such a group is emitted in several pieces.
function schedule(net, onReady) {
  const waiting = new Int32Array(net.a.length), users = Array.from({ length: net.nets }, () => []);
  const groups = new Map();
  net.a.forEach((a, g) => {
    const b = net.b[g];
    users[a].push(g); waiting[g]++;
    if (b !== a) { users[b].push(g); waiting[g]++; }
    const G = groups.get(net.group[g]) ?? { ready: [], left: 0 };
    G.left++;
    groups.set(net.group[g], G);
  });
  const full = [], partial = new Set();
  const settle = bits => bits.forEach(bit => users[bit].forEach(g => {
    if (--waiting[g]) return;
    const G = groups.get(net.group[g]);
    G.ready.push(g);
    if (G.ready.length === G.left) { full.push(G); partial.delete(G); } else partial.add(G);
  }));
  const drain = () => {
    while (full.length || partial.size) {
      const G = full.pop() ?? [...partial].reduce((x, y) => (y.ready.length / y.left > x.ready.length / x.left ? y : x));
      const lanes = G.ready;
      partial.delete(G);
      G.left -= lanes.length; G.ready = [];
      onReady(lanes);
      settle(lanes.map(g => net.out[g]));
    }
  };
  return { settle, drain };
}

export function compileNetlist(net) {
  const code = [], emit = (...bytes) => { for (const b of bytes) code.push(b); };
  let locals = 1; // local 0 is the number of clocks to run
  const local = () => locals++;
  const get = l => emit(op.get, ...uleb(l)), set = l => emit(op.set, ...uleb(l)), num = v => emit(op.const, ...sleb(v | 0));
  const loadWord = i => { num(0); emit(op.load, 2, ...uleb(STATE + 4 * i)); };
  const saveWord = (i, value) => { num(0); value(); emit(op.store, 2, ...uleb(STATE + 4 * i)); };

  const where = new Array(net.nets); // net -> { l: local, p: bit position }
  const place = (bits, l) => bits.forEach((bit, p) => { if (bit > 1) where[bit] = { l, p }; });
  const splats = new Map(), words = new Map();

  // Leave on the stack a word whose lane k holds nets[k] (lanes with no net may hold anything)
  function gather(nets) {
    const key = nets.join();
    if (words.has(key)) return get(words.get(key));
    const terms = new Map(), uses = new Map();
    let ones = 0;
    nets.forEach(n => n > 1 && uses.set(n, (uses.get(n) ?? 0) + 1));
    nets.forEach((n, lane) => {
      if (n === undefined || n === 0) return;
      if (n === 1) { ones |= 1 << lane; return; }
      const wide = uses.get(n) > 2, w = where[n];
      if (!w) throw new Error(`net ${n} used before it is computed`);
      const id = wide ? `s${n}` : `${w.l},${lane - w.p}`;
      const t = terms.get(id) ?? { n, wide, l: w.l, shift: lane - w.p, mask: 0 };
      t.mask |= 1 << lane;
      terms.set(id, t);
    });
    const care = nets.reduce((m, n, lane) => (n === undefined ? m : m | (1 << lane)), 0);
    let first = true;
    const join = () => { if (!first) emit(op.or); first = false; };
    for (const t of terms.values()) {
      if (t.wide) {
        if (!splats.has(t.n)) {
          const l = local(), w = where[t.n];
          num(0); get(w.l);
          if (w.p) { num(w.p); emit(op.shru); }
          num(1); emit(op.and, op.sub); set(l);
          splats.set(t.n, l);
        }
        get(splats.get(t.n));
      } else {
        get(t.l);
        if (t.shift) { num(Math.abs(t.shift)); emit(t.shift > 0 ? op.shl : op.shru); }
      }
      if (t.mask !== care) { num(t.mask); emit(op.and); }
      join();
    }
    if (ones || first) { num(ones); join(); }
    if (terms.size > 1) { const l = local(); emit(op.tee, ...uleb(l)); words.set(key, l); }
  }
  const exact = nets => { gather(nets); const care = nets.reduce((m, n, k) => (n > 0 ? m | (1 << k) : m), 0); if (care !== -1) { num(care); emit(op.and); } };

  let evaluated = 0;
  const { settle, drain } = schedule(net, lanes => {
    const A = [], B = [];
    let mask = 0;
    for (const g of lanes) { const k = net.lane[g]; A[k] = net.a[g]; B[k] = net.b[g]; mask |= 1 << k; }
    gather([...A]); // spreading turns holes into undefined
    if (A.some((x, k) => x !== B[k])) { gather([...B]); emit(op.and); }
    if (mask !== -1) { num(mask); emit(op.and); }
    num(mask); emit(op.xor);
    const l = local();
    set(l);
    for (const g of lanes) where[net.out[g]] = { l, p: net.lane[g] };
    evaluated += lanes.length;
  });

  const { pins, regs } = net;
  const stateLocal = new Map(regs.map(r => [r, local()]));
  const slot = r => (r.name === 'pc' ? S.PC : S.X + +r.name.slice(1));
  const L = { cycle: local(), keys: local(), rst: local(), instr: local(), data: local(), addr: local(), mask: local(), store: local(), start: local() };
  for (const r of regs) { loadWord(slot(r)); if (r.name === 'pc') { num(2); emit(op.shru); } set(stateLocal.get(r)); }
  loadWord(S.CYCLE); emit(op.tee, ...uleb(L.cycle)); set(L.start);
  loadWord(S.KEYS); set(L.keys);
  loadWord(S.RST); set(L.rst);

  emit(op.block, VOID, op.loop, VOID);
  get(0); emit(op.eqz, op.brIf, 1);
  loadWord(S.HALT); emit(op.brIf, 1);
  for (const r of regs) place(r.q, stateLocal.get(r));
  place(pins.rst.bits, L.rst);

  settle([0, 1, ...regs.flatMap(r => r.q), ...pins.rst.bits]);
  drain();
  exact(pins.iaddr.bits); num(RAM_SIZE - 4); emit(op.and, op.load, 2, 0); set(L.instr);
  place(pins.idata.bits, L.instr);
  settle(pins.idata.bits);
  drain();
  // data memory and memory-mapped I/O
  exact(pins.daddr.bits); emit(op.tee, ...uleb(L.addr)); num(RAM_SIZE); emit(op.ltu, op.if, I32);
  get(L.addr); num(~3); emit(op.and, op.load, 2, 0);
  emit(op.else);
  num(0);
  for (const [address, value] of [
    [0x10000, () => get(L.keys)],
    [0x10004, () => { get(L.cycle); num(Math.log2(TICK)); emit(op.shru); }],
    [0x10008, () => get(L.cycle)],
  ]) { value(); num(0); get(L.addr); num(~3); emit(op.and); num(address); emit(op.eq, op.select, op.or); }
  emit(op.end); set(L.data);
  place(pins.drdata.bits, L.data);
  settle(pins.drdata.bits);
  drain();
  if (evaluated !== net.a.length) throw new Error('combinational loop');

  // ---- clock edge: memory first, then registers ----
  exact(pins.dwdata.bits); set(L.store);
  exact(pins.wmask.bits); emit(op.tee, ...uleb(L.mask)); emit(op.if, VOID);
  get(L.addr); num(RAM_SIZE); emit(op.ltu, op.if, VOID);
  // spread the four byte enables into a 32-bit mask, then merge
  get(L.mask); num(0x204081); emit(op.mul); num(0x01010101); emit(op.and); num(255); emit(op.mul); set(L.mask);
  get(L.addr); num(~3); emit(op.and);
  get(L.addr); num(~3); emit(op.and, op.load, 2, 0); get(L.mask); num(-1); emit(op.xor, op.and);
  get(L.store); get(L.mask); emit(op.and, op.or, op.store, 2, 0);
  emit(op.else);
  get(L.addr); num(0x10010); emit(op.eq, op.if, VOID);
  saveWord(S.TONE, () => get(L.store));
  emit(op.end);
  get(L.addr); num(0x10014); emit(op.eq, op.if, VOID);
  loadWord(S.OUTN); num(OUT_BYTES - 1); emit(op.and); get(L.store); emit(op.store8, 0, ...uleb(STATE + 4 * S.OUT));
  saveWord(S.OUTN, () => { loadWord(S.OUTN); num(1); emit(op.add); });
  emit(op.end, op.end, op.end);
  saveWord(S.HALT, () => exact(pins.halt.bits));

  // Next state is computed for every register before any is overwritten
  for (const r of regs) {
    if (r.en[0] === 1) exact(r.d);
    else if (r.en[0] === 0) get(stateLocal.get(r));
    else {
      const { l, p } = where[r.en[0]];
      exact(r.d); get(stateLocal.get(r));
      get(l); num(1 << p); emit(op.and, op.select);
    }
  }
  for (const r of [...regs].reverse()) set(stateLocal.get(r));
  get(L.cycle); num(1); emit(op.add); set(L.cycle);
  get(0); num(1); emit(op.sub); set(0);
  emit(op.br, 0, op.end, op.end);

  for (const r of regs) saveWord(slot(r), () => { get(stateLocal.get(r)); if (r.name === 'pc') { num(2); emit(op.shl); } });
  saveWord(S.CYCLE, () => get(L.cycle));
  get(L.cycle); get(L.start); emit(op.sub, op.end);

  const section = (id, body) => [id, ...uleb(body.length), ...body];
  const str = s => [...uleb(s.length), ...[...s].map(c => c.charCodeAt(0))];
  const body = [1, ...uleb(locals - 1), I32];
  const size = body.length + code.length;
  const head = [0, 97, 115, 109, 1, 0, 0, 0,
    ...section(1, [1, 0x60, 1, I32, 1, I32]), ...section(2, [1, ...str('board'), ...str('mem'), 2, 0, 2]), ...section(3, [1, 0]),
    ...section(7, [1, ...str('run'), 0, 0])];
  const sized = uleb(size);
  const all = [head, [10, ...uleb(1 + sized.length + size), 1, ...sized], body, code];
  const bytes = new Uint8Array(all.reduce((t, x) => t + x.length, 0));
  all.reduce((at, x) => (bytes.set(x, at), at + x.length), 0);
  return bytes;
}

export class Machine {
  static async create(wasm, image) {
    const m = new Machine(), { buffer } = m.mem = new WebAssembly.Memory({ initial: 2 });
    m.chip = await m.build(wasm);
    m.ram = new Uint8Array(buffer, 0, RAM_SIZE);
    m.words = new Int32Array(buffer, 0, RAM_SIZE / 4);
    m.state = new Int32Array(buffer, STATE, 512);
    m.reset(image);
    return m;
  }
  // A chip that can be swapped in without disturbing memory or registers. `holds`: its damage, wire -> level
  async build(wasm, holds = new Map()) {
    const { instance } = await WebAssembly.instantiate(wasm, { board: { mem: this.mem } });
    return { run: instance.exports.run, holds };
  }
  reset(image) {
    this.ram.fill(0);
    this.ram.set(image);
    this.state.fill(0);
  }
  run(clocks) { return this.chip.run(clocks); }
  get pc() { return this.state[S.PC]; }
  get cycle() { return this.state[S.CYCLE] >>> 0; }
  get halted() { return this.state[S.HALT] !== 0; }
  set keys(v) { this.state[S.KEYS] = v; }
  get keys() { return this.state[S.KEYS]; }
  get tone() { return this.state[S.TONE]; }
  // What the CPU would read at an address (RAM or memory-mapped I/O)
  load(a) {
    if (a >>> 0 < RAM_SIZE) return this.words[a >>> 2];
    const m = a & ~3;
    return m === 0x10000 ? this.keys : m === 0x10004 ? (this.cycle / TICK) | 0 : m === 0x10008 ? this.cycle | 0 : 0;
  }
  // Instruction fetch sees only RAM, repeated through the address space
  fetch(pc) { return this.words[(pc & (RAM_SIZE - 1)) >>> 2]; }
  x(i) { return this.state[S.X + i]; }
  save() { return { ram: this.ram.slice(), state: this.state.slice(), chip: this.chip }; }
  restore(s) { this.ram.set(s.ram); this.state.set(s.state); this.chip = s.chip; }
}
