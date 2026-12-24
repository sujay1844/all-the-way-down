// Tiny C compiler driver: source files in, memory image plus debug information out. See docs/SPEC.md.
import { tokenize } from './lexer.js';
import { newProgram, parse } from './parser.js';
import { typeName } from './types.js';
import { lower } from './lower.js';
import { resetIR } from './ir.js';
import { promote } from './ssa.js';
import { markEscapes, summarize } from './alias.js';
import { cleanCfg, removeDead, simplify } from './opt.js';
import { inlineCalls, sizeOf } from './inline.js';
import { hoist, reassociate, reduceStrength, shiftCounters } from './loops.js';
import { dedupe, legalize } from './legalize.js';
import { allocate } from './regalloc.js';
import { emit } from './emit.js';
import { MEMORY_END, link, placeGlobals } from './link.js';
import runtime from './runtime.c.js';

const STACK_RESERVE = 1024, MAX_ERRORS = 50;
const BUILTINS = ['__divsi3', '__udivsi3', '__copy', '__zero'];

export function compile(files) {
  resetIR();
  const sources = [...files, { name: 'runtime.c', text: runtime }], fileNames = sources.map(f => f.name), errors = [];
  const error = (tok, msg) => {
    const e = { file: fileNames[tok.file], line: tok.line, col: tok.col, msg };
    if (errors.length < MAX_ERRORS && !errors.some(o => o.file === e.file && o.line === e.line && (o.col === e.col || o.msg === msg))) errors.push(e);
  };
  const failed = () => {
    errors.sort((a, b) => fileNames.indexOf(a.file) - fileNames.indexOf(b.file) || a.line - b.line || a.col - b.col);
    return { ok: false, errors, image: new Uint8Array(0), entry: 0, lines: new Int32Array(0), fileNames, functions: [], globals: [], asm: [] };
  };
  const top = { file: 0, line: 1, col: 1 };

  // Front end.
  const program = newProgram();
  const units = [files.flatMap((f, i) => /\.h$/.test(f.name) ? [] : [i]), [files.length]]; // headers come in by #include
  for (const unit of units) if (unit.length) parse(tokenize(sources, unit, error), program, error);
  if (errors.length) return failed();
  const main = program.externs.get('main'), builtins = Object.fromEntries(BUILTINS.map(name => [name, program.externs.get(name)]));
  if (!main?.body) error(top, "there is no 'main' function");
  else if (main.params.length) error(main.tok, "'main' must be declared as void main(void)");
  if (errors.length) return failed();

  // Lower everything reachable from main, callees before callers.
  const order = reachable(main, sym => {
    if (sym.body) return sym.ir = lower(sym, builtins);
    error(sym.tok, `function '${sym.name}' is declared but never defined`);
  }, builtins);
  if (errors.length) return failed();
  for (const fn of order) { promote(fn); markEscapes(fn); }

  // Optimise and inline bottom-up, so that callers receive finished bodies and know what their callees do to memory.
  const calls = countCalls(order);
  for (const fn of order) {
    simplify(fn);
    if (inlineCalls(fn, calls)) {
      for (const s of fn.slots) s.escapes = false;
      markEscapes(fn);
      promote(fn);
      simplify(fn);
    }
    fn.noInline = fn.blocks.some(b => b.ins.some(i => i.op === 'call' && !i.sym.ir.ready)); // recursive
    fn.sym.effects = summarize(fn);
    fn.inlineSize = sizeOf(fn);
    fn.ready = true;
  }
  const kept = new Set(reachable(main, sym => sym.ir, builtins)), live = order.filter(fn => kept.has(fn));

  // Loops, then machine-level work, which needs the addresses of the globals.
  for (const fn of live) {
    simplify(fn);
    hoist(fn);
    reassociate(fn);
    hoist(fn);
    simplify(fn);
    shiftCounters(fn);
    reduceStrength(fn);
    simplify(fn);
    hoist(fn);
  }
  const globals = usedGlobals(live);
  for (const g of globals) if (!g.defined) error(g.tok, `'${g.name}' is declared extern but never defined`);
  if (errors.length) return failed();
  const codeStart = placeGlobals(globals);
  const compiled = live.map(fn => {
    legalize(fn, builtins);
    dedupe(fn);
    hoist(fn, false);
    dedupe(fn);
    cleanCfg(fn);
    removeDead(fn); // last: a dead instruction would be left without a register
    allocate(fn);
    return { sym: fn.sym, ...emit(fn) };
  });
  const { image, lines, asm } = link(compiled, globals, codeStart, main);
  const room = MEMORY_END - STACK_RESERVE;
  if (image.length > room) error(top, `the program is too big: ${image.length} bytes of code and data, but only ${room} fit below the stack`);
  return {
    ok: !errors.length, errors, image, entry: 0, lines, fileNames, asm,
    functions: compiled.map(u => ({
      name: u.sym.name, start: u.start, end: u.end,
      vars: u.vars.map(v => v.ranges ? { ...v, ranges: v.ranges.map(r => r.map(k => u.addresses[k])) } : v),
    })),
    globals: globals.map(g => ({ name: g.name, addr: g.addr, size: g.type.size, type: typeName(g.type) })).sort((a, b) => a.addr - b.addr),
  };
}

/** Functions called from main, directly or not, in post-order. `body(sym)` yields a function's IR. */
function reachable(main, body, builtins) {
  const order = [], seen = new Set();
  const visit = sym => {
    if (seen.has(sym)) return;
    seen.add(sym);
    const fn = body(sym);
    if (!fn) return;
    for (const b of fn.blocks) for (const i of b.ins) {
      if (i.op === 'call') visit(i.sym);
      else if (i.op === 'div' || i.op === 'rem') visit(builtins.__divsi3);
      else if (i.op === 'divu' || i.op === 'remu') visit(builtins.__udivsi3);
    }
    order.push(fn);
  };
  visit(main);
  return order;
}

function countCalls(fns) {
  const counts = new Map();
  for (const fn of fns) for (const b of fn.blocks) for (const i of b.ins) if (i.op === 'call') counts.set(i.sym, (counts.get(i.sym) ?? 0) + 1);
  return counts;
}

function usedGlobals(fns) {
  const used = new Set();
  const visit = g => { if (used.has(g)) return; used.add(g); g.relocs?.forEach(r => visit(r.sym)); };
  for (const fn of fns) for (const b of fn.blocks) for (const list of [b.phis, b.ins]) for (const i of list) if (i.op !== 'dbg') for (const a of i.args) if (a.op === 'gaddr') visit(a.sym);
  return [...used];
}
