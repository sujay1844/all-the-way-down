//! Place and route. Input: gates with allowed rectangles, and pins. Output: a slot for every gate and
//! metal for every net, with at most one net on any point of the track grid of any layer.
//! usage: pnr <in.txt> <out.bin> [moves per gate] [routing layers]
mod place;
mod route;

use std::io::Write;

pub struct Gate { pub nets: [usize; 3], pub rect: [i32; 4] }
pub struct Pad { pub net: usize, pub x: i32, pub y: i32 }
pub struct Design { pub cols: i32, pub rows: i32, pub width: i32, pub height: i32, pub margin: i32, pub nets: usize, pub gates: Vec<Gate>, pub pads: Vec<Pad> }

pub struct Rng(pub u64);
impl Rng {
    pub fn next(&mut self) -> u64 { self.0 ^= self.0 << 13; self.0 ^= self.0 >> 7; self.0 ^= self.0 << 17; self.0 }
    pub fn below(&mut self, n: i32) -> i32 { ((self.next() >> 33) % n as u64) as i32 }
    pub fn unit(&mut self) -> f32 { (self.next() >> 40) as f32 / (1u64 << 24) as f32 }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let text = std::fs::read_to_string(&args[1]).unwrap();
    let mut n = text.split_ascii_whitespace().map(|t| t.parse::<i32>().unwrap());
    let mut next = || n.next().unwrap();
    let (cols, rows, width, height, margin) = (next(), next(), next(), next(), next());
    let (nets, gate_count, pad_count) = (next() as usize, next(), next());
    let gates = (0..gate_count).map(|_| Gate { nets: [next() as usize, next() as usize, next() as usize], rect: [next(), next(), next(), next()] }).collect();
    let pads = (0..pad_count).map(|_| Pad { net: next() as usize, x: next(), y: next() }).collect();
    let design = Design { cols, rows, width, height, margin, nets, gates, pads };
    let effort = args.get(3).map_or(1500, |a| a.parse().unwrap());
    let layers = args.get(4).map_or(4, |a| a.parse().unwrap());

    let slots = place::place(&design, effort);
    let (wires, vias) = route::route(&design, &slots, layers);

    let mut out = std::io::BufWriter::new(std::fs::File::create(&args[2]).unwrap());
    let mut put = |v: u32| out.write_all(&v.to_le_bytes()).unwrap();
    put(slots.len() as u32); put(wires.len() as u32); put(vias.len() as u32); put(layers as u32);
    for s in &slots { put(*s as u32); }
    for w in &wires { put(w.net as u32); put(w.layer as u32); put(w.from.0 as u32 | (w.from.1 as u32) << 16); put(w.to.0 as u32 | (w.to.1 as u32) << 16); }
    for v in &vias { put(v.net as u32); put(v.layer as u32); put(v.at.0 as u32 | (v.at.1 as u32) << 16); }
}
