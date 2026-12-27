/**
 * Lane assignment in one level of one channel. Pure function on intervals; no pixels outside its input.
 *
 * A segment goes along the channel from `lo` to `hi`. At each end the link leaves the lane across the channel,
 * to the start side (`dir` -1: up or left) or to the end side (`dir` +1: down or right).
 * Lane 1 is nearest to the start side of the level.
 */
export interface LaneEnd {
  at: number;
  dir: -1 | 1;
  /** The attachment point for a port end or a jump end. Absent for a turn into another channel. */
  point?: string;
}
export interface LaneItem { lo: number; hi: number; ends: LaneEnd[]; tie: string; loop?: string }

const HARD = 1_000_000;

/**
 * Give each segment a lane. Two segments whose intervals overlap (closer than `gap`) get different lanes.
 *
 * 1. Cost of the order "a before b" (a nearer the start side): the crossings that it makes, plus a hard cost when an
 *    end of a and an end of b are at the same place (closer than `sep`) and go to opposite sides: then only one order
 *    has no overlap of the two cross pieces.
 * 2. The order with the lowest total cost. Up to 12 segments in one level: exact (dynamic programming over subsets).
 *    More segments: a greedy order (each step takes the segment with the smallest cost difference against all
 *    segments left), then moves of one segment to another place while the total cost goes down.
 *    Ties: smaller `lo`, then `tie` (the link id).
 * 3. Packing in that order: the lowest free lane above all earlier segments that the order must keep before it.
 */
export function assignLanes(items: LaneItem[], gap: number, sep: number): { lanes: number[]; count: number } {
  const n = items.length;
  const overlap = (a: LaneItem, b: LaneItem) => a.lo < b.hi + gap && b.lo < a.hi + gap;
  const inside = (x: number, s: LaneItem) => x > s.lo + 1e-6 && x < s.hi - 1e-6;
  // cost[a * n + b]: cost of a before b.
  const cost = new Float64Array(n * n);
  const linked: boolean[] = new Array(n * n).fill(false);
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) {
    const A = items[a]!, B = items[b]!;
    if (!overlap(A, B)) continue;
    linked[a * n + b] = linked[b * n + a] = true;
    let ab = 0, ba = 0;
    for (const e of B.ends) if (inside(e.at, A)) { if (e.dir === -1) ab++; else ba++; }
    for (const e of A.ends) if (inside(e.at, B)) { if (e.dir === 1) ab++; else ba++; }
    for (const ea of A.ends) for (const eb of B.ends) {
      if (ea.point === undefined || eb.point === undefined || ea.point === eb.point || Math.abs(ea.at - eb.at) >= sep) continue;
      if (ea.dir === -1 && eb.dir === 1) ba += HARD;
      else if (ea.dir === 1 && eb.dir === -1) ab += HARD;
    }
    cost[a * n + b] = ab;
    cost[b * n + a] = ba;
  }

  const order = n <= EXACT ? exactOrder(n, cost, items) : improve(greedyOrder(n, cost, items), n, cost);

  // Packing.
  const lanes = new Array<number>(n).fill(0);
  const used: LaneItem[][] = [];
  const placed: number[] = [];
  for (const a of order) {
    let min = 1;
    for (const b of placed) {
      if (!linked[a * n + b]) continue;
      // Keep the two runs of the same loop at least two lane gaps apart.
      if (items[a]!.loop !== undefined && items[a]!.loop === items[b]!.loop) min = Math.max(min, lanes[b]! + 2);
      else if (cost[b * n + a] !== cost[a * n + b]) min = Math.max(min, lanes[b]! + 1);
    }
    let lane = min;
    while ((used[lane] ?? []).some(s => overlap(s, items[a]!))) lane++;
    (used[lane] ??= []).push(items[a]!);
    lanes[a] = lane;
    placed.push(a);
  }
  return { lanes, count: n ? Math.max(...lanes) : 0 };
}

/** Levels with up to this number of segments get the exact order. */
const EXACT = 12;

const before = (items: LaneItem[], a: number, b: number) => {
  const A = items[a]!, B = items[b]!;
  return A.lo < B.lo || (A.lo === B.lo && A.tie < B.tie) || (A.lo === B.lo && A.tie === B.tie && a < b);
};

function greedyOrder(n: number, cost: Float64Array, items: LaneItem[]): number[] {
  const score = new Float64Array(n);
  for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) if (a !== b) score[a]! += cost[a * n + b]! - cost[b * n + a]!;
  const left = new Set(items.keys());
  const order: number[] = [];
  while (left.size) {
    let best = -1;
    for (const a of left) {
      if (best < 0) { best = a; continue; }
      const d = score[a]! - score[best]!;
      if (d < -1e-9 || (Math.abs(d) <= 1e-9 && before(items, a, best))) best = a;
    }
    left.delete(best);
    order.push(best);
    for (const b of left) score[b]! -= cost[b * n + best]! - cost[best * n + b]!;
  }
  return order;
}

/** Move one segment at a time to the place with the lowest total cost, until no move helps (bounded rounds). */
function improve(order: number[], n: number, cost: Float64Array): number[] {
  const o = [...order];
  for (let round = 0; round < 20; round++) {
    let better = false;
    for (let i = 0; i < n; i++) {
      const x = o[i]!;
      // delta[j]: cost change when x moves from i to j.
      let bestJ = i, bestD = -1e-9, d = 0;
      for (let j = i - 1; j >= 0; j--) { const y = o[j]!; d += cost[x * n + y]! - cost[y * n + x]!; if (d < bestD) { bestD = d; bestJ = j; } }
      d = 0;
      for (let j = i + 1; j < n; j++) { const y = o[j]!; d += cost[y * n + x]! - cost[x * n + y]!; if (d < bestD) { bestD = d; bestJ = j; } }
      if (bestJ !== i) { o.splice(i, 1); o.splice(bestJ, 0, x); better = true; }
    }
    if (!better) break;
  }
  return o;
}

/** The order with the lowest total cost: dynamic programming over the sets of segments that come first. */
function exactOrder(n: number, cost: Float64Array, items: LaneItem[]): number[] {
  const size = 1 << n;
  const best = new Float64Array(size).fill(Infinity);
  const from = new Int32Array(size).fill(-1);
  best[0] = 0;
  const ranked = [...items.keys()].sort((a, b) => (before(items, a, b) ? -1 : 1));
  for (let S = 0; S < size; S++) {
    if (best[S] === Infinity) continue;
    for (const a of ranked) {
      if (S & (1 << a)) continue;
      let c = best[S]!;
      for (let b = 0; b < n; b++) if (b !== a && !(S & (1 << b))) c += cost[a * n + b]!;
      const T = S | (1 << a);
      if (c < best[T]! - 1e-9) { best[T] = c; from[T] = a; }
    }
  }
  const order: number[] = [];
  for (let S = size - 1; S; S &= ~(1 << from[S]!)) order.unshift(from[S]!);
  return order;
}
