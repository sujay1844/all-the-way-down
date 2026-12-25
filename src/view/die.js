// WebGL2 drawing of the die, the memory and the bus. Geometry never changes; the level of every net lives
// in a small texture that is replaced each frame, so 300,000 pieces of metal light up for free.
import { NAND, L } from '../phys/cell.js';
import { DIE, MEM, MEM_COLS, MEM_ROWS, MEM_SHIFT } from './world.js';

const COMMON = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
uniform vec2 uCam, uView; uniform float uZ; uniform sampler2D uLight; uniform int uPick;
vec2 light(int net) { return texelFetch(uLight, ivec2(net & 255, net >> 8), 0).rg; }
float held(int net) { return texelFetch(uLight, ivec2(net & 255, net >> 8), 0).b; }
const vec3 HELD = vec3(1.0, 0.22, 0.12);
vec4 clip(vec2 p) { vec2 q = (p - uCam) * uZ / uView * 2.0; return vec4(q.x, -q.y, 0, 1); }
`;
const HOT = 'vec3(1.0, 0.97, 0.88)';

const WIRE_VS = `${COMMON}
layout(location=0) in vec4 aRect; layout(location=1) in float aNet;
uniform vec3 uLow, uHigh; uniform float uAlpha; out vec4 vColor;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1), size = (aRect.zw - aRect.xy) * uZ;
  vec2 grown = max(size, vec2(1.0)); // never thinner than a pixel; fade instead
  vec2 p = mix(aRect.xy, aRect.zw, 0.5) + (corner - 0.5) * grown / uZ;
  int net = int(aNet); vec2 s = light(net);
  float cover = min(size.x, 1.0) * min(size.y, 1.0);
  float lit = max(s.r, 0.0);
  vec3 c = mix(uLow, uHigh, lit * 0.85 + 0.15 * s.g);
  c = mix(c, ${HOT}, s.g * 0.75);
  float a = uAlpha * mix(0.5, 1.0, max(lit, s.g));
  if (uPick >= 0) { if (net == uPick) { c = ${HOT}; a = 1.0; cover = 1.0; } else a *= 0.35; }
  if (held(net) > 0.5) { c = HELD; a = 1.0; cover = 1.0; }
  vColor = vec4(c, a * cover);
  gl_Position = clip(p);
}`;
const FLAT_FS = `#version 300 es
precision mediump float; in vec4 vColor; out vec4 o; void main() { o = vec4(vColor.rgb * vColor.a, vColor.a); }`;

// Far away a gate is one tile, tinted by the block it belongs to and lit by its output
const CELL_VS = `${COMMON}
layout(location=0) in vec4 aCell; layout(location=1) in vec4 aTint; uniform float uAlpha; out vec4 vColor;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 s = light(int(aCell.w));
  // Idle NANDs mostly output 1, so level alone would make resting silicon bright: activity leads
  vec3 c = aTint.rgb * (0.17 + 0.22 * s.r + 0.70 * s.g) + ${HOT} * s.g * 0.38;
  vColor = vec4(mix(c, HELD, held(int(aCell.w))), uAlpha);
  gl_Position = clip(aCell.xy + vec2(0.15, 0.5) + corner * vec2(3.7, 7.0));
}`;

// Close up a gate is its 24 mask shapes, each lit by the net it carries. Transistor channels glow when open.
const ROLE = { gnd: 0, vdd: 1, a: 2, b: 3, y: 4, none: 5, mid: 6 };
const roles = [5, 0, 1, 2, 2, 3, 3, 0, 4, 1, 4, 1, 2, 3, 0, 1, 1, 2, 3, 4, 4];
const channel = (x0, y0, x1, y1, gate, p) => ({ rect: [x0, y0, x1, y1], layer: p ? 21 : 20, role: gate });
const diff = (layer, xs, y0, y1, r) => xs.map(([a, b], i) => ({ rect: [a, y0, b, y1], layer, role: r[i] }));
const SHAPES = [
  { rect: NAND[0].slice(1), layer: L.nwell, role: 5 },
  ...diff(L.ndiff, [[0.2, 1.1], [1.4, 2.6], [2.9, 3.8]], 1.1, 2.3, [ROLE.gnd, ROLE.mid, ROLE.y]),
  ...diff(L.pdiff, [[0.2, 1.1], [1.4, 2.6], [2.9, 3.8]], 5.2, 6.9, [ROLE.vdd, ROLE.y, ROLE.vdd]),
  ...NAND.slice(3, 7).map((r, i) => ({ rect: r.slice(1), layer: L.poly, role: roles[3 + i] })),
  channel(1.1, 1.1, 1.4, 2.3, ROLE.a, false), channel(2.6, 1.1, 2.9, 2.3, ROLE.b, false),
  channel(1.1, 5.2, 1.4, 6.9, ROLE.a, true), channel(2.6, 5.2, 2.9, 6.9, ROLE.b, true),
  ...NAND.slice(14).map((r, i) => ({ rect: r.slice(1), layer: L.m1, role: roles[14 + i] })),
  { rect: [0, -0.4, 4, 0.4], layer: L.m1, role: 0 }, { rect: [0, 7.6, 4, 8.4], layer: L.m1, role: 1 },
  ...NAND.slice(7, 14).map((r, i) => ({ rect: r.slice(1), layer: L.contact, role: roles[7 + i] })),
];
const PALETTE = { // [low, high]
  nwell: ['#241a35', '#241a35'], ndiff: ['#2c5a45', '#7ff0b4'], pdiff: ['#6b4a2c', '#ffc27a'], poly: ['#7a2a3e', '#ff6f86'], contact: ['#0e0a14', '#fff3d6'],
  m1: ['#2a5564', '#8be4ee'], m2: ['#5c2c52', '#ff9ed2'], m3: ['#5f4820', '#ffd278'], m4: ['#22493f', '#8ff2c0'], m5: ['#43386c', '#c6b2ff'], bus: ['#54432a', '#ffd89a'],
  via1: ['#20121e', '#ffe6f4'], via2: ['#20180e', '#fff0cc'], via3: ['#0f1c18', '#dcffee'], via4: ['#171226', '#ece4ff'],
};
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);

const DETAIL_VS = `${COMMON}
layout(location=0) in vec4 aCell; layout(location=1) in vec4 aNets;
uniform vec4 uShape[${SHAPES.length}]; uniform ivec2 uInfo[${SHAPES.length}]; uniform vec3 uLow[16], uHigh[16]; uniform float uM1;
out vec4 vColor; out vec2 vAt;
void main() {
  int k = gl_VertexID / 6, v = gl_VertexID % 6; vec2 corner = vec2(v == 1 || v == 2 || v == 4, v >= 2 && v != 3);
  corner = v == 0 ? vec2(0,0) : v == 1 ? vec2(1,0) : v == 2 ? vec2(0,1) : v == 3 ? vec2(0,1) : v == 4 ? vec2(1,0) : vec2(1,1);
  vec4 r = uShape[k]; vec2 p = mix(r.xy, r.zw, corner);
  if (aCell.z > 0.5) p.y = 8.0 - p.y;
  int layer = uInfo[k].x, role = uInfo[k].y;
  vec2 a = light(int(aNets.x)), b = light(int(aNets.y)), y = light(int(aNets.z)), s = vec2(0);
  if (role == 1) s = vec2(1, 0); else if (role == 2) s = a; else if (role == 3) s = b; else if (role == 4) s = y;
  else if (role == 6) s = a.r < 0.5 && b.r > 0.5 ? y : vec2(0);
  bool isChannel = layer >= 20;
  int base = layer == 20 ? ${L.ndiff} : layer == 21 ? ${L.pdiff} : layer;
  vec3 c = mix(uLow[base], uHigh[base], s.r);
  float alpha = layer == ${L.m1} ? uM1 : 1.0;
  if (isChannel) { float on = layer == 20 ? s.r : 1.0 - s.r; c = mix(vec3(0.05,0.03,0.08), uHigh[base] * 1.05, on); alpha = 0.92 * on + 0.35; }
  else c = mix(c, ${HOT}, s.g * 0.6 * float(role > 1 && role < 5));
  int net = role == 2 ? int(aNets.x) : role == 3 ? int(aNets.y) : role == 4 ? int(aNets.z) : -1;
  if (uPick >= 0 && !isChannel) c = net == uPick ? ${HOT} : c * 0.45;
  if (net >= 0 && !isChannel) c = mix(c, HELD, held(net) * 0.8);
  vColor = vec4(c, alpha); vAt = p;
  gl_Position = clip(aCell.xy + p);
}`;

const MEM_VS = `${COMMON}
out vec2 vAt; void main() { vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1); vAt = c;
  gl_Position = clip(vec2(${MEM.x.toFixed(1)}, ${MEM.y.toFixed(1)}) + c * vec2(${MEM.w.toFixed(1)}, ${MEM.h.toFixed(1)})); }`;
const MEM_FS = `#version 300 es
precision highp float; precision highp int; precision highp usampler2D; precision highp sampler2D;
in vec2 vAt; out vec4 o; uniform usampler2D uRam; uniform sampler2D uHeat; uniform float uZ; uniform int uMark;
uint at(int a) { return texelFetch(uRam, ivec2(a & 255, a >> 8), 0).r; }
void main() {
  vec2 cell = vAt * vec2(${MEM_COLS}, ${MEM_ROWS}); ivec2 c = ivec2(cell); int a = c.y * ${MEM_COLS} + c.x - ${MEM_SHIFT};
  if (a < 0 || a > 65535) discard;
  uint v = at(a); vec2 heat = texelFetch(uHeat, ivec2(a & 255, a >> 8), 0).rg;
  bool fb = a >= 0xb000 && a < 0xfb00;
  float value = float(v) / 255.0;
  vec3 whole = fb ? vec3(at(0xfb02 + int(v) * 4), at(0xfb01 + int(v) * 4), at(0xfb00 + int(v) * 4)) / 255.0
    : a >= 0xfb00 && a < 0xff00 ? mix(vec3(.10,.07,.14), vec3(.95,.72,.92), value) : mix(vec3(.085,.065,.12), vec3(.62,.78,.86), sqrt(value));
  // bits: most significant top left, four to a row
  vec2 f = fract(cell) * vec2(4, 2); ivec2 b = ivec2(f); int bit = 7 - (b.y * 4 + b.x);
  bool one = ((v >> bit) & 1u) == 1u;
  vec2 g = abs(fract(f) - 0.5); float px = ${(MEM.w / MEM_COLS / 4).toFixed(2)} * uZ;
  float dot = 1.0 - smoothstep(0.36 - 1.0 / px, 0.36 + 1.0 / px, max(g.x, g.y));
  vec3 tint = fb ? max(whole, vec3(.16)) : vec3(.72,.88,.95);
  vec3 bits = mix(vec3(.07,.05,.10), one ? tint : vec3(.16,.12,.22), dot);
  vec2 e = abs(fract(cell) - 0.5); if (max(e.x * 1.0, e.y) > 0.475) bits *= 0.6;
  vec3 col = mix(whole, bits, smoothstep(1.5, 5.0, px));
  col = mix(col, vec3(1.0,.55,.45), heat.r * (fb ? 0.35 : 0.8)); col = mix(col, vec3(.55,.95,1.0), heat.g * 0.7);
  if (uMark == a) col = mix(col, vec3(1.0, .97, .88), 0.7);
  o = vec4(col, 1);
}`;

export class DieView {
  constructor(gl, chip, phys, tintOf) {
    this.gl = gl;
    this.chip = chip;
    const program = (vs, fs) => {
      const p = gl.createProgram();
      for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
        const s = gl.createShader(type);
        gl.shaderSource(s, src); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
        gl.attachShader(p, s);
      }
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      const u = {};
      for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) { const n = gl.getActiveUniform(p, i).name.replace('[0]', ''); u[n] = gl.getUniformLocation(p, n); }
      return { p, u };
    };
    this.wire = program(WIRE_VS, FLAT_FS);
    this.cell = program(CELL_VS, FLAT_FS);
    this.detail = program(DETAIL_VS, FLAT_FS);
    this.mem = program(MEM_VS, MEM_FS);

    this.wireBuffer = this.buffer(chip.rects);
    const cells = new Float32Array(chip.slots.length * 8);
    chip.slots.forEach((_, g) => { const r = chip.gateRect(g); cells.set([r.x, r.y, r.flipped ? 1 : 0, phys.out[g], ...tintOf(g), 1], 8 * g); });
    this.cells = cells;
    this.nets = [phys.a, phys.b, phys.out];
    this.cellBuffer = this.buffer(cells);
    this.nearBuffer = gl.createBuffer();
    this.light = this.texture(gl.RGBA8, 256, Math.ceil(phys.nets / 256), gl.RGBA, gl.UNSIGNED_BYTE);
    this.ram = this.texture(gl.R8UI, 256, 256, gl.RED_INTEGER, gl.UNSIGNED_BYTE);
    this.heat = this.texture(gl.RG8, 256, 256, gl.RG, gl.UNSIGNED_BYTE);
    gl.bindVertexArray(this.vao = gl.createVertexArray());
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(this.detail.p);
    gl.uniform4fv(this.detail.u.uShape, SHAPES.flatMap(s => s.rect));
    gl.uniform2iv(this.detail.u.uInfo, SHAPES.flatMap(s => [s.layer, s.role]));
    const byIndex = side => Object.entries(L).reduce((list, [name, i]) => { rgb((PALETTE[name] ?? PALETTE.m1)[side]).forEach((v, k) => { list[3 * i + k] = v; }); return list; }, Array(48).fill(0));
    gl.uniform3fv(this.detail.u.uLow, byIndex(0));
    gl.uniform3fv(this.detail.u.uHigh, byIndex(1));
  }
  buffer(data) { const { gl } = this, b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); return b; }
  texture(internal, w, h, format, type) {
    const { gl } = this, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, internal, w, h);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return { t, w, h, format, type };
  }
  upload(unit, tex, data) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex.t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, tex.w, tex.h, tex.format, tex.type, data);
  }
  use({ p, u }, cam, dpr, pick) {
    const { gl } = this;
    gl.useProgram(p);
    gl.uniform2f(u.uCam, cam.x, cam.y); gl.uniform2f(u.uView, cam.w * dpr, cam.h * dpr); gl.uniform1f(u.uZ, cam.z * dpr);
    if (u.uLight) gl.uniform1i(u.uLight, 0);
    if (u.uPick) gl.uniform1i(u.uPick, pick);
    return u;
  }
  attributes(buffer, stride, list, offset = 0) {
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    list.forEach(([size, at], i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, size, gl.FLOAT, false, stride, offset + at); gl.vertexAttribDivisor(i, 1); });
  }

  // How visible each kind of shape is at zoom z. `peel` 0..1 strips metal from the top.
  static visibility(z, peel) {
    const auto = Math.min(1, Math.max(0, Math.log2(z / 14) / 2.2)), strip = Math.max(peel, auto) * 5;
    const metal = i => Math.max(z > 14 ? 0.06 : 0, Math.min(1, 5 - i + 1 - strip)); // i = 2..5
    return { m2: metal(2), m3: metal(3), m4: metal(4), m5: metal(5), detail: Math.min(1, Math.max(0, (z - 2.2) / 2)) };
  }

  draw(cam, dpr, { runner, pick = -1, peel = 0, mark = -1 }) {
    const { gl, chip } = this;
    gl.viewport(0, 0, cam.w * dpr, cam.h * dpr);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (cam.z * DIE.w < 4) return;
    this.upload(0, this.light, runner.light);
    this.upload(1, this.ram, runner.machine.ram);
    this.upload(2, this.heat, runner.memHeat);

    let u = this.use(this.mem, cam, dpr, pick);
    gl.uniform1i(u.uRam, 1); gl.uniform1i(u.uHeat, 2); gl.uniform1i(u.uMark, mark);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    const see = DieView.visibility(cam.z, peel);
    if (see.detail < 1) {
      u = this.use(this.cell, cam, dpr, pick);
      gl.uniform1f(u.uAlpha, 1);
      this.attributes(this.cellBuffer, 32, [[4, 0], [4, 16]]);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, chip.slots.length);
    }
    if (see.detail > 0) this.drawDetail(cam, dpr, pick);

    u = this.use(this.wire, cam, dpr, pick);
    const layer = (kind, alpha) => {
      const l = chip.layers.find(l => l.kind === kind);
      if (alpha < 0.01) return;
      gl.uniform3fv(u.uLow, rgb(PALETTE[kind][0])); gl.uniform3fv(u.uHigh, rgb(PALETTE[kind][1])); gl.uniform1f(u.uAlpha, alpha);
      this.attributes(this.wireBuffer, 20, [[4, 0], [1, 16]], l.first * 20);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, l.count);
    };
    layer('bus', 1);
    const far = Math.min(1, 0.32 + cam.z * 0.25); // let the blocks shine through when seen whole
    for (let m = 2; m <= 5; m++) {
      if (cam.z * dpr > 2.5) layer(`via${m - 1}`, see[`m${m}`]);
      layer(`m${m}`, see[`m${m}`] * far * 0.92);
    }
  }
  drawDetail(cam, dpr, pick) {
    const { gl, chip, cells, nets: [a, b, y] } = this, [x0, y0] = cam.toWorld(0, 0), [x1, y1] = cam.toWorld(cam.w, cam.h);
    const near = [];
    for (let wy = Math.max(8, y0 - 8); wy < Math.min(y1 + 8, DIE.h - 8); wy += 8) for (let wx = Math.max(8, x0 - 4); wx < Math.min(x1 + 4, DIE.w - 8); wx += 4) {
      const g = chip.gate(wx, wy);
      if (g >= 0) near.push(cells[8 * g], cells[8 * g + 1], cells[8 * g + 2], 0, a[g], b[g], y[g], 0);
    }
    if (!near.length) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.nearBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(near), gl.DYNAMIC_DRAW);
    const u = this.use(this.detail, cam, dpr, pick);
    gl.uniform1f(u.uM1, 0.9 - 0.45 * Math.min(1, Math.max(0, (cam.z - 40) / 60)));
    this.attributes(this.nearBuffer, 32, [[4, 0], [4, 16]]);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6 * SHAPES.length, near.length / 8);
  }
}
