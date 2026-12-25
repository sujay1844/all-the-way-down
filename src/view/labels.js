// Names and values written over the die, chosen by zoom level.
import { DIE, MEM, CHIP, SCREEN, PIXEL, MEM_ROWS, byteRect, MICRON, WINDOW } from './world.js';
import { MARGIN, REG, SLOT_W, SLOT_H } from '../phys/floorplan.js';

export const ABI = ['zero', 'ra', 'sp', 'gp', 'tp', 't0', 't1', 't2', 's0', 's1', 'a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10', 's11', 't3', 't4', 't5', 't6'];
export const hex = (v, n = 8) => (v >>> 0).toString(16).padStart(n, '0');
const TITLES = {
  registers: 'Registers', multiplier: 'Multiplier', pc: 'Program counter', decode: 'Decoder', immediate: 'Immediates', 'alu/adder': 'Adder', 'alu/logic': 'Logic and compare',
  'alu/shifter': 'Shifter', 'load store': 'Load and store', writeback: 'Write back',
};
export const TINTS = {
  registers: '#e58fb6', multiplier: '#e8a867', pc: '#7fd0c8', decode: '#f0d67a', immediate: '#c9e08a', 'alu/operand': '#8fb8f0', 'alu/adder': '#8fb8f0', 'alu/logic': '#a99af0',
  'alu/shifter': '#d795ec', 'load store': '#7fd99a', writeback: '#f2917c',
};
export const family = name => Object.keys(TINTS).find(k => name === k || name.startsWith(`${k}/`)) ?? 'registers';

export class Labels {
  constructor(chip, phys) {
    this.chip = chip;
    this.phys = phys;
    this.areas = Object.entries(TITLES).map(([key, title]) => {
      const rects = phys.block.map((b, g) => (family(phys.blocks[b]) === key ? chip.gateRect(g) : null)).filter(Boolean);
      const mid = f => { const v = rects.map(f).sort((a, b) => a - b); return [v[Math.floor(v.length * 0.03)], v[Math.floor(v.length * 0.97)]]; };
      const [x0, x1] = mid(r => r.x), [y0, y1] = mid(r => r.y);
      return { key, title, count: rects.length, x: x0, y: y0, w: x1 - x0 + SLOT_W, h: y1 - y0 + SLOT_H };
    });
  }

  // Dim everything but the gate that the caption describes
  spotlight(ctx, cam) {
    const { x, y } = cam.focus, g = this.chip.gate(x, y);
    if (g < 0) return;
    const r = this.chip.gateRect(g), [px, py] = cam.toScreen(r.x, r.y);
    ctx.globalAlpha = Math.min(0.55, (cam.z - 26) / 30);
    ctx.fillStyle = '#120c18';
    ctx.beginPath();
    ctx.rect(0, 0, cam.w, cam.h);
    ctx.rect(px, py, SLOT_W * cam.z, SLOT_H * cam.z);
    ctx.fill('evenodd');
    ctx.globalAlpha = 1;
  }
  draw(ctx, cam, app) {
    const z = cam.z;
    this.ctx = ctx;
    this.cam = cam;
    if (z * PIXEL > 60) this.pixels(app);
    if (z < 0.12) return this.outside();
    this.memory(app);
    if (z < 5) this.blocks();
    if (z > 0.5) this.registers(app);
    if (z > 26 && (app.pick < 0 || app.journey.active)) this.spotlight(ctx, cam);
    if (z > 24) this.gates(app);
    this.scaleBar();
  }
  text(str, x, y, { size = 14, align = 'center', colour = '#fff6e8', weight = 600, mono = false, alpha = 1, plate = true } = {}) {
    if (alpha <= 0.02) return;
    const { ctx } = this;
    ctx.globalAlpha = alpha;
    ctx.font = `${weight} ${size}px ${mono ? '"JetBrains Mono", Menlo, monospace' : 'Barlow, "Helvetica Neue", sans-serif'}`;
    ctx.textAlign = align; ctx.textBaseline = 'middle';
    if (plate) {
      const w = ctx.measureText(str).width, x0 = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
      ctx.fillStyle = 'rgba(23,17,31,.82)';
      ctx.beginPath(); ctx.roundRect(x0 - 6, y - size * 0.72, w + 12, size * 1.44, 4); ctx.fill();
    }
    ctx.fillStyle = colour;
    ctx.fillText(str, x, y + 0.5);
    ctx.globalAlpha = 1;
  }
  outside() {
    const { cam } = this, z = cam.z;
    const near = Math.min(1, Math.max(0, (z - 0.016) / 0.01)), far = Math.min(1, Math.max(0, (0.11 - z) / 0.03));
    const [x, y] = cam.toScreen(DIE.x + DIE.w / 2, CHIP.y - 930), [mx] = cam.toScreen(MEM.x + MEM.w / 2, 0);
    const a = near * far;
    this.text('Processor', x, y - 26, { size: 15, alpha: a });
    this.text('Memory', mx, y - 26, { size: 15, alpha: a });
    const hint = 0;
    const [cx, cy] = cam.toScreen(CHIP.x, WINDOW.y);
    this.text('The game runs on this chip. Zoom in.', cx, cy - 16, { alpha: hint });
  }
  blocks() {
    const placed = [];
    const { cam } = this, alpha = Math.min(1, (5 - cam.z) / 1.5) * Math.min(1, (cam.z - 0.12) / 0.15);
    for (const a of this.areas) {
      const [x, y] = cam.toScreen(a.x + a.w / 2, a.y + a.h / 2);
      if (a.h * cam.z < 15) continue;
      if (placed.some(p => Math.abs(p.y - y) < 21 && Math.abs(p.x - x) < 90)) continue;
      placed.push({ x, y });
      const big = a.w * cam.z > 260 && a.h * cam.z > 120;
      this.text(a.title, x, y, { size: big ? 19 : 13, alpha, colour: TINTS[a.key] });
      if (big) this.text(`${a.count.toLocaleString('en-US')} gates`, x, y + 24, { size: 13, weight: 500, alpha });
    }
  }
  registers({ runner }) {
    const { cam } = this, row = 4 * SLOT_H * cam.z;
    if (row < 14) return;
    const alpha = Math.min(1, (row - 14) / 8), size = Math.min(15, row * 0.6);
    const [left] = cam.toScreen(MARGIN, 0), [right] = cam.toScreen(MARGIN + REG.w * SLOT_W, 0);
    if (right < 200 || left > cam.w) return;
    const x = Math.max(left - 12, this.inset + 130);
    for (let i = 1; i < 32; i++) {
      const [, y] = cam.toScreen(0, MARGIN + (4 * (i - 1) + 2) * SLOT_H);
      if (y < 10 || y > cam.h - 10) continue;
      const hot = runner.machine.x(i) !== (this.seen?.[i] ?? 0);
      this.text(`${ABI[i].padStart(3)} ${hex(runner.machine.x(i))}`, x, y, { size, align: 'right', mono: true, weight: 500, alpha, colour: hot ? '#ffd278' : '#e9dff0' });
    }
    this.seen = Array.from({ length: 32 }, (_, i) => runner.machine.x(i));
  }
  memory({ sections }) {
    const { cam } = this, z = cam.z, alpha = Math.min(1, (z - 0.12) / 0.1);
    const [x] = cam.toScreen(MEM.x + MEM.w, 0);
    if (z < 8 && cam.toScreen(MEM.x, 0)[0] < cam.w - 60) for (const s of sections) {
      const y0 = Math.max(cam.toScreen(0, byteRect(s.from).y)[1], 0), y1 = Math.min(cam.toScreen(0, byteRect(s.to - 1).y + 3)[1], cam.h);
      if (y1 - y0 < 9) continue;
      const { ctx } = this;
      ctx.globalAlpha = alpha; ctx.fillStyle = s.colour; ctx.fillRect(x + 6, y0 + 1, 3, y1 - y0 - 2); ctx.globalAlpha = 1;
      if (x < cam.w - 120) this.text(s.name, x + 18, (y0 + y1) / 2, { size: 14, align: 'left', alpha });
      else if (x > 0) this.text(s.name, cam.w - 20, (y0 + y1) / 2, { size: 14, align: 'right', alpha });
    }
    if (z > 9) {
      const [x0, y0] = cam.toWorld(0, 0), [x1, y1] = cam.toWorld(cam.w, cam.h);
      if (x1 < MEM.x || x0 > MEM.x + MEM.w || y1 < MEM.y || y0 > MEM.y + MEM.h) return;
      const c0 = Math.max(0, Math.floor((x0 - MEM.x) / 6)), c1 = Math.min(159, Math.floor((x1 - MEM.x) / 6)), r0 = Math.max(0, Math.floor((y0 - MEM.y) / 3)), r1 = Math.min(MEM_ROWS - 1, Math.floor((y1 - MEM.y) / 3));
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
        const a = r * 160 + c - 64;
        if (a < 0 || a > 65535) continue;
        const [px, py] = cam.toScreen(MEM.x + 6 * c + 3, MEM.y + 3 * r + 1.5);
        this.text(z > 22 ? `${hex(a, 4)}: ${hex(this.ram[a], 2)}` : hex(this.ram[a], 2), px, py, { size: 12, mono: true, weight: 500, alpha: Math.min(1, (z - 9) / 4) * 0.9 });
      }
    }
  }
  pixels({ screen, machine }) {
    const { cam } = this, px = PIXEL * cam.z, [x0, y0] = cam.toWorld(0, 0), [x1, y1] = cam.toWorld(cam.w, cam.h);
    if (x1 < SCREEN.x || x0 > SCREEN.x + SCREEN.w || y1 < SCREEN.y || y0 > SCREEN.y + SCREEN.h || px < 110) return;
    for (let y = Math.max(0, Math.floor((y0 - SCREEN.y) / PIXEL)); y <= Math.min(119, (y1 - SCREEN.y) / PIXEL); y++) for (let x = Math.max(0, Math.floor((x0 - SCREEN.x) / PIXEL)); x <= Math.min(159, (x1 - SCREEN.x) / PIXEL); x++) {
      const [sx, sy] = cam.toScreen(SCREEN.x + (x + 0.5) * PIXEL, SCREEN.y + (y + 1) * PIXEL), i = y * 160 + x;
      const c = [0, 1, 2].map(k => hex(screen.rgb[4 * i + k], 2)).join('');
      this.text(`byte ${hex(0xb000 + i, 4)} = ${machine.ram[0xb000 + i]}, colour #${c}`, sx, sy - 14, { size: 12, mono: true, weight: 500, alpha: Math.min(1, (px - 110) / 60) });
    }
  }
  gates({ runner, time }) {
    const { cam, chip, phys, ctx } = this, z = cam.z, [x0, y0] = cam.toWorld(0, 0), [x1, y1] = cam.toWorld(cam.w, cam.h);
    const level = net => runner.light[4 * net] / 255, heat = net => runner.light[4 * net + 1] / 255;
    const bit = v => (v > 0.99 ? '1' : v < 0.01 ? '0' : '0/1');
    for (let wy = Math.max(8, y0 - 8); wy < Math.min(y1 + 8, DIE.h - 8); wy += 8) for (let wx = Math.max(8, x0 - 4); wx < Math.min(x1 + 4, DIE.w - 8); wx += 4) {
      const g = chip.gate(wx, wy);
      if (g < 0) continue;
      const r = chip.gateRect(g), nets = { A: phys.a[g], B: phys.b[g], Y: phys.out[g] };
      const place = (x, y) => cam.toScreen(r.x + x, r.y + (r.flipped ? 8 - y : y));
      const alpha = Math.min(1, (z - 24) / 12);
      for (const [pin, y] of [['A', 4.7], ['B', 4.2], ['Y', 3.4]]) {
        const [px, py] = place({ A: 0.5, B: 2.5, Y: 3.5 }[pin], y), v = level(nets[pin]);
        this.text(z > 60 ? `${pin} = ${bit(v)}` : pin, px, py, { size: Math.min(15, 9 + z / 20), alpha, colour: v > 0.5 ? '#ffe9b8' : '#a99bb8', mono: true, weight: 500 });
      }
      if (z > 58) {
        const a2 = Math.min(1, (z - 58) / 12);
        const [ax, ay] = place(1.25, 6.05), [bx] = place(2.75, 6.05), [, ny] = place(1.25, 1.7), on = v => (v > 0.99 ? 'on' : v < 0.01 ? 'off' : 'on/off');
        this.text(`PMOS ${on(1 - level(nets.A))}`, ax, ay, { size: 12, alpha: a2 });
        this.text(`PMOS ${on(1 - level(nets.B))}`, bx, ay, { size: 12, alpha: a2 });
        this.text(`NMOS ${on(level(nets.A))}`, ax, ny, { size: 12, alpha: a2 });
        this.text(`NMOS ${on(level(nets.B))}`, bx, ny, { size: 12, alpha: a2 });
        const [gx, gy] = place(2, 0), [vx, vy] = place(2, 8);
        this.text('ground', gx, gy, { size: 12, alpha: a2 });
        this.text('supply', vx, vy, { size: 12, alpha: a2 });
      }
      // Charge moves only while the output is changing: in from the supply, or out to ground
      const h = heat(nets.Y);
      if (z > 34 && h > 0.05) {
        const rising = level(nets.Y) > 0.5;
        const paths = rising ? [...(level(nets.A) < 0.5 ? [[[0.5, 8], [0.5, 6.4], [2, 6], [2, 5.5], [3.5, 5.5], [3.5, 3]]] : []), ...(level(nets.B) < 0.5 ? [[[3.5, 8], [3.5, 6.4], [2, 6], [2, 5.5], [3.5, 5.5], [3.5, 3]]] : [])]
          : [[[3.5, 5.5], [3.5, 1.7], [0.5, 1.7], [0.5, 0]]];
        ctx.fillStyle = '#fff8e2';
        for (const path of paths) {
          const seg = path.slice(1).map((p, i) => Math.hypot(p[0] - path[i][0], p[1] - path[i][1])), total = seg.reduce((a, b) => a + b);
          for (let k = 0; k < 14; k++) {
            let d = ((time / 900 + k / 14) % 1) * total, i = 0;
            while (d > seg[i]) d -= seg[i++];
            const f = d / seg[i], [px, py] = place(path[i][0] + (path[i + 1][0] - path[i][0]) * f, path[i][1] + (path[i + 1][1] - path[i][1]) * f);
            ctx.globalAlpha = Math.min(1, h * 1.6);
            ctx.beginPath(); ctx.arc(px, py, Math.min(5, z * 0.035), 0, 7); ctx.fill();
          }
        }
        ctx.globalAlpha = 1;
      }
    }
  }
  scaleBar() {
    const { ctx, cam } = this, target = 110 / cam.z * MICRON, step = 10 ** Math.floor(Math.log10(target)), nice = [5, 2, 1].find(k => k * step <= target) * step;
    const w = nice / MICRON * cam.z, x = cam.w - 24, y = cam.h - this.bottom - 22;
    ctx.fillStyle = '#fff6e8';
    ctx.fillRect(x - w, y, w, 3);
    this.text(nice >= 1000 ? `${nice / 1000} mm` : nice >= 1 ? `${+nice.toPrecision(2)} \u00b5m` : `${Math.round(nice * 1000)} nm`, x, y - 14, { size: 13, align: 'right' });
  }
}
