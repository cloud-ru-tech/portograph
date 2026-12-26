/** Bounded A* search for one wire on the routing grid. */
import type { Grid } from './grid.js';

export interface Costs {
  bend: number;
  cross: number;
  /** Extra cost to pass over another cable's lane, which would take away its bend points. */
  lane: number;
  /** Cost to break an occupancy rule in a soft search, used to find blocking wires. */
  conflict: number;
}

export interface Endpoints {
  wire: number;
  pinA: number;
  pinB: number;
  start: number;
  goal: number;
  /** First move direction at the start. */
  exitDir: number;
  /** Last move direction into the goal. */
  enterDir: number;
  /** Boxes that the wire may not enter, in tracks: the frames of its own outward ends. A move is
   * refused when it lies between the outer tracks of a box on both axes; a move on an outer track
   * runs beside the frame. Absent on a wire with no such end. */
  holes?: readonly Window[];
}

export interface Window { i0: number; i1: number; j0: number; j1: number }

export interface Path {
  nodes: number[];
  edges: number[];
  /** Edges and nodes where a soft search broke an occupancy rule. */
  conflictEdges: number[];
  conflictNodes: number[];
}

export class Heap {
  private keys = new Float64Array(1024);
  private vals = new Int32Array(1024);
  size = 0;
  clear(): void { this.size = 0; }
  push(k: number, v: number): void {
    if (this.size === this.keys.length) {
      const nk = new Float64Array(this.size * 2);
      nk.set(this.keys);
      this.keys = nk;
      const nv = new Int32Array(this.size * 2);
      nv.set(this.vals);
      this.vals = nv;
    }
    let i = this.size++;
    const keys = this.keys;
    const vals = this.vals;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if ((keys[p] as number) <= k) break;
      keys[i] = keys[p] as number;
      vals[i] = vals[p] as number;
      i = p;
    }
    keys[i] = k;
    vals[i] = v;
  }
  /** Removes the minimum and returns its value. */
  pop(): number {
    const keys = this.keys;
    const vals = this.vals;
    const top = vals[0] as number;
    const n = --this.size;
    if (n > 0) {
      const k = keys[n] as number;
      const v = vals[n] as number;
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && (keys[c + 1] as number) < (keys[c] as number)) c++;
        if ((keys[c] as number) >= k) break;
        keys[i] = keys[c] as number;
        vals[i] = vals[c] as number;
        i = c;
      }
      keys[i] = k;
      vals[i] = v;
    }
    return top;
  }
  topKey(): number { return this.keys[0] as number; }
}

/** Reusable search state sized for one grid. */
export class Searcher {
  private readonly g: Float32Array;
  private readonly parent: Int32Array;
  /** 2 * round marks a state as seen in this search, 2 * round + 1 as closed. */
  private readonly stamp: Uint32Array;
  private readonly flag: Uint8Array;
  private round = 0;
  private readonly heap = new Heap();
  /** Total state expansions over the life of this searcher. */
  expansions = 0;
  /** True when the last search stopped at its expansion limit. */
  truncated = false;
  /** Relaxations of open states that the lower bound rejected before the
   * occupancy tests, over the life of this searcher. No limit reads it. */
  pruned = 0;

  constructor(private readonly grid: Grid, private readonly costs: Costs, private readonly weight: number) {
    // The lower bound in `find` needs every charge after the edge cost to be
    // nonnegative. A negative or NaN charge would make it inexact: refuse it.
    if (!(costs.bend >= 0 && costs.cross >= 0 && costs.lane >= 0 && costs.conflict >= 0)) {
      throw new Error('Searcher: bend, cross, lane and conflict costs must be nonnegative');
    }
    const states = grid.nodeCount * 4;
    this.g = new Float32Array(states);
    this.parent = new Int32Array(states);
    this.stamp = new Uint32Array(states);
    this.flag = new Uint8Array(states);
  }

  /**
   * Weighted A* from start to goal within the window, expanding at most `limit` states.
   * In soft mode occupancy rules become costs. Returns null if no path was found.
   */
  find(ep: Endpoints, win: Window, soft: boolean, limit: number): Path | null {
    const grid = this.grid;
    const { bend, cross, lane, conflict } = this.costs;
    const { g, parent, stamp, flag, heap } = this;
    this.round++;
    if (this.round >= 0x7ffffffe) {
      stamp.fill(0);
      this.round = 1;
    }
    const open = this.round * 2;
    const done = open + 1;
    heap.clear();
    const gx = grid.x(ep.goal);
    const gy = grid.y(ep.goal);
    const w = this.weight;
    const h = (n: number) => w * (Math.abs(grid.x(n) - gx) + Math.abs(grid.y(n) - gy));
    const s0 = ep.start * 4 + ep.exitDir;
    g[s0] = 0;
    parent[s0] = -1;
    stamp[s0] = open;
    flag[s0] = 0;
    heap.push(h(ep.start), s0);
    const { pinA, pinB } = ep;
    let found = -1;
    let budget = limit;
    this.truncated = false;
    while (heap.size > 0) {
      const s = heap.pop();
      if (stamp[s] === done) continue;
      stamp[s] = done;
      if (--budget < 0) {
        this.truncated = true;
        break;
      }
      this.expansions++;
      const n = s >> 2;
      const d = s & 3;
      if (n === ep.goal) {
        if (d === ep.enterDir && s !== s0) { found = s; break; }
        continue;
      }
      const atStart = s === s0;
      const gs = g[s] as number;
      const nOwnTrunk = grid.isTrunkNodeOf(n, pinA, pinB);
      for (let d2 = 0; d2 < 4; d2++) {
        if (d2 === (d ^ 1)) continue;
        if (atStart && d2 !== ep.exitDir) continue;
        const e = grid.edge(n, d2);
        if (e < 0) continue;
        const v = grid.step(n, d2);
        const vi = v % grid.nx;
        const vj = (v - vi) / grid.nx;
        if (vi < win.i0 || vi > win.i1 || vj < win.j0 || vj > win.j1) continue;
        if (ep.holes) {
          const ui = n % grid.nx, uj = (n - ui) / grid.nx;
          if (ep.holes.some(r => d2 < 2 ? vj > r.j0 && vj < r.j1 && Math.min(ui, vi) >= r.i0 && Math.max(ui, vi) <= r.i1
            : vi > r.i0 && vi < r.i1 && Math.min(uj, vj) >= r.j0 && Math.max(uj, vj) <= r.j1)) continue;
        }
        const s2 = v * 4 + d2;
        const st = stamp[s2];
        // A closed state never reopens (the old test at the end skipped it too,
        // and the tests between read only). An open state is skipped when even
        // the edge cost cannot beat its recorded cost: every later charge (bend,
        // cross, lane, conflict) is nonnegative, and rounded addition is
        // monotone, so gs + c0 >= g implies gs + c >= g for the final c. Both
        // sides are the same doubles as in the final test (g holds a Float32
        // read as a double), so an equal cost is skipped as before and the
        // first predecessor stays.
        if (st === done) continue;
        let c = grid.edgeLength(e) + (grid.extra[e] as number) + (grid.history[e] as number);
        if (st === open && gs + c >= (g[s2] as number)) {
          this.pruned++;
          continue;
        }
        let violated = 0;
        // Edge usability.
        if (grid.isTrunk(e)) {
          if (!grid.isTrunkOf(e, pinA, pinB)) continue;
        } else {
          if (grid.block[e]) continue;
          const u = grid.use[e] as number;
          if (u !== -1 || (grid.near[e] as number) > 0 || (grid.lab[e] as number) > 0) {
            if (!soft || (u >= 0 && grid.pinned[u] === 1)) continue;
            c += conflict;
            violated |= 1;
          }
        }
        // Bend rule at n.
        if (d2 !== d && !atStart) {
          c += bend;
          const ok = nOwnTrunk ? grid.cross[n] === 0 : grid.nodeLoad(n) === 0;
          if (!ok) {
            if (!soft) continue;
            c += conflict;
            violated |= 2;
          }
        }
        // Crossing rule at v.
        if (v === ep.goal) {
          if (d2 !== ep.enterDir) continue;
        } else if (grid.trunkNodeA[v] !== -1 && !grid.isTrunkNodeOf(v, pinA, pinB)) {
          // Another cable's lane: cross it only at right angles and away from its bends.
          if (d2 === grid.laneDir[v] || d2 === ((grid.laneDir[v] as number) ^ 1)) continue;
          c += lane;
          if (grid.nodeLoad(v) > 0) {
            const b = v * 4;
            const p = d2 < 2 ? 2 : 0;
            const ok = (grid.dirUse[b + d2] as number) + (grid.dirUse[b + (d2 ^ 1)] as number) === 0 &&
              (grid.dirUse[b + p] as number) > 0 && (grid.dirUse[b + p + 1] as number) > 0;
            if (!ok) {
              if (!soft) continue;
              c += conflict;
              violated |= 4;
            }
          }
        } else if (!grid.isTrunkNodeOf(v, pinA, pinB) && grid.nodeLoad(v) > 0) {
          const b = v * 4;
          const along = (grid.dirUse[b + d2] as number) + (grid.dirUse[b + (d2 ^ 1)] as number);
          const p = d2 < 2 ? 2 : 0;
          const perpOk = (grid.dirUse[b + p] as number) > 0 && (grid.dirUse[b + p + 1] as number) > 0;
          if (along > 0 || !perpOk) {
            if (!soft) continue;
            c += conflict;
            violated |= 4;
          } else {
            c += cross;
          }
        }
        const ng = gs + c;
        if (st === open && ng >= (g[s2] as number)) continue;
        stamp[s2] = open;
        g[s2] = ng;
        parent[s2] = s;
        flag[s2] = violated;
        heap.push(ng + h(v), s2);
      }
    }
    if (found < 0) return null;
    const states: number[] = [];
    for (let s = found; s !== -1; s = parent[s] as number) states.push(s);
    states.reverse();
    const nodes: number[] = [];
    const edges: number[] = [];
    const conflictEdges: number[] = [];
    const conflictNodes: number[] = [];
    for (let k = 0; k < states.length; k++) {
      const s = states[k] as number;
      const n = s >> 2;
      nodes.push(n);
      if (k === 0) continue;
      const prev = (states[k - 1] as number) >> 2;
      const e = grid.edge(prev, s & 3);
      edges.push(e);
      const f = flag[s] as number;
      if (f & 1) conflictEdges.push(e);
      if (f & 2) conflictNodes.push(prev);
      if (f & 4) conflictNodes.push(n);
    }
    return { nodes, edges, conflictEdges, conflictNodes };
  }
}
