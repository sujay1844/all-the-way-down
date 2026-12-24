// Run an image on the reference model and dump framebuffers as upscaled PNGs.
//   node scripts/shot.js <image.bin | cc> <ticks> <keyscript> <out.png>
// ticks:     "600", or a list "60,120,180" / range "60-300/20" that becomes a contact sheet
// keyscript: "30:A 60-90:LD 120:S" = tap A at tick 30 (4 ticks), hold left+down for 60..90, tap start.
//            Keys are L R U D A B S. Use "" for none.
// Prints, per shot, a framebuffer hash, plus frame pacing for the whole run.
import { readFileSync, writeFileSync } from 'node:fs';
import { deflateSync, crc32 } from 'node:zlib';
import { ISS, FB, PAL, W, H, TICK, MMIO } from '../src/iss.js';

const root = new URL('../', import.meta.url);

export async function loadImage(which) {
  if (which !== 'cc') return readFileSync(which);
  const { compile } = await import('../src/cc/index.js');
  const { order } = JSON.parse(readFileSync(new URL('programs/manifest.json', root)));
  const built = compile(order.map(name => ({ name, text: readFileSync(new URL('programs/' + name, root), 'utf8') })));
  if (!built.ok) throw new Error(built.errors.map(e => `${e.file}:${e.line}:${e.col}: ${e.msg}`).join('\n'));
  return built.image;
}

export function parseKeys(script) {
  return script.split(/\s+/).filter(Boolean).map(part => {
    const [when, names] = part.split(':'), [from, to] = when.split('-').map(Number);
    return { from, to: to ?? from + 4, bits: [...names].reduce((m, k) => m | 1 << 'LRUDABS'.indexOf(k), 0) };
  });
}
export const keysAt = (keys, tick) => keys.reduce((m, k) => tick >= k.from && tick < k.to ? m | k.bits : m, 0);

export function parseTicks(text) {
  return text.split(',').flatMap(part => {
    const m = part.match(/^(\d+)-(\d+)\/(\d+)$/);
    if (!m) return [Number(part)];
    const list = [];
    for (let t = +m[1]; t <= +m[2]; t += +m[3]) list.push(t);
    return list;
  });
}

export function hash(ram) {
  let h = 0x811c9dc5;
  for (let i = FB; i < PAL + 1024; i++) h = Math.imul(h ^ ram[i], 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

// Counts frames by watching the FRAME register: a frame starts when a read returns a new tick.
export class Machine extends ISS {
  seen = -1; frames = 0; frameStart = 0; idle = true; busy = 0; busyMax = 0; dropped = 0; late = [];
  load(addr) {
    const v = super.load(addr);
    if (addr === MMIO.FRAME) {
      if (v !== this.seen) {
        this.frames++;
        if (v - this.seen > 1) { this.dropped += v - this.seen - 1; this.late.push([v, v - this.seen]); }
        this.seen = v; this.frameStart = this.cycle; this.idle = false;
      } else if (!this.idle) {
        const spent = this.cycle - this.frameStart;
        this.idle = true; this.busy += spent; this.busyMax = Math.max(this.busyMax, spent);
      }
    }
    return v;
  }
  resetStats() { this.frames = this.busy = this.busyMax = this.dropped = 0; this.late = []; }
}

export function png(width, height, rgb) {
  const chunk = (type, data) => {
    const b = Buffer.alloc(data.length + 12);
    b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8);
    b.writeUInt32BE(crc32(b.subarray(4, data.length + 8)), data.length + 8);
    return b;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 2, 0, 0, 0], 8);
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) raw.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export function sheet(shots) {
  const cols = Math.min(shots.length, shots.length < 5 ? 2 : shots.length < 10 ? 3 : 4), rows = Math.ceil(shots.length / cols);
  const s = [0, 6, 4, 3, 2][cols], gap = shots.length > 1 ? 6 : 0;
  const width = cols * (W * s + gap), height = rows * (H * s + gap), rgb = new Uint8Array(width * height * 3).fill(90);
  shots.forEach((ram, n) => {
    const ox = (n % cols) * (W * s + gap), oy = Math.floor(n / cols) * (H * s + gap);
    for (let y = 0; y < H * s; y++) for (let x = 0; x < W * s; x++) {
      const p = PAL + 4 * ram[FB + Math.floor(y / s) * W + Math.floor(x / s)], o = ((oy + y) * width + ox + x) * 3;
      rgb[o] = ram[p + 2]; rgb[o + 1] = ram[p + 1]; rgb[o + 2] = ram[p];
    }
  });
  return png(width, height, rgb);
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const [which, tickText, script = '', out] = process.argv.slice(2);
  const machine = new Machine(await loadImage(which)), keys = parseKeys(script), shots = [];
  let tick = 0;
  for (const target of parseTicks(tickText)) {
    for (; tick < target && !machine.halted; tick++) { machine.keys = keysAt(keys, tick); machine.run(TICK - machine.cycle % TICK); }
    shots.push(machine.ram.slice());
    console.log(`tick ${tick} hash ${hash(machine.ram)} tone ${machine.tone}${machine.halted ? ' HALTED pc=' + machine.pc.toString(16) : ''}`);
  }
  console.log(`frames ${machine.frames} in ${tick} ticks, ${machine.dropped} ticks missed, busy avg ${Math.round(machine.busy / machine.frames)} max ${machine.busyMax} of ${TICK}`);
  if (machine.out) console.log('console: ' + machine.out);
  if (out) writeFileSync(out, sheet(shots));
}
