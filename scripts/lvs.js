// Throw the design away, recover the circuit from the drawn shapes, and check it.
//   node scripts/lvs.js          compare the recovered netlist with the design
//   node scripts/lvs.js boot N   run N clocks of the software on the recovered netlist
import { readFileSync, existsSync } from 'node:fs';
import { buildCPU } from '../src/hw/cpu.js';
import { toPhysical } from '../src/hw/physical.js';
import { EventSim, Board } from '../src/hw/eventsim.js';
import { ISS, FB, PAL } from '../src/iss.js';
import { floorplan } from '../src/phys/floorplan.js';
import { L } from '../src/phys/cell.js';
import { readLayout, maskShapes, powerLabels } from '../src/phys/layout.js';
import { extract, recogniseGates } from '../src/phys/extract.js';

const design = toPhysical(buildCPU()), { pads, height } = floorplan(design);
const file = readFileSync(process.env.LAYOUT ?? 'build/layout.bin');
const layout = readLayout(file.buffer.slice(file.byteOffset, file.byteOffset + file.length));
const labels = [...powerLabels, ...pads.map(p => ({ name: `${p.name}[${p.bit}]`, layer: L.m3, x: p.x + 0.5, y: p.y === 0 ? -6 : height + 6 }))];

let t = Date.now();
const lap = msg => { console.log(`${msg}  (${((Date.now() - t) / 1000).toFixed(1)}s)`); t = Date.now(); };
const found = extract(maskShapes(layout, pads), labels);
lap(`${found.shapes} shapes -> ${found.transistors.length} transistors, ${found.nets()} nets, ${found.violations} spacing violations`);
const gates = recogniseGates(found);
lap(`${gates.out.length} gates recognised, every one a NAND`);
if (found.violations) process.exitCode = 1;

if (process.argv[2] !== 'boot') {
  // Colour refinement: start from the pin names, then repeatedly recolour every net by what drives it and
  // what it feeds. Equal circuits end with equal colours; a net with a unique colour is matched for certain.
  const names = pads.map(p => `${p.name}[${p.bit}]`);
  const mix = (h, v) => { h = Math.imul(h ^ v, 0x9e3779b1); return (h ^ (h >>> 15)) >>> 0; };
  const colour = (c, pins) => {
    const nets = [...new Set([...c.a, ...c.b, ...c.out])], size = Math.max(...nets) + 1;
    let hue = new Uint32Array(size);
    pins.forEach((net, i) => { hue[net] = mix(12345, i + 1); });
    for (let round = 0; round < 160; round++) {
      const next = hue.map(h => mix(h, 7));
      c.out.forEach((out, g) => {
        const x = hue[c.a[g]], y = hue[c.b[g]], ins = mix(mix(x + y >>> 0, 3), x ^ y);
        next[out] += mix(ins, 11);
        next[c.a[g]] += mix(mix(hue[out], y), 13);
        if (c.b[g] !== c.a[g]) next[c.b[g]] += mix(mix(hue[out], x), 13);
      });
      hue = next;
    }
    const tally = new Map();
    for (const n of nets) tally.set(hue[n], (tally.get(hue[n]) ?? 0) + 1);
    return tally;
  };
  const F = colour(gates, names.map(n => found.named[n])), D = colour(design, pads.map(p => p.net));
  const equal = F.size === D.size && [...F].every(([h, k]) => D.get(h) === k);
  const unique = [...D.values()].filter(k => k === 1).length, total = [...D.values()].reduce((x, y) => x + y);
  lap(`netlists ${equal ? 'MATCH' : 'DIFFER'}: ${total} nets, ${unique} identified uniquely`);
  if (!equal) process.exitCode = 1;
}
export { gates, found, pads };
