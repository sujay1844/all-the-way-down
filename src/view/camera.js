// Pan and zoom over ten powers of two and more. x, y: world point at the centre; z: pixels per track.
export const MIN_Z = 0.0018, MAX_Z = 900;

export class Camera {
  constructor() { this.x = this.y = 0; this.z = 1; this.w = this.h = 1; this.pad = { l: 0, t: 0, r: 0, b: 0 }; this.flight = null; }
  resize(w, h, pad) { this.w = w; this.h = h; this.pad = pad; }
  toScreen(x, y) { return [(x - this.x) * this.z + this.w / 2, (y - this.y) * this.z + this.h / 2]; }
  toWorld(px, py) { return [(px - this.w / 2) / this.z + this.x, (py - this.h / 2) / this.z + this.y]; }
  // The part of the view not covered by the interface
  get free() { const { l, t, r, b } = this.pad; return { w: this.w - l - r, h: this.h - t - b, dx: (l - r) / 2, dy: (t - b) / 2 }; }
  // View with a point in the middle of the free area
  at(x, y, z) { z = clampZ(z); const f = this.free; return { x: x - f.dx / z, y: y - f.dy / z, z }; }
  fit(r, fill = 1) { const f = this.free; return this.at(r.x + r.w / 2, r.y + r.h / 2, Math.min(f.w / r.w, f.h / r.h) * fill); }
  get focus() { const f = this.free; return { x: this.x + f.dx / this.z, y: this.y + f.dy / this.z }; }
  set(v) { this.flight = null; Object.assign(this, { x: v.x, y: v.y, z: clampZ(v.z) }); }
  pan(dx, dy) { this.flight = null; this.x -= dx / this.z; this.y -= dy / this.z; }
  zoomAt(px, py, factor) {
    this.flight = null;
    const [x, y] = this.toWorld(px, py);
    this.z = clampZ(this.z * factor);
    this.x = x - (px - this.w / 2) / this.z;
    this.y = y - (py - this.h / 2) / this.z;
  }
  // Smooth flight between two views (van Wijk & Nuij 2003): zooms out just enough to make the trip short
  fly(to, { ms, still = false } = {}) {
    to = { ...to, z: clampZ(to.z) };
    if (still) return this.set(to);
    const from = { x: this.x, y: this.y }, w0 = this.w / this.z, w1 = this.w / to.z;
    const d = Math.hypot(to.x - from.x, to.y - from.y), rho = 1.3;
    let S, at;
    if (d < w0 * 1e-4 || d < 1e-6) {
      S = Math.abs(Math.log(w1 / w0)) / rho;
      at = s => ({ u: S ? s / S : 1, w: w0 * Math.exp((w1 < w0 ? -1 : 1) * rho * s) });
    } else {
      const b0 = (w1 * w1 - w0 * w0 + rho ** 4 * d * d) / (2 * w0 * rho * rho * d), b1 = (w1 * w1 - w0 * w0 - rho ** 4 * d * d) / (2 * w1 * rho * rho * d);
      const r0 = -Math.asinh(b0), r1 = -Math.asinh(b1);
      S = (r1 - r0) / rho;
      at = s => ({ u: w0 * (Math.cosh(r0) * Math.tanh(rho * s + r0) - Math.sinh(r0)) / (rho * rho * d), w: w0 * Math.cosh(r0) / Math.cosh(rho * s + r0) });
    }
    const time = ms ?? Math.min(5200, 500 + S * 420);
    this.flight = { at, S, from, to, time, t: 0 };
    return time;
  }
  step(ms) {
    const f = this.flight;
    if (!f) return;
    f.t = Math.min(1, f.t + ms / f.time);
    if (f.t >= 1) return this.set(f.to);
    const e = f.t < 0.5 ? 4 * f.t ** 3 : 1 - (-2 * f.t + 2) ** 3 / 2, { u, w } = f.at(e * f.S);
    this.x = f.from.x + (f.to.x - f.from.x) * u;
    this.y = f.from.y + (f.to.y - f.from.y) * u;
    this.z = this.w / w;
  }
}
const clampZ = z => Math.max(MIN_Z, Math.min(MAX_Z, z));
