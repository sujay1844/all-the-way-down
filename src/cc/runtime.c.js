// The runtime library, in Tiny C. The startup code that runs before main is in link.js.
export default `
// Reciprocal estimates: RECIPROCAL[i] = floor(2^15 / (i + 129)), for divisors scaled to 128..255.
static const unsigned char RECIPROCAL[128] = {
@TABLE@
};

// Unsigned division on a machine without a divider: scale the divisor to 32 bits, look up 1/b to 6 bits,
// double the precision until it suffices (Newton: x += x * (1 - b*x)), multiply, and correct the last digit.
// x must never exceed 1/b, so the error term is rounded down by using ~ in place of minus.
unsigned __udivsi3(unsigned a, unsigned b) {
  unsigned d, x, q, shift;
  if (a < b) return 0;
  d = b;
  shift = 31;
  if (d < 0x10000) { d <<= 16; shift -= 16; }
  if (d < 0x1000000) { d <<= 8; shift -= 8; }
  if (d < 0x10000000) { d <<= 4; shift -= 4; }
  if (d < 0x40000000) { d <<= 2; shift -= 2; }
  if ((int)d >= 0) { d <<= 1; shift -= 1; }
  x = RECIPROCAL[(d >> 24) - 128] << 24;
  x += __mulhu(x, ~__mulhu(d, x) << 1);
  x += __mulhu(x, ~__mulhu(d, x) << 1);
  if (shift < 10) x += __mulhu(x, ~__mulhu(d, x) << 1); // the quotient may need all 32 bits
  q = __mulhu(a, x) >> shift;
  a -= q * b;
  while (a >= b) { a -= b; q++; }
  return q;
}

int __divsi3(int a, int b) {
  unsigned q = __udivsi3(a < 0 ? -a : a, b < 0 ? -b : b);
  return (a ^ b) < 0 ? -q : q;
}

void __copy(int *to, const int *from, int words) {
  do *to++ = *from++; while (--words);
}

void __zero(int *to, int words) {
  do *to++ = 0; while (--words);
}
`.replace('@TABLE@', Array.from({ length: 128 }, (_, i) => Math.floor(32768 / (i + 129))).join(','));
