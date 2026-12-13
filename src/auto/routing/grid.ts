/** Orthogonal routing grid with static obstacles, pin trunks and wire occupancy. */
import type { Rect } from '../types.js';

/** Directions: 0 east (+x), 1 west (-x), 2 south (+y), 3 north (-y). Opposite is d ^ 1. */
export const EAST = 0;
export const WEST = 1;
export const SOUTH = 2;
export const NORTH = 3;

/** First index whose value is >= v. */
export function lowerBound(a: readonly number[], v: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((a[mid] as number) < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** First index whose value is > v. */
export function upperBound(a: readonly number[], v: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((a[mid] as number) <= v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Sorted unique coordinates with gaps filled by tracks about `pitch` apart. */
export function axis(values: number[], pitch: number): number[] {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const unique: number[] = [];
  for (const v of sorted) {
    const last = unique[unique.length - 1];
    if (last === undefined || v - last > 1e-6) unique.push(v);
  }
  const out: number[] = [];
  for (let k = 0; k < unique.length; k++) {
    const a = unique[k] as number;
    out.push(a);
    const b = unique[k + 1];
    if (b === undefined) continue;
    const gap = b - a;
    if (gap > pitch * 1.25) {
      const n = Math.round(gap / pitch) - 1;
      for (let t = 1; t <= n; t++) out.push(a + (gap * t) / (n + 1));
    }
  }
  return out;
}

export class Grid {
  readonly nx: number;
  readonly ny: number;
  /** Number of horizontal edges. Vertical edges follow them in every edge array. */
  readonly hCount: number;
  readonly edgeCount: number;
  readonly nodeCount: number;
  /** Static obstacle on the edge. */
  readonly block: Uint8Array;
  /** Static extra cost, for example a frame crossing. */
  readonly extra: Float32Array;
  /** Congestion history: grows where searches met conflicts, so retries spread out. */
  readonly history: Float32Array;
  /** Pin trunks: up to two owning pins per edge, -1 if none. */
  readonly trunkA: Int32Array;
  readonly trunkB: Int32Array;
  readonly trunkNodeA: Int32Array;
  readonly trunkNodeB: Int32Array;
  /** Per node: outward direction of the lanes in trunkNodeA and trunkNodeB. */
  readonly laneDir: Uint8Array;
  readonly laneDirB: Uint8Array;
  /** Wire that exclusively uses a non-trunk edge, -1 if free. */
  readonly use: Int32Array;
  /** Count of wires on a near-parallel edge closer than the minimum separation. */
  readonly near: Uint16Array;
  /** Count of label boxes covering the edge, and the last owner. */
  readonly lab: Uint16Array;
  readonly labOwner: Int32Array;
  /** Per node and direction: number of wires using the edge that leaves the node that way. */
  readonly dirUse: Uint16Array;
  /** Per wire: 1 if no other wire may displace it. */
  pinned: Uint8Array = new Uint8Array(0);
  /** Per node: foreign wires that cross a pin trunk at this node. */
  readonly cross: Uint16Array;

  constructor(readonly xs: number[], readonly ys: number[]) {
    this.nx = xs.length;
    this.ny = ys.length;
    this.hCount = Math.max(0, this.nx - 1) * this.ny;
    this.edgeCount = this.hCount + this.nx * Math.max(0, this.ny - 1);
    this.nodeCount = this.nx * this.ny;
    const e = this.edgeCount;
    this.block = new Uint8Array(e);
    this.extra = new Float32Array(e);
    this.history = new Float32Array(e);
    this.trunkA = new Int32Array(e).fill(-1);
    this.trunkB = new Int32Array(e).fill(-1);
    this.use = new Int32Array(e).fill(-1);
    this.near = new Uint16Array(e);
    this.lab = new Uint16Array(e);
    this.labOwner = new Int32Array(e).fill(-1);
    this.trunkNodeA = new Int32Array(this.nodeCount).fill(-1);
    this.trunkNodeB = new Int32Array(this.nodeCount).fill(-1);
    this.laneDir = new Uint8Array(this.nodeCount);
    this.laneDirB = new Uint8Array(this.nodeCount);
    this.dirUse = new Uint16Array(this.nodeCount * 4);
    this.cross = new Uint16Array(this.nodeCount);
  }

  node(i: number, j: number): number { return j * this.nx + i; }
  ix(n: number): number { return n % this.nx; }
  jy(n: number): number { return Math.floor(n / this.nx); }
  x(n: number): number { return this.xs[n % this.nx] as number; }
  y(n: number): number { return this.ys[Math.floor(n / this.nx)] as number; }

  /** Edge leaving node n in direction d, or -1 at the grid border. */
  edge(n: number, d: number): number {
    const i = n % this.nx;
    const j = (n - i) / this.nx;
    switch (d) {
      case EAST: return i < this.nx - 1 ? j * (this.nx - 1) + i : -1;
      case WEST: return i > 0 ? j * (this.nx - 1) + i - 1 : -1;
      case SOUTH: return j < this.ny - 1 ? this.hCount + j * this.nx + i : -1;
      default: return j > 0 ? this.hCount + (j - 1) * this.nx + i : -1;
    }
  }

  step(n: number, d: number): number {
    switch (d) {
      case EAST: return n + 1;
      case WEST: return n - 1;
      case SOUTH: return n + this.nx;
      default: return n - this.nx;
    }
  }

  /** Lower or left node of an edge. */
  edgeStart(e: number): number {
    if (e < this.hCount) {
      const w = this.nx - 1;
      const j = Math.floor(e / w);
      return j * this.nx + (e - j * w);
    }
    return e - this.hCount;
  }

  isHorizontal(e: number): boolean { return e < this.hCount; }

  edgeLength(e: number): number {
    const a = this.edgeStart(e);
    if (e < this.hCount) return (this.xs[(a % this.nx) + 1] as number) - this.x(a);
    return (this.ys[Math.floor(a / this.nx) + 1] as number) - this.y(a);
  }

  /** Edges whose segment meets the rectangle. Open excludes touching borders. */
  forEdgesIn(r: Rect, open: boolean, fn: (e: number) => void): void {
    const { xs, ys, nx } = this;
    const x0 = r.x;
    const x1 = r.x + r.w;
    const y0 = r.y;
    const y1 = r.y + r.h;
    const jLo = open ? upperBound(ys, y0) : lowerBound(ys, y0);
    const jHi = open ? lowerBound(ys, y1) : upperBound(ys, y1);
    const iLo = open ? upperBound(xs, x0) : lowerBound(xs, x0);
    const iHi = open ? lowerBound(xs, x1) : upperBound(xs, x1);
    // Horizontal edges on lines inside the y range, whose x span overlaps.
    const hiStart = Math.max(0, iLo - 1);
    const hiEnd = Math.min(nx - 2, iHi);
    for (let j = jLo; j < jHi; j++) {
      for (let i = hiStart; i <= hiEnd; i++) {
        const a = xs[i] as number;
        const b = xs[i + 1] as number;
        if (open ? a < x1 && b > x0 : a <= x1 && b >= x0) fn(j * (nx - 1) + i);
      }
    }
    // Vertical edges on lines inside the x range, whose y span overlaps.
    const vjStart = Math.max(0, jLo - 1);
    const vjEnd = Math.min(this.ny - 2, jHi);
    for (let i = iLo; i < iHi; i++) {
      for (let j = vjStart; j <= vjEnd; j++) {
        const a = ys[j] as number;
        const b = ys[j + 1] as number;
        if (open ? a < y1 && b > y0 : a <= y1 && b >= y0) fn(this.hCount + j * nx + i);
      }
    }
  }

  /** Parallel edges on neighbouring lines closer than sep to edge e. */
  forNearEdges(e: number, sep: number, fn: (f: number) => void): void {
    const a = this.edgeStart(e);
    const i = a % this.nx;
    const j = Math.floor(a / this.nx);
    if (e < this.hCount) {
      const y = this.ys[j] as number;
      for (let k = j - 1; k >= 0 && y - (this.ys[k] as number) < sep; k--) fn(k * (this.nx - 1) + i);
      for (let k = j + 1; k < this.ny && (this.ys[k] as number) - y < sep; k++) fn(k * (this.nx - 1) + i);
    } else {
      const x = this.xs[i] as number;
      for (let k = i - 1; k >= 0 && x - (this.xs[k] as number) < sep; k--) fn(this.hCount + j * this.nx + k);
      for (let k = i + 1; k < this.nx && (this.xs[k] as number) - x < sep; k++) fn(this.hCount + j * this.nx + k);
    }
  }

  isTrunkOf(e: number, pa: number, pb: number): boolean {
    const a = this.trunkA[e] as number;
    const b = this.trunkB[e] as number;
    return a === pa || a === pb || (b >= 0 && (b === pa || b === pb));
  }

  isTrunk(e: number): boolean { return (this.trunkA[e] as number) >= 0; }

  isTrunkNodeOf(n: number, pa: number, pb: number): boolean {
    const a = this.trunkNodeA[n] as number;
    const b = this.trunkNodeB[n] as number;
    return a === pa || a === pb || (b >= 0 && (b === pa || b === pb));
  }

  addTrunkEdge(e: number, pin: number): void {
    const a = this.trunkA[e] as number;
    if (a === pin || this.trunkB[e] === pin) return;
    if (a < 0) this.trunkA[e] = pin;
    else this.trunkB[e] = pin;
  }

  addTrunkNode(n: number, pin: number, dir: number): void {
    const a = this.trunkNodeA[n] as number;
    if (a === pin || this.trunkNodeB[n] === pin) return;
    if (a < 0) {
      this.trunkNodeA[n] = pin;
      this.laneDir[n] = dir;
    } else {
      this.trunkNodeB[n] = pin;
      this.laneDirB[n] = dir;
    }
  }

  removeTrunkEdge(e: number, pin: number): void {
    if (this.trunkA[e] === pin) {
      this.trunkA[e] = this.trunkB[e] as number;
      this.trunkB[e] = -1;
    } else if (this.trunkB[e] === pin) {
      this.trunkB[e] = -1;
    }
  }

  removeTrunkNode(n: number, pin: number): void {
    if (this.trunkNodeA[n] === pin) {
      this.trunkNodeA[n] = this.trunkNodeB[n] as number;
      this.laneDir[n] = this.laneDirB[n] as number;
      this.trunkNodeB[n] = -1;
    } else if (this.trunkNodeB[n] === pin) {
      this.trunkNodeB[n] = -1;
    }
  }

  nodeLoad(n: number): number {
    const b = n * 4;
    return (this.dirUse[b] as number) + (this.dirUse[b + 1] as number) + (this.dirUse[b + 2] as number) + (this.dirUse[b + 3] as number);
  }

  /** Nearest node index for a point, assuming the coordinates exist in the axes. */
  nodeAt(x: number, y: number): number {
    const i = nearest(this.xs, x);
    const j = nearest(this.ys, y);
    return this.node(i, j);
  }
}

function nearest(a: readonly number[], v: number): number {
  const k = lowerBound(a, v);
  if (k >= a.length) return a.length - 1;
  if (k > 0 && v - (a[k - 1] as number) < (a[k] as number) - v) return k - 1;
  return k;
}
