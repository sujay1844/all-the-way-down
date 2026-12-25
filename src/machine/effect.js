// What did a key press do? Runs two copies of the machine from the moment of the press, one with it and one
// without, until their pictures differ, then traces the difference back to the press.
import { FB, PAL, TICK } from '../iss.js';
import { S } from '../hw/sim.js';
import { explain } from '../why.js';

const FRAMES = 20, SAMPLES = 10;

// The byte that makes a pixel look different in two machines: its own, or one in the table of colours. -1: none
const difference = (a, b, i) => (a[i] !== b[i] ? i : [0, 1, 2].map(k => PAL + 4 * a[i] + k).find(at => a[at] !== b[at]) ?? -1);

// `runner`: supplies the past; `twins`: two spare machines; `program`: what explain() needs to know of the code.
// Returns { x, y, press, chain (oldest first), end, walked } or null if the press changed nothing on the screen.
export async function effect(press, { runner, twins: [a, b], program, pause }) {
  const { keyLog, end } = runner, history = runner.history(), snap = history.findLast(s => s.cycle <= press.cycle);
  if (!snap) return null;
  const keysAt = cycle => keyLog.findLast(k => k.cycle <= cycle).keys, before = keysAt(press.cycle - 1);
  const run = (m, to) => {
    while (m.cycle < to && !m.halted) { m.keys = keysAt(m.cycle); m.run(Math.min(to, keyLog.find(k => k.cycle > m.cycle)?.cycle ?? to) - m.cycle); }
  };
  a.restore({ ...snap, chip: a.chip });
  run(a, press.cycle);
  const start = a.save();
  b.restore({ ...start, chip: b.chip });
  b.keys = before;
  for (let f = 1; f <= FRAMES; f++) {
    const stop = Math.min(end, press.cycle + f * TICK);
    run(a, stop);
    b.run(stop - b.cycle);
    await pause();
    const changed = [];
    for (let i = FB; i < FB + 19200; i++) { const at = difference(a.ram, b.ram, i); if (at >= 0) changed.push([i - FB, at]); }
    if (changed.length) {
      const from = [{ cycle: press.cycle, ram: start.ram, x: start.state.slice(S.X, S.X + 32), pc: start.state[S.PC] }];
      const twin = [{ cycle: press.cycle, keys: before }], records = new Map();
      let best = null;
      // Loops of different lengths can hide what differs, so if nothing is found, look again less strictly
      for (let k = 0; k < 2 * SAMPLES && !(best && k === SAMPLES); k++) {
        const [p, target] = changed[Math.floor((k % SAMPLES + 0.5) * changed.length / SAMPLES)], x = p % 160, y = Math.floor(p / 160);
        const r = await explain({ target, snaps: from, end: stop, keyLog, twin, strict: k < SAMPLES, records, pause, ...program });
        if (!r.key || !(r.key.value & press.bit)) continue;
        if (!best || r.keyChain.length < best.chain.length) best = { x, y, press, chain: r.keyChain.reverse(), end: stop, was: b.ram[target] };
      }
      if (best) return best;
    }
    if (stop === end) break;
  }
  return null;
}
