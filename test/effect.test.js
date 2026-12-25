// Following a key press must lead from the press to a pixel that would have been different without it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compile } from '../src/cc/index.js';
import { buildCPU } from '../src/hw/cpu.js';
import { compileNetlist, Machine } from '../src/hw/sim.js';
import { toPhysical } from '../src/hw/physical.js';
import { Runner, FULL } from '../src/machine/runner.js';
import { effect } from '../src/machine/effect.js';
import { controlDependence } from '../src/why.js';

test('key presses in the game are followed to the pixels they change', async () => {
  const files = JSON.parse(readFileSync('programs/manifest.json')).order.map(name => ({ name, text: readFileSync(`programs/${name}`, 'utf8') }));
  const { image, functions, lines } = compile(files), net = buildCPU(), wasm = compileNetlist(net);
  const words = new Int32Array(image.buffer.slice(0, image.length & ~3)), program = { words, functions, deps: controlDependence(words, functions) };
  const r = new Runner(await Machine.create(wasm, image), toPhysical(net), net.regs, image), twins = [await Machine.create(wasm, image), await Machine.create(wasm, image)];
  const line = e => { const l = lines[e.pc >> 2]; return files[l >>> 20].text.split('\n')[(l & 0xfffff) - 1].trim(); };
  r.advance(3 * FULL);
  const tap = async bit => {
    const press = { cycle: r.cycle, bit };
    r.setKeys(bit); r.advance(FULL / 10); r.setKeys(0); r.advance(FULL / 4);
    const t = performance.now(), found = await effect(press, { runner: r, twins, program, pause: () => {} });
    console.log(`key ${bit}: ${found ? `${found.chain.length} steps to ${found.x}, ${found.y}` : 'no effect'}, ${(performance.now() - t).toFixed(0)} ms`);
    if (process.env.SHOW) for (const e of found?.chain ?? []) console.log('   ', e.cycle - press.cycle, e.via, e.value, line(e));
    if (!found) return null;
    assert.equal(found.chain[0].addr, 0x10000);
    assert.ok(found.chain[0].cycle >= press.cycle && found.chain[0].value & bit);
    const painted = found.chain.at(-1).addr;
    assert.ok(painted === 0xb000 + found.y * 160 + found.x || painted >= 0xfb00, 'ends at the pixel or at its colour');
    return found.chain.map(line);
  };
  assert.ok(await tap(64), 'starting a game');
  const left = await tap(1);
  assert.ok(left.some(l => l.includes('KEY_LEFT')), 'goes through the test for the left key');
  assert.ok(left.some(l => l.includes('piece_x')), 'changes where the piece is');
  assert.ok((await tap(8)).some(l => l.includes('KEY_DOWN')), 'not through a test that the press did not touch');
  for (const bit of [2, 4, 16]) await tap(bit);
});
