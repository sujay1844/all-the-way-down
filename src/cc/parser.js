// Recursive-descent parser and type checker. Produces a typed AST in which every conversion is explicit (`cast`),
// arrays have decayed (`addr`), and constant expressions are already folded to `num`.
import {
  INT, UINT, CHAR, UCHAR, SCHAR, SHORT, USHORT, VOID, pointer, array, func, qualify,
  isInt, isPtr, isScalar, sameType, compatiblePointee, typeName,
} from './types.js';
import { evalBinary, extend } from './ops.js';

const PRECEDENCE = {
  '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5, '==': 6, '!=': 6, '<': 7, '>': 7, '<=': 7, '>=': 7,
  '<<': 8, '>>': 8, '+': 9, '-': 9, '*': 10, '/': 10, '%': 10,
};
const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=']);
const COMPARISONS = new Set(['==', '!=', '<', '>', '<=', '>=']);
const SPECIFIERS = new Set(['int', 'unsigned', 'signed', 'char', 'short', 'void', 'struct', 'enum', 'typedef', 'static',
  'extern', 'const', 'volatile', 'inline', 'register', 'long', 'float', 'double', 'union', 'auto', '_Bool']);
const UNSUPPORTED = new Set(['long', 'float', 'double', 'union', '_Bool']);
const INTRINSICS = { __mulh: ['mulh', INT], __mulhu: ['mulhu', UINT] };

class SyntaxProblem extends Error {}

/** What all files of a program share: linkage, and every function and global in definition order. */
export const newProgram = () => ({ externs: new Map(), functions: [], globals: [] });

export function parse(tokens, program, error) { new Parser(tokens, program, error).file(); }

class Parser {
  constructor(tokens, program, error) {
    Object.assign(this, { tokens, program, error, at: 0, tok: tokens[0], scopes: [new Map()], tags: [new Map()], fn: null, loops: 0, switches: [] });
  }

  // ---- tokens and errors
  next() { const t = this.tok; if (this.at < this.tokens.length - 1) this.tok = this.tokens[++this.at]; return t; }
  peek(n = 1) { return this.tokens[Math.min(this.at + n, this.tokens.length - 1)]; }
  is(t) { return this.tok.t === t; }
  accept(t) { return this.tok.t === t ? this.next() : null; }
  fail(msg, tok = this.tok) { this.error(tok, msg); throw new SyntaxProblem(msg); }
  expect(t, where = '') {
    if (this.tok.t === t) return this.next();
    const prev = this.tokens[this.at - 1], what = t === 'id' ? 'a name' : `'${t}'`;
    const found = this.tok.t === 'str' ? 'a string' : this.tok.t === 'eof' ? 'the end of the file' : `'${this.tok.v}'`;
    // A missing terminator is best reported just after the token it should have followed.
    const site = prev && t !== 'id' && prev.line !== this.tok.line ? { ...prev, col: prev.col + String(prev.v).length } : this.tok;
    const message = `expected ${what}${where} but found ${found}`;
    if (t !== ';' || site === this.tok) this.fail(message, site);
    this.error(site, message); // a forgotten semicolon at the end of a line: carry on as if it were there
  }
  /** Run a parse step; after a syntax error skip to a plausible restart point so that later errors are reported too. */
  recover(step, atTopLevel) {
    const start = this.at;
    try { return step(); } catch (e) { if (!(e instanceof SyntaxProblem)) throw e; }
    if (this.at === start) this.next();
    for (let depth = 0; !this.is('eof'); this.next()) {
      if (this.is('{')) depth++;
      else if (this.is('}')) { if (!depth && !atTopLevel) return; if (--depth <= 0 && atTopLevel) { this.next(); this.accept(';'); return; } }
      else if (this.is(';') && depth <= 0) { this.next(); if (!atTopLevel || !this.tok.t.match(/^[})]$|^(if|for|while|return|else)$/)) return; }
    }
  }

  // ---- scopes
  lookup(name) { for (let i = this.scopes.length - 1; i >= 0; i--) { const s = this.scopes[i].get(name); if (s) return s; } }
  findTag(name) { for (let i = this.tags.length - 1; i >= 0; i--) { const t = this.tags[i].get(name); if (t) return t; } }
  scoped(body) {
    this.scopes.push(new Map()); this.tags.push(new Map());
    try { return body(); } finally { this.scopes.pop(); this.tags.pop(); }
  }
  declare(sym) {
    const scope = this.scopes.at(-1), old = scope.get(sym.name);
    if (old) this.error(sym.tok, `'${sym.name}' is already declared on line ${old.tok.line}`);
    scope.set(sym.name, sym);
    return sym;
  }

  // ---- declarations
  file() {
    while (!this.is('eof')) this.recover(() => this.externalDeclaration(), true);
  }

  startsType(tok = this.tok) { return SPECIFIERS.has(tok.t) || (tok.t === 'id' && this.lookup(tok.v)?.kind === 'type'); }

  specifiers() {
    const start = this.tok, seen = {}, spec = {};
    let type = null;
    for (; ; ) {
      const t = this.tok.t;
      if (UNSUPPORTED.has(t)) this.fail(`'${t}' is not supported in Tiny C`);
      if (t === 'struct') type = this.structSpecifier();
      else if (t === 'enum') type = this.enumSpecifier();
      else if (SPECIFIERS.has(t)) { if (seen[t]) this.error(this.tok, `duplicate '${t}'`); seen[t] = true; this.next(); }
      else if (t === 'id' && !type && !seen.int && !seen.unsigned && !seen.signed && !seen.char && !seen.short && !seen.void && this.lookup(this.tok.v)?.kind === 'type') type = this.lookup(this.next().v).type;
      else break;
    }
    const { unsigned, signed } = seen;
    type ??= seen.void ? VOID : seen.char ? (unsigned ? UCHAR : signed ? SCHAR : CHAR) : seen.short ? (unsigned ? USHORT : SHORT)
      : unsigned ? UINT : seen.int || signed ? INT : this.fail(start.t === 'id' ? `unknown type '${start.v}'` : `expected a declaration but found '${start.v}'`, start);
    spec.type = qualify(type, seen.const, seen.volatile);
    return Object.assign(spec, { typedef: seen.typedef, static: seen.static, extern: seen.extern });
  }

  structSpecifier() {
    this.next();
    const tag = this.accept('id'), name = tag?.v ?? '(anonymous)';
    let type = tag && (this.is('{') || this.is(';') ? this.tags.at(-1).get(name) : this.findTag(name));
    if (type && type.kind !== 'struct') this.fail(`'${name}' is an enum, not a struct`, tag);
    if (!type) { type = { kind: 'struct', name, size: 0, align: 1, fields: null }; if (tag) this.tags.at(-1).set(name, type); }
    if (!this.is('{')) return tag ? type : this.expect('{');
    if (type.fields) this.error(tag, `struct ${name} is already defined`);
    this.next();
    const fields = new Map();
    let size = 0, align = 1;
    while (!this.is('}') && !this.is('eof')) this.recover(() => {
      const { type: base } = this.specifiers();
      do {
        const d = this.declarator(base);
        if (!d.name) this.fail('expected a field name');
        if (this.is(':')) this.fail('bit-fields are not supported');
        this.checkComplete(d.type, d.name);
        if (fields.has(d.name.v)) this.error(d.name, `duplicate field '${d.name.v}'`);
        size = Math.ceil(size / d.type.align) * d.type.align;
        fields.set(d.name.v, { name: d.name.v, type: d.type, off: size });
        size += d.type.size;
        align = Math.max(align, d.type.align);
      } while (this.accept(','));
      this.expect(';', ' after the field');
    });
    this.expect('}');
    return Object.assign(type, { fields, align, size: Math.ceil(size / align) * align });
  }

  enumSpecifier() {
    this.next();
    const tag = this.accept('id');
    if (!this.is('{')) {
      const known = this.findTag(tag?.v);
      return known?.kind === 'enum' ? known.type : this.fail(`unknown enum '${tag?.v ?? this.tok.v}'`, tag ?? this.tok);
    }
    let type = UINT; // like clang, unless there is a negative member
    this.next();
    for (let value = 0; !this.is('}');) {
      const name = this.expect('id');
      if (this.accept('=')) value = this.constant();
      if (value < 0) type = INT;
      this.declare({ kind: 'const', name: name.v, tok: name, value });
      value = value + 1 | 0;
      if (!this.accept(',')) break;
    }
    this.expect('}');
    if (tag) this.tags.at(-1).set(tag.v, { kind: 'enum', type });
    return type;
  }

  /** Parse `*const (*name)[3]` and friends; returns { type, name token | undefined, params }. */
  declarator(type) {
    while (this.accept('*')) {
      type = pointer(type);
      for (; ;) {
        if (this.accept('const')) type = qualify(type, true);
        else if (this.accept('volatile')) type = qualify(type, false, true);
        else break;
      }
    }
    if (this.is('(') && (this.peek().t === '*' || this.peek().t === '(')) {
      const open = this.at;
      this.next();
      const hole = { kind: 'hole' }, inner = this.declarator(hole);
      this.expect(')');
      if (this.is('(')) this.fail('function pointers are not supported', this.tokens[open]);
      const outer = this.declaratorSuffix(type).type;
      const fill = t => t === hole ? outer : t.kind === 'ptr' ? qualify(pointer(fill(t.of)), t.const, t.volatile) : t.kind === 'array' ? array(fill(t.of), t.len) : t;
      return { ...inner, type: fill(inner.type) };
    }
    const name = this.accept('id');
    return { name, ...this.declaratorSuffix(type) };
  }

  declaratorSuffix(type) {
    if (this.is('(')) return this.parameters(type);
    if (!this.is('[')) return { type };
    const open = this.next();
    const len = this.is(']') ? null : this.constant();
    if (len !== null && len <= 0) this.error(open, 'an array needs a positive length');
    this.expect(']');
    const { type: of } = this.declaratorSuffix(type);
    if (of.kind === 'func' || of.kind === 'void' || (of.kind === 'array' && of.len == null)) this.fail(`cannot make an array of ${typeName(of)}`, open);
    this.checkComplete(of, open);
    return { type: array(of, len) };
  }

  parameters(ret) {
    const open = this.next(), params = [];
    if (ret.kind === 'struct' || ret.kind === 'array') this.error(open, 'functions can only return void, an integer or a pointer');
    if (this.is('void') && this.peek().t === ')') this.next();
    else if (!this.is(')')) do {
      if (this.is('...')) this.fail('variable arguments are not supported');
      const start = this.tok, d = this.declarator(this.specifiers().type);
      const type = d.type.kind === 'array' ? pointer(d.type.of) : d.type;
      if (!isScalar(type)) this.error(d.name ?? start, `a parameter cannot be ${typeName(type)}; pass a pointer`);
      params.push({ type, name: d.name?.v, tok: d.name ?? start });
    } while (this.accept(','));
    this.expect(')');
    if (params.length > 8) this.error(params[8].tok, 'at most 8 parameters are supported');
    return { type: func(ret, params), params };
  }

  typeNameOnly() { return this.declarator(this.specifiers().type).type; }

  checkComplete(type, tok) {
    if (type.kind === 'void') this.fail('void is not the type of a value', tok);
    if (type.kind === 'struct' && !type.fields) this.fail(`struct ${type.name} is not defined yet`, tok);
    if (type.kind === 'array' && type.len == null) this.fail('this array needs a length', tok);
    if (type.kind === 'func') this.fail('a function cannot be declared here', tok);
  }

  externalDeclaration() {
    if (this.accept(';')) return;
    const spec = this.specifiers();
    if (this.accept(';')) return;
    for (let first = true; ; first = false) {
      const d = this.declarator(spec.type);
      if (!d.name) this.expect('id', ' to declare');
      if (spec.typedef) this.declareType(d);
      else if (d.type.kind === 'func') {
        const sym = this.linked({ kind: 'func', name: d.name.v, type: d.type, tok: d.name, static: spec.static });
        if (first && this.is('{')) return this.functionBody(sym, d);
      } else this.globalVariable(d, spec);
      if (!this.accept(',')) break;
    }
    this.expect(';', ' after the declaration');
  }

  declareType(d) {
    const old = this.scopes.at(-1).get(d.name.v);
    if (old?.kind !== 'type' || !sameType(old.type, d.type)) this.declare({ kind: 'type', name: d.name.v, type: d.type, tok: d.name });
  }

  /** Merge a file-scope declaration with earlier ones, across files unless it is static. */
  linked(sym) {
    const here = this.scopes[0].get(sym.name), old = here ?? (sym.static ? undefined : this.program.externs.get(sym.name));
    if (INTRINSICS[sym.name] && sym.kind === 'func') this.error(sym.tok, `'${sym.name}' is built in`);
    if (!old) this.program[sym.kind === 'func' ? 'functions' : 'globals'].push(sym);
    else if (old.kind !== sym.kind || !sameType(old.type, sym.type)) {
      this.error(sym.tok, `'${sym.name}' was declared as ${old.type ? typeName(old.type) : 'a constant'} on line ${old.tok.line}, now as ${typeName(sym.type)}`);
      return sym;
    } else sym = Object.assign(old, sym.type.len != null && { type: sym.type });
    this.scopes[0].set(sym.name, sym);
    if (!sym.static) this.program.externs.set(sym.name, sym);
    return sym;
  }

  globalVariable(d, spec) {
    if (d.type.kind !== 'array') this.checkComplete(d.type, d.name);
    const sym = this.linked({ kind: 'var', global: true, name: d.name.v, type: d.type, tok: d.name, static: spec.static });
    if (this.accept('=')) {
      if (sym.data) this.error(d.name, `'${sym.name}' already has an initial value`);
      this.staticInit(sym);
    }
    if (!spec.extern) { this.checkComplete(sym.type, d.name); sym.defined = true; }
  }

  // ---- initialisers
  /** Walk an initialiser, calling place(offset, type, expression) for every scalar given. Returns the completed type. */
  initializer(type, off, place) {
    if (type.kind === 'array' && type.of.size === 1 && (this.is('str') || (this.is('{') && this.peek().t === 'str'))) {
      const braced = this.accept('{'), at = this.tok, codes = this.stringCodes();
      if (braced) this.expect('}');
      const len = type.len ?? codes.length + 1;
      if (codes.length > len) this.error(at, `this string needs ${codes.length} bytes but the array has ${len}`);
      for (let i = 0; i < Math.min(len, codes.length); i++) place(off + i, type.of, { k: 'num', v: codes[i], type: CHAR, at });
      return array(type.of, len);
    }
    if (type.kind === 'array' || type.kind === 'struct') return this.initList(type, off, place);
    const braced = this.accept('{'), e = this.assignment();
    if (braced) { this.accept(','); this.expect('}'); }
    place(off, type, this.convert(e, type, 'initialise'));
    return type;
  }

  initList(type, off, place) {
    const braced = this.accept('{'), fields = type.fields && [...type.fields.values()], limit = fields?.length ?? type.len ?? Infinity;
    if (!braced && type.kind === 'array' && type.len == null) this.expect('{');
    let len = 0;
    for (let i = 0; !(braced && this.is('}')); i++) {
      if (braced && fields && this.accept('.')) {
        const name = this.expect('id');
        i = fields.findIndex(f => f.name === name.v);
        if (i < 0) this.fail(`struct ${type.name} has no field '${name.v}'`, name);
        this.expect('=');
      } else if (braced && !fields && this.accept('[')) { i = this.constant(); this.expect(']'); this.expect('='); }
      if (i >= limit) { this.error(this.tok, `too many values: ${typeName(type)} holds ${limit}`); this.initializer(fields ? INT : type.of, 0, () => {}); }
      else if (fields) this.initializer(fields[i].type, off + fields[i].off, place);
      else this.initializer(type.of, off + i * type.of.size, place);
      len = Math.max(len, i + 1);
      if (!braced && i + 1 >= limit) break;
      if (this.is(',') && (braced || this.peek().t !== '}')) this.next(); else break;
    }
    if (braced) this.expect('}');
    return type.kind === 'array' && type.len == null ? array(type.of, len) : type;
  }

  staticInit(sym) {
    const items = [];
    sym.type = this.initializer(sym.type, 0, (off, type, e) => items.push({ off, type, e }));
    this.storeData(sym, items);
  }

  /** Evaluate constant items into sym.data / sym.relocs. */
  storeData(sym, items) {
    sym.data = new Uint8Array(sym.type.size);
    sym.relocs = [];
    const view = new DataView(sym.data.buffer);
    for (const { off, type, e } of items) {
      const value = constantAddress(e);
      if (!value) { this.error(e.at, 'the initial value of a global must be a constant'); continue; }
      if (value.sym) sym.relocs.push({ off, sym: value.sym, add: value.off });
      else if (type.size === 1) sym.data[off] = value.off;
      else if (type.size === 2) view.setInt16(off, value.off, true);
      else view.setInt32(off, value.off, true);
    }
  }

  stringCodes() {
    const codes = [];
    while (this.is('str')) codes.push(...this.next().v);
    return codes;
  }

  /** An unnamed or function-local object that lives with the globals. */
  hiddenGlobal(name, type, tok) {
    const sym = { kind: 'var', global: true, static: true, defined: true, name, type, tok };
    this.program.globals.push(sym);
    return sym;
  }

  // ---- functions and statements
  functionBody(sym, d) {
    if (sym.body) this.error(d.name, `function '${sym.name}' is already defined on line ${sym.tok.line}`);
    Object.assign(sym, { type: d.type, tok: d.name });
    this.fn = sym;
    this.scoped(() => {
      sym.params = d.params.map(p => {
        if (!p.name) this.error(p.tok, 'this parameter needs a name');
        return this.declare({ kind: 'var', name: p.name, type: p.type, tok: p.tok });
      });
      sym.body = this.block();
    });
    sym.end = this.tokens[this.at - 1];
    this.fn = null;
  }

  block() {
    const at = this.expect('{'), body = [];
    while (!this.is('}') && !this.is('eof')) this.recover(() => body.push(this.statement()));
    this.expect('}');
    return { k: 'block', body, at };
  }

  condition() {
    this.expect('(');
    const e = this.scalar(this.expression());
    this.expect(')');
    return e;
  }

  loopBody() {
    this.loops++;
    try { return this.statement(); } finally { this.loops--; }
  }

  statement() {
    const at = this.tok;
    if (at.t !== 'id' && this.startsType()) return this.localDeclaration();
    switch (at.t) {
      case '{': return this.scoped(() => this.block());
      case ';': this.next(); return { k: 'block', body: [], at };
      case 'if': {
        this.next();
        const c = this.condition(), then = this.statement(), other = this.accept('else') && this.statement();
        return { k: 'if', c, then, other, at };
      }
      case 'while': { this.next(); const c = this.condition(); return { k: 'loop', c, body: this.loopBody(), at }; }
      case 'do': {
        this.next();
        const body = this.loopBody();
        this.expect('while');
        const c = this.condition();
        this.expect(';');
        return { k: 'loop', c, body, bodyFirst: true, at };
      }
      case 'for': return this.scoped(() => {
        this.next(); this.expect('(');
        const init = this.accept(';') ? null : this.startsType() ? this.localDeclaration() : this.expressionStatement();
        const c = this.is(';') ? null : this.scalar(this.expression());
        this.expect(';');
        const step = this.is(')') ? null : this.expression();
        this.expect(')');
        return { k: 'loop', init, c, step, body: this.loopBody(), at };
      });
      case 'switch': {
        this.next();
        this.expect('(');
        const value = this.promote(this.expression()), node = { k: 'switch', value, cases: [], at };
        this.expect(')');
        this.switches.push(node);
        try { node.body = this.statement(); } finally { this.switches.pop(); }
        return node;
      }
      case 'case': case 'default': {
        this.next();
        const label = { k: 'case', v: at.t === 'case' ? this.constant() : null, at }, sw = this.switches.at(-1);
        this.expect(':');
        if (!sw) this.error(at, `'${at.t}' outside a switch`);
        else if (sw.cases.some(c => c.v === label.v)) this.error(at, `duplicate ${at.t}${at.t === 'case' ? ' ' + label.v : ''}`);
        sw?.cases.push(label);
        return label;
      }
      case 'break': case 'continue':
        this.next();
        if (!this.loops && !(at.t === 'break' && this.switches.length)) this.error(at, `'${at.t}' outside a loop`);
        this.expect(';');
        return { k: at.t, at };
      case 'return': {
        this.next();
        const ret = this.fn.type.ret;
        let e = this.is(';') ? null : this.expression();
        if (e && ret.kind === 'void') this.error(e.at, `'${this.fn.name}' returns void, so return takes no value`);
        else if (e) e = this.convert(e, ret, 'return');
        else if (ret.kind !== 'void') this.error(at, `'${this.fn.name}' must return ${typeName(ret)}`);
        this.expect(';');
        return { k: 'return', e, at };
      }
      case 'else': return this.fail("'else' without 'if'");
      case 'goto': return this.fail("'goto' is not supported");
      case 'id': if (this.lookup(at.v)?.kind === 'type') return this.localDeclaration();
    }
    return this.expressionStatement();
  }

  expressionStatement() {
    const e = this.expression();
    this.expect(';', ' after the expression');
    return { k: 'expr', e, at: e.at };
  }

  localDeclaration() {
    const at = this.tok, spec = this.specifiers(), body = [];
    if (this.accept(';')) return { k: 'block', body, at };
    do {
      const d = this.declarator(spec.type);
      if (!d.name) this.expect('id', ' to declare');
      if (spec.typedef) { this.declareType(d); continue; }
      if (d.type.kind === 'func') { this.scopes.at(-1).set(d.name.v, this.linked({ kind: 'func', name: d.name.v, type: d.type, tok: d.name })); continue; }
      if (d.type.kind !== 'array' || !this.is('=')) this.checkComplete(d.type, d.name);
      if (spec.extern) this.fail("'extern' belongs outside functions", d.name);
      if (spec.static) {
        const sym = this.hiddenGlobal(`${this.fn.name}.${d.name.v}`, d.type, d.name);
        this.declare({ ...sym, name: d.name.v });
        this.scopes.at(-1).set(d.name.v, sym);
        if (this.accept('=')) this.staticInit(sym);
        continue;
      }
      const sym = this.declare({ kind: 'var', name: d.name.v, type: d.type, tok: d.name });
      if (this.accept('=')) body.push(...this.localInit(sym, d.name));
    } while (this.accept(','));
    this.expect(';', ' after the declaration');
    return { k: 'block', body, at };
  }

  localInit(sym, at) {
    const items = [], aggregate = !isScalar(sym.type);
    sym.type = this.initializer(sym.type, 0, (off, type, e) => items.push({ off, type, e }));
    const target = { k: 'var', sym, type: sym.type, at }, unqualified = t => qualify(t.base ?? t, false, t.volatile);
    const assign = ({ off, type, e }) => ({ k: 'expr', at: e.at, e: { k: 'assign', l: off || aggregate ? { k: 'member', e: target, off, type: unqualified(type), at } : { ...target, type: unqualified(type) }, r: e, type, at } });
    if (!aggregate) return items.map(assign);
    let elem = sym.type;
    while (elem.kind === 'array') elem = elem.of;
    if (items.every(i => constantAddress(i.e)) && (elem.const || sym.type.size > 32)) {
      const image = this.hiddenGlobal(`${this.fn.name}.${sym.name}`, qualify(sym.type, true), at);
      this.storeData(image, items);
      if (elem.const) { Object.assign(sym, { alias: image }); return []; } // never changes, so it needs no copy on the stack
      return [{ k: 'fill', to: target, from: image, size: sym.type.size, at }];
    }
    return [{ k: 'fill', to: target, size: sym.type.size, at }, ...items.map(assign)];
  }

  // ---- expressions
  constant() {
    const at = this.tok, e = this.conditional();
    if (e.k !== 'num') { this.error(at, 'expected a constant expression'); return 1; }
    return e.v;
  }

  expression() {
    let e = this.assignment();
    while (this.is(',')) { const at = this.next(), r = this.assignment(); e = { k: 'comma', l: e, r, type: r.type, at }; }
    return e;
  }

  assignment() {
    const l = this.conditional(), at = this.tok;
    if (!ASSIGN_OPS.has(at.t)) return l;
    this.next();
    const r = this.assignment();
    this.checkAssignable(l, at);
    if (at.t === '=') return { k: 'assign', l, r: this.convert(r, l.type, 'assign'), type: l.type, at };
    return this.update(l, at.t.slice(0, -1), r, at, false);
  }

  /** l = l op r with l evaluated once; `post` yields the old value. */
  update(l, op, r, at, post) {
    const old = { k: 'old', type: l.type, at }, value = this.convert(this.binary(op, old, r, at), l.type, 'assign');
    return { k: 'update', l, old, value, post, type: l.type, at };
  }

  checkAssignable(e, at) {
    if (!isLvalue(e)) this.fail('the left side cannot be assigned to', at);
    if (e.type.kind === 'struct') this.fail('struct assignment is not supported; copy the fields', at);
    if (e.type.kind === 'array') this.fail('an array cannot be assigned to', at);
    if (e.type.const) this.error(at, `cannot change a const ${typeName(e.type.base)}`);
  }

  conditional() {
    const c = this.binaryExpression(1);
    if (!this.is('?')) return c;
    const at = this.next();
    let a = this.rvalue(this.expression());
    this.expect(':');
    let b = this.rvalue(this.conditional());
    this.scalar(c);
    let type = VOID;
    if (isInt(a.type) && isInt(b.type)) { type = commonType(a.type, b.type); a = this.convert(a, type); b = this.convert(b, type); }
    else if (a.type.kind !== 'void' || b.type.kind !== 'void') {
      type = isPtr(a.type) && !(isPtr(b.type) && a.type.of.kind === 'void') ? a.type : b.type;
      a = this.convert(a, type, 'choose'); b = this.convert(b, type, 'choose');
    }
    return c.k === 'num' ? (c.v ? a : b) : { k: 'cond', c, a, b, type, at };
  }

  binaryExpression(min) {
    let l = this.unary();
    for (let p; (p = PRECEDENCE[this.tok.t]) >= min;) {
      const at = this.next(), r = this.binaryExpression(p + 1);
      l = this.binary(at.t, l, r, at);
    }
    return l;
  }

  binary(op, l, r, at) {
    l = this.rvalue(l); r = this.rvalue(r);
    if (op === '&&' || op === '||') {
      this.scalar(l); this.scalar(r);
      if (l.k === 'num' && !!l.v === (op === '||')) return this.num(+!!l.v, INT, at);
      if (l.k === 'num' && r.k === 'num') return this.num(+!!r.v, INT, at);
      return { k: op, l, r, type: INT, at };
    }
    const lp = isPtr(l.type), rp = isPtr(r.type);
    if (lp || rp) return this.pointerBinary(op, l, r, lp, rp, at);
    if (!isInt(l.type) || !isInt(r.type)) this.fail(`'${op}' cannot combine ${typeName(l.type)} and ${typeName(r.type)}`, at);
    const shift = op === '<<' || op === '>>', operand = shift ? promoted(l.type) : commonType(l.type, r.type);
    l = this.convert(l, operand);
    r = this.convert(r, shift ? promoted(r.type) : operand);
    if (r.k === 'num') {
      if ((op === '/' || op === '%') && !r.v) this.error(at, 'division by zero');
      if (shift && (r.v < 0 || r.v > 31)) this.error(at, `shifting by ${r.v} is undefined; use 0 to 31`);
    }
    const type = COMPARISONS.has(op) ? INT : operand;
    if (l.k === 'num' && r.k === 'num') return this.num(evalBinary(op, l.v, r.v, !operand.signed), type, at);
    return { k: 'binary', op, l, r, unsigned: !operand.signed, type, at };
  }

  pointerBinary(op, l, r, lp, rp, at) {
    const pointee = p => { if (p.of.kind !== 'void') this.checkComplete(p.of, at); return p.of.size; };
    if (op === '+' && lp !== rp) {
      const [p, i] = lp ? [l, r] : [r, l];
      if (isInt(i.type)) return { k: 'offset', p, i, scale: pointee(p.type), type: p.type, at };
    }
    if (op === '-' && lp && isInt(r.type)) return { k: 'offset', p: l, i: r, scale: -pointee(l.type), type: l.type, at };
    if (op === '-' && lp && rp && sameType(l.type.of, r.type.of)) {
      const bytes = { k: 'binary', op: '-', l, r, type: INT, at };
      return this.binary('/', bytes, this.num(pointee(l.type), INT, at), at);
    }
    if (COMPARISONS.has(op)) {
      if (lp && rp ? compatiblePointee(l.type.of, r.type.of) : isZero(l) || isZero(r)) return { k: 'binary', op, l, r, unsigned: true, type: INT, at };
      this.fail(`comparing ${typeName(l.type)} with ${typeName(r.type)} needs a cast`, at);
    }
    this.fail(`'${op}' cannot combine ${typeName(l.type)} and ${typeName(r.type)}`, at);
  }

  unary() {
    const at = this.tok;
    switch (at.t) {
      case '+': this.next(); return this.promote(this.unary());
      case '-': { this.next(); const e = this.promote(this.unary()); return this.binary('-', this.num(0, e.type, at), e, at); }
      case '~': { this.next(); const e = this.promote(this.unary()); return this.binary('^', e, this.num(-1, e.type, at), at); }
      case '!': {
        this.next();
        const e = this.scalar(this.unary());
        return e.k === 'num' ? this.num(+!e.v, INT, at) : { k: '!', e, type: INT, at };
      }
      case '*': {
        this.next();
        const e = this.rvalue(this.unary());
        if (!isPtr(e.type)) this.fail(`'*' needs a pointer, not ${typeName(e.type)}`, at);
        return this.deref(e, at);
      }
      case '&': {
        this.next();
        const e = this.unary();
        if (!isLvalue(e)) this.fail("'&' needs a variable, element or field", at);
        return { k: 'addr', e, type: pointer(e.type), at };
      }
      case '++': case '--': {
        this.next();
        const e = this.unary();
        this.checkAssignable(e, at);
        return this.update(e, at.t[0], this.num(1, INT, at), at, false);
      }
      case 'sizeof': {
        this.next();
        const isType = this.is('(') && this.startsType(this.peek());
        if (isType) this.next();
        const type = isType ? this.typeNameOnly() : this.unary().type;
        if (isType) this.expect(')');
        this.checkComplete(type, at);
        return this.num(type.size, UINT, at);
      }
      case '(': if (this.startsType(this.peek())) {
        this.next();
        const type = this.typeNameOnly();
        this.expect(')');
        const e = this.rvalue(this.unary());
        if (type.kind !== 'void' && !(isScalar(type) && isScalar(e.type))) this.fail(`cannot cast ${typeName(e.type)} to ${typeName(type)}`, at);
        return this.cast(e, type, at);
      }
    }
    return this.postfix(this.primary());
  }

  deref(e, at) {
    if (e.type.of.kind === 'void') this.fail('cannot access memory through a void pointer; cast it first', at);
    this.checkComplete(e.type.of.kind === 'array' ? INT : e.type.of, at);
    return { k: 'deref', e, type: e.type.of, at };
  }

  postfix(e) {
    for (; ;) {
      const at = this.tok;
      if (this.accept('[')) {
        const i = this.expression();
        this.expect(']');
        const base = this.rvalue(e);
        if (!isPtr(base.type) || !isInt(i.type)) this.fail(isPtr(base.type) ? 'an array index must be an integer' : `${typeName(base.type)} cannot be indexed`, at);
        e = this.deref(this.binary('+', base, i, at), at);
      } else if (at.t === '.' || at.t === '->') {
        this.next();
        const name = this.expect('id', ' of a field'), base = at.t === '->' ? this.rvalue(e) : e;
        const struct = at.t === '->' ? (isPtr(base.type) ? base.type.of : null) : base.type;
        if (struct?.kind !== 'struct') {
          const hint = isPtr(base.type) && base.type.of.kind === 'struct' ? "; use '->'" : at.t === '->' && base.type.kind === 'struct' ? "; use '.'" : '';
          this.fail(`${typeName(base.type)} has no fields${hint}`, at);
        }
        if (!struct.fields) this.fail(`struct ${struct.name} is not defined yet`, at);
        const field = struct.fields.get(name.v);
        if (!field) this.fail(`struct ${struct.name} has no field '${name.v}'`, name);
        const type = qualify(field.type, struct.const, struct.volatile);
        e = { k: 'member', e: at.t === '->' ? { k: 'deref', e: base, type: struct, at } : base, off: field.off, name: name.v, type, at: name };
      } else if (at.t === '++' || at.t === '--') {
        this.next();
        this.checkAssignable(e, at);
        e = this.update(e, at.t[0], this.num(1, INT, at), at, true);
      } else return e;
    }
  }

  primary() {
    const at = this.next();
    if (at.t === 'num') return this.num(at.v, at.unsigned ? UINT : INT, at);
    if (at.t === 'str') {
      const codes = [...at.v, ...this.stringCodes()], type = array(CHAR, codes.length + 1);
      const sym = this.hiddenGlobal('"' + String.fromCharCode(...codes.slice(0, 20)) + '"', qualify(type, true), at);
      sym.data = Uint8Array.from([...codes, 0]);
      sym.relocs = [];
      return { k: 'var', sym, type, at };
    }
    if (at.t === '(') { const e = this.expression(); this.expect(')'); return e; }
    if (at.t !== 'id') this.fail(at.t === 'eof' ? 'the file ends in the middle of an expression' : `expected an expression but found '${at.v}'`, at);
    if (this.is('(')) return this.call(at);
    const sym = this.lookup(at.v);
    if (!sym) this.fail(`'${at.v}' is not declared${this.suggest(at.v)}`, at);
    if (sym.kind === 'const') return this.num(sym.value, INT, at);
    if (sym.kind === 'type') this.fail(`'${at.v}' is a type, not a value`, at);
    if (sym.kind === 'func') this.fail(`'${at.v}' is a function; function pointers are not supported`, at);
    return { k: 'var', sym: sym.alias ?? sym, type: sym.type, at };
  }

  suggest(name) {
    let best = null, bestDistance = Math.min(3, name.length / 2);
    for (const scope of this.scopes) for (const other of scope.keys()) {
      const d = editDistance(name.toLowerCase(), other.toLowerCase());
      if (d < bestDistance) { best = other; bestDistance = d; }
    }
    return best ? `; did you mean '${best}'?` : '';
  }

  call(at) {
    this.next();
    const args = [];
    if (!this.is(')')) do args.push(this.rvalue(this.assignment())); while (this.accept(','));
    this.expect(')', ' to finish the call');
    const intrinsic = INTRINSICS[at.v], fn = intrinsic ? null : this.lookup(at.v);
    if (!intrinsic && !fn) this.fail(`function '${at.v}' is not declared${this.suggest(at.v)}`, at);
    if (fn && fn.kind !== 'func') this.fail(`'${at.v}' is not a function`, at);
    const params = intrinsic ? [{ type: intrinsic[1] }, { type: intrinsic[1] }] : fn.type.params;
    if (args.length !== params.length) this.fail(`'${at.v}' takes ${params.length} argument${params.length === 1 ? '' : 's'}, not ${args.length}`, at);
    const converted = args.map((a, i) => this.convert(a, params[i].type, `pass argument ${i + 1} of '${at.v}'`));
    if (intrinsic) return { k: 'machine', op: intrinsic[0], l: converted[0], r: converted[1], type: intrinsic[1], at };
    return { k: 'call', fn, args: converted, type: fn.type.ret, at };
  }

  // ---- conversions
  num(v, type, at) { return { k: 'num', v, type, at }; }
  promote(e) {
    e = this.rvalue(e);
    if (!isInt(e.type)) this.fail(`expected an integer, not ${typeName(e.type)}`, e.at);
    return this.convert(e, promoted(e.type));
  }
  scalar(e) {
    e = this.rvalue(e);
    if (!isScalar(e.type)) this.fail(`expected a number or pointer, not ${typeName(e.type)}`, e.at);
    return e;
  }
  /** Arrays used as values decay to a pointer to their first element. */
  rvalue(e) { return e.type.kind === 'array' ? { k: 'addr', e, type: pointer(e.type.of), at: e.at } : e; }

  cast(e, type, at = e.at) {
    type = type.base ?? type;
    if (e.k === 'num' && isScalar(type)) return this.num(extend(e.v, type.size, type.signed), type, at);
    return e.type === type ? e : { k: 'cast', e, type, at };
  }

  /** Implicit conversion; `why` completes "cannot ... with" when the types do not mix. */
  convert(e, type, why = 'use') {
    e = this.rvalue(e);
    if (isInt(type) && isInt(e.type)) return this.cast(e, type);
    const fits = isPtr(type) && (isPtr(e.type) ? compatiblePointee(type.of, e.type.of) : isZero(e));
    if (fits) return this.cast(e, type);
    const needsCast = isScalar(type) && isScalar(e.type) ? ' without a cast' : '';
    this.error(e.at, why === 'return' ? `cannot return ${typeName(e.type)} from a function returning ${typeName(type)}${needsCast}`
      : `cannot ${why === 'assign' ? 'assign' : why} ${why === 'assign' ? '' : 'with '}${typeName(e.type)} ${why === 'assign' ? 'to' : 'where'} ${typeName(type)}${why === 'assign' ? '' : ' is expected'}${needsCast}`);
    return this.num(0, type, e.at);
  }
}

const promoted = t => t.size < 4 ? INT : t.base ?? t;
const commonType = (a, b) => promoted(a) === UINT || promoted(b) === UINT ? UINT : INT;
const isZero = e => e.k === 'num' && e.v === 0;
const isLvalue = e => e.k === 'var' || e.k === 'deref' || (e.k === 'member' && isLvalue(e.e));

/** Value of a link-time constant as { sym?, off }, or null. */
function constantAddress(e) {
  if (e.k === 'num') return { off: e.v };
  if (e.k === 'addr') return constantPlace(e.e);
  if (e.k === 'cast' && e.type.size === 4) return constantAddress(e.e);
  if (e.k !== 'offset') return null;
  const p = constantAddress(e.p);
  return p && e.i.k === 'num' ? { ...p, off: p.off + e.i.v * e.scale | 0 } : null;
}
function constantPlace(e) {
  if (e.k === 'var') return e.sym.global ? { sym: e.sym, off: 0 } : null;
  if (e.k === 'deref') return constantAddress(e.e);
  const base = e.k === 'member' ? constantPlace(e.e) : null;
  return base && { ...base, off: base.off + e.off };
}

function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] !== b[j - 1]));
    row = next;
  }
  return row[b.length];
}
