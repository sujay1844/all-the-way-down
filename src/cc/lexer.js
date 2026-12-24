// Text -> tokens, including the small preprocessor: #include "file", object-like #define, #undef, #if[n]def/#if/#else/#endif.
// A token's `t` is its own spelling for punctuation and keywords, otherwise 'id' | 'num' | 'str' | 'eof'.
const KEYWORDS = new Set(`int unsigned signed char short void struct enum typedef static extern const volatile inline register
  if else while do for break continue return switch case default sizeof
  long float double union goto auto _Bool`.split(/\s+/));

const TOKEN = new RegExp([
  /([ \t\r\f\v]+|\/\/[^\n]*|\\\r?\n|\/\*[^]*?\*\/)/, /(\n)/, /([A-Za-z_]\w*)/,
  /(0[xX][\da-fA-F]+|0[bB][01]+|\d+)([uUlL]*)(?![\w.])/, /"((?:[^"\\\n]|\\.)*)"/, /'((?:[^'\\\n]|\\.)+)'/,
  /(<<=|>>=|\.\.\.|->|\+\+|--|&&|\|\||<<|>>|[-+*\/%&|^=!<>]=|[-+*\/%&|^=!<>~?:;,.(){}\[\]#])/,
].map(r => r.source).join('|'), 'y');

const ESCAPES = { n: 10, t: 9, r: 13, 0: 0, a: 7, b: 8, f: 12, v: 11, '\\': 92, "'": 39, '"': 34, '?': 63 };

const charCodes = text => {
  const codes = [];
  text.replace(/\\x([\da-fA-F]+)|\\([0-7]{1,3})|\\(.)|([^])/g, (_, hex, oct, esc, ch) =>
    codes.push(hex ? parseInt(hex, 16) & 255 : oct ? parseInt(oct, 8) & 255 : esc ? ESCAPES[esc] ?? esc.charCodeAt(0) : ch.charCodeAt(0) & 255));
  return codes;
};

function scan(text, file, error) {
  const tokens = [];
  let line = 1, lineStart = 0, at = 0, row = 0; // row: logical line, unaffected by backslash-newline and comments
  const push = (t, v, extra) => tokens.push({ t, v, file, line, col: at - lineStart + 1, pos: file << 20 | line, row, ...extra });
  while (at < text.length) {
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(text);
    if (!m) {
      const rest = text.slice(at, at + 40);
      push('?', text[at]);
      error(tokens.pop(), /^"/.test(rest) ? 'this string is never closed'
        : /^[\d.]+\.?\d/.test(rest) ? 'floating-point numbers are not supported' : /^\d/.test(rest) ? 'malformed number' : `unexpected character '${text[at]}'`);
      at += /^\d[\w.]*|^"[^\n]*|^[^]/.exec(rest)[0].length;
      continue;
    }
    const [all, space, newline, word, digits, suffix, string, char, punct] = m;
    if (punct === '/' && text[at + 1] === '*') {
      push('?', punct);
      error(tokens.pop(), 'this comment is never closed');
      at = text.length;
      continue;
    }
    if (word) push(KEYWORDS.has(word) ? word : 'id', word);
    else if (punct) push(punct, punct);
    else if (digits) {
      const octal = /^0\d/.test(digits), n = octal ? parseInt(digits, 8) : Number(digits);
      push('num', n | 0, { unsigned: /u/i.test(suffix) || n > 0x7fffffff });
      if (n > 0xffffffff) error(tokens.at(-1), 'number does not fit in 32 bits');
    } else if (string !== undefined) push('str', charCodes(string));
    else if (char !== undefined) {
      const codes = charCodes(char);
      push('num', codes[0]);
      if (codes.length > 1) error(tokens.at(-1), 'character constant holds more than one character');
    }
    if (newline) row++;
    if (newline || space) for (let nl = text.indexOf('\n', at); nl >= 0 && nl < at + all.length; nl = text.indexOf('\n', nl + 1)) { line++; lineStart = nl + 1; }
    at += all.length;
  }
  push('eof', 'end of file', { row: row + 1 });
  return tokens;
}

/** Tokenise the files with the given indexes as one translation unit. `error(token, message)` reports problems. */
export function tokenize(files, indexes, error) {
  const macros = new Map([['__TINYC__', [{ t: 'num', v: 1 }]]]), out = [], including = [];

  const expand = (tok, site, active) => {
    const body = tok.t === 'id' && !active.includes(tok.v) && macros.get(tok.v);
    if (!body) return out.push(tok === site ? tok : { ...tok, file: site.file, line: site.line, col: site.col, pos: site.pos });
    for (const t of body) expand(t, site, [...active, tok.v]);
  };

  const condition = ([a, b, c, d], hash) => {
    if (a?.t === '!') return !condition([b, c, d], hash);
    if (a?.v === 'defined') return macros.has(b?.t === '(' ? c?.v : b?.v);
    if (a?.t === 'id') return condition(macros.get(a.v) ?? [{ t: 'num', v: 0 }], hash);
    if (a?.t !== 'num') error(hash, '#if supports only a number, a macro, or defined(NAME)');
    return !!a?.v;
  };

  const include = i => {
    const toks = scan(files[i].text, i, error), conds = []; // conds: is each enclosing #if branch active?
    including.push(i);
    for (let k = 0; k < toks.length - 1;) {
      const tok = toks[k], active = conds.every(c => c.on);
      if (tok.t !== '#' || toks[k - 1]?.row === tok.row) {
        if (active) expand(tok, tok, []);
        k++;
        continue;
      }
      const start = ++k;
      while (toks[k].row === tok.row) k++;
      const [dir = tok, name, ...body] = toks.slice(start, k);
      if (dir.v === 'ifdef' || dir.v === 'ifndef') conds.push({ on: macros.has(name?.v) === (dir.v === 'ifdef') });
      else if (dir.v === 'if') conds.push({ on: active && condition([name, ...body], tok) });
      else if (dir.v === 'else' || dir.v === 'endif') {
        if (!conds.length) error(tok, `#${dir.v} without #if`);
        else if (dir.v === 'endif') conds.pop();
        else conds.at(-1).on = !conds.at(-1).on;
      } else if (!active) continue;
      else if (dir.v === 'define') {
        if (!name || !/^\w+$/.test(name.v)) error(tok, '#define needs a name');
        else if (body[0]?.t === '(' && body[0].line === name.line && body[0].col === name.col + name.v.length) error(name, 'function-like macros are not supported; write a function, small ones are inlined');
        else macros.set(name.v, body);
      } else if (dir.v === 'undef') macros.delete(name?.v);
      else if (dir.v === 'include') {
        const wanted = name?.t === 'str' ? String.fromCharCode(...name.v) : null;
        const target = files.findIndex(f => f.name === wanted || f.name.endsWith('/' + wanted));
        if (target < 0) error(name ?? tok, wanted ? `cannot find "${wanted}"` : '#include needs a "file name" in quotes');
        else if (including.includes(target)) error(name, 'this file includes itself');
        else include(target);
      } else if (dir.v !== 'pragma') error(tok, `unknown directive #${dir.v}`);
    }
    if (conds.length) error(toks.at(-1), 'missing #endif');
    including.pop();
    return toks.at(-1);
  };

  const ends = indexes.map(include);
  return [...out, ends.at(-1)];
}
