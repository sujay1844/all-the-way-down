// Random Tiny C program generator for differential testing. Programs print checksums; they avoid undefined behaviour by
// construction where that is cheap, and the driver discards the rest with the help of UBSan.
const TYPES = ['int', 'int', 'int', 'unsigned', 'unsigned', 'char', 'short', 'unsigned short', 'signed char', 'unsigned char'];
const INTERESTING = [0, 1, 2, 3, 5, 7, 8, 10, 15, 16, 31, 60, 100, 127, 128, 255, 256, 1000, 2047, 2048, 4095, 4096, 32767, 32768, 65535, 65536, 1000003, 0x7fffffff];

export function generate(seed) {
  let state = seed * 2654435761 >>> 0 || 1;
  const rnd = n => { state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state % n; };
  const chance = p => rnd(1000) < p * 1000;
  const pick = list => list[rnd(list.length)];
  const lines = [], globals = [], functions = [];
  let indent = 0, names = 0, scope = [], fn = null, budget = 0, loopDepth = 0, inSwitch = 0;
  const line = s => lines.push('  '.repeat(indent) + s);
  const fresh = p => p + names++;
  const literal = () => { const v = chance(.7) ? pick(INTERESTING) : rnd(0x7fffffff); return chance(.25) && v ? `(-${v})` : chance(.2) ? `${v}u` : `${v}`; };

  // Places: { text, type, writable }. Arrays are { array, type, size (power of two), dims, writable }.
  const visible = () => [...globals, ...scope];
  const index = (size, depth) => chance(.4) ? `${rnd(size)}` : `(${expr(depth - 1)}) & ${size - 1}`;
  const element = (a, depth) => {
    if (a.kind === 'array') return { text: `${a.name}[${index(a.size, depth)}]`, type: a.type, writable: a.writable };
    if (a.kind === 'grid') return { text: `${a.name}[${index(a.rows, depth)}][${index(a.size, depth)}]`, type: a.type, writable: a.writable };
    if (a.kind === 'struct' || a.kind === 'structs' || a.kind === 'structptr') {
      const f = pick(STRUCT), base = a.kind === 'structs' ? `${a.name}[${index(a.size, depth)}].` : a.kind === 'struct' ? `${a.name}.` : `${a.name}->`;
      return { text: base + f.name + (f.size ? `[${index(f.size, depth)}]` : ''), type: f.type, writable: a.writable };
    }
    if (a.kind === 'ptr') return { text: chance(.3) ? `(*${a.name})` : `${a.name}[${index(a.size, depth)}]`, type: a.type, writable: a.writable };
    return { text: a.name, type: a.type, writable: a.writable };
  };
  const place = (depth, writable) => {
    const all = visible().filter(v => !writable || v.writable), near = all.filter(v => scope.includes(v));
    return element(near.length && chance(.65) ? pick(near) : pick(all), depth);
  };

  const expr = depth => {
    if (depth <= 0 || chance(.12)) return chance(.3) ? literal() : place(0).text;
    const a = () => expr(depth - 1), k = rnd(30);
    if (k < 5) return `(int)((unsigned)${paren(a())} ${pick(['+', '-', '*'])} ${paren(a())})`;
    if (k < 7) return `(${paren(a())} & ${pick([255, 1023, 4095])}) ${pick(['+', '-', '*'])} (${paren(a())} & ${pick([15, 255, 1023])})`;
    if (k < 8) return `${place(depth - 1).text} ${pick(['+', '-'])} ${rnd(20)}`;
    if (k < 11) return `(${a()}) ${pick(['&', '|', '^'])} (${a()})`;
    if (k < 12) return `(unsigned)${paren(a())} << ${chance(.6) ? rnd(32) : `((${a()}) & 31)`}`;
    if (k < 14) return `${chance(.5) ? '(unsigned)' : ''}${paren(a())} >> ${chance(.6) ? rnd(32) : `((${a()}) & 31)`}`;
    if (k < 16) return `${chance(.4) ? '(unsigned)' : ''}${paren(a())} ${pick(['/', '%'])} ${pick(['3', '7', '10', '16', '64', '1000', '(-5)', '(-8)', '4096', '641u', '12345', '1u', '0x80000001u', '2'])}`;
    if (k < 17) return `${chance(.5) ? '(unsigned)' : ''}${paren(a())} ${pick(['/', '%'])} (((${a()}) & ${pick([3, 255, 65535])}) + 1)`;
    if (k < 21) return `(${a()}) ${pick(['<', '>', '<=', '>=', '==', '!='])} (${a()})`;
    if (k < 23) return `(${a()}) ${pick(['&&', '||'])} (${a()})`;
    if (k < 24) return `(${a()}) ? (${a()}) : (${a()})`;
    if (k < 25) return `${pick(['!', '~'])}${paren(a())}`;
    if (k < 26) return `-(int)(${paren(a())} & 0xffff)`;
    if (k < 28) return `(${pick(TYPES)})${paren(a())}`;
    if (k < 29) return `(int)${pick(['__mulhu((unsigned)', '__mulh((int)'])}${paren(a())}, ${paren(a())})`;
    const callable = functions.filter(f => f.pure && f !== fn);
    return callable.length ? call(pick(callable), depth - 1) : a();
  };
  const paren = s => /^\w+$/.test(s) ? s : `(${s})`;

  const pointerArgument = p => {
    const options = visible().filter(v => p.kind === 'structptr' ? v.kind === 'struct' || v.kind === 'structs' || v.kind === 'structptr'
      : (v.kind === 'array' || v.kind === 'ptr') && v.type === p.type && v.size >= p.size && (v.writable || !p.writable));
    if (!options.length) return null;
    const v = pick(options);
    return v.kind === 'struct' ? `&${v.name}` : v.kind === 'structs' ? `&${v.name}[${rnd(v.size)}]` : v.size > p.size && chance(.5) ? `${v.name} + ${rnd(v.size - p.size + 1)}` : v.name;
  };
  const call = (f, depth) => {
    const args = f.params.map(p => p.kind === 'scalar' ? expr(depth) : pointerArgument(p));
    if (args.includes(null)) return literal();
    if (f.recursive) args[0] = `${rnd(6)}`;
    return `${f.name}(${args.join(', ')})`;
  };

  const block = (depth, extra = () => {}) => {
    const saved = scope;
    scope = [...scope];
    indent++;
    if (chance(.4)) declareLocal();
    for (let n = 1 + rnd(4); n--;) statement(depth - 1);
    extra();
    indent--;
    scope = saved;
  };

  const statement = depth => {
    if (--budget < 0) depth = 0;
    const k = rnd(depth > 0 ? 28 : 13);
    if (k < 6) { const p = place(1, true); return line(`${p.text} = ${expr(3)};`); }
    if (k < 9) {
      const p = place(1, true), op = pick(['&', '|', '^', '>>', '+', '-', '*', '+', '-']);
      if (op === '>>') return line(`${p.text} >>= (${expr(1)}) & 7;`);
      return line(/int|short|char/.test(p.type) && p.type !== 'unsigned' && '*+-'.includes(op) ? `${p.text} ${op}= (${expr(2)}) & 63;` : `${p.text} ${op}= ${expr(2)};`);
    }
    if (k < 10) { const p = place(0, true); return line(p.type === 'int' ? `${p.text} = (${p.text} & 0xffffff) + 1;` : chance(.5) ? `${p.text}${pick(['++', '--'])};` : `${pick(['++', '--'])}${p.text};`); }
    if (k < 11) { const f = functions.length && pick(functions); return line(!f ? ';' : f.ret === 'void' ? `${call(f, 1)};` : `${place(0, true).text} = ${call(f, 2)};`); }
    if (k < 12) { // PROBE lines let the test compare a variable's value with the debug information
      const v = scope.filter(s => s.kind === 'scalar');
      return line(v.length && chance(.6) ? `PROBE = ${pick(v).name};` : `mix(${expr(2)});`);
    }
    if (k < 13) { // side effects behind short circuits
      const v = scope.filter(s => s.kind === 'scalar' && s.writable && s.type !== 'int');
      if (!v.length) return line(';');
      const x = pick(v), others = scope;
      scope = scope.filter(s => s !== x);
      line(`if ((${expr(1)}) ${pick(['&&', '||'])} (${x.name}${pick(['++', '--'])}, ${x.name} ${pick(['<', '>', '=='])} 9)) mix(${x.name});`);
      scope = others;
      return;
    }
    if (k < 17) {
      line(`if (${expr(2)}) {`); block(depth);
      if (chance(.5)) { line('} else {'); block(depth); }
      return line('}');
    }
    if (k < 22 && loopDepth < 3) {
      const i = fresh('i'), n = 1 + rnd(loopDepth ? 6 : 12), type = pick(['int', 'int', 'unsigned', 'char', 'short']);
      const head = pick([`for (${i} = 0; ${i} < ${n}; ${i}++)`, `for (${i} = ${n}; ${i} > 0; ${i}--)`, `for (${i} = ${rnd(3)}; ${i} < ${n * 3}; ${i} += ${1 + rnd(4)})`, `for (${i} = 0; ${i} != ${n}; ${i}++)`]);
      line(`{ ${type} ${i};`);
      line(`${head} {`);
      scope = [...scope, { kind: 'scalar', name: i, type, writable: false }];
      loopDepth++;
      const nested = inSwitch; inSwitch = 0;
      block(depth, () => { if (chance(.25)) line(`if (${expr(1)}) ${pick(['break', 'continue'])};`); });
      inSwitch = nested; loopDepth--;
      scope = scope.slice(0, -1);
      return line('} }');
    }
    if (k < 24 && loopDepth < 3) {
      const i = fresh('w'), post = chance(.5);
      line(`{ int ${i} = ${1 + rnd(8)};`);
      line(post ? 'do {' : `while (${i}${chance(.5) ? '-- > 0' : ` > 0 && (${i}--, 1)`}) {`);
      loopDepth++;
      const nested = inSwitch; inSwitch = 0;
      block(depth, () => { if (chance(.2)) line(`if (${expr(1)}) break;`); });
      inSwitch = nested; loopDepth--;
      return line(post ? `} while (--${i} > 0 && (${expr(1)})); }` : '} }');
    }
    if (k < 26) {
      line(`switch ((${expr(2)}) & ${pick([3, 7, 15])}) {`);
      inSwitch++; indent++;
      const labels = Array.from({ length: 16 }, (_, n) => n).filter(() => chance(.45));
      for (const v of labels) { line(`case ${v}:`); if (chance(.8)) { line('{'); block(depth); line('}'); } if (chance(.75)) line('break;'); }
      if (chance(.6)) { line('default:'); line('{'); block(depth); line('}'); }
      inSwitch--; indent--;
      return line('}');
    }
    if (k < 27 && fn && fn.ret !== 'void' && depth < 3) return line(`if (${expr(2)}) return ${expr(2)};`);
    line('{'); block(depth); line('}');
  };

  const STRUCT = Array.from({ length: 3 + rnd(4) }, (_, i) => ({ name: 'f' + i, type: pick(TYPES), size: chance(.25) ? 4 : 0 }));
  const scalarInit = () => literal();

  const declareLocal = () => {
    const k = rnd(12), name = fresh('v');
    if (k < 8) { const type = pick(TYPES); line(`${type} ${name} = ${expr(2)};`); return scope.push({ kind: 'scalar', name, type, writable: true }); }
    if (k < 9) {
      const type = pick(TYPES), size = pick([4, 8, 16]);
      line(`${type} ${name}[${size}] = {${Array.from({ length: 1 + rnd(size) }, () => chance(.5) ? literal() : `(${type})(${expr(1)})`).map(v => `(${type})${v}`).join(', ')}};`);
      return scope.push({ kind: 'array', name, type, size, writable: true });
    }
    if (k < 10) { line(`struct S ${name} = {${STRUCT.map(f => f.size ? '{1, 2}' : `(${f.type})(${expr(1)})`).join(', ')}};`); return scope.push({ kind: 'struct', name, writable: true }); }
    if (k < 11) {
      const targets = visible().filter(v => v.kind === 'array' && v.writable && v.size >= 8);
      if (!targets.length) return;
      const t = pick(targets), size = t.size / 2;
      line(`${t.type} *${name} = &${t.name}[${index(size, 1)}];`);
      return scope.push({ kind: 'ptr', name, type: t.type, size, writable: true });
    }
    const targets = visible().filter(v => (v.kind === 'structs' || v.kind === 'struct') && v.writable);
    if (!targets.length) return;
    const t = pick(targets);
    line(`struct S *${name} = &${t.name}${t.kind === 'structs' ? `[${index(t.size, 1)}]` : ''};`);
    scope.push({ kind: 'structptr', name, writable: true });
  };

  lines.push(PRELUDE);
  line(`struct S { ${STRUCT.map(f => `${f.type} ${f.name}${f.size ? `[${f.size}]` : ''};`).join(' ')} };`);
  for (let n = 4 + rnd(5); n--;) {
    const name = fresh('g'), type = pick(TYPES), k = rnd(12), st = chance(.5) ? 'static ' : '';
    const list = size => `{${Array.from({ length: size }, () => `(${type})${literal()}`).join(', ')}}`;
    if (k < 4) { line(`${st}${type} ${name}${chance(.6) ? ` = (${type})${literal()}` : ''};`); globals.push({ kind: 'scalar', name, type, writable: true }); }
    else if (k < 7) { const size = pick([4, 8, 16, 64]); line(`${st}${type} ${name}[${size}]${chance(.5) ? ` = ${list(size)}` : ''};`); globals.push({ kind: 'array', name, type, size, writable: true }); }
    else if (k < 8) { const size = pick([8, 16]); line(`static const ${type} ${name}[${size}] = ${list(size)};`); globals.push({ kind: 'array', name, type, size, writable: false }); }
    else if (k < 9) { line(`${st}${type} ${name}[4][8]${chance(.5) ? ` = {${list(8)}, ${list(3)}}` : ''};`); globals.push({ kind: 'grid', name, type, rows: 4, size: 8, writable: true }); }
    else if (k < 10) { line(`${st}struct S ${name};`); globals.push({ kind: 'struct', name, writable: true }); }
    else if (k < 11) { line(`struct S ${name}[8];`); globals.push({ kind: 'structs', name, size: 8, writable: true }); }
    else { line(`${st}volatile ${type} ${name};`); globals.push({ kind: 'scalar', name, type, writable: true }); }
  }
  for (let n = 2 + rnd(5); n--;) {
    const pure = chance(.4), recursive = !pure && chance(.2), params = [];
    for (let p = rnd(chance(.15) ? 8 : 5); p--;) {
      const name = fresh('p'), k = rnd(10);
      if (k < 7 || pure) params.push({ kind: 'scalar', name, type: pick(TYPES), writable: true });
      else if (k < 9) params.push({ kind: 'ptr', name, type: pick(TYPES), size: 4, writable: true });
      else params.push({ kind: 'structptr', name, writable: true });
    }
    if (recursive) params.unshift({ kind: 'scalar', name: fresh('depth'), type: 'int', writable: false });
    const f = { name: fresh('f'), ret: !pure && chance(.3) ? 'void' : pick(TYPES), params, pure, recursive };
    line(`${chance(.6) ? 'static ' : ''}${f.ret} ${f.name}(${params.map(p => p.kind === 'scalar' ? `${p.type} ${p.name}` : p.kind === 'ptr' ? `${p.type} *${p.name}` : `struct S *${p.name}`).join(', ') || 'void'}) {`);
    indent++;
    fn = f; budget = pure ? 4 : 14; scope = [...params];
    const savedGlobals = globals.length;
    if (pure) { // a pure function sees only its parameters and constants
      const hidden = globals.splice(0);
      if (!params.length) { declareConstant(); }
      declareLocal(); line(`return ${expr(3)};`);
      globals.push(...hidden);
    } else {
      for (let d = 2 + rnd(chance(.2) ? 16 : 5); d--;) declareLocal();
      if (recursive) line(`if (${params[0].name} > 0) ${f.name}(${[`${params[0].name} - 1`, ...params.slice(1).map(p => p.kind === 'scalar' ? expr(1) : p.name)].join(', ')});`);
      for (let s = 3 + rnd(6); s--;) statement(3);
      for (const v of scope) if (v.kind === 'scalar') { line(`PROBE = ${v.name};`); line(`mix(${v.name});`); }
      if (f.ret !== 'void') line(`return ${expr(3)};`);
    }
    if (globals.length !== savedGlobals) throw new Error('generator lost a global');
    indent--;
    line('}');
    functions.push(f);
    fn = null;
  }
  function declareConstant() { const name = fresh('v'); line(`int ${name} = ${literal()};`); scope.push({ kind: 'scalar', name, type: 'int', writable: true }); }

  line('void main(void) {');
  indent++;
  budget = 20; scope = [];
  for (let d = 2 + rnd(4); d--;) declareLocal();
  for (let s = 3 + rnd(5); s--;) statement(3);
  for (const f of functions) line(f.ret === 'void' ? `${call(f, 1).replace(/^\D?\d.*/, '')};` : `mix(${call(f, 1)});`);
  for (const g of [...globals, ...scope]) {
    const fields = p => STRUCT.flatMap(f => f.size ? [0, 1, 2, 3].map(i => `${p}${f.name}[${i}]`) : [`${p}${f.name}`]).map(t => `mix(${t});`).join(' ');
    if (g.kind === 'scalar') line(`mix(${g.name});`);
    else if (g.kind === 'array') line(`{ int k; for (k = 0; k < ${g.size}; k++) mix(${g.name}[k]); }`);
    else if (g.kind === 'grid') line(`{ int j, k; for (j = 0; j < 4; j++) for (k = 0; k < 8; k++) mix(${g.name}[j][k]); }`);
    else if (g.kind === 'struct') line(fields(`${g.name}.`));
    else if (g.kind === 'structs') line(`{ int k; for (k = 0; k < 8; k++) { ${fields(`${g.name}[k].`)} } }`);
    line('show();');
  }
  indent--;
  line('}');
  return lines.join('\n') + '\n';
}

const PRELUDE = `#ifdef HOST
int putchar(int);
#define main tiny_main
static int __mulh(int a, int b) { return (long long)a * b >> 32; }
static unsigned __mulhu(unsigned a, unsigned b) { return (unsigned long long)a * b >> 32; }
static void put(int c) { putchar(c); }
static volatile int PROBE;
#else
#define PROBE (*(volatile int *)0x10018)
#define PUTC (*(volatile int *)0x10014)
static void put(int c) { PUTC = c; }
#endif
static unsigned sum;
static void mix(int v) { sum = (sum << 5 | sum >> 27) + (unsigned)v * 0x9e3779b1u; }
static void show(void) { int i; for (i = 28; i >= 0; i -= 4) put("0123456789abcdef"[sum >> i & 15]); put('\\n'); }`;
