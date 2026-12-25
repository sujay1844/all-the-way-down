// The hand-held console, its window, circuit board and chip package, drawn as vectors around the live die.
import { DEVICE, SCREEN, WINDOW, PACKAGE, CAVITY, BUTTONS, PIXEL, CHIP } from './world.js';

export const INK = '#1d1723', SHELL = '#e6dfd1', CORAL = '#f0533c', DESK = '#0f6b66';
const BOARD = '#123f3a', COPPER = '#1d5a50', GOLD = '#d9b36a';

let seed = 7;
const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) / 2 ** 24;
// Board traces leave the package pins and fan out to both ends of the window
const PINS = Array.from({ length: 22 }, (_, i) => i);
const traces = PINS.flatMap(i => [-1, 1].map(side => {
  const y0 = PACKAGE.y + (i + 0.5) * PACKAGE.h / 22, x0 = CHIP.x + side * (PACKAGE.w / 2 + 500), bend = 1200 + Math.abs(i - 10.5) * 420;
  const y1 = WINDOW.y + 900 + i * (WINDOW.h - 1800) / 21, x1 = x0 + side * bend, x2 = x1 + side * Math.abs(y1 - y0);
  return { side, pts: [[x0, y0], [x1, y0], [x2, y1], [CHIP.x + side * WINDOW.w / 2, y1]] };
}));
const parts = Array.from({ length: 26 }, (_, i) => {
  const side = i % 2 ? 1 : -1;
  return { x: CHIP.x + side * (17500 + rnd() * 24000), y: WINDOW.y + 1500 + rnd() * (WINDOW.h - 4500), w: rnd() > 0.5 ? 1500 : 800, dark: rnd() > 0.45 };
}).filter((p, i, all) => all.slice(0, i).every(q => Math.hypot(p.x - q.x, p.y - q.y) > 2600));

let drawn = '';
export function drawDevice(ctx, cam, { screen, keys, gates }) {
  const s = cam.z, X = x => (x - cam.x) * s + cam.w / 2, Y = y => (y - cam.y) * s + cam.h / 2;
  const box = (r, colour, radius = 0, grow = 0) => {
    ctx.fillStyle = colour;
    ctx.beginPath();
    const w = (r.w + 2 * grow) * s, h = (r.h + 2 * grow) * s;
    // A canvas loses precision with enormous coordinates, so clip rectangles to just outside the view
    const x0 = Math.max(X(r.x - grow), -4e3), y0 = Math.max(Y(r.y - grow), -4e3), x1 = Math.min(X(r.x - grow) + w, cam.w + 4e3), y1 = Math.min(Y(r.y - grow) + h, cam.h + 4e3);
    if (x1 <= x0 || y1 <= y0) return;
    ctx.roundRect(x0, y0, x1 - x0, y1 - y0, Math.min(radius * s, 4e3));
    ctx.fill();
  };
  const text = (str, x, y, size, colour, align = 'left', weight = 600) => {
    if (size * s < 5 || size * s > 400) return;
    ctx.fillStyle = colour; ctx.textAlign = align; ctx.textBaseline = 'alphabetic';
    ctx.font = `${weight} ${size * s}px Barlow, "Helvetica Neue", sans-serif`;
    ctx.fillText(str, X(x), Y(y));
  };
  // While nothing moves, only the picture on the screen needs drawing again
  const sx = X(SCREEN.x), sy = Y(SCREEN.y), sw = SCREEN.w * s, sh = SCREEN.h * s, visible = sx < cam.w && sy < cam.h && sx + sw > 0 && sy + sh > 0;
  const view = [cam.x, cam.y, s, cam.w, cam.h, ctx.canvas.width, keys, document.fonts.status].join();
  if (view === drawn) { if (visible) drawScreen(ctx, cam, screen, sx, sy, PIXEL * s); return; }
  drawn = view;
  ctx.fillStyle = DESK;
  ctx.fillRect(0, 0, cam.w, cam.h);
  const cavityFills = X(CAVITY.x) < 0 && Y(CAVITY.y) < 0 && X(CAVITY.x + CAVITY.w) > cam.w && Y(CAVITY.y + CAVITY.h) > cam.h;
  if (cavityFills) { ctx.fillStyle = '#17111f'; ctx.fillRect(0, 0, cam.w, cam.h); return; }

  // shell: one light from the top left
  box({ ...DEVICE, x: DEVICE.x + 3500, y: DEVICE.y + 5200 }, '#0a4f4c', 26000);
  box(DEVICE, '#b9b0a0', 24000);
  box({ x: DEVICE.x, y: DEVICE.y, w: DEVICE.w, h: DEVICE.h - 2600 }, '#f7f2e7', 23500);
  box({ x: DEVICE.x + 900, y: DEVICE.y + 1100, w: DEVICE.w - 1800, h: DEVICE.h - 4000 }, SHELL, 22800);
  for (const side of [-1, 1]) for (let i = 0; i < 6; i++) if (side > 0) box({ x: CHIP.x + 88000 + i * 3600, y: DEVICE.y + 12000, w: 1500, h: 15000 }, '#c4bbaa', 750);

  // screen
  box(SCREEN, '#c9c0af', 5200, 5200);
  box(SCREEN, INK, 4600, 4400);
  if (visible) drawScreen(ctx, cam, screen, sx, sy, PIXEL * s);

  text('All the', DEVICE.x + 13500, DEVICE.y + 15500, 7600, INK, 'left', 700);
  text('way down', DEVICE.x + 13500, DEVICE.y + 23000, 7600, INK, 'left', 700);
  text(`${gates.toLocaleString('en-US')} NAND gates and a game`, DEVICE.x + 13500, DEVICE.y + 121500, 3300, '#6d6459', 'left', 500);

  // buttons
  const dpad = { x: CHIP.x - 91000, y: CHIP.y - 61000 };
  const cross = (dy, colour, grow) => { box({ x: dpad.x - 21500, y: dpad.y - 7500 + dy, w: 43000, h: 15000 }, colour, 3000, grow); box({ x: dpad.x - 7500, y: dpad.y - 21500 + dy, w: 15000, h: 43000 }, colour, 3000, grow); };
  cross(0, '#cfc6b5', 1800); cross(1500, '#0f0b13', 0); cross(0, '#2d2536', 0);
  for (const b of BUTTONS) {
    const down = (keys >> b.bit) & 1;
    if (b.round) {
      box({ x: b.x - 9500, y: b.y - 9500, w: 19000, h: 19000 }, '#cfc6b5', 9500);
      box({ x: b.x - 8200, y: b.y - 6800, w: 16400, h: 16400 }, '#a22e1e', 8200);
      box({ x: b.x - 8200, y: b.y - 8200 + (down ? 1100 : 0), w: 16400, h: 16400 }, down ? '#ff8a72' : CORAL, 8200);
      text(b.label, b.x, b.y + 2300 + (down ? 1100 : 0), 6800, '#fff1ea', 'center', 700);
    } else if (b.pill) {
      box({ x: b.x - 9000, y: b.y - 2600, w: 18000, h: 6000 }, '#0f0b13', 3000);
      box({ x: b.x - 9000, y: b.y - 3000 + (down ? 500 : 0), w: 18000, h: 5600 }, down ? '#6a5c7a' : '#2d2536', 2800);
      text('Start', b.x, b.y + 8200, 3600, '#6d6459', 'center', 600);
    } else {
      const [dx, dy] = [[-1, 0], [1, 0], [0, -1], [0, 1]][b.bit];
      if (down) box({ x: b.x - 6500, y: b.y - 6500, w: 13000, h: 13000 }, '#6a5c7a', 2600);
      ctx.fillStyle = down ? '#fff' : '#85778f';
      ctx.beginPath();
      const p = (u, v) => [X(b.x + dx * u - dy * v), Y(b.y + dy * u + dx * v)];
      ctx.moveTo(...p(2800, 0)); ctx.lineTo(...p(-1400, 2700)); ctx.lineTo(...p(-1400, -2700)); ctx.fill();
    }
  }

  // window onto the circuit board
  box(WINDOW, '#b5ac9b', 5400, 1500);
  box(WINDOW, BOARD, 4200);
  ctx.save();
  ctx.beginPath(); ctx.rect(X(WINDOW.x), Y(WINDOW.y), WINDOW.w * s, WINDOW.h * s); ctx.clip();
  ctx.strokeStyle = COPPER; ctx.lineWidth = 260 * s; ctx.lineJoin = 'round';
  for (const t of traces) { ctx.beginPath(); t.pts.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](X(x), Y(y))); ctx.stroke(); }
  for (const p of parts) {
    box({ x: p.x - 250, y: p.y, w: p.w + 500, h: 800 }, '#d8d2c6', 80);
    box({ x: p.x, y: p.y - 40, w: p.w, h: 880 }, p.dark ? '#16121b' : '#b08a5c', 60);
  }
  for (const t of traces) box({ x: t.pts[0][0] - 700, y: t.pts[0][1] - 90, w: 1400, h: 180 }, '#cfc9bb', 40);
  ctx.restore();
  box({ ...PACKAGE, x: PACKAGE.x + 180, y: PACKAGE.y + 260 }, 'rgba(0,0,0,.35)', 260);
  box(PACKAGE, '#26202b', 220);
  box({ x: PACKAGE.x + 90, y: PACKAGE.y + 90, w: PACKAGE.w - 180, h: PACKAGE.h - 180 }, '#332b39', 180);
  text('ATWD-1', PACKAGE.x + 500, PACKAGE.y + 980, 620, '#8d8296', 'left', 600);
  text('RV32I, one instruction per clock', PACKAGE.x + 500, PACKAGE.y + 1500, 330, '#7d7286', 'left', 500);
  box(CAVITY, GOLD, 60, 170);
  box(CAVITY, '#4b3c24', 40, 110);
  box(CAVITY, '#17111f', 20);
  if (s > 0.02) for (let i = 0; i < 44; i++) {
    const x = CAVITY.x + (i + 0.5) * CAVITY.w / 44;
    for (const y of [CAVITY.y - 155, CAVITY.y + CAVITY.h + 15]) box({ x: x - 22, y, w: 44, h: 140 }, GOLD);
  }
  // reflection on the window
  if (s < 0.05) {
    ctx.save();
    ctx.beginPath(); ctx.roundRect(X(WINDOW.x), Y(WINDOW.y), WINDOW.w * s, WINDOW.h * s, 4200 * s); ctx.clip();
    ctx.fillStyle = `rgba(255,255,255,${0.10 * Math.min(1, 0.02 / s)})`;
    ctx.beginPath(); ctx.moveTo(X(WINDOW.x + 5000), Y(WINDOW.y)); ctx.lineTo(X(WINDOW.x + 24000), Y(WINDOW.y)); ctx.lineTo(X(WINDOW.x + 12000), Y(WINDOW.y + WINDOW.h)); ctx.lineTo(X(WINDOW.x - 7000), Y(WINDOW.y + WINDOW.h)); ctx.fill();
    ctx.restore();
  }
}

// The picture; close up, each pixel splits into its red, green and blue strips
function drawScreen(ctx, cam, { canvas, rgb }, sx, sy, px) {
  if (px < 36) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(canvas, sx, sy, 160 * px, 120 * px);
    if (px > 10) {
      ctx.strokeStyle = `rgba(20,14,28,${Math.min(1, (px - 10) / 20)})`; ctx.lineWidth = px * 0.05; ctx.beginPath();
      for (let i = 0; i <= 160; i++) { ctx.moveTo(sx + i * px, sy); ctx.lineTo(sx + i * px, sy + 120 * px); }
      for (let i = 0; i <= 120; i++) { ctx.moveTo(sx, sy + i * px); ctx.lineTo(sx + 160 * px, sy + i * px); }
      ctx.stroke();
    }
    return;
  }
  const x0 = Math.max(0, Math.floor(-sx / px)), x1 = Math.min(159, Math.floor((cam.w - sx) / px)), y0 = Math.max(0, Math.floor(-sy / px)), y1 = Math.min(119, Math.floor((cam.h - sy) / px));
  ctx.fillStyle = '#0c0910';
  ctx.fillRect(sx, sy, 160 * px, 120 * px);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) for (let c = 0; c < 3; c++) {
    const v = rgb[4 * (y * 160 + x) + c] / 255, on = [0, 0, 0];
    on[c] = 30 + 225 * v;
    ctx.fillStyle = `rgb(${on.map((k, i) => Math.round(i === c ? k : v * 40))})`;
    ctx.beginPath();
    ctx.roundRect(sx + (x + 0.07 + c * 0.3) * px, sy + (y + 0.08) * px, 0.26 * px, 0.84 * px, 0.05 * px);
    ctx.fill();
  }
}
