import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '../src/cc/index.js';
import { explain, controlDependence } from '../src/why.js';
import { ISS } from '../src/iss.js';

const source = `#define KEYS (*(volatile int *)0x10000)
#define FRAME (*(volatile int *)0x10004)
#define SCREEN ((unsigned char *)0xB000)
int box_x = 40;
static void draw_box(int left, int colour) {
  for (int y = 50; y < 60; y++)
    for (int x = left; x < left + 10; x++)
      SCREEN[y * 160 + x] = colour + (x & 1);
}
void main(void) {
  int seen = 0;
  while (1) {
    while (FRAME == seen) ;
    seen = FRAME;
    int keys = KEYS;
    draw_box(box_x, 0);
    if (keys & 2) box_x++;
    if (keys & 1) box_x--;
    draw_box(box_x, 5);
  }
}`;

test('a pixel moved by a key press is traced back to that key press', async () => {
  const { ok, image, lines, functions } = compile([{ name: 't.c', text: source }]);
  assert.ok(ok);
  const iss = new ISS(image), snaps = [], keyLog = [{ cycle: 0, keys: 0 }, { cycle: 900000, keys: 2 }, { cycle: 1300000, keys: 0 }];
  while (iss.cycle < 2.5e6) {
    if (iss.cycle % 1048576 === 0) snaps.push({ cycle: iss.cycle, ram: iss.ram.slice(), x: iss.x.slice(), pc: iss.pc });
    iss.keys = keyLog.findLast(k => k.cycle <= iss.cycle).keys;
    iss.run(65536 - iss.cycle % 65536 > 10000 ? 10000 - iss.cycle % 10000 : 65536 - iss.cycle % 65536);
  }
  const words = new Int32Array(image.buffer.slice(0, image.length & ~3));
  const ask = (x, y) => explain({ x, y, snaps, end: iss.cycle, keyLog, words, functions, deps: controlDependence(words, functions) });
  const lineOf = e => lines[e.pc / 4] & 0xfffff;

  const moved = await ask(55, 55), path = moved.keyChain.map(lineOf);
  assert.equal(lineOf(moved.paint), 8);
  assert.ok(path.includes(17), `goes through "if (keys & 2) box_x++": ${path}`);
  assert.equal(path.at(-1), 15);
  assert.equal(moved.key.value, 2);
  assert.ok(moved.key.cycle >= 900000 && moved.key.cycle < 1300000);
  assert.equal((await ask(3, 3)).found, false, 'nothing ever drew this pixel');
});
