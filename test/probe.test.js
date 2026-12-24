// The levels shown on the die must be the levels the bare gates really settle to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCPU } from '../src/hw/cpu.js';
import { compileNetlist, Machine } from '../src/hw/sim.js';
import { toPhysical } from '../src/hw/physical.js';
import { EventSim, Board } from '../src/hw/eventsim.js';
import { Probe } from '../src/machine/probe.js';
import { ISS } from '../src/iss.js';
import { randomProgram, random } from './random-asm.js';

test('probe agrees with the event-driven simulator on every net', async () => {
  const net = buildCPU(), phys = toPhysical(net), probe = new Probe(phys, net.regs);
  const image = randomProgram(random(77), 500);
  const machine = await Machine.create(compileNetlist(net), image);
  const board = new Board(new EventSim(phys), phys.pins, new ISS(image));
  let compared = 0;
  while (!machine.halted && machine.cycle < 400) {
    if (machine.cycle > 62) {
      const value = probe.read(machine);
      phys.out.forEach((o, g) => { if (value[o] !== board.sim.value[o]) assert.fail(`cycle ${machine.cycle}: ${phys.names.get(o) ?? o} in ${phys.blocks[phys.block[g]]}`); });
      compared++;
    }
    machine.run(1);
    board.clock();
  }
  assert.ok(compared > 200);
  const t = performance.now();
  for (let i = 0; i < 2000; i++) probe.read(machine);
  console.log(`${compared} clocks x ${phys.out.length} nets equal; one probe takes ${((performance.now() - t) / 2).toFixed(0)} us`);
});
