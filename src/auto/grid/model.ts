/** Indexed view of a Network for grid search. Items are numbered in input order. */
import { roomOfFrame } from '../rooms.js';
import type { Network, Rooms } from '../types.js';

/** Aggregated connection between two distinct items (all parallel cables merged). */
export interface Edge {
  u: number;
  v: number;
  /** The weight of the pair in the placement cost: its cables, and one more when the two items are neighbours through
   * a port (`Network.pull`). */
  m: number;
  /** The cables alone: what a gutter must hold. A pair of neighbours is no cable and is not in this count. */
  cables: number;
  /** Primary cable count. */
  prim: number;
  /** Cables u→v minus cables v→u. */
  dir: number;
  labelW: number;
  labelH: number;
  /** 1: u is an ancestor group of v, -1: v is an ancestor of u, 0: unrelated. */
  anc: -1 | 0 | 1;
}

/** Edge projected into the container that is the lowest common ancestor of its ends. */
export interface Intra {
  a: number; // local member index
  b: number;
  /** The weight, with the neighbours through a port (`Edge.m`). */
  m: number;
  /** The cables alone (`Edge.cables`): the tracks of a gutter count these. */
  cables: number;
  prim: number;
  dir: number; // >0: a→b
  labelW: number;
  labelH: number;
}

export interface Container {
  /** Item index of the group, -1 for the root. */
  group: number;
  /** Item indices of direct members, input order. */
  members: number[];
  local: Map<number, number>;
  intra: Intra[];
  /** Local adjacency: other local index and weight. */
  adj: { o: number; w: number }[][];
  /** Peer sets as local indices. */
  peers: number[][];
}

export interface Model {
  net: Network;
  n: number;
  ids: string[];
  isGroup: boolean[];
  parent: number[];
  /** Item followed by its ancestors, bottom-up. */
  chain: number[][];
  w: number[];
  h: number[];
  margin: number[];
  titleW: number[];
  titleH: number[];
  /** The groups with their title at the bottom. */
  titleLow: boolean[];
  /** The inner room of each group by side (`Network.room`). Absent for a node and for a frame that needs none. */
  room: (Rooms[string] | undefined)[];
  containers: Container[];
  /** Container index per group item, -1 for nodes. */
  contOf: number[];
  /** Container index that holds the item. */
  memberOf: number[];
  /** Container indices, children before parents. */
  postOrder: number[];
  edges: Edge[];
  /** True if the item or a descendant has any cable. */
  linked: boolean[];
  /** Total cable count touching the item or its descendants. */
  degree: number[];
  /** Consecutive peer pairs (item indices). */
  peerPairs: [number, number][];
}

/** How strongly the links of a pair pull its two ends toward each other. */
export const pull = (e: Pick<Edge, 'm' | 'prim'>) => e.m + 3 * e.prim;

const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

export function buildModel(net: Network): Model {
  const ids: string[] = [];
  const index = new Map<string, number>();
  const src = [];
  for (const it of net.items) {
    if (index.has(it.id)) continue;
    index.set(it.id, ids.length);
    ids.push(it.id);
    src.push(it);
  }
  const n = ids.length;
  const isGroup = src.map((i) => i.kind === 'group');
  const parent = src.map((i) => {
    const p = i.parent === undefined ? undefined : index.get(i.parent);
    return p !== undefined && isGroup[p] ? p : -1;
  });
  // Break parent cycles deterministically.
  for (let i = 0; i < n; i++) {
    const seen = new Set<number>([i]);
    let p = parent[i]!;
    while (p >= 0) {
      if (seen.has(p)) { parent[i] = -1; break; }
      seen.add(p);
      p = parent[p]!;
    }
  }
  const chain: number[][] = [];
  for (let i = 0; i < n; i++) {
    const c = [i];
    for (let p = parent[i]!; p >= 0; p = parent[p]!) c.push(p);
    chain.push(c);
  }
  const w = src.map((i) => Math.max(0, num(i.w)));
  const h = src.map((i) => Math.max(0, num(i.h)));
  const margin = src.map((i) => Math.max(0, num(i.margin)));
  const titleW = src.map((i) => Math.max(0, num(i.title?.w)));
  const titleH = src.map((i) => Math.max(0, num(i.title?.h)));
  const titleLow = src.map((i) => i.titleSide === 'bottom');
  const room = src.map((i) => i.kind === 'group' ? roomOfFrame(net.room, i.id) : undefined);

  const containers: Container[] = [];
  const contOf = new Array<number>(n).fill(-1);
  const mk = (group: number): Container => ({ group, members: [], local: new Map(), intra: [], adj: [], peers: [] });
  containers.push(mk(-1));
  for (let i = 0; i < n; i++) if (isGroup[i]) { contOf[i] = containers.length; containers.push(mk(i)); }
  const memberOf = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    const ci = parent[i]! < 0 ? 0 : contOf[parent[i]!]!;
    memberOf[i] = ci;
    const c = containers[ci]!;
    c.local.set(i, c.members.length);
    c.members.push(i);
    c.adj.push([]);
  }
  const depthOfCont = containers.map((c) => (c.group < 0 ? 0 : chain[c.group]!.length));
  const postOrder = containers.map((_, k) => k).sort((a, b) => depthOfCont[b]! - depthOfCont[a]! || a - b);

  // Pins and cables.
  const pinOwner = new Map<string, number>();
  for (const p of net.pins) {
    const o = index.get(p.owner);
    if (o !== undefined && !pinOwner.has(p.id)) pinOwner.set(p.id, o);
  }
  const linked = new Array<boolean>(n).fill(false);
  const degree = new Array<number>(n).fill(0);
  const byKey = new Map<number, Edge>();
  const edges: Edge[] = [];
  const edgeOf = (a: number, b: number): Edge => {
    const u = Math.min(a, b);
    const v = Math.max(a, b);
    const key = u * n + v;
    let e = byKey.get(key);
    if (!e) {
      const anc: -1 | 0 | 1 = chain[v]!.includes(u) ? 1 : chain[u]!.includes(v) ? -1 : 0;
      e = { u, v, m: 0, cables: 0, prim: 0, dir: 0, labelW: 0, labelH: 0, anc };
      byKey.set(key, e);
      edges.push(e);
    }
    return e;
  };
  for (const l of net.links) {
    const a = pinOwner.get(l.from);
    const b = pinOwner.get(l.to);
    if (a === undefined || b === undefined) continue;
    for (const x of new Set([...chain[a]!, ...chain[b]!])) { linked[x] = true; degree[x]! += 1; }
    if (a === b) continue; // loop: stays on one item
    const e = edgeOf(a, b);
    const u = e.u;
    e.m += 1;
    e.cables += 1;
    if (l.primary) e.prim += 1;
    e.dir += a === u ? 1 : -1;
    if (l.label) { e.labelW = Math.max(e.labelW, num(l.label.w)); e.labelH = Math.max(e.labelH, num(l.label.h)); }
  }
  // The neighbours through a port (`Network.pull`): each pair pulls like one more cable between the two items. It is
  // no cable, so it has no direction and no label, and the cable counts of the items and of the pair stay. The two
  // ids of a pair can stand either way: `edgeOf` orders them.
  for (const [p, q] of net.pull ?? []) {
    const a = index.get(p), b = index.get(q);
    if (a !== undefined && b !== undefined && a !== b) edgeOf(a, b).m += 1;
  }

  // Project unrelated edges into the lowest common container.
  for (const e of edges) {
    if (e.anc !== 0) continue;
    const cu = chain[e.u]!;
    const cv = new Set(chain[e.v]!);
    let lca = -1;
    for (const x of cu) if (x !== e.u && cv.has(x)) { lca = x; break; }
    const lift = (c: number[]): number => c.find((x) => parent[x] === lca)!;
    const lu = lift(cu);
    const lv = lift(chain[e.v]!);
    const ci = lca < 0 ? 0 : contOf[lca]!;
    const c = containers[ci]!;
    const a = c.local.get(lu)!;
    const b = c.local.get(lv)!;
    const sgn = e.dir;
    let t = c.intra.find((q) => (q.a === a && q.b === b) || (q.a === b && q.b === a));
    if (!t) { t = { a, b, m: 0, cables: 0, prim: 0, dir: 0, labelW: 0, labelH: 0 }; c.intra.push(t); }
    t.m += e.m;
    t.cables += e.cables;
    t.prim += e.prim;
    t.dir += t.a === a ? sgn : -sgn;
    t.labelW = Math.max(t.labelW, e.labelW);
    t.labelH = Math.max(t.labelH, e.labelH);
  }
  for (const c of containers) {
    for (const t of c.intra) {
      const wgt = pull(t);
      c.adj[t.a]!.push({ o: t.b, w: wgt });
      c.adj[t.b]!.push({ o: t.a, w: wgt });
    }
  }

  const peerPairs: [number, number][] = [];
  for (const list of net.peers ?? []) {
    const xs = [...new Set(list.map((id) => index.get(id)).filter((x): x is number => x !== undefined))];
    for (let k = 1; k < xs.length; k++) peerPairs.push([xs[k - 1]!, xs[k]!]);
    const byCont = new Map<number, number[]>();
    for (const x of xs) {
      const ci = memberOf[x]!;
      const arr = byCont.get(ci) ?? [];
      arr.push(containers[ci]!.local.get(x)!);
      byCont.set(ci, arr);
    }
    for (const [ci, arr] of byCont) if (arr.length > 1) containers[ci]!.peers.push(arr);
  }

  return { net, n, ids, isGroup, parent, chain, w, h, margin, titleW, titleH, titleLow, room, containers, contOf, memberOf, postOrder, edges, linked, degree, peerPairs };
}
