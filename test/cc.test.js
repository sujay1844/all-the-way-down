// Tests of the Tiny C compiler: directed programs, diagnostics, debug information, the disassembler against LLVM, the
// games against a clang build, and random programs against a clang + UBSan build. Parts that need LLVM or lld are skipped without them.
// More random programs: `node test/cc.test.js 5000 [first seed]`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compile } from '../src/cc/index.js';
import { disasm } from '../src/cc/disasm.js';
import { INSTRUCTIONS, encode } from '../src/cc/encode.js';
import runtime from '../src/cc/runtime.c.js';
import { ISS, MMIO, RAM_SIZE } from '../src/iss.js';
import { generate } from './cc-gen.js';

const LLVM = '/opt/homebrew/opt/llvm/bin/', LLD = '/opt/homebrew/bin/ld.lld';
const noClang = !existsSync(LLVM + 'clang') && 'needs LLVM', noLinker = noClang || (!existsSync(LLD) && 'needs ld.lld');
const COUNT = Number(process.argv[2]) || 75, FIRST_SEED = Number(process.argv[3]) || 1;
const PROBE = 0x10018; // see cc-gen.js

const dir = mkdtempSync(join(tmpdir(), 'cc-test-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
const run = (tool, args) => {
  const r = spawnSync(tool, args, { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`${tool}: ${r.stderr}`);
  return r.stdout;
};

const build = text => {
  const r = compile([{ name: 'a.c', text }]);
  assert.deepEqual(r.errors, []);
  return r;
};
const execute = (text, limit = 1e6) => {
  const m = new ISS(build(text).image);
  m.run(limit);
  assert.ok(m.halted, 'program did not finish');
  return m;
};
const PRINT = `#define PUTC (*(volatile int *)0x10014)
static void put(int c) { PUTC = c; }
static void print(int n) {
  char digits[12]; int i = 0; unsigned u = n;
  if (n < 0) { put('-'); u = -u; }
  do { digits[i++] = '0' + u % 10; u /= 10; } while (u);
  while (i) put(digits[--i]);
  put(' ');
}
`;
const prints = (body, expected, before = '') => assert.equal(execute(`${PRINT}${before}\nvoid main(void) { ${body} }`).out.trim(), expected);

test('expressions, conversions and operators', () => {
  prints('unsigned char c = 250; signed char s = 200; short h = 40000; c += 10; print(c); print(s); print(h);', '4 -56 -25536');
  prints('int a = -7; unsigned u = -7; print(a / 2); print(a % 4); print(a >> 1); print(u >> 28); print(u > a - 1);', '-3 -3 -4 15 1');
  prints('int x = 5; x <<= 2; x |= 3; x ^= 1; x %= 7; print(x); print(x++ + ++x); print(~x); print(!x); print(-x);', '1 4 -4 0 -3');
  prints('int i = 0, t = 0; (i++ && t++); (i++ || t++); print(i); print(t); print(i ? 10 : 20); print((i = 4, i * 2));', '2 0 10 8');
  prints('print(__mulh(-3, 0x40000000)); print(__mulhu(0xffffffff, 16)); print(sizeof(struct P)); print(sizeof x);', '-1 15 8 12', 'struct P { char a; int b; }; int x[3];');
  prints("print(NEXT); print(B); print(-2147483647 - 1); print('\\n'); print(0x7fffffff);", '8 -1 -2147483648 10 2147483647', '#define FIVE 5\n#define NEXT (FIVE + 3)\nenum { A = -2, B, C };');
});

test('memory: arrays, structs, pointers, initialisers', () => {
  prints('int i; for (i = 0; i < 3; i++) print(g[1][i]); print(p.t[1]); print(q->x); print(*r); print(s[1]); print(n[2].x);', '4 5 0 8 3 5 98 0',
    "int g[2][3] = {{1, 2, 3}, {4, 5}}; struct P { int x; short t[2]; }; struct P p = {3, {7, 8}}; struct P *q = &p; int *r = &g[1][1]; const char s[] = \"abc\"; struct P n[3] = {{1}};");
  prints('int a[4] = {1, 2}; int *e = a + 4, *p = a; while (p != e) print(*p++); print(e - a); swap(&a[0], &a[1]); print(a[0]);', '1 2 0 0 4 2',
    'static void swap(int *a, int *b) { int t = *a; *a = *b; *b = t; }');
  prints('struct L { struct L *next; int v; } a, b; a.next = &b; b.next = 0; a.v = 1; b.v = 2; { struct L *p; for (p = &a; p; p = p->next) print(p->v); }', '1 2');
  prints('int t[40] = {3, 1, 4}; char z[50] = {0}; print(t[2]); print(t[39]); print(z[49]); print(next()); print(next());', '4 0 0 1 2', 'static int next(void) { static int n; return ++n; }');
});

test('control flow', () => {
  prints('int i; for (i = 0; i < 9; i++) { if (i == 2) continue; if (i == 6) break; switch (i) { case 0: print(100); case 1: print(101); break; case 4: print(104); break; default: print(i); } }', '100 101 101 3 104 5');
  prints('int n = 3; do print(n); while (--n); while (n < 2) print(n++); print(fib(12)); print(odd(7));', '3 2 1 0 1 144 1',
    'int fib(int n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); } int odd(int n); int even(int n) { return n ? odd(n - 1) : 1; } int odd(int n) { return n ? even(n - 1) : 0; }');
  prints('print(f(1, 2, 3, 4, 5, 6, 7, 8));', '12345678', 'int f(int a, int b, int c, int d, int e, int f, int g, int h) { return ((((((a * 10 + b) * 10 + c) * 10 + d) * 10 + e) * 10 + f) * 10 + g) * 10 + h; }');
});

test('branches beyond 4 KB', () => {
  const far = Array.from({ length: 1500 }, (_, i) => `v[${i & 63}] += v[${i * 7 & 63}] ^ ${i};`).join('\n');
  prints(`int i; for (i = 0; i < 3; i++) { if (v[0] != 12345) { ${far} } } print(i);`, '3', 'volatile int v[64];');
});

test('division agrees with exact arithmetic', () => {
  const values = [0, 1, 2, 3, 5, 7, 10, 127, 128, 255, 256, 257, 1000, 4095, 65535, 65536, 65537, 0xffffff, 0x1000001, 0x3fffffff, 0x7fffffff, 0x80000000, 0x80000001, 0xaaaaaaab, 0xfffffffe, 0xffffffff];
  for (let k = 0, x = 88172645; k < 90; k++) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; values.push(x >>> k % 31 || 1); }
  const n = values.length, r = build(`unsigned v[${n}] = {${values.map(v => v + 'u').join(',')}}; unsigned h; int s;
    void main(void) { int i, j; for (i = 0; i < ${n}; i++) for (j = 1; j < ${n}; j++) {
      unsigned a = v[i], b = v[j]; h = h * 31 + a / b; h = h * 31 + a % b;
      if (!(a == 0x80000000u && b == 0xffffffffu)) { s = s * 31u + (int)a / (int)b; s = s * 31u + (int)a % (int)b; } } }`);
  let h = 0, s = 0;
  const mix = (sum, v) => Math.imul(sum, 31) + v | 0;
  for (const a of values) for (const b of values.slice(1)) {
    h = mix(mix(h, a / b | 0), a % b | 0);
    if (a !== 0x80000000 || b !== 0xffffffff) s = mix(mix(s, (a | 0) / (b | 0) | 0), (a | 0) % (b | 0) | 0);
  }
  const m = new ISS(r.image), read = name => m.dv.getInt32(r.globals.find(g => g.name === name).addr, true);
  m.run(1e7);
  assert.ok(m.halted);
  assert.deepEqual([read('h'), read('s')], [h, s]);
});

test('volatile accesses are neither removed, merged nor reordered', () => {
  const r = build(`#define KEYS (*(volatile int *)0x10000)
    #define TONE (*(volatile int *)0x10010)
    void main(void) { int i, k = KEYS + KEYS; KEYS; for (i = 0; i < 3; i++) TONE = 5; TONE = k; TONE = KEYS; }`);
  const m = new ISS(r.image), log = [];
  const { load, store } = m;
  m.load = function (a) { if (a === MMIO.KEYS) log.push('r'); return load.call(this, a); };
  m.store = function (a, v, n) { log.push('w' + v); store.call(this, a, v, n); };
  m.keys = 9;
  m.run(1000);
  assert.equal(log.filter(e => e[0] === 'r' || a(e)).join(' '), 'r r r w5 w5 w5 w18 r w9');
  function a(e) { return e !== 'w20' && e !== 'w0'; }
});

test('several files form one translation unit', () => {
  const r = compile([{ name: 'defs.h', text: '#ifndef D\n#define D\n#define SIZE 4\n#endif\n' }, { name: 'a.c', text: '#include "defs.h"\nstatic int twice(int x) { return x * 2; }\n' },
    { name: 'b.c', text: '#include "defs.h"\nint out;\n\nvoid main(void) {\n  out = twice(SIZE) + *(volatile int *)0x10000;\n}\n' }]);
  assert.deepEqual(r.errors, []);
  const main = r.functions.find(f => f.name === 'main'), load = r.asm.findIndex((t, i) => i * 4 >= main.start && t.startsWith('lw'));
  assert.equal(r.fileNames[r.lines[load] >> 20], 'b.c');
  assert.equal(r.lines[load] & 0xfffff, 5);
});

test('error messages', () => {
  const errors = text => compile([{ name: 'a.c', text }]).errors.map(e => `${e.line}:${e.col} ${e.msg}`);
  assert.deepEqual(errors('int x = 1\nint y;\nvoid main(void) { y = cuont; }'), ["1:10 expected ';' after the declaration but found 'int'", "3:23 'cuont' is not declared"]);
  assert.deepEqual(errors('void main(void) { int count = 1; cuont++;\n foo(3); return 1; }'),
    ["1:34 'cuont' is not declared; did you mean 'count'?", "2:2 function 'foo' is not declared", "2:17 'main' returns void, so return takes no value"]);
  assert.match(errors('void main(void) { float f; }')[0], /'float' is not supported/);
  assert.match(errors('struct P { int x; }; void main(void) { struct P p, *q = &p; q.x = 1; }')[0], /use '->'/);
  assert.match(errors('int a[20000]; void main(void) { a[1] = 2; }')[0], /too big: \d+ bytes/);
  assert.match(errors('int f(void); void main(void) { f(); }')[0], /never defined/);
  assert.match(errors('')[0], /no 'main'/);
});

test('disassembler agrees with llvm-objdump', { skip: noClang }, () => {
  let x = 1;
  const rnd = n => { x = Math.imul(x, 1103515245) + 12345 >>> 0; return (x >>> 8) % n; }, words = [];
  for (const [name, d] of Object.entries(INSTRUCTIONS)) for (let k = 0; k < 200 && name !== 'fence'; k++) {
    const reg = () => rnd(4) ? rnd(32) : 0, small = rnd(5) ? rnd(4096) - 2048 : rnd(3) - 1;
    const imm = { B: small * 2, J: (rnd(1 << 20) - (1 << 19)) * 2, U: rnd(1 << 20) << 12, SH: rnd(32) }[d.form] ?? small;
    words.push(encode(name, reg(), reg(), reg(), imm));
  }
  const raw = join(dir, 'code.bin'), object = join(dir, 'code.o');
  writeFileSync(raw, new Uint8Array(new Int32Array(words).buffer));
  run(LLVM + 'llvm-objcopy', ['-I', 'binary', '-O', 'elf32-littleriscv', '--rename-section=.data=.text,code', raw, object]);
  const theirs = run(LLVM + 'llvm-objdump', ['-d', '--mattr=+m', '--no-show-raw-insn', '--no-print-imm-hex', object]).split('\n')
    .map(l => /^\s*[0-9a-f]+:\s+(.*)$/.exec(l)?.[1]).filter(Boolean).map(l => l.replace(/\s+/g, ' ').replace(/ <.*>/, '').trim());
  assert.equal(theirs.length, words.length);
  words.forEach((w, i) => {
    const upper = theirs[i].replace(/^(lui|auipc) (\w+), (\d+)$/, (_, op, rd, n) => `${op} ${rd}, 0x${Number(n).toString(16)}`);
    if (!/^(prefetch|lpad)/.test(upper)) assert.equal(disasm(w, i * 4), upper); // hints that newer extensions give a name
  });
});

/** The machine with a clock that advances by reads of FRAME, so that two builds of different speed see the same input. */
class Lockstep extends ISS {
  constructor(image, script) { super(image); Object.assign(this, { script, reads: 0, frames: [] }); }
  load(addr) {
    if (addr === MMIO.FRAME) {
      if (this.reads % 8 === 0) this.frames.push(this.ram.subarray(0xb000, 0xff00).reduce((h, b) => Math.imul(h ^ b, 16777619), 0));
      return this.reads++ >> 3;
    }
    if (addr === MMIO.CYCLE) return 12345;
    if (addr !== MMIO.KEYS) return super.load(addr);
    const t = (this.reads >> 3) + this.script;
    return t % 30 < 8 ? [64, 16, 8, 2, 1, 16, 2, 32, 64, 4, 16, 8, 1, 2, 16, 16][(Math.floor(t / 30) * 7 + this.script) % 16] : 0;
  }
}

test('programs/ behave like a clang build', { skip: noLinker }, () => {
  const root = new URL('../programs/', import.meta.url), { order } = JSON.parse(readFileSync(new URL('manifest.json', root)));
  const files = order.map(name => ({ name, text: readFileSync(new URL(name, root), 'utf8') })), ours = compile(files);
  assert.deepEqual(ours.errors, []);
  const wide = `static inline int __mulh(int a, int b) { return (long long)a * b >> 32; }
    static inline unsigned __mulhu(unsigned a, unsigned b) { return (unsigned long long)a * b >> 32; }\n`;
  const path = name => join(dir, name);
  writeFileSync(path('games.c'), wide + files.map(f => f.text).join('\n'));
  writeFileSync(path('runtime.c'), `${wide}${runtime}
    int __modsi3(int a, int b) { return a - __divsi3(a, b) * b; } unsigned __umodsi3(unsigned a, unsigned b) { return a - __udivsi3(a, b) * b; }
    void *memset(void *to, int c, unsigned n) { char *p = to; while (n--) *p++ = c; return to; }
    void *memcpy(void *to, const void *from, unsigned n) { char *p = to; const char *q = from; while (n--) *p++ = *q++; return to; }`);
  writeFileSync(path('start.s'), '.section .text.start\n.globl _start\n_start: lui sp, 0xb\n call main\n ebreak\n');
  writeFileSync(path('link.ld'), 'SECTIONS { . = 0; .text : { *(.text.start) *(.text*) } .data : { *(.rodata* .srodata* .data* .sdata*) } .bss : { *(.sbss* .bss* COMMON) } /DISCARD/ : { *(.comment*) *(.riscv*) *(.eh_frame*) } }');
  const target = ['--target=riscv32', '-march=rv32i_zmmul', '-mabi=ilp32', '-c'];
  for (const name of ['games', 'runtime']) run(LLVM + 'clang', [...target, '-Oz', '-w', '-funsigned-char', '-ffreestanding', '-fno-builtin', '-ffunction-sections', path(name + '.c'), '-o', path(name + '.o')]);
  run(LLVM + 'clang', [...target, path('start.s'), '-o', path('start.o')]);
  run(LLD, ['-T', path('link.ld'), '--gc-sections', path('start.o'), path('games.o'), path('runtime.o'), '-o', path('games.elf')]);
  run(LLVM + 'llvm-objcopy', ['-O', 'binary', path('games.elf'), path('games.bin')]);
  for (const script of [0, 1000]) {
    const [a, b] = [ours.image, readFileSync(path('games.bin'))].map(image => {
      const m = new Lockstep(image, script);
      while (m.frames.length < 200 && m.cycle < 2e7) m.step();
      return m;
    });
    assert.deepEqual(a.frames, b.frames);
    assert.ok(a.cycle < b.cycle * 1.05, `slower than clang -Oz: ${a.cycle} against ${b.cycle} cycles`);
  }
});

/** Runs a random program; at each `PROBE = v;` every location the debug information gives for v must hold the stored value. */
function runProbed(r, source, seed) {
  const m = new ISS(r.image), text = source.split('\n'), { store } = m;
  const sites = new Map(); // address of the store -> did its variable have a location?
  m.store = function (addr, v, bytes) {
    store.call(this, addr, v, bytes);
    if (addr !== PROBE) return;
    const { pc } = this, line = r.lines[pc >> 2] & 0xfffff, name = /^\s*PROBE = (\w+);/.exec(text[line - 1])?.[1];
    assert.ok(name, `seed ${seed}: line ${line} is not where this store comes from`);
    const vars = r.functions.find(f => pc >= f.start && pc < f.end).vars;
    const here = vars.filter(e => e.name === name && (!e.ranges || e.ranges.some(([from, to]) => pc >= from && pc < to)));
    sites.set(pc, here.length > 0);
    for (const { type, loc, ranges } of here) {
      const at = this.x[2] + loc.sp, bits = ranges ? 0 : /char/.test(type) ? 24 : /short/.test(type) ? 16 : 0; // spilled values are whole words
      const word = loc.reg !== undefined ? this.x[loc.reg] : this.load(at) >> (bits && (at & 3) * 8) << bits;
      assert.equal(loc.reg !== undefined || !bits ? word : /unsigned|^char/.test(type) ? word >>> bits : word >> bits, v, `seed ${seed}, line ${line}: ${name} is not in ${JSON.stringify(loc)}`);
    }
  };
  m.run(3e7);
  return { m, probes: sites.size, found: [...sites.values()].filter(Boolean).length };
}

test(`${COUNT} random programs behave like a clang build`, { skip: noClang }, t => {
  const BATCH = 25;
  let undefinedBehaviour = 0, unfinished = 0, found = 0, probes = 0;
  for (let first = FIRST_SEED; first < FIRST_SEED + COUNT; first += BATCH) {
    // One native executable holds a batch of programs; their global names get a suffix to keep them apart.
    const seeds = Array.from({ length: Math.min(BATCH, FIRST_SEED + COUNT - first) }, (_, i) => first + i), sources = seeds.map(generate);
    const native = sources.map((s, i) => s.replace(/^#ifdef HOST\n([^]*?)#else[^]*?#endif/, (_, host) => i ? host.replace(/^.*(putchar\(int\)|#define main|__mulh).*\n/gm, '') : host.replace(/^#define main.*\n/m, ''))
      .replace(/\b(g\d+|f\d+|S|put|mix|show|sum|main|PROBE)\b/g, `$1_${i}`)).join('\n');
    const file = join(dir, 'random.c'), exe = join(dir, 'random');
    writeFileSync(file, `int atoi(const char *);\n${native}\nint main(int n, char **v) { switch (atoi(v[1])) { ${seeds.map((_, i) => `case ${i}: main_${i}(); break;`).join(' ')} } return 0; }\n`);
    run(LLVM + 'clang', ['-w', '-O0', '-funsigned-char', '-fsanitize=undefined', '-fno-sanitize-recover=all', file, '-o', exe]);
    seeds.forEach((seed, i) => {
      const r = build(sources[i]), reference = spawnSync(exe, [String(i)], { encoding: 'utf8', timeout: 20000 });
      if (reference.status !== 0) return undefinedBehaviour++;
      const result = runProbed(r, sources[i], seed);
      if (!result.m.halted && reference.stdout.startsWith(result.m.out) && result.m.cycle >= 3e7) return unfinished++;
      assert.equal(result.m.out, reference.stdout, `seed ${seed}`);
      found += result.found; probes += result.probes;
    });
  }
  t.diagnostic(`${undefinedBehaviour} skipped for undefined behaviour, ${unfinished} for running too long; ${found} of ${probes} probed variables had a location`);
  assert.ok(undefinedBehaviour + unfinished < COUNT / 10);
  assert.ok(found > probes * .7, 'debug information covers too little');
});
