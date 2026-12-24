# All the Way Down: machine contract

A web page in which you play a game, then zoom continuously into the computer running it:
screen, memory bits, CPU die, functional blocks, wires, one NAND gate, four transistors.
Nothing is faked: the CPU is a netlist of NAND2 gates only, simulated every cycle, and the drawn
metal is a placed-and-routed layout from which the same netlist can be extracted.

## CPU
- RV32I plus Zmmul (`mul mulh mulhsu mulhu`). No divide, no CSRs, no compressed, no interrupts.
- Single cycle: every instruction takes exactly one clock, loads included. Reset PC = 0. Registers are undefined at power-up
  (0 in the simulators, noise in the physical netlist); programs must not depend on them.
- `ecall`/`ebreak` halt the machine. `fence` is a no-op. Other encodings are undefined.
- Accesses must be naturally aligned (LH/SH 2, LW/SW 4). Little endian.

## Memory map
| address | what |
|---|---|
| `0x00000–0x0AFFF` | code, data, bss, stack. SP starts at `0x0B000`, grows down |
| `0x0B000–0x0FAFF` | framebuffer, 160×120, one byte per pixel (palette index), row-major |
| `0x0FB00–0x0FEFF` | palette, 256 × 32-bit `0x00RRGGBB` (little endian word), live |
| `0x0FF00–0x0FFFF` | spare |
| `0x10000` KEYS (r) | bit0 left, 1 right, 2 up, 3 down, 4 A, 5 B, 6 start. 1 = held |
| `0x10004` FRAME (r) | `floor(cycle / 32768)`; the 60 Hz tick at the nominal 1.966 MHz clock |
| `0x10008` CYCLE (r) | cycle counter, wraps at 2^32 |
| `0x10010` TONE (w) | square-wave frequency in Hz, 0 = silence |
| `0x10014` PUTC (w) | debug console, low byte |

32-bit accesses only for MMIO. The machine is a pure function of (image, key history by cycle).
Budget: 32,768 instructions per 60 Hz tick. A full-screen clear with word stores is ~10k.

## Programs: Tiny C
Programs are written in a strict subset of C, so that clang can build the same sources (that is how
our compiler is tested).
- Types: `int unsigned char(unsigned!) short`, `unsigned char`, `unsigned short`, `signed char`, `void`,
  pointers, 1-D and 2-D arrays, `struct` (no bitfields, no by-value passing, returning or assigning).
  Compile with `-funsigned-char`.
- `static`/`const` globals with brace or string initialisers, `enum`, `typedef`,
  object-like `#define` with constant expressions, casts, `sizeof`.
- `if else while do for break continue return switch/case/default`, all C operators including
  `?: , && || op= ++ --`. `/` and `%` call `__divsi3 __udivsi3 __modsi3 __umodsi3` (written in Tiny C).
- Functions with up to 8 int/pointer params, recursion, forward declarations. No varargs, no function
  pointers, no floats, no goto, no 64-bit, no function-like macros, no unions.
- Intrinsics: `int __mulh(int a, int b)`, `unsigned __mulhu(unsigned a, unsigned b)` (high 32 bits).
- MMIO via `#define KEYS (*(volatile int *)0x10000)` style.
- Entry `void main(void)`. Startup sets sp, calls main, then `ebreak`.

## Compiler API: `src/cc/index.js` (runs in browser and node, zero dependencies)
`compile(files: {name, text}[]) -> { ok, errors:[{file,line,col,msg}], image: Uint8Array, entry: 0,
 lines: Int32Array /* per instruction word: fileIndex<<20 | line, or -1 */, fileNames,
 functions: [{name, start, end, vars:[{name, type, loc:{reg}|{sp:offset}}]}],
 globals: [{name, addr, size, type}], asm: string[] /* per instruction word */ }`

`src/cc/disasm.js`: `disasm(word, pc) -> string`.
