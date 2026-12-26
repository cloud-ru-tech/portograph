/** Initial discrete slots: layered rows per container, then wrapped to the aspect preference. */
import { GAP, newGeometry, layout, type Geometry, type Slots } from './layout.js';
import type { Container, Model } from './model.js';

export type Strategy = 'flow' | 'hub';

/** What the placement relations say about the direct members of one container, by local index. */
export interface Order {
  /** The first stands above the second. */
  over: readonly (readonly [number, number])[];
  /** Members on one height: rows that share a member are one. With the rows as single members, `over` has no cycle. */
  level: readonly (readonly number[])[];
}

/** The other end of links that leave the container: its place along the rows, where 0 and 1 are the edges of the frame, and their weight. */
export interface Anchor { at: number; w: number }

/** An exchange in a row must shorten its links by more than this, else it is a tie and does not happen. In row widths times links. */
const LEAST_GAIN = 1e-9;
const DEFAULT_ASPECT = 1.5;
const WRAP_SLACK = 2;

function components(c: Container, { over, level }: Order): number[][] {
  const k = c.members.length;
  const parent = c.members.map((_, i) => i);
  const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]!]!; x = parent[x]!; } return x; };
  const join = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb); };
  for (const t of c.intra) join(t.a, t.b);
  for (const p of c.peers) for (let i = 1; i < p.length; i++) join(p[0]!, p[i]!);
  for (const [a, b] of over) join(a, b);
  for (const row of level) for (const l of row) join(row[0]!, l);
  const by = new Map<number, number[]>();
  for (let i = 0; i < k; i++) { const r = find(i); const a = by.get(r) ?? []; a.push(i); by.set(r, a); }
  return [...by.values()].sort((a, b) => b.length - a.length || a[0]! - b[0]!);
}

function weightedDegree(c: Container, l: number): number {
  return c.adj[l]!.reduce((s, q) => s + q.w, 0);
}

/** Layers by distance from the member with the most links. A member that a relation puts above the other goes up. */
function hubLayers(c: Container, comp: number[], layer: number[], { over }: Order): void {
  let root = comp[0]!;
  for (const l of comp) if (weightedDegree(c, l) > weightedDegree(c, root)) root = l;
  layer[root] = 0;
  const seen = new Set([root]), q = [root];
  for (let h = 0; h < q.length; h++) {
    const x = q[h]!;
    const nb = [...c.adj[x]!].sort((a, b) => b.w - a.w || a.o - b.o);
    for (const { o } of nb) if (!seen.has(o)) { layer[o] = layer[x]! + (over.some(([a, b]) => a === o && b === x) ? -1 : 1); seen.add(o); q.push(o); }
  }
}

function flowLayers(c: Container, comp: number[], layer: number[], { over }: Order): void {
  const inComp = new Set(comp);
  const out = new Map<number, number[]>();
  const indeg = new Map<number, number>();
  for (const l of comp) { out.set(l, []); indeg.set(l, 0); }
  for (const t of c.intra) {
    if (!inComp.has(t.a)) continue;
    if (over.some(([a, b]) => (a === t.a && b === t.b) || (a === t.b && b === t.a))) continue;
    const [s, d] = t.dir >= 0 ? [t.a, t.b] : [t.b, t.a];
    out.get(s)!.push(d);
  }
  for (const [a, b] of over) if (inComp.has(a)) out.get(a)!.push(b);
  // Break cycles with a DFS from sources first; keep only forward and cross edges.
  const state = new Map<number, number>();
  const dag = new Map<number, number[]>();
  for (const l of comp) dag.set(l, []);
  for (const l of comp) for (const d of out.get(l)!) indeg.set(d, indeg.get(d)! + 1);
  const starts = [...comp].sort((a, b) => indeg.get(a)! - indeg.get(b)! || a - b);
  for (const s0 of starts) {
    if (state.has(s0)) continue;
    const stack: [number, number][] = [[s0, 0]];
    state.set(s0, 1);
    while (stack.length) {
      const top = stack[stack.length - 1]!;
      const [x, i] = top;
      const nb = out.get(x)!;
      if (i < nb.length) {
        top[1] = i + 1;
        const y = nb[i]!;
        const st = state.get(y);
        if (st === 1) continue; // back edge
        dag.get(x)!.push(y);
        if (st === undefined) { state.set(y, 1); stack.push([y, 0]); }
      } else { state.set(x, 2); stack.pop(); }
    }
  }
  // Longest path from sources, in topological order.
  const din = new Map<number, number>();
  for (const l of comp) din.set(l, 0);
  for (const l of comp) for (const d of dag.get(l)!) din.set(d, din.get(d)! + 1);
  const q = comp.filter((l) => din.get(l) === 0);
  for (const l of q) layer[l] = 0;
  for (let h = 0; h < q.length; h++) {
    const x = q[h]!;
    for (const d of dag.get(x)!) {
      layer[d] = Math.max(layer[d]!, layer[x]! + 1);
      din.set(d, din.get(d)! - 1);
      if (din.get(d) === 0) q.push(d);
    }
  }
  // Pull sources down next to their first successor to shorten cables.
  const hasPred = new Set<number>();
  for (const l of comp) for (const d of dag.get(l)!) hasPred.add(d);
  for (const l of comp) {
    const succ = dag.get(l)!;
    if (!hasPred.has(l) && succ.length) layer[l] = Math.max(layer[l]!, Math.min(...succ.map((d) => layer[d]!)) - 1);
  }
}

/** Sort each row by the mean place of its links to other rows, and to the `anchors` of each member. */
export function orderRows(c: Container, rows: number[][], anchors: readonly (readonly Anchor[])[] = []): void {
  const posOf = new Map<number, number>();
  const refresh = () => rows.forEach((r) => r.forEach((l, i) => posOf.set(l, (i + 0.5) / r.length)));
  refresh();
  for (let sweep = 0; sweep < 6; sweep++) {
    const order = sweep % 2 === 0 ? rows.map((_, i) => i) : rows.map((_, i) => rows.length - 1 - i);
    for (const ri of order) {
      const r = rows[ri]!;
      const inRow = new Set(r);
      const key = new Map<number, number>();
      for (const l of r) {
        let sw = 0, sp = 0;
        for (const { o, w } of c.adj[l]!) if (!inRow.has(o)) { sw += w; sp += w * posOf.get(o)!; }
        for (const { at, w } of anchors[l] ?? []) { sw += w; sp += w * at; }
        key.set(l, sw > 0 ? sp / sw : posOf.get(l)!);
      }
      r.sort((a, b) => key.get(a)! - key.get(b)! || a - b);
      refresh();
    }
  }
  // Peers stay adjacent.
  for (const p of c.peers) {
    for (const r of rows) {
      const here = r.filter((l) => p.includes(l));
      if (here.length < 2) continue;
      const first = r.indexOf(here[0]!);
      const rest = r.filter((l) => !here.includes(l));
      const at = rest.filter((l) => r.indexOf(l) < first).length;
      r.splice(0, r.length, ...rest.slice(0, at), ...here, ...rest.slice(at));
    }
  }
}

/**
 * Exchange two members of a row while that shortens the links along the rows. `orderRows` reads the links between rows only,
 * but the members of an authored row are often linked to each other.
 */
export function shortenRows(c: Container, rows: number[][], anchors: readonly (readonly Anchor[])[] = []): void {
  const at = new Map<number, number>(), pull = c.adj.map(list => [...list]), k = c.members.length;
  rows.forEach(r => r.forEach((l, i) => at.set(l, (i + 0.5) / r.length)));
  const strong = 1 + c.intra.reduce((n, t) => n + 4 * t.m, 0) + anchors.flat().reduce((n, a) => n + a.w, 0);
  for (const p of c.peers) for (let i = 1; i < p.length; i++) { pull[p[i - 1]!]!.push({ o: p[i]!, w: strong }); pull[p[i]!]!.push({ o: p[i - 1]!, w: strong }); }
  const length = (l: number, x: number, other: number) => pull[l]!.reduce((n, { o, w }) => o === other || !at.has(o) ? n : n + w * Math.abs(x - at.get(o)!), 0)
    + (anchors[l] ?? []).reduce((n, a) => n + a.w * Math.abs(x - a.at), 0);
  for (let pass = 0, moved = true; moved && pass < k; pass++) {
    moved = false;
    for (const r of rows) for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) {
      const a = r[i]!, b = r[j]!, x = at.get(a)!, y = at.get(b)!;
      if (length(a, y, b) + length(b, x, a) >= length(a, x, b) + length(b, y, a) - LEAST_GAIN) continue;
      [r[i], r[j]] = [b, a]; at.set(a, y); at.set(b, x); moved = true;
    }
  }
}

export function wrap(rows: number[][], len: (r: number[]) => number, target: number): number[][] {
  const out: number[][] = [];
  for (const r of rows) {
    const L = len(r);
    if (r.length < 2 || L <= target) { out.push(r); continue; }
    const parts = Math.min(r.length, Math.ceil(L / target));
    const size = Math.ceil(r.length / parts);
    for (let i = 0; i < r.length; i += size) out.push(r.slice(i, i + size));
  }
  return out;
}

/** The rows of one container. A solved start gives the `order` of its relations: they pull the layers, and the rows get shorter links. */
export function initContainer(m: Model, ci: number, strategy: Strategy, rowsAlongX: boolean, reverse: boolean, g: Geometry, order?: Order): number[][] {
  const c = m.containers[ci]!;
  const k = c.members.length;
  if (k === 0) return [];
  const relations = order ?? { over: [], level: [] };
  const layer = new Array<number>(k).fill(-1);
  const isolated: number[] = [];
  const rows: number[][] = [];
  for (const comp of components(c, relations)) {
    if (comp.length === 1 && !m.linked[c.members[comp[0]!]!]) { isolated.push(comp[0]!); continue; }
    if (strategy === 'hub') hubLayers(c, comp, layer, relations); else flowLayers(c, comp, layer, relations);
    for (const p of c.peers) {
      if (!comp.includes(p[0]!)) continue;
      const lo = Math.min(...p.map((l) => layer[l]!));
      for (const l of p) layer[l] = lo;
    }
    // Below what stands above it, and level with its row. Without a cycle in `Order` each pass settles one more step of the
    // longest chain, so `k` passes are enough.
    for (let pass = 0, moved = true; moved && pass < k; pass++) {
      moved = false;
      const down = (l: number, to: number) => { if (layer[l]! < to) { layer[l] = to; moved = true; } };
      for (const row of relations.level) if (comp.includes(row[0]!)) { const to = Math.max(...row.map(l => layer[l]!)); for (const l of row) down(l, to); }
      for (const [a, b] of relations.over) if (comp.includes(a)) down(b, layer[a]! + 1);
    }
    const mn = Math.min(...comp.map((l) => layer[l]!));
    for (const l of comp) {
      const r = layer[l]! - mn;
      while (rows.length <= r) rows.push([]);
      rows[r]!.push(l);
    }
  }
  orderRows(c, rows);
  if (order) shortenRows(c, rows);

  const { len, target } = lengths(m, ci, rowsAlongX, g);
  let out = wrap(rows.filter((r) => r.length), len, target);
  if (reverse) out.reverse();
  if (isolated.length) out = out.concat(wrap([isolated], len, target));
  return out;
}

/** The length of a row, and the length from which it is wrapped. */
export function lengths(m: Model, ci: number, rowsAlongX: boolean, g: Geometry) {
  const c = m.containers[ci]!, k = c.members.length;
  const ea = (l: number) => (rowsAlongX ? g.w : g.h)[c.members[l]!]! + 2 * m.margin[c.members[l]!]!;
  const eb = (l: number) => (rowsAlongX ? g.h : g.w)[c.members[l]!]! + 2 * m.margin[c.members[l]!]!;
  let area = 0;
  let widest = 0;
  for (let l = 0; l < k; l++) { area += (ea(l) + GAP) * (eb(l) + GAP); widest = Math.max(widest, ea(l)); }
  const asp = m.net.aspect && m.net.aspect > 0 ? m.net.aspect : DEFAULT_ASPECT;
  const target = Math.max(widest, (rowsAlongX ? Math.sqrt(area * asp) : Math.sqrt(area / asp)) * WRAP_SLACK);
  const len = (r: number[]) => r.reduce((s, l) => s + ea(l) + GAP, -GAP);
  return { len, target };
}

/** Builds initial slots for all containers, children first so group sizes are known. */
export function initialSlots(m: Model, strategy: Strategy, rowsAlongX: boolean, reverse: boolean): Slots {
  const slots: Slots = m.containers.map(() => []);
  const g = newGeometry(m);
  for (const ci of m.postOrder) {
    slots[ci] = initContainer(m, ci, strategy, rowsAlongX, reverse, g);
    const gi = m.containers[ci]!.group;
    if (gi >= 0) {
      // Measure this group with its own content so the parent can wrap correctly.
      layout(m, slots, rowsAlongX, g);
    }
  }
  return slots;
}
