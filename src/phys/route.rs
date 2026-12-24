//! Negotiated-congestion routing (PathFinder). Every net first takes its cheapest path even where nets
//! collide; collisions then get steadily more expensive until each track point belongs to one net.
use crate::Design;
use std::{cmp::Reverse, collections::{BinaryHeap, HashMap, HashSet}, time::Instant};

pub struct Wire { pub net: usize, pub layer: usize, pub from: (i32, i32), pub to: (i32, i32) }
pub struct Via { pub net: usize, pub layer: usize, pub at: (i32, i32) }

/// Where a net can be picked up: a vertical run of points on routing layer `layer`
#[derive(Clone, Copy)]
struct Terminal { x: i32, y0: i32, y1: i32, layer: i32 }

/// The A, B and Y pins of the NAND cell are vertical metal-1 bars: (column, first track, last track).
/// Odd rows are flipped upside down so that neighbours share power rails.
const PINS: [(i32, i32, i32); 3] = [(0, 2, 5), (2, 1, 4), (3, 1, 5)];
const VIA_COST: f32 = 2.5;

pub fn route(d: &Design, slots: &[i32], layers: usize) -> (Vec<Wire>, Vec<Via>) {
    let (w, h, l) = (d.width, d.height, layers as i32);
    let plane = (w * h) as usize;
    let mut terminals: Vec<Vec<Terminal>> = vec![vec![]; d.nets];
    for (g, gate) in d.gates.iter().enumerate() {
        let (cx, cy) = (slots[g] % d.cols, slots[g] / d.cols);
        for (k, &(px, a, b)) in PINS.iter().enumerate().rev() { // output first: it is the source
            let (y0, y1) = if cy % 2 == 0 { (a, b) } else { (7 - b, 7 - a) };
            let t = Terminal { x: d.margin + cx * 4 + px, y0: d.margin + cy * 8 + y0, y1: d.margin + cy * 8 + y1, layer: 0 };
            if k == 2 { terminals[gate.nets[k]].insert(0, t) } else { terminals[gate.nets[k]].push(t) }
        }
    }
    for p in &d.pads { terminals[p.net].push(Terminal { x: p.x, y0: p.y, y1: p.y, layer: 1 }); }

    let nodes = plane * layers;
    let mut usage = vec![0u8; nodes];
    let mut history = vec![0f32; nodes];
    let mut dist = vec![0f32; nodes];
    let mut stamp = vec![0u32; nodes];
    let mut back = vec![0u8; nodes];
    let mut now = 0u32;
    let mut trees: Vec<Vec<(u32, u32)>> = vec![vec![]; d.nets]; // edges as node pairs
    let mut points: Vec<Vec<u32>> = vec![vec![]; d.nets];
    // step to neighbour k: 0/1 along the layer's direction, 2 up, 3 down
    let step = |node: usize, k: usize| -> Option<usize> {
        let layer = (node / plane) as i32;
        let (x, y) = ((node % plane) as i32 % w, (node % plane) as i32 / w);
        match (k, layer % 2) {
            (0, 0) => (x + 1 < w).then(|| node + 1),
            (1, 0) => (x > 0).then(|| node - 1),
            (0, _) => (y + 1 < h).then(|| node + w as usize),
            (1, _) => (y > 0).then(|| node - w as usize),
            (2, _) => (layer + 1 < l).then(|| node + plane),
            _ => (layer > 0).then(|| node - plane),
        }
    };

    let spread = |t: &[Terminal]| {
        let (a, b) = (t.iter().map(|t| t.x).min().unwrap(), t.iter().map(|t| t.x).max().unwrap());
        let (c, e) = (t.iter().map(|t| t.y0).min().unwrap(), t.iter().map(|t| t.y1).max().unwrap());
        (a, b, c, e)
    };
    let mut order: Vec<usize> = (0..d.nets).filter(|&n| terminals[n].len() > 1).collect();
    order.sort_by_key(|&n| { let (a, b, c, e) = spread(&terminals[n]); b - a + e - c });

    let clock = Instant::now();
    let mut pressure = 0.6f32;
    let mut todo = order.clone();
    let mut fail_margin = vec![0i32; d.nets];
    for iteration in 1.. {
        for &net in &todo {
            for &p in &points[net] { usage[p as usize] -= 1; }
            points[net].clear();
            trees[net].clear();
            let t = &terminals[net];
            let (bx0, bx1, by0, by1) = spread(t);
            let mut tree: HashSet<u32> = HashSet::new();
            let source = t[0];
            for y in source.y0..=source.y1 { tree.insert((source.layer as usize * plane) as u32 + (y * w + source.x) as u32); }
            let start_only: Vec<u32> = tree.iter().copied().collect();
            let mut used: HashSet<u32> = HashSet::new();
            let mut rest: Vec<Terminal> = t[1..].to_vec();
            rest.sort_by_key(|s| Reverse((s.x - source.x).abs() + (s.y0 - source.y0).abs()));
            while let Some(sink) = rest.pop() {
                let on_sink = |n: u32| { let n = n as usize; let q = (n % plane) as i32; (n / plane) as i32 == sink.layer && q % w == sink.x && q / w >= sink.y0 && q / w <= sink.y1 };
                if used.iter().any(|&n| on_sink(n)) { continue; }
                let margin = 14 + iteration as i32 + fail_margin[net];
                let (x0, x1, y0, y1) = (bx0 - margin, bx1 + margin, by0 - margin, by1 + margin);
                let ahead = |node: usize| -> f32 {
                    let q = (node % plane) as i32;
                    let (x, y, z) = (q % w, q / w, (node / plane) as i32);
                    let dx = (x - sink.x).abs();
                    let dy = (sink.y0 - y).max(y - sink.y1).max(0);
                    let vias = (z - sink.layer).abs().max(if dy > 0 && z == 0 { 2 } else { 0 });
                    (dx + dy) as f32 + vias as f32 * VIA_COST
                };
                now += 1;
                let mut heap: BinaryHeap<(Reverse<u32>, u32)> = BinaryHeap::new();
                let key = |f: f32| Reverse((f * 256.0) as u32);
                let cost = |node: usize, usage: &[u8], history: &[f32]| (1.0 + history[node]) * (1.0 + pressure * usage[node] as f32);
                // Points of the source pin are only candidates; using one costs the same as any point
                let seeds: Vec<(u32, f32)> = used.iter().map(|&n| (n, 0.0)).chain(start_only.iter().filter(|n| !used.contains(n)).map(|&n| (n, cost(n as usize, &usage, &history)))).collect();
                for (n, c) in seeds {
                    let i = n as usize;
                    stamp[i] = now; dist[i] = c; back[i] = 9;
                    heap.push((key(c + ahead(i)), n));
                }
                let mut found = None;
                while let Some((Reverse(f), n)) = heap.pop() {
                    let i = n as usize;
                    if f > ((dist[i] + ahead(i)) * 256.0) as u32 + 1 { continue; }
                    if on_sink(n) { found = Some(i); break; }
                    for k in 0..4 {
                        let Some(j) = step(i, k) else { continue };
                        let q = (j % plane) as i32;
                        if q % w < x0 || q % w > x1 || q / w < y0 || q / w > y1 { continue; }
                        let c = dist[i] + cost(j, &usage, &history) + if k > 1 { VIA_COST - 1.0 } else { 0.0 };
                        if stamp[j] != now || c + 1e-4 < dist[j] {
                            stamp[j] = now; dist[j] = c; back[j] = k as u8;
                            heap.push((key(c + ahead(j)), j as u32));
                        }
                    }
                }
                let Some(mut at) = found else { panic!("net {net}: no path"); };
                used.insert(at as u32);
                while back[at] != 9 {
                    let prev = step(at, back[at] as usize ^ 1).unwrap();
                    trees[net].push((prev as u32, at as u32));
                    used.insert(prev as u32);
                    at = prev;
                }
            }
            points[net] = used.into_iter().collect();
            points[net].sort_unstable();
            for &p in &points[net] { usage[p as usize] += 1; }
        }
        let over = usage.iter().filter(|&&u| u > 1).count();
        let wire: usize = points.iter().map(|p| p.len()).sum();
        if over == 0 || iteration % 8 == 1 { eprintln!("route {iteration}: {} nets, {over} contested points, {wire} points used, {:.0}s", todo.len(), clock.elapsed().as_secs_f32()); }
        if over == 0 { break; }
        if iteration > 120 { panic!("does not converge"); }
        for (n, &u) in usage.iter().enumerate() { if u > 1 { history[n] += (0.4 + 0.1 * iteration as f32) * (u - 1) as f32; } }
        pressure = (pressure * 1.35).min(40.0);
        todo = order.iter().copied().filter(|&n| points[n].iter().any(|&p| usage[p as usize] > 1)).collect();
        for &n in &todo { fail_margin[n] += 2; }
    }
    let share = |z: usize| usage[z * plane..(z + 1) * plane].iter().filter(|&&u| u > 0).count() as f32 / plane as f32;
    eprintln!("layer use: {:?}", (0..layers).map(share).collect::<Vec<_>>());
    geometry(d, &trees, &points, &terminals, plane)
}

/// Turn unit steps into maximal straight wires plus vias. Layer 0 of the output is metal 1.
fn geometry(d: &Design, trees: &[Vec<(u32, u32)>], points: &[Vec<u32>], terminals: &[Vec<Terminal>], plane: usize) -> (Vec<Wire>, Vec<Via>) {
    let w = d.width;
    let xy = |n: u32| { let q = (n as usize % plane) as i32; (q % w, q / w) };
    let (mut wires, mut vias) = (vec![], vec![]);
    for net in 0..trees.len() {
        let mut lines: HashMap<(usize, i32), Vec<i32>> = HashMap::new(); // (layer, fixed coordinate) -> step starts
        let mut seen = HashSet::new();
        for &(a, b) in &trees[net] {
            let (a, b) = (a.min(b), a.max(b));
            if !seen.insert((a, b)) { continue; }
            let (la, lb) = (a as usize / plane, b as usize / plane);
            let (x, y) = xy(a);
            if la != lb { vias.push(Via { net, layer: la + 1, at: (x, y) }); }
            else if la % 2 == 0 { lines.entry((la, y)).or_default().push(x); }
            else { lines.entry((la, x)).or_default().push(y); }
        }
        let mut keys: Vec<_> = lines.keys().copied().collect();
        keys.sort_unstable();
        for key in keys {
            let steps = lines.get_mut(&key).unwrap();
            steps.sort_unstable();
            let mut start = steps[0];
            for i in 0..steps.len() {
                if i + 1 < steps.len() && steps[i + 1] == steps[i] + 1 { continue; }
                let end = steps[i] + 1;
                let (from, to) = if key.0 % 2 == 0 { ((start, key.1), (end, key.1)) } else { ((key.1, start), (key.1, end)) };
                wires.push(Wire { net, layer: key.0 + 1, from, to });
                if i + 1 < steps.len() { start = steps[i + 1]; }
            }
        }
        // Drop from metal 2 to each cell pin, wherever the net touches it (branches may leave separately)
        for t in terminals[net].iter().filter(|t| t.layer == 0 && terminals[net].len() > 1) {
            let before = vias.len();
            for &n in points[net].iter().filter(|&&n| (n as usize) < plane) {
                let (x, y) = xy(n);
                if x == t.x && y >= t.y0 && y <= t.y1 { vias.push(Via { net, layer: 0, at: (x, y) }); }
            }
            assert!(vias.len() > before, "pin not reached");
        }
    }
    (wires, vias)
}
