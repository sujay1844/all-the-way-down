// The layout check must pass on the real chip, and must fail when a single via or wire is wrong.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const LAYOUT = 'build/layout.bin', skip = !existsSync(LAYOUT) && 'run scripts/pnr.js first';
const check = (script, layout, ...args) => new Promise(done => {
  let out = '';
  const p = spawn('node', [script, ...args], { env: { ...process.env, LAYOUT: layout } });
  for (const s of [p.stdout, p.stderr]) s.on('data', d => { out += d; });
  p.on('close', code => done({ code, out }));
});
const words = () => { const f = readFileSync(LAYOUT); return new Uint32Array(f.buffer.slice(f.byteOffset, f.byteOffset + f.length)); };
const save = (name, u) => { const path = join(mkdtempSync(join(tmpdir(), 'atwd-')), name); writeFileSync(path, u); return path; };

function withoutVia(k) {
  const u = words(), vias = u.length - 3 * u[2];
  u.copyWithin(vias + 3 * k, u.length - 3);
  u[2]--;
  return save('open.bin', u.subarray(0, -3));
}
// Stretch one wire along its track until it runs into a wire of another net
function withShort() {
  const u = words(), first = 4 + u[0], byTrack = new Map();
  for (let i = first; i < first + 4 * u[1]; i += 4) {
    const [net, layer, from, to] = u.subarray(i, i + 4);
    if (layer !== 1 || from >>> 16 !== to >>> 16) continue; // second metal, which runs across
    const other = byTrack.get(from >>> 16);
    if (other !== undefined && u[other] !== net && u[other + 3] < from) { u[other + 3] = from; return save('short.bin', u); }
    byTrack.set(from >>> 16, i);
  }
  throw new Error('no pair of wires to short');
}

test('the circuit recovered from the shapes is the design', { skip }, async () => {
  const { code, out } = await check('scripts/lvs.js', LAYOUT);
  assert.equal(code, 0, out);
  assert.match(out, /, 0 spacing violations[^]*netlists MATCH/);
});
test('it boots, and a missing via or a short is noticed', { skip }, async () => {
  const [good, open, open2, short] = await Promise.all([
    check('scripts/boot.js', LAYOUT, '20000', '1'), check('scripts/lvs.js', withoutVia(5000)), check('scripts/lvs.js', withoutVia(90001)), check('scripts/lvs.js', withShort()),
  ]);
  assert.equal(good.code, 0, good.out);
  assert.match(good.out, /BOOTED/);
  for (const bad of [open, open2, short]) { assert.notEqual(bad.code, 0, bad.out); console.log(bad.out.trim().split('\n').at(-1).slice(0, 160)); }
});
