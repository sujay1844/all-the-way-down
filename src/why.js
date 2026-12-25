// "Why is this pixel lit?" A dynamic backward slice: replay the recent past on the reference model while
// recording it, then walk backwards from the store that painted the pixel, following every value to the
// instruction that produced it, and every instruction to the branch that let it run, until a key press.
import { ISS, FB, RAM_SIZE } from './iss.js';

const OP = { LUI: 0x37, AUIPC: 0x17, JAL: 0x6f, JALR: 0x67, BRANCH: 0x63, LOAD: 3, STORE: 0x23, IMM: 0x13, REG: 0x33 };
const field = i => ({ op: i & 127, rd: (i >> 7) & 31, f3: (i >> 12) & 7, rs1: (i >> 15) & 31, rs2: (i >> 20) & 31 });
const branchTarget = (pc, i) => pc + (((i >> 31) << 12) | ((i << 4) & 0x800) | ((i >> 20) & 0x7e0) | ((i >> 7) & 0x1e));
const jumpTarget = (pc, i) => pc + (((i >> 31) << 20) | (i & 0xff000) | ((i >> 9) & 0x800) | ((i >> 20) & 0x7fe));
const isCall = f => (f.op === OP.JAL || f.op === OP.JALR) && f.rd === 1;
const isReturn = f => f.op === OP.JALR && f.rd === 0 && f.rs1 === 1;

// Which branch decides whether an instruction runs: static control dependence, from postdominators
export function controlDependence(words, functions) {
  const deps = new Map();
  for (const { start, end } of functions) {
    const at = [];
    for (let pc = start; pc < end; pc += 4) at.push(pc);
    const exit = at.length, index = pc => (pc >= start && pc < end ? (pc - start) / 4 : exit);
    const next = at.map((pc, k) => {
      const i = words[pc / 4], f = field(i);
      if (f.op === OP.BRANCH) return [k + 1, index(branchTarget(pc, i))];
      if (f.op === OP.JAL && f.rd === 0) return [index(jumpTarget(pc, i))];
      if (f.op === OP.JALR && f.rd === 0) return [exit];
      return [k + 1 > exit ? exit : k + 1];
    });
    // Endless loops never reach the exit; give the last instruction of each a pretend way out
    const back = Array.from({ length: exit + 1 }, () => []), flow = next.map(to => [...to]);
    next.forEach((to, k) => to.forEach(t => back[t].push(k)));
    const reaches = new Uint8Array(exit + 1), mark = from => { const todo = [from]; reaches[from] = 1; while (todo.length) for (const k of back[todo.pop()]) if (!reaches[k]) { reaches[k] = 1; todo.push(k); } };
    mark(exit);
    for (let k = exit - 1; k >= 0; k--) if (!reaches[k]) { flow[k].push(exit); back[exit].push(k); mark(k); }
    // immediate postdominators (Cooper, Harvey & Kennedy) on the reversed graph
    const order = [], seen = new Uint8Array(exit + 1), stack = [[exit, 0]];
    seen[exit] = 1;
    while (stack.length) {
      const top = stack.at(-1), to = back[top[0]][top[1]++];
      if (to === undefined) { order.push(top[0]); stack.pop(); } else if (!seen[to]) { seen[to] = 1; stack.push([to, 0]); }
    }
    const rank = new Int32Array(exit + 1).fill(-1);
    order.forEach((k, r) => { rank[k] = r; });
    const ipdom = new Int32Array(exit + 1).fill(-1);
    ipdom[exit] = exit;
    for (let changed = true; changed;) {
      changed = false;
      for (let r = order.length - 2; r >= 0; r--) {
        const k = order[r];
        let d = -1;
        for (let t of flow[k]) {
          if (ipdom[t] < 0) continue;
          if (d < 0) { d = t; continue; }
          while (d !== t) { while (rank[d] < rank[t]) d = ipdom[d]; while (rank[t] < rank[d]) t = ipdom[t]; }
        }
        if (d >= 0 && ipdom[k] !== d) { ipdom[k] = d; changed = true; }
      }
    }
    next.forEach((to, k) => {
      if (to.length < 2 || ipdom[k] < 0) return;
      for (let t of to) for (; t !== ipdom[k] && t !== exit && t >= 0; t = ipdom[t]) {
        const list = deps.get(at[t]) ?? [];
        if (!list.includes(at[k])) deps.set(at[t], [...list, at[k]]);
      }
    });
  }
  return deps;
}

// Record a stretch of execution: for each clock the pc, the address touched and the value produced
function record(start, clocks, keyLog) {
  const iss = new ISS(start.ram);
  iss.x.set(start.x); iss.pc = start.pc; iss.cycle = start.cycle;
  const pcs = new Uint16Array(clocks), addr = new Int32Array(clocks), value = new Int32Array(clocks);
  let k = keyLog.findLastIndex(e => e.cycle <= start.cycle), n = 0;
  iss.keys = keyLog[k].keys;
  for (; n < clocks && !iss.halted; n++) {
    while (k + 1 < keyLog.length && keyLog[k + 1].cycle <= iss.cycle) iss.keys = keyLog[++k].keys;
    const pc = iss.pc, i = iss.load(pc), op = i & 127;
    pcs[n] = pc >> 2;
    if (op === OP.LOAD) addr[n] = (iss.x[(i >> 15) & 31] + (i >> 20)) | 0;
    else if (op === OP.STORE) { addr[n] = (iss.x[(i >> 15) & 31] + (((i >> 25) << 5) | ((i >> 7) & 31))) | 0; value[n] = iss.x[(i >> 20) & 31]; }
    iss.step();
    if (op !== OP.STORE && op !== OP.BRANCH) value[n] = iss.x[(i >> 7) & 31];
    else if (op === OP.BRANCH) value[n] = iss.pc !== pc + 4 ? 1 : 0;
  }
  return { first: start.cycle, n, pcs, addr, value, end: iss };
}

// Marks what is the same in two runs: the k-th time an instruction ran since the program last read the keys
// (once a frame, in a game) in one, against the same in the other
function unmoved(t, u) {
  const same = new Uint8Array(t.n), frames = r => { const at = [0]; for (let n = 0; n < r.n; n++) if (r.addr[n] === 0x10000) at.push(n); return [...at, r.n]; };
  const tf = frames(t), uf = frames(u), first = new Int32Array(RAM_SIZE / 4 + 1);
  for (let f = 0; f + 1 < Math.min(tf.length, uf.length); f++) {
    first.fill(0);
    for (let n = uf[f]; n < uf[f + 1]; n++) first[u.pcs[n] + 1]++;
    for (let i = 1; i < first.length; i++) first[i] += first[i - 1];
    const at = new Int32Array(uf[f + 1] - uf[f]), fill = first.slice(), next = first.slice();
    for (let n = uf[f]; n < uf[f + 1]; n++) at[fill[u.pcs[n]]++] = n;
    for (let n = tf[f]; n < tf[f + 1]; n++) {
      const pc = t.pcs[n], k = next[pc]++;
      if (k < first[pc + 1]) same[n] = t.value[n] === u.value[at[k]] && t.addr[n] === u.addr[at[k]];
    }
  }
  return same;
}

/**
 * x, y: a pixel, or target: any byte. snaps: [{ cycle, ram, x, pc }] oldest first; end: the present cycle.
 * `twin`: a different keyLog. With it, only what differs between the two runs is followed (`strict`). An instruction that does the same there, the same time round, explains nothing.
 * Walks back through at most maxClocks. `pause` is awaited between stretches so a page can stay alive.
 */
export async function explain({ x, y, target = FB + y * 160 + x, snaps, end, keyLog, words, deps, functions, maxClocks = 24e6, pause = () => {}, twin, strict = true, records = new Map() }) {
  const events = []; // instructions in the slice, newest first: { cycle, pc, value, addr, why: index of the consumer, via }
  const regs = new Int32Array(32).fill(-1), mem = new Map([[target, { by: -1 }]]), control = [];
  let paint = -1, depth = 0, key = -1, walked = 0, until = end, truncated = false;
  const calls = []; // return depth bookkeeping for the call stack of the paint

  for (let s = snaps.length - 1; s >= 0 && key < 0; s--) {
    if (snaps[s].cycle >= until) continue;
    if (walked >= maxClocks) { truncated = true; break; }
    const clocks = until - snaps[s].cycle, seen = records.get(s), t = seen?.t ?? record(snaps[s], clocks, keyLog), idle = seen?.idle ?? (twin && unmoved(t, record(snaps[s], clocks, twin)));
    records.set(s, { t, idle });
    until = snaps[s].cycle;
    walked += t.n;
    await pause(walked);
    for (let n = t.n - 1; n >= 0; n--) {
      const pc = t.pcs[n] * 4, i = words[t.pcs[n]], f = field(i);
      if (isReturn(f)) depth++;
      else if (isCall(f)) {
        // What ran unconditionally in a function ran because the function was called
        const c = twin ? control.findIndex(c => c.depth === depth && !c.branches) : -1;
        depth--;
        if (c >= 0) { const [{ by }] = control.splice(c, 1); control.push({ depth, branches: deps.get(pc), by }); }
        if (paint >= 0 && calls.length < 12 && depth < (calls.at(-1)?.depth ?? events[paint].depth)) calls.push({ pc, depth });
      }
      const why = [];
      if (f.op === OP.STORE) {
        const size = 1 << (f.f3 & 3);
        for (let b = 0; b < size; b++) { const need = mem.get(t.addr[n] + b); if (need) { why.push(need.by); mem.delete(t.addr[n] + b); } }
      } else if (f.op === OP.BRANCH) {
        for (let c = control.length - 1; c >= 0; c--) if (control[c].depth === depth && control[c].branches?.includes(pc)) { why.push(control[c].by); control.splice(c, 1); }
      } else if (f.rd && regs[f.rd] >= 0) { why.push(regs[f.rd]); regs[f.rd] = -1; }
      if (!why.length || (strict && idle?.[n])) continue;

      const id = events.length, e = { cycle: t.first + n, pc, value: t.value[n], addr: t.addr[n], op: f.op, depth, why: why[0], via: f.op === OP.BRANCH ? 'decided' : 'made', moved: !idle?.[n] };
      events.push(e);
      if (paint < 0) paint = id;
      if (f.op === OP.LOAD) {
        const a = t.addr[n];
        if (a === 0x10000) { if (e.value !== 0) { key = id; break; } continue; }
        if (a >= RAM_SIZE) continue; // the clock
        for (let b = 0; b < 1 << (f.f3 & 3); b++) if (!mem.has(a + b)) mem.set(a + b, { by: id });
      }
      // sources: registers read by this instruction (the stack pointer explains nothing)
      const need = r => { if (r && r !== 2 && regs[r] < 0) regs[r] = id; };
      if ([OP.REG, OP.BRANCH, OP.STORE].includes(f.op)) need(f.rs2);
      if ([OP.REG, OP.IMM, OP.LOAD, OP.STORE, OP.BRANCH].includes(f.op) || (f.op === OP.JALR && !isReturn(f))) need(f.rs1);
      if (id === paint || f.op !== OP.LOAD) {
        const branches = deps.get(pc);
        if (branches || (twin && !control.some(c => c.depth === depth && !c.branches))) control.push({ depth, branches, by: id });
      }
    }
  }
  const name = pc => functions.find(fn => pc >= fn.start && pc < fn.end)?.name;
  const chain = id => { const list = []; for (; id >= 0; id = events[id].why) list.push(events[id]); return list; };
  return {
    target, found: paint >= 0, paint: events[paint], events, truncated, walked,
    stack: paint >= 0 ? [name(events[paint].pc), ...calls.map(c => name(c.pc))].filter(Boolean) : [],
    key: key >= 0 ? events[key] : null, keyChain: key >= 0 ? chain(key).reverse() : [],
    // the most recent values that went straight into the pixel
    direct: events.slice(paint + 1).filter(e => { let k = e.why, d = 1; while (k > paint) { k = events[k].why; d++; } return k === paint && d < 9 && e.via === 'made'; }).slice(0, 40),
  };
}
