// Netlist -> place and route -> build/layout.bin
import { writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { buildCPU } from '../src/hw/cpu.js';
import { toPhysical } from '../src/hw/physical.js';
import { floorplan, COLS, ROWS, MARGIN } from '../src/phys/floorplan.js';

const p = toPhysical(buildCPU()), f = floorplan(p);
const lines = [[COLS, ROWS, f.width, f.height, MARGIN, p.nets, p.a.length, f.pads.length],
  ...p.a.map((a, g) => [a, p.b[g], p.out[g], ...f.allowed[g]]), ...f.pads.map(q => [q.net, q.x, q.y])];
writeFileSync('build/design.txt', lines.map(l => l.join(' ')).join('\n'));
console.log(`${p.a.length} gates in ${COLS * ROWS} slots, ${f.pads.length} pins`, f.bands.map(([n, [a, b]]) => `${n} ${a.toFixed(0)}-${b.toFixed(0)}`).join(', '));
const run = (cmd, args) => { const r = spawnSync('nice', ['-n', '10', cmd, ...args], { stdio: 'inherit' }); if (r.status) process.exit(r.status ?? 1); };
run('cargo', ['build', '--release', '-q', '-j', '2', '--manifest-path', 'src/phys/Cargo.toml', '--target-dir', 'build/target']);
run('build/target/release/pnr', ['build/design.txt', 'build/layout.bin', ...process.argv.slice(2)]);
