// The last word: take the circuit recovered from the drawn metal, attach memory to its pins, and boot the
// real software on it until the title screen is up. Compared with the reference model all the way.
//   node scripts/boot.js [clocks] [workers]
// The run is cut into stretches so that several cores can share it. A stretch starts by setting the
// registers the only way an outsider can, by feeding the processor instructions, and ends by having it
// store every register and checking them against what the next stretch starts from.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { readFileSync, writeFileSync } from 'node:fs';
import { ISS } from '../src/iss.js';
import { compile } from '../src/cc/index.js';
import { EventSim, Board } from '../src/hw/eventsim.js';

const setRegister = (rd, v) => [((v + 0x800) & 0xfffff000) | (rd << 7) | 0x37, ((v & 0xfff) << 20) | (rd << 15) | (rd << 7) | 0x13]; // lui, addi
const jump = o => ((o >> 20) << 31) | (((o >> 1) & 0x3ff) << 21) | (((o >> 11) & 1) << 20) | (((o >> 12) & 255) << 12) | 0x6f;
const showRegister = r => (r << 20) | (2 << 12) | 0x23; // sw r, 0(x0): puts r on the data pins

if (isMainThread) {
  const total = +(process.argv[2] ?? 1048576), workers = +(process.argv[3] ?? 4), size = Math.ceil(total / workers);
  const files = JSON.parse(readFileSync('programs/manifest.json')).order.map(name => ({ name, text: readFileSync(`programs/${name}`, 'utf8') }));
  const reference = new ISS(compile(files).image), state = () => ({ ram: reference.ram.slice(), x: reference.x.slice(), pc: reference.pc, cycle: reference.cycle });
  const t = Date.now(), jobs = [];
  for (let k = 0; k < workers; k++) {
    const from = state();
    reference.run(size);
    jobs.push(new Promise((done, fail) => new Worker(new URL(import.meta.url), { stdout: true, workerData: { from, to: state(), clocks: size } }).on('message', done).on('error', fail)));
  }
  const results = await Promise.all(jobs), ram = results.at(-1).ram;
  const same = results.every(r => r.ok);
  console.log(`${same ? 'BOOTED' : 'FAILED'}: ${(size * workers).toLocaleString('en-US')} clocks on the recovered circuit, ${results.map(r => r.message).join('; ')} (${((Date.now() - t) / 1000).toFixed(0)}s)`);
  writeFileSync('build/boot.ram', ram);
  if (!same) process.exitCode = 1;
} else {
  const { gates, found, pads } = await import('./lvs.js');
  const { from, to, clocks } = workerData, own = n => n + 2; // the simulator keeps nets 0 and 1 for constants
  const pins = {};
  for (const p of pads) (pins[p.name] ??= { bits: Array(p.name === 'wmask' ? 4 : p.name.length > 4 ? 32 : 1).fill(0) }).bits[p.bit] = own(found.named[`${p.name}[${p.bit}]`]);
  const circuit = { nets: Math.max(...gates.a, ...gates.b, ...gates.out) + 3, a: gates.a.map(own), b: gates.b.map(own), out: gates.out.map(own) };

  const memory = new ISS(from.ram);
  const board = new Board(new EventSim(circuit), pins, memory), word = name => board.sim.word(pins[name].bits);
  let fed = 0;
  memory.fetch = a => fed || memory.load(a);
  const feed = instruction => { fed = instruction; board.answer(); };
  for (let r = 1; r < 32; r++) for (const i of setRegister(r, from.x[r])) { feed(i); board.clock(); }
  feed(jump(from.pc - word('iaddr')));
  board.high(); fed = 0; board.low();
  memory.cycle = from.cycle;
  board.answer();

  for (let k = 0; k < clocks; k++) board.clock();
  const problems = [];
  if (word('iaddr') !== to.pc) problems.push('pc');
  if (Buffer.compare(Buffer.from(memory.ram), Buffer.from(to.ram))) problems.push('memory');
  for (let r = 1; r < 32; r++) { feed(showRegister(r)); if (word('dwdata') !== to.x[r]) problems.push(`x${r}`); }
  parentPort.postMessage({ ok: !problems.length, message: problems.length ? `differs in ${problems.join(' ')}` : 'identical', ram: memory.ram });
}
