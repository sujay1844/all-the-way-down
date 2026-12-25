// A guided descent. Each step sets a speed, moves the camera and says one thing.
import { MEM, byteRect } from './world.js';

const area = (app, key) => app.labels.areas.find(a => a.key === key);
const STEPS = [
  { speed: 'full', view: 'console', title: 'This is a whole computer', body: 'The game is real software, compiled from C to machine code. There is no emulator shortcut: what runs it is a processor made of NAND gates, and you can go and look at it.' },
  { speed: 'full', view: 'chip', title: 'The chip in the window', body: 'Half a millimetre of processor on the left, its memory on the right. Every point of light is a gate or a byte, at its true value right now.' },
  { speed: 'full', view: ({ cam }) => { const a = byteRect(0xb000), b = byteRect(0xfaff); return cam.fit({ x: MEM.x, y: a.y, w: MEM.w, h: b.y + b.h - a.y }, 0.9); }, title: 'The screen is memory', body: 'There is the game again. A program draws by writing bytes here, and the screen shows whatever they hold. Red flashes are bytes being written.' },
  { speed: 'step', view: 'cpu', title: 'Five instructions a second', body: 'Now 400,000 times slower. Each step is one instruction: read it, decode it, fetch two registers, compute, put the result back. Registers in yellow have just changed.' },
  { speed: 'gates', view: 'cpu', title: 'One gate at a time', body: 'About ten million times slower than life. The clock ticks, a few registers change, and the change ripples outwards gate by gate until everything settles. Then the clock ticks again.' },
  { speed: 'gates', view: app => app.cam.fit(area(app, 'alu/adder'), 0.9), title: 'Adding', body: 'This patch adds two numbers. A machine that can add, compare and choose what to do next can compute anything. The workbench, below, lets you give it numbers of your own.' },
  { speed: 'gates', view: 'wires', title: 'Wires', body: 'Four layers of metal, placed and routed by programs written for this page. Reading the shapes back gives exactly the circuit that was meant.' },
  { speed: 'gates', view: 'gate', title: 'One shape', body: 'Every gate is the same: a NAND. The output is 0 only when both inputs are 1. Click A or B to flip it. The latches, the adder, the multiplier and the decoder are all copies of this.' },
  { speed: 'gates', view: 'transistor', title: 'Four switches', body: 'A NAND is four transistors: red lines crossing green and orange silicon. Where a crossing glows, the switch is closed. This is the bottom.' },
  { speed: 'full', view: 'console', title: 'And back up', body: 'That is all there is between a game and four switches. Play it. Go back in and break a wire. Pick "Why this pixel?" and click the screen, or open the source and change something.' },
];

export class Tour {
  constructor(app, $) { Object.assign(this, { app, $, active: false, at: 0 }); }
  start() { this.app.panel.close(); this.active = true; this.go(0); }
  stop() { if (!this.active) return; this.active = false; this.$('caption').querySelector('.steps')?.remove(); if (this.app.runner.speed.id !== 'full') this.app.setSpeed('full'); }
  go(i) {
    if (i >= STEPS.length) return this.stop();
    this.at = i;
    const { app, $ } = this, s = STEPS[i], box = $('caption');
    if (app.runner.speed.id !== s.speed) app.setSpeed(s.speed);
    app.pick = -1;
    app.fly(typeof s.view === 'function' ? s.view(app) : s.view);
    box.querySelector('h1').textContent = s.title;
    box.querySelector('p').textContent = s.body;
    box.querySelector('.steps')?.remove();
    const row = Object.assign(document.createElement('div'), { className: 'steps' }), count = Object.assign(document.createElement('span'), { textContent: `${i + 1} of ${STEPS.length}` });
    const button = (text, go, cls = '') => { const b = Object.assign(document.createElement('button'), { type: 'button', textContent: text, className: cls }); b.onclick = go; return b; };
    row.append(count, ...(i ? [button('Back', () => this.go(i - 1))] : []), button(i + 1 < STEPS.length ? 'Next' : 'Play', () => this.go(i + 1), 'go'));
    box.append(row);
  }
}
