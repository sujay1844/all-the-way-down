// The workbench: two numbers and an operation, worked out by the gates in slow motion.
import { el } from './panel.js';

// name, sign, funct7, funct3, what the answer should be
const OPS = [
  ['Add', '+', 0, 0, (a, b) => a + b], ['Subtract', '\u2212', 32, 0, (a, b) => a - b], ['Multiply', '\u00d7', 1, 0, Math.imul],
  ['And', 'and', 0, 7, (a, b) => a & b], ['Or', 'or', 0, 6, (a, b) => a | b], ['Xor', 'xor', 0, 4, (a, b) => a ^ b],
  ['Shift left', '<<', 0, 1, (a, b) => a << (b & 31)], ['Shift right', '>>', 0, 5, (a, b) => a >>> (b & 31)], ['Less than', '<', 0, 2, (a, b) => +(a < b)],
];
const PACES = [['Slow', 12], ['Medium', 40], ['Fast', 600]];
const encode = ([, , f7, f3]) => f7 << 25 | 11 << 20 | 10 << 15 | f3 << 12 | 12 << 7 | 0x33; // op a2, a0, a1

export class Workbench {
  constructor(app) {
    Object.assign(this, { app, op: OPS[0], a: 2025, b: 1, result: app.net.regs[1].d });
    const press = (list, now, go) => list.map(x => el('button', { type: 'button', textContent: x[0], ariaPressed: x === now, onclick: e => { for (const s of e.target.parentNode.children) s.ariaPressed = s === e.target; go(x); } }));
    const group = (label, ...kids) => { const g = el('div', { className: 'choices', role: 'group' }, ...kids); g.setAttribute('aria-label', label); return g; };
    const number = (key, name) => {
      const field = el('input', { type: 'text', inputMode: 'numeric', value: this[key], ariaLabel: `Number ${name}`, spellcheck: false });
      const bits = this.row(name, i => { this[key] ^= 1 << i; field.value = this[key]; this.feed(); });
      field.oninput = () => { const v = Number(field.value); if (field.value.trim() && Number.isInteger(v)) { this[key] = v | 0; this.feed(); } };
      return [el('div', { className: 'operand' }, el('b', { textContent: name }), field), bits];
    };
    this.answer = el('output', {});
    this.sign = el('span', { textContent: this.op[1] });
    this.status = el('p', { role: 'status' });
    this.out = this.row('answer');
    this.nodes = [
      el('p', { textContent: 'The game waits while you use its processor. Pick an operation, then click any bit and watch the change spread through the gates to the answer.' }),
      group('Operation', ...press(OPS, this.op, op => { this.op = op; this.sign.textContent = op[1]; this.feed(); })),
      ...number('a', 'A'), ...number('b', 'B'),
      el('div', { className: 'operand' }, el('b', {}, 'A ', this.sign, ' B ='), this.answer), this.out, this.status,
      group('Pace', ...press(PACES, PACES[1], ([, pace]) => { app.runner.delaysPerSecond = pace; })),
      el('p', { textContent: 'The answer is read off the wires that lead back to the registers, so it is wrong until the last carry has arrived. Hold a wire in the adder and it stays wrong.' }),
    ];
    this.rows = { a: this.nodes[3], b: this.nodes[5] };
  }
  row(name, click) {
    const bits = Array.from({ length: 32 }, (_, k) => {
      const i = 31 - k;
      return click ? el('button', { type: 'button', ariaLabel: `${name}, bit ${i}`, onclick: () => click(i) }) : el('i');
    });
    return el('div', { className: 'bits' }, ...bits);
  }
  paint(row, word) { [...row.children].forEach((b, k) => { const v = String(word >>> 31 - k & 1); if (b.textContent !== v) b.textContent = v; }); }
  feed() {
    this.app.runner.feed(encode(this.op), this.a, this.b);
    this.paint(this.rows.a, this.a);
    this.paint(this.rows.b, this.b);
  }
  frame() {
    const { sim, delay } = this.app.runner.gate, word = sim.word(this.result) | 0, right = this.op[4](this.a, this.b) | 0;
    this.answer.textContent = word;
    this.paint(this.out, word);
    this.status.textContent = sim.now.length ? `Working: ${delay} gate delays so far` : word === right ? `Settled after ${delay} gate delays. Correct.` : `Settled after ${delay} gate delays. It should be ${right}: the chip is damaged.`;
  }
}
