// The software in the console, compiled from the C sources in programs/ by the compiler in src/cc.
import { compile } from '../cc/index.js';
import { disasm } from '../cc/disasm.js';
import { controlDependence } from '../why.js';
import { ABI } from './labels.js';

const COLOURS = { code: '#8fb8f0', vars: '#7fd99a', stack: '#f2917c', screen: '#ffd278', colours: '#ff9ed2' };

class Cartridge {
  constructor() { this.original = SOURCES; this.files = SOURCES.map(f => ({ ...f })); this.errors = []; }
  // Returns true and switches to the new program, or false and leaves the old one in place
  build(files = this.files) {
    const out = compile(files);
    this.errors = out.errors ?? [];
    if (!out.ok) return false;
    Object.assign(this, out, { files, text: files.map(f => f.text.split('\n')) });
    this.words = new Int32Array(out.image.buffer.slice(0, out.image.length & ~3));
    this.deps = null;
    return true;
  }
  get dependence() { return this.deps ??= controlDependence(this.words, this.functions); }
  at(pc) {
    const l = this.lines?.[pc >> 2] ?? -1;
    if (l < 0) return null;
    const file = l >>> 20, line = l & 0xfffff;
    return { file, line, name: this.fileNames[file], text: (this.text[file]?.[line - 1] ?? '').trim() };
  }
  functionAt(pc) { return this.functions.find(f => pc >= f.start && pc < f.end)?.name; }
  instruction(pc) { return pc < this.image.length ? disasm(this.words[pc >> 2], pc) : ''; }
  // Name of the variable an instruction's result went into, if it has one
  target({ pc, op, addr }) {
    if (op === 0x23) {
      const g = this.globals.find(g => addr >= g.addr && addr < g.addr + g.size);
      return g && (g.size > 4 ? `${g.name}[…]` : g.name);
    }
    const rd = (this.words[pc >> 2] >> 7) & 31, inRange = v => !v.ranges || v.ranges.some(([a, b]) => pc + 4 >= a && pc <= b);
    const same = r => r === rd || r === ABI[rd] || r === `x${rd}`;
    return this.functions.find(f => pc >= f.start && pc < f.end)?.vars.find(v => v.loc.reg !== undefined && same(v.loc.reg) && inRange(v))?.name;
  }
  sections() {
    const globals = this.globals.filter(g => g.addr >= 0), end = this.image.length, top = Math.max(end, ...globals.map(g => g.addr + g.size));
    return [
      { name: 'Program', from: 0, to: end, colour: COLOURS.code, about: 'Part of the program and its tables.' },
      { name: 'Variables', from: end, to: top, colour: COLOURS.vars, about: 'A variable.' },
      { name: 'Stack', from: top, to: 0xb000, colour: COLOURS.stack, about: 'Room for the stack, which grows from the bottom up.' },
      { name: 'Screen', from: 0xb000, to: 0xfb00, colour: COLOURS.screen, about: 'One pixel of the screen.' },
      { name: 'Colours', from: 0xfb00, to: 0xff00, colour: COLOURS.colours, about: 'Part of the table of 256 colours.' },
    ].filter(s => s.to > s.from);
  }
}
export const cartridge = new Cartridge();
