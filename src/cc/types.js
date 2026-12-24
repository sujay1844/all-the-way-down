// The Tiny C type system. Qualified types delegate to the plain type, so an incomplete struct completed later stays in sync.
const integer = (name, size, signed) => ({ kind: 'int', name, size, align: size, signed });

export const INT = integer('int', 4, true), UINT = integer('unsigned', 4, false);
export const CHAR = integer('char', 1, false), UCHAR = integer('unsigned char', 1, false), SCHAR = integer('signed char', 1, true);
export const SHORT = integer('short', 2, true), USHORT = integer('unsigned short', 2, false);
export const VOID = { kind: 'void', name: 'void', size: 1, align: 1 };

export const pointer = of => of.pointer ??= { kind: 'ptr', size: 4, align: 4, signed: false, of };
export const array = (of, len) => ({ kind: 'array', of, len, size: of.size * (len ?? 0), align: of.align });
export const func = (ret, params) => ({ kind: 'func', ret, params, size: 1, align: 1 });

export function qualify(type, isConst, isVolatile) {
  if ((!isConst || type.const) && (!isVolatile || type.volatile)) return type;
  if (type.kind === 'array') return array(qualify(type.of, isConst, isVolatile), type.len);
  const q = Object.create(type);
  q.base = type.base ?? type;
  q.pointer = undefined;
  if (isConst) q.const = true;
  if (isVolatile) q.volatile = true;
  return q;
}

export const isInt = t => t.kind === 'int', isPtr = t => t.kind === 'ptr';
export const isScalar = t => t.kind === 'int' || t.kind === 'ptr';

export function sameType(a, b) {
  a = a.base ?? a; b = b.base ?? b;
  if (a === b) return true;
  if (a.kind !== b.kind || a.kind === 'int' || a.kind === 'struct') return false;
  if (a.kind === 'ptr') return sameType(a.of, b.of);
  if (a.kind === 'array') return sameType(a.of, b.of) && (a.len === b.len || a.len == null || b.len == null);
  if (a.kind === 'func') return sameType(a.ret, b.ret) && a.params.length === b.params.length && a.params.every((p, i) => sameType(p.type, b.params[i].type));
  return true;
}

/** May a pointer to `from` be used as a pointer to `to` without a cast? Signedness alone is only a warning in C. */
export const compatiblePointee = (to, from) => sameType(to, from) || to.kind === 'void' || from.kind === 'void' ||
  (isInt(to) && isInt(from) && to.size === from.size);

export function typeName(t) {
  const q = `${t.const ? 'const ' : ''}${t.volatile ? 'volatile ' : ''}`;
  if (t.kind === 'ptr') return typeName(t.of).replace(/( \*+)?( \[.*)?$/, (_, stars, dims) => dims ? `${stars ?? ''} (*)${dims.slice(1)}` : `${stars ?? ' '}*`) + (q && ' ' + q.trim());
  if (t.kind === 'array') {
    let dims = '';
    for (; t.kind === 'array'; t = t.of) dims += `[${t.len ?? ''}]`;
    return `${typeName(t)} ${dims}`;
  }
  if (t.kind === 'func') return `${typeName(t.ret)} (${t.params.map(p => typeName(p.type)).join(', ')})`;
  return q + (t.kind === 'struct' ? `struct ${t.name}` : t.name);
}
