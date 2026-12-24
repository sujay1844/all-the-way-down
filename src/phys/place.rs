//! Simulated annealing on half-perimeter wire length. One gate per slot; gates move or swap within
//! their allowed rectangles.
use crate::{Design, Rng};

const FREE: u32 = u32::MAX;

pub fn place(d: &Design, effort: usize) -> Vec<i32> {
    let mut rng = Rng(0x9e3779b97f4a7c15);
    let mut slot_of = vec![-1i32; d.gates.len()];
    let mut gate_at = vec![FREE; (d.cols * d.rows) as usize];

    // Start: most constrained gates first, nearest free slot to the middle of the rectangle
    let mut order: Vec<usize> = (0..d.gates.len()).collect();
    let area = |r: &[i32; 4]| (r[1] - r[0] + 1) * (r[3] - r[2] + 1);
    order.sort_by_key(|&g| area(&d.gates[g].rect));
    for g in order {
        let r = d.gates[g].rect;
        let (cx, cy) = (r[0] + r[1], r[2] + r[3]);
        let best = (r[2]..=r[3]).flat_map(|y| (r[0]..=r[1]).map(move |x| (x, y)))
            .filter(|&(x, y)| gate_at[(y * d.cols + x) as usize] == FREE)
            .min_by_key(|&(x, y)| (2 * x - cx).abs() + 2 * (2 * y - cy).abs())
            .unwrap_or_else(|| panic!("no room for gate {g} in {r:?}"));
        slot_of[g] = best.1 * d.cols + best.0;
        gate_at[slot_of[g] as usize] = g as u32;
    }

    let mut pins: Vec<Vec<u32>> = vec![vec![]; d.nets];
    let mut fixed: Vec<Vec<(i32, i32)>> = vec![vec![]; d.nets];
    for (g, gate) in d.gates.iter().enumerate() {
        for &n in &gate.nets { if pins[n].last() != Some(&(g as u32)) { pins[n].push(g as u32); } }
    }
    for p in &d.pads { fixed[p.net].push((p.x - d.margin, p.y - d.margin)); }

    let length = |net: usize, slot_of: &[i32]| -> i32 {
        if pins[net].len() > 100 { return 0; } // the clock goes everywhere anyway
        let (mut x0, mut x1, mut y0, mut y1) = (i32::MAX, i32::MIN, i32::MAX, i32::MIN);
        let mut see = |x: i32, y: i32| { x0 = x0.min(x); x1 = x1.max(x); y0 = y0.min(y); y1 = y1.max(y); };
        for &g in &pins[net] { let s = slot_of[g as usize]; see(s % d.cols * 4 + 2, s / d.cols * 8 + 4); }
        for &(x, y) in &fixed[net] { see(x, y); }
        if x1 < x0 { 0 } else { x1 - x0 + y1 - y0 }
    };
    let total = |slot_of: &[i32]| (0..d.nets).map(|n| length(n, slot_of) as i64).sum::<i64>();
    eprintln!("placement: {} gates, start wire length {}", d.gates.len(), total(&slot_of));

    let moves = d.gates.len() * effort;
    let (hot, cold) = (60f32, 0.4f32);
    let mut nets: Vec<usize> = Vec::with_capacity(6);
    for m in 0..moves {
        let progress = m as f32 / moves as f32;
        let t = hot * (cold / hot).powf(progress);
        let reach = 3 + ((1.0 - progress).powi(2) * 60.0) as i32;
        let g = rng.below(d.gates.len() as i32) as usize;
        let from = slot_of[g];
        let r = d.gates[g].rect;
        let (x, y) = (from % d.cols, from / d.cols);
        let (x0, x1) = (r[0].max(x - reach), r[1].min(x + reach));
        let (y0, y1) = (r[2].max(y - reach / 2 - 1), r[3].min(y + reach / 2 + 1));
        let to = (y0 + rng.below(y1 - y0 + 1)) * d.cols + x0 + rng.below(x1 - x0 + 1);
        if to == from { continue; }
        let other = gate_at[to as usize];
        nets.clear();
        nets.extend(d.gates[g].nets);
        if other != FREE {
            let o = &d.gates[other as usize];
            if x < o.rect[0] || x > o.rect[1] || y < o.rect[2] || y > o.rect[3] { continue; }
            nets.extend(o.nets);
        }
        nets.sort_unstable();
        nets.dedup();
        let before: i32 = nets.iter().map(|&n| length(n, &slot_of)).sum();
        slot_of[g] = to;
        if other != FREE { slot_of[other as usize] = from; }
        let delta = nets.iter().map(|&n| length(n, &slot_of)).sum::<i32>() - before;
        if delta <= 0 || rng.unit() < (-delta as f32 / t).exp() {
            gate_at[to as usize] = g as u32;
            gate_at[from as usize] = other;
        } else {
            slot_of[g] = from;
            if other != FREE { slot_of[other as usize] = to; }
        }
    }
    eprintln!("placement: final wire length {}", total(&slot_of));
    slot_of
}
