import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCPU } from '../src/hw/cpu.js';
import { compileNetlist, Machine } from '../src/hw/sim.js';
import { toPhysical } from '../src/hw/physical.js';
import { Runner } from '../src/machine/runner.js';
import { randomProgram, random } from './random-asm.js';

const net = buildCPU(), phys = toPhysical(net), wasm = compileNetlist(net);
// x1 = keys; x2 += x1; store x2 at 0x8000 + (cycle & 0xffc); loop
const loop = new Uint8Array(new Int32Array([0x00010237, 0x000082b7, 0x00022083, 0x00110133, 0x00822303, 0x7fc37313, 0x00628333, 0x00232023, 0xfedff06f]).buffer);

test('going back in time and replaying gives the same machine', async () => {
  const r = new Runner(await Machine.create(wasm, loop), phys, net.regs, loop);
  for (const [k, n] of [[0, 400000], [5, 700001], [0, 1300000], [64, 2100003], [0, 900000]]) { r.setKeys(k); r.advance(n); }
  const end = r.cycle, final = r.machine.save();
  r.seek(1000000);
  assert.equal(r.cycle, 1000000);
  assert.equal(r.machine.keys, 5);
  r.advance(end - 1000000);
  assert.deepEqual(r.machine.save(), final);
});

test('gate-by-gate mode stays in lock-step with the fast simulator', async () => {
  const image = randomProgram(random(9), 300);
  const r = new Runner(await Machine.create(wasm, image), phys, net.regs, image);
  r.advance(70);
  r.setSpeed('gates');
  let clocks = 0;
  while (clocks < 100 && !r.machine.halted) {
    r.stepGate();
    if (!r.gate.sim.now.length && !r.gate.clk) {
      const v = r.probe.read(r.machine);
      for (const o of phys.out) assert.equal(r.gate.sim.value[o], v[o]);
      clocks++;
    }
  }
  assert.ok(clocks > 50);
});
