/** Initial discrete slots: layered rows per container, then wrapped to the aspect preference. */
import { GAP, newGeometry, layout, type Geometry, type Slots } from './layout.js';
import type { Container, Model } from './model.js';

export type Strategy = 'flow' | 'hub';

const DEFAULT_ASPECT = 1.5;
const WRAP_SLACK = 2;

function components(c: Container): number[][] {
  const k = c.members.length;
  const parent = c.members.map((_, i) => i);
  const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]!]!; x = parent[x]!; } return x; };
  const join = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb); };
  for (const t of c.intra) join(t.a, t.b);
  for (const p of c.peers) for (let i = 1; i < p.length; i++) join(p[0]!, p[i]!);
  const by = new Map<number, number[]>();
  for (let i = 0; i < k; i++) { const r = find(i); const a = by.get(r) ?? []; a.push(i); by.set(r, a); }
  return [...by.values()].sort((a, b) => b.length - a.length || a[0]! - b[0]!);
}

function weightedDegree(c: Container, l: number): number {
  return c.adj[l]!.reduce((s, q) => s + q.w, 0);
}

function hubLayers(c: Container, comp: number[], layer: number[]): void {
  let root = comp[0]!;
  for (const l of comp) if (weightedDegree(c, l) > weightedDegree(c, root)) root = l;
  layer[root] = 0;
  const q = [root];
  for (let h = 0; h < q.length; h++) {
    const x = q[h]!;
    const nb = [...c.adj[x]!].sort((a, b) => b.w - a.w || a.o - b.o);
    for (const { o } of nb) if (layer[o]! < 0) { layer[o] = layer[x]! + 1; q.push(o); }
  }
}

function flowLayers(c: Container, comp: number[], layer: number[]): void {
  const inComp = new Set(comp);
  const out = new Map<number, number[]>();
  const indeg = new Map<number, number>();
  for (const l of comp) { out.set(l, []); indeg.set(l, 0); }
  for (const t of c.intra) {
    if (!inComp.has(t.a)) continue;
    const [s, d] = t.dir >= 0 ? [t.a, t.b] : [t.b, t.a];
    out.get(s)!.push(d);
  }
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

function orderRows(c: Container, rows: number[][]): void {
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

function wrap(rows: number[][], len: (r: number[]) => number, target: number): number[][] {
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

function initContainer(m: Model, ci: number, strategy: Strategy, rowsAlongX: boolean, reverse: boolean, g: Geometry): number[][] {
  const c = m.containers[ci]!;
  const k = c.members.length;
  if (k === 0) return [];
  const layer = new Array<number>(k).fill(-1);
  const isolated: number[] = [];
  const rows: number[][] = [];
  for (const comp of components(c)) {
    if (comp.length === 1 && !m.linked[c.members[comp[0]!]!]) { isolated.push(comp[0]!); continue; }
    if (strategy === 'hub') hubLayers(c, comp, layer); else flowLayers(c, comp, layer);
    for (const p of c.peers) {
      if (!comp.includes(p[0]!)) continue;
      const lo = Math.min(...p.map((l) => layer[l]!));
      for (const l of p) layer[l] = lo;
    }
    const mn = Math.min(...comp.map((l) => layer[l]!));
    for (const l of comp) {
      const r = layer[l]! - mn;
      while (rows.length <= r) rows.push([]);
      rows[r]!.push(l);
    }
  }
  orderRows(c, rows);

  const ea = (l: number) => (rowsAlongX ? g.w : g.h)[c.members[l]!]! + 2 * m.margin[c.members[l]!]!;
  const eb = (l: number) => (rowsAlongX ? g.h : g.w)[c.members[l]!]! + 2 * m.margin[c.members[l]!]!;
  let area = 0;
  let widest = 0;
  for (let l = 0; l < k; l++) { area += (ea(l) + GAP) * (eb(l) + GAP); widest = Math.max(widest, ea(l)); }
  const asp = m.net.aspect && m.net.aspect > 0 ? m.net.aspect : DEFAULT_ASPECT;
  const target = Math.max(widest, (rowsAlongX ? Math.sqrt(area * asp) : Math.sqrt(area / asp)) * WRAP_SLACK);
  const len = (r: number[]) => r.reduce((s, l) => s + ea(l) + GAP, -GAP);
  let out = wrap(rows.filter((r) => r.length), len, target);
  if (reverse) out.reverse();
  if (isolated.length) out = out.concat(wrap([isolated], len, target));
  return out;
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
