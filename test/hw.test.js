// The gate-level CPU must match the reference model register for register, instruction by instruction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCPU } from '../src/hw/cpu.js';
import { compileNetlist, Machine } from '../src/hw/sim.js';
import { ISS } from '../src/iss.js';
import { randomProgram, random } from './random-asm.js';

const wasm = compileNetlist(buildCPU());

test('random instruction streams agree with the reference model on every clock', async () => {
  const machine = await Machine.create(wasm, new Uint8Array(4));
  let clocks = 0, finished = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const image = randomProgram(random(seed), 600);
    const iss = new ISS(image);
    machine.reset(image);
    machine.keys = iss.keys = seed & 127;
    for (let k = 0; k < 1500 && !iss.halted; k++) {
      const pc = iss.pc;
      iss.step();
      if (iss.pc & 3 || iss.pc >>> 0 >= image.length) break; // a branch landed inside an auipc/jalr pair: undefined
      machine.run(1);
      clocks++;
      assert.equal(machine.pc, iss.pc, `seed ${seed} pc after instruction at ${pc.toString(16)}`);
      for (let i = 1; i < 32; i++) assert.equal(machine.x(i), iss.x[i], `seed ${seed} clock ${k} pc ${pc.toString(16)} instr ${(iss.load(pc) >>> 0).toString(16)} x${i}`);
    }
    if (!iss.halted) continue;
    finished++;
    assert.equal(machine.halted, true);
    assert.deepEqual(Buffer.from(machine.ram), Buffer.from(iss.ram), `seed ${seed} memory`);
    assert.equal(machine.tone, iss.tone);
  }
  assert.ok(finished > 200 && clocks > 100000, `${finished} finished, ${clocks} clocks`);
});
