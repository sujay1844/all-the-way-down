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
  let clocks = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const image = randomProgram(random(seed), 600);
    const iss = new ISS(image);
    machine.reset(image);
    machine.keys = iss.keys = seed & 127;
    for (let k = 0; k < 1500 && !iss.halted; k++) {
      const pc = iss.pc;
      iss.step();
      machine.run(1);
      clocks++;
      assert.equal(machine.pc, iss.pc, `seed ${seed} pc after instruction at ${pc.toString(16)}`);
      for (let i = 1; i < 32; i++) assert.equal(machine.x(i), iss.x[i], `seed ${seed} clock ${k} pc ${pc.toString(16)} instr ${(iss.load(pc) >>> 0).toString(16)} x${i}`);
    }
    assert.ok(iss.halted);
    assert.equal(machine.halted, true);
    assert.deepEqual(Buffer.from(machine.ram), Buffer.from(iss.ram), `seed ${seed} memory`);
    assert.equal(machine.tone, iss.tone);
  }
  assert.ok(clocks > 100000);
});

test('with registers expanded to NAND latches, the bare gates still run programs', async () => {
  const { toPhysical } = await import('../src/hw/physical.js');
  const { EventSim, Board } = await import('../src/hw/eventsim.js');
  const phys = toPhysical(buildCPU());
  const regs = buildCPU().regs.filter(r => r.name !== 'pc');
  let slowest = 0;
  for (let seed = 1000; seed < 1006; seed++) {
    const image = randomProgram(random(seed), 400), iss = new ISS(image), memory = new ISS(image);
    const board = new Board(new EventSim(phys), phys.pins, memory);
    for (; !iss.halted; ) {
      iss.step();
      if (iss.halted) break;
      slowest = Math.max(slowest, board.clock());
      assert.equal(board.sim.word(phys.pins.iaddr.bits), iss.pc, `seed ${seed} clock ${iss.cycle}`);
      if (iss.cycle < 62) continue; // registers hold power-up noise until the program sets them
      for (const r of regs) assert.equal(board.sim.word(r.q), iss.x[+r.name.slice(1)], `seed ${seed} clock ${iss.cycle} ${r.name}`);
    }
    assert.deepEqual(Buffer.from(memory.ram), Buffer.from(iss.ram));
  }
  console.log(`${phys.a.length} NAND gates, ${phys.latches.length} latches, slowest clock ${slowest} gate delays`);
});
