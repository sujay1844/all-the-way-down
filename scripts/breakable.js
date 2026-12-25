// Finds wires that are fun to break: with them held, the game keeps running but goes visibly wrong.
// The best are listed by hand in src/view/tinker.js. Wire numbers change if the design does.
//   node scripts/breakable.js [tries] [contact sheet .ppm]     (about 1.5 s a try)
import { readFileSync, writeFileSync } from 'node:fs';
import { compile } from '../src/cc/index.js';
import { buildCPU } from '../src/hw/cpu.js';
import { compileNetlist, Machine } from '../src/hw/sim.js';
import { toPhysical } from '../src/hw/physical.js';
import { damage } from '../src/hw/faults.js';
import { FB } from '../src/iss.js';
import { FULL } from '../src/machine/runner.js';
import { random } from '../test/random-asm.js';

const TRIES = +(process.argv[2] ?? 40), net = buildCPU(), phys = toPhysical(net), rnd = random(2024);
const { image } = compile(JSON.parse(readFileSync('programs/manifest.json')).order.map(name => ({ name, text: readFileSync(`programs/${name}`, 'utf8') })));
const m = await Machine.create(compileNetlist(net), image);
const picture = () => m.ram.slice(FB, FB + 19200), differ = (a, b) => a.reduce((n, x, i) => n + (x !== b[i]), 0);
m.run(12 * FULL);
const start = m.save();
const film = () => Array.from({ length: 8 }, () => { m.run(FULL / 4); return picture(); });
const right = film(), found = [];
for (let i = 0; i < TRIES; i++) {
  const wire = phys.out[rnd() % net.a.length], v = rnd() % 2, holds = new Map([[wire, v]]), design = damage(net, phys, holds);
  if (!design) continue;
  m.restore(start);
  m.chip = await m.build(compileNetlist(design), holds);
  const shots = film(), wrong = shots.map((s, k) => differ(s, right[k])), moving = shots.slice(1).map((s, k) => differ(s, shots[k]));
  const alive = !m.halted && moving.slice(-4).filter(n => n > 15).length >= 3;
  if (alive && Math.max(...wrong) > 1200) found.push({ wire, v, wrong: Math.max(...wrong), block: phys.blocks[phys.block[phys.out.indexOf(wire)]], shot: shots.at(-1), pal: m.ram.slice(0xfb00, 0xff00) });
}
console.log(`${found.length} of ${TRIES}`);
if (process.argv[3]) { // contact sheet, to look at what they do
  const cols = 8, rows = Math.ceil(found.length / cols), W = cols * 160, out = Buffer.alloc(W * rows * 120 * 3);
  found.forEach((f, n) => f.shot.forEach((c, i) => { const o = 3 * ((Math.floor(n / cols) * 120 + Math.floor(i / 160)) * W + (n % cols) * 160 + i % 160); for (let k = 0; k < 3; k++) out[o + k] = f.pal[4 * c + 2 - k]; }));
  writeFileSync(process.argv[3], Buffer.concat([Buffer.from(`P6 ${W} ${rows * 120} 255\n`), out]));
}
found.forEach((f, n) => console.log(n, f.wire, f.v, f.wrong, f.block));
