# All the way down

A hand-held console in a web page. Play a game on it, then zoom in: screen, memory, processor, wires, one NAND gate, four transistors. It is all one picture, and all of it is running the game.

Open `dist/index.html`. No server or install needed (fonts come from Google Fonts when online).

## Things to try

- **Follow a key press.** Press something in a game, then let the camera follow that press: along the button's wire, through a gate and its transistors, into a register, to the decision in the code and out to the pixel it changed. It is found by running the game twice from that moment, with and without your press.
- **Why this pixel?** Click a pixel. The page replays the recent past, walks backwards through every instruction that led to it, and ends at the line of C, and the key press if there was one.
- **Break a wire** (inside the processor). It is held at 0 or 1 and the game carries on, on the damaged chip. Click any other wire to hold it too. **Rewind to before** undoes the damage and what it did.
- **Click the inputs of a NAND gate** to flip them, or a register bit to change it.
- **Workbench**: give the processor two numbers and an operation, flip their bits, and watch the answer settle.
- **Gate by gate** slows the clock until you can see a change ripple through the adder.
- **Drag the timeline** to go back, then carry on from there.
- **Source** has the C for everything on the console. Edit it and press Run; the compiler is in the page.

## What is in here

| | |
|---|---|
| `src/hw` | A RISC-V processor (RV32I plus multiply) described down to NAND gates: 27,840 of them, latches included |
| `src/phys` | Floorplan, placer and router (Rust), and the extractor that reads a circuit back from rectangles |
| `src/cc` | An optimising C compiler, in JavaScript |
| `src/machine`, `src/why.js` | Clocking, time travel, the backwards walk from a pixel to its causes, and what a key press changed |
| `src/view` | The page |
| `programs` | STACK, DEEP, DIVE, WORM and the menu, in C |

## How it was checked

- **Processor against a reference model:** 400 random programs, compared after every clock.
- **Drawn gates against simulated gates:** all nets compared with an event-driven simulation of the physical netlist, over 316 clocks.
- **Damaged chips:** 400 chips with one or two wires held, run in the fast simulator and gate by gate. Every wire agreed on every clock; 167 of them went wrong. (`npm test` does 40.)
- **Layout:** the circuit is recovered from 1.17 million bare rectangles, with no net or gate names. It has 111,360 transistors forming 27,840 NAND gates, and matches the design net for net. Removing one via out of 144,471, or shorting two wires, makes the check fail.
- **The recovered circuit boots:** 1,048,576 clocks of the real software ran on it, up to the title screen. Registers and memory were identical to the reference. The run is cut into four stretches that run in parallel, each ending exactly where the next one begins.

```bash
npm test
node scripts/boot.js
```

The layout tests need `build/layout.bin`, which is not in git. To rebuild everything (needs Node, Bun and Cargo):

```bash
node scripts/pnr.js 1500 4 && node scripts/lvs.js && node scripts/pack.js
bun scripts/build.js
```

## What is simplified

- Memory is an array in the simulator, drawn as a grid of bytes. It is not built from gates.
- At full speed the page evaluates the processor's logic gates once per clock and treats each register bit as one stored value. The levels drawn on individual wires are worked out from that. "Gate by gate" simulates every gate, with the same delay for each.
- Wires of the clock, and those inside a latch, cannot be held.
- The design rules are invented and simple. Wire delay, voltage drop and power delivery beyond the supply rails are not modelled, so this could not be sent to a factory.
