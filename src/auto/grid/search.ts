/** Deterministic hill climbing over discrete slots (row and order per container). */
import { evaluate } from './cost.js';
import { layout, newGeometry, type Geometry, type Slots } from './layout.js';
import type { Model } from './model.js';

const MAX_ROUNDS = 24;
const FULL_SWAP_LIMIT = 8;

export interface SearchResult { slots: Slots; cost: number; geometry: Geometry; work: number }

export function cloneSlots(s: Slots): Slots {
  return s.map((rows) => rows.map((r) => [...r]));
}

export function signature(s: Slots): string {
  return s.map((rows) => rows.map((r) => r.join(',')).join('|')).join('/');
}

/** Small seeded generator (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Cables of the given members that run against the row direction or stay in one row. */
function flowViolations(m: Model, ci: number, rows: number[][], who: Set<number>, rowSign: number): number {
  if (rowSign === 0) return 0;
  const c = m.containers[ci]!;
  const rowOf = new Map<number, number>();
  rows.forEach((r, ri) => r.forEach((x) => rowOf.set(x, ri)));
  let bad = 0;
  for (const t of c.intra) {
    if (t.dir === 0 || (!who.has(t.a) && !who.has(t.b))) continue;
    const d = (rowOf.get(t.b)! - rowOf.get(t.a)!) * Math.sign(t.dir) * rowSign;
    if (d <= 0) bad += Math.abs(t.dir);
  }
  return bad;
}

function candidateRows(m: Model, ci: number, rows: number[][], l: number, along: number[], rowSign: number): number[][][] {
  const c = m.containers[ci]!;
  const item = (x: number) => c.members[x]!;
  const pos = (x: number) => along[item(x)]!;
  const rowOf = new Map<number, number>();
  rows.forEach((r, ri) => r.forEach((x) => rowOf.set(x, ri)));
  const r = rowOf.get(l)!;
  const i = rows[r]!.indexOf(l);
  const out: number[][][] = [];
  const seen = new Set<string>([rows.map((q) => q.join(',')).join('|')]);
  const push = (rs: number[][], partner = -1) => {
    if (rowSign !== 0) {
      // Flow is a strong preference: a move must not add cables against it.
      const who = new Set(partner >= 0 ? [l, partner] : [l]);
      if (flowViolations(m, ci, rs, who, rowSign) > flowViolations(m, ci, rows, who, rowSign)) return;
    }
    const clean = rs.filter((q) => q.length > 0);
    const key = clean.map((q) => q.join(',')).join('|');
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };
  const swapWith = (o: number) => {
    const ro = rowOf.get(o)!;
    const io = rows[ro]!.indexOf(o);
    const n = rows.map((q) => [...q]);
    n[r]![i] = o;
    n[ro]![io] = l;
    push(n, o);
  };
  const nb = c.adj[l]!;
  let sw = 0, sp = 0;
  for (const { o, w } of nb) { sw += w; sp += w * pos(o); }
  const desired = sw > 0 ? sp / sw : pos(l);
  const insert = (t: number) => {
    const n = rows.map((q) => q.filter((x) => x !== l));
    const at = n[t]!.filter((x) => pos(x) < desired).length;
    n[t]!.splice(at, 0, l);
    push(n);
  };
  const newRow = (t: number) => {
    const n = rows.map((q) => q.filter((x) => x !== l));
    n.splice(t, 0, [l]);
    push(n);
  };

  for (const d of [-1, 1, -2, 2]) { const o = rows[r]![i + d]; if (o !== undefined) swapWith(o); }
  const targetRows = new Set<number>([r - 1, r, r + 1]);
  for (const { o } of nb) { const ro = rowOf.get(o)!; targetRows.add(ro); targetRows.add(ro - 1); targetRows.add(ro + 1); }
  for (const t of [...targetRows].sort((a, b) => a - b)) {
    if (t < 0 || t >= rows.length) continue;
    insert(t);
    if (t === r) continue;
    // Swap with the nearest member of that row.
    let best = -1, bd = Infinity;
    for (const o of rows[t]!) { const d = Math.abs(pos(o) - pos(l)); if (d < bd) { bd = d; best = o; } }
    if (best >= 0) swapWith(best);
  }
  for (const t of new Set([0, r, r + 1, rows.length])) newRow(t);
  if (c.members.length <= FULL_SWAP_LIMIT) for (let o = 0; o < c.members.length; o++) if (o !== l) swapWith(o);
  return out;
}

/** +1 when row index grows along the flow, -1 against it, 0 when rows run across the flow. */
export function rowSignOf(m: Model, rowsAlongX: boolean): number {
  const f = m.net.flow;
  if (!f) return 0;
  if (rowsAlongX !== (f === 'TB' || f === 'BT')) return 0;
  return f === 'TB' || f === 'LR' ? 1 : -1;
}

export function search(m: Model, start: Slots, rowsAlongX: boolean, budget: number): SearchResult {
  const rowSign = rowSignOf(m, rowsAlongX);
  const slots = cloneSlots(start);
  const g = newGeometry(m);
  let work = 0;
  const score = (): number => {
    layout(m, slots, rowsAlongX, g);
    const c = evaluate(m, g);
    work += c.work + m.n;
    return c.total;
  };
  let cur = score();
  let along = [...g.along];
  const order = m.ids.map((_, i) => i).sort((a, b) => m.degree[b]! - m.degree[a]! || a - b);
  let improved = true;
  for (let round = 0; improved && round < MAX_ROUNDS && work < budget; round++) {
    improved = false;
    for (const it of order) {
      if (work >= budget) break;
      const ci = m.memberOf[it]!;
      const c = m.containers[ci]!;
      if (c.members.length < 2) continue;
      const l = c.local.get(it)!;
      const saved = slots[ci]!;
      let bestCost = cur;
      let bestRows: number[][] | undefined;
      let bestAlong: number[] | undefined;
      for (const rows of candidateRows(m, ci, saved, l, along, rowSign)) {
        if (work >= budget) break;
        slots[ci] = rows;
        const s = score();
        if (s < bestCost - 1e-6) { bestCost = s; bestRows = rows; bestAlong = [...g.along]; }
      }
      slots[ci] = bestRows ?? saved;
      if (bestRows && bestAlong) { cur = bestCost; along = bestAlong; improved = true; }
    }
  }
  layout(m, slots, rowsAlongX, g);
  return { slots, cost: cur, geometry: g, work };
}

/** Random swaps inside containers, for alternative starting points. */
export function perturb(m: Model, s: Slots, rand: () => number, count: number): Slots {
  const out = cloneSlots(s);
  const pool = m.containers.map((_, i) => i).filter((ci) => m.containers[ci]!.members.length > 1);
  for (let k = 0; k < count && pool.length; k++) {
    const ci = pool[Math.floor(rand() * pool.length)]!;
    const rows = out[ci]!;
    const flat = rows.flatMap((r, ri) => r.map((_, i) => [ri, i] as const));
    const a = flat[Math.floor(rand() * flat.length)]!;
    const b = flat[Math.floor(rand() * flat.length)]!;
    const t = rows[a[0]]![a[1]]!;
    rows[a[0]]![a[1]] = rows[b[0]]![b[1]]!;
    rows[b[0]]![b[1]] = t;
  }
  return out;
}
