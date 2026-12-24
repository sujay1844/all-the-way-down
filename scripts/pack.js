// build/layout.bin (router output) -> assets/chip.bin.gz: what the page needs to draw the die.
// Nets are numbered as in src/hw/physical.js, which the page rebuilds for itself.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { readLayout } from '../src/phys/layout.js';

const file = readFileSync('build/layout.bin'), { slots, wires, vias } = readLayout(file.buffer.slice(file.byteOffset, file.byteOffset + file.length));
const key = o => (o.from ?? o.at)[1] * 2048 + (o.from ?? o.at)[0];
const sorted = list => list.sort((a, b) => a.layer - b.layer || key(a) - key(b));
const W = sorted(wires), V = sorted(vias), all = [...W, ...V];
const counts = [slots.length, ...[1, 2, 3, 4].map(l => W.filter(w => w.layer === l).length), ...[0, 1, 2, 3].map(l => V.filter(v => v.layer === l).length)];
// Columns of 16-bit values compress better than records
const columns = [slots, all.map(o => o.net), all.map(o => (o.from ?? o.at)[0]), all.map(o => (o.from ?? o.at)[1]), W.map(w => w.to[0] - w.from[0] + w.to[1] - w.from[1])];
const bytes = Buffer.concat([Buffer.from(new Uint32Array(counts).buffer), ...columns.map(c => Buffer.from(Uint16Array.from(c).buffer))]);
mkdirSync('assets', { recursive: true });
const gz = gzipSync(bytes, { level: 9 });
writeFileSync('assets/chip.bin.gz', gz);
console.log({ counts, wires: W.length, vias: V.length, raw: bytes.length, gz: gz.length });
