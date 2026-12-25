// A damaged chip must misbehave in exactly the way its gates say it should.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCPU } from '../src/hw/cpu.js';
import { compileNetlist, Machine } from '../src/hw/sim.js';
import { toPhysical } from '../src/hw/physical.js';
import { damage } from '../src/hw/faults.js';
import { Runner } from '../src/machine/runner.js';
import { randomProgram, random } from './random-asm.js';

const net = buildCPU(), phys = toPhysical(net), wasm = compileNetlist(net);
const setup = async image => new Runner(await Machine.create(wasm, image), phys, net.regs, image);
const broken = (r, holds) => r.machine.build(compileNetlist(damage(net, phys, holds)), holds);

test('fast simulator, wire levels and bare gates agree on a damaged chip', async () => {
  const rnd = random(5), pick = n => rnd() % n;
  let tried = 0, differ = 0, refused = 0;
  while (tried < 40) {
    const wires = tried % 4 ? [phys.out[pick(phys.out.length)]] : [phys.out[pick(phys.out.length)], phys.out[pick(phys.out.length)]];
    const holds = new Map(wires.map(w => [w, pick(2)]));
    if (!damage(net, phys, holds)) { refused++; continue; }
    const image = randomProgram(random(100 + tried), 300), r = await setup(image), good = await setup(image);
    r.advance(70); good.advance(70);
    r.swap(await broken(r, holds));
    r.setSpeed('gates');
    const seen = [];
    for (let clocks = 0, steps = 0; clocks < 40 && !r.machine.halted; steps++) {
      if (steps > 40 * 3000) assert.fail('does not settle');
      r.stepGate();
      if (r.gate.sim.now.length || r.gate.clk) continue;
      const v = r.probe.read(r.machine);
      for (const o of phys.out) if (r.gate.sim.value[o] !== v[o]) assert.fail(`${[...holds]} clock ${clocks}: ${phys.names.get(o) ?? o} in ${phys.blocks[phys.block[phys.out.indexOf(o)]]}`);
      clocks++;
    }
    good.advance(r.cycle - 70);
    if (good.machine.save().state.some((x, i) => x !== r.machine.state[i])) differ++;
    tried++;
  }
  console.log(`${tried} damaged chips, ${differ} went wrong, ${refused} refused`);
  assert.ok(differ > 5);
});

test('damage can be replayed, undone and repaired', async () => {
  const image = randomProgram(random(3), 400), r = await setup(image), good = await setup(image);
  const plain = s => ({ ram: s.ram, state: s.state });
  r.advance(80);
  const before = plain(r.machine.save()), wire = phys.pins.daddr.bits[4];
  r.swap(await broken(r, new Map([[wire, 1]])));
  r.advance(60);
  const q = net.regs[7].q[3];
  r.flip(q);
  r.advance(60);
  const after = plain(r.machine.save()), end = r.cycle;
  r.seek(40);
  assert.equal(r.machine.chip.holds.size, 0);
  r.advance(end - 40);
  assert.deepEqual(plain(r.machine.save()), after);
  assert.equal(r.machine.chip.holds.size, 1);
  r.undo();
  assert.deepEqual(plain(r.machine.save()), before);
  good.advance(end);
  r.advance(end - 80);
  assert.deepEqual(plain(r.machine.save()), plain(good.machine.save()));
});

test('the workbench computes on the gates and leaves the machine as it was', async () => {
  const image = randomProgram(random(3), 400), r = await setup(image);
  r.advance(100);
  const before = r.machine.save(), result = net.regs[1].d;
  r.startBench();
  for (const [f7, f3, f] of [[0, 0, (a, b) => a + b], [32, 0, (a, b) => a - b], [0, 7, (a, b) => a & b], [0, 1, (a, b) => a << (b & 31)], [1, 0, Math.imul], [0, 2, (a, b) => +(a < b)]])
    for (const [a, b] of [[7, 5], [-1, 1], [123456789, 987654321 | 0]]) {
      r.feed(f7 << 25 | 11 << 20 | 10 << 15 | f3 << 12 | 12 << 7 | 0x33, a, b);
      while (r.gate.sim.now.length) r.stepGate();
      assert.equal(r.gate.sim.word(result) | 0, f(a, b) | 0);
    }
  r.stopBench();
  assert.deepEqual(r.machine.save(), before);
});
