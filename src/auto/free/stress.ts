export interface Coords {
  x: Float64Array;
  y: Float64Array;
}

export interface DirectedEdgeWeight {
  from: number;
  to: number;
  weight: number;
}

/**
 * Fast unweighted all-pairs shortest paths via N breadth-first searches.
 * Complexity O(N * (N + E)): < 1ms for 100 nodes / 300 edges, bounded for large graphs.
 */
export function bfsAPSP(n: number, adj: number[][]): Float64Array[] {
  const INF = 1e9;
  const dist: Float64Array[] = Array.from({ length: n }, () => new Float64Array(n).fill(INF));
  const queue = new Int32Array(n);

  for (let s = 0; s < n; s++) {
    const row = dist[s]!;
    row[s] = 0;
    let head = 0;
    let tail = 0;
    queue[tail++] = s;
    while (head < tail) {
      const u = queue[head++]!;
      const nextD = row[u]! + 1;
      const neighbors = adj[u]!;
      for (let k = 0; k < neighbors.length; k++) {
        const v = neighbors[k]!;
        if (row[v]! > nextD) {
          row[v] = nextD;
          queue[tail++] = v;
        }
      }
    }
  }
  return dist;
}

/**
 * Deterministic Classical MDS via power iteration with deflation on B = -0.5 * J * D^2 * J.
 * For large graphs (n > 180), uses deterministic PivotMDS with k = 40 pivots to keep runtime bounded.
 */
export function classicalMDS(n: number, D: Float64Array[]): Coords {
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  if (n <= 1) return { x, y };
  if (n === 2) {
    const d01 = D[0]![1]!;
    x[0] = -d01 / 2;
    x[1] = d01 / 2;
    return { x, y };
  }

  if (n > 180) {
    return pivotMDS(n, D, 40);
  }

  const D2: Float64Array[] = Array.from({ length: n }, (_, i) => {
    const src = D[i]!;
    const r = new Float64Array(n);
    for (let j = 0; j < n; j++) {
      const v = src[j]!;
      r[j] = v * v;
    }
    return r;
  });

  const rowMean = new Float64Array(n);
  let grandMean = 0;
  for (let i = 0; i < n; i++) {
    const r = D2[i]!;
    let s = 0;
    for (let j = 0; j < n; j++) s += r[j]!;
    rowMean[i] = s / n;
    grandMean += s;
  }
  grandMean /= n * n;

  const B: Float64Array[] = Array.from({ length: n }, (_, i) => {
    const r = new Float64Array(n);
    const d2i = D2[i]!;
    const rmi = rowMean[i]!;
    for (let j = 0; j < n; j++) {
      r[j] = -0.5 * (d2i[j]! - rmi - rowMean[j]! + grandMean);
    }
    return r;
  });

  const powerIter = (prevVecs: Float64Array[], seedPhase: number): { vec: Float64Array; val: number } => {
    const v = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      v[i] = Math.cos(((i + 0.5) * Math.PI) / n + seedPhase) + 0.15 * Math.sin(i * 1.73 + seedPhase);
    }
    let eigenval = 0;
    const maxIter = n > 100 ? 45 : 70;
    for (let iter = 0; iter < maxIter; iter++) {
      let mean = 0;
      for (let i = 0; i < n; i++) mean += v[i]!;
      mean /= n;
      for (let i = 0; i < n; i++) v[i] = v[i]! - mean;

      for (const pv of prevVecs) {
        let dot = 0;
        for (let i = 0; i < n; i++) dot += v[i]! * pv[i]!;
        for (let i = 0; i < n; i++) v[i] = v[i]! - dot * pv[i]!;
      }

      let norm = 0;
      for (let i = 0; i < n; i++) norm += v[i]! * v[i]!;
      norm = Math.sqrt(norm);
      if (norm < 1e-10) return { vec: v, val: 0 };
      for (let i = 0; i < n; i++) v[i] = v[i]! / norm;

      const w = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const Bi = B[i]!;
        let s = 0;
        for (let j = 0; j < n; j++) s += Bi[j]! * v[j]!;
        w[i] = s;
      }

      eigenval = 0;
      for (let i = 0; i < n; i++) eigenval += v[i]! * w[i]!;

      let wnorm = 0;
      for (let i = 0; i < n; i++) wnorm += w[i]! * w[i]!;
      wnorm = Math.sqrt(wnorm);
      if (wnorm < 1e-10) break;
      for (let i = 0; i < n; i++) v[i] = w[i]! / wnorm;
    }
    return { vec: v, val: Math.max(0, eigenval) };
  };

  const e1 = powerIter([], 0.17);
  const e2 = powerIter([e1.vec], 1.43);
  const s1 = Math.sqrt(e1.val);
  const s2 = Math.sqrt(e2.val);
  for (let i = 0; i < n; i++) {
    x[i] = e1.vec[i]! * s1;
    y[i] = e2.vec[i]! * s2;
  }

  breakTwinSymmetry(n, D, x, y);
  return { x, y };
}

/** Fast O(k * n) PivotMDS for large graphs to enforce worst-case runtime bounds. */
function pivotMDS(n: number, D: Float64Array[], kMax: number): Coords {
  const k = Math.min(n, kMax);
  // Deterministic farthest-point pivot selection starting from vertex 0
  const pivots: number[] = [0];
  const minDist = new Float64Array(n).fill(Infinity);
  for (let step = 1; step < k; step++) {
    const last = pivots[pivots.length - 1]!;
    const row = D[last]!;
    let best = 0;
    let bestD = -1;
    for (let i = 0; i < n; i++) {
      if (row[i]! < minDist[i]!) minDist[i] = row[i]!;
      if (minDist[i]! > bestD) {
        bestD = minDist[i]!;
        best = i;
      }
    }
    pivots.push(best);
  }

  // Double-centered N x k matrix C
  const C: Float64Array[] = Array.from({ length: n }, () => new Float64Array(k));
  const rowM = new Float64Array(n);
  const colM = new Float64Array(k);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const di = D[i]!;
    let rs = 0;
    for (let p = 0; p < k; p++) {
      const v = di[pivots[p]!]!;
      const v2 = v * v;
      C[i]![p] = v2;
      rs += v2;
      colM[p] = colM[p]! + v2;
      total += v2;
    }
    rowM[i] = rs / k;
  }
  for (let p = 0; p < k; p++) colM[p] = colM[p]! / n;
  const grand = total / (n * k);
  for (let i = 0; i < n; i++) {
    const ci = C[i]!;
    const rm = rowM[i]!;
    for (let p = 0; p < k; p++) {
      ci[p] = -0.5 * (ci[p]! - rm - colM[p]! + grand);
    }
  }

  // Power iteration on k x k Gram matrix M = C^T * C
  const M: Float64Array[] = Array.from({ length: k }, () => new Float64Array(k));
  for (let p = 0; p < k; p++) {
    for (let q = p; q < k; q++) {
      let s = 0;
      for (let i = 0; i < n; i++) s += C[i]![p]! * C[i]![q]!;
      M[p]![q] = s;
      M[q]![p] = s;
    }
  }

  const powerK = (prev: Float64Array[], phase: number): Float64Array => {
    const v = new Float64Array(k);
    for (let p = 0; p < k; p++) v[p] = Math.cos(p * 1.1 + phase);
    for (let iter = 0; iter < 50; iter++) {
      for (const pv of prev) {
        let dot = 0;
        for (let p = 0; p < k; p++) dot += v[p]! * pv[p]!;
        for (let p = 0; p < k; p++) v[p] = v[p]! - dot * pv[p]!;
      }
      let norm = 0;
      for (let p = 0; p < k; p++) norm += v[p]! * v[p]!;
      norm = Math.sqrt(norm);
      if (norm < 1e-10) break;
      for (let p = 0; p < k; p++) v[p] = v[p]! / norm;
      const w = new Float64Array(k);
      for (let p = 0; p < k; p++) {
        let s = 0;
        for (let q = 0; q < k; q++) s += M[p]![q]! * v[q]!;
        w[p] = s;
      }
      let wn = 0;
      for (let p = 0; p < k; p++) wn += w[p]! * w[p]!;
      wn = Math.sqrt(wn);
      if (wn < 1e-10) break;
      for (let p = 0; p < k; p++) v[p] = w[p]! / wn;
    }
    return v;
  };

  const v1 = powerK([], 0.21);
  const v2 = powerK([v1], 1.57);
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const ci = C[i]!;
    let sx = 0;
    let sy = 0;
    for (let p = 0; p < k; p++) {
      sx += ci[p]! * v1[p]!;
      sy += ci[p]! * v2[p]!;
    }
    x[i] = sx;
    y[i] = sy;
  }

  // Rescale coordinates to match mean ideal distance scale
  let sumCoord = 0;
  let sumIdeal = 0;
  for (let p = 0; p < k; p++) {
    const a = pivots[p]!;
    for (let q = p + 1; q < k; q++) {
      const b = pivots[q]!;
      sumCoord += Math.hypot(x[a]! - x[b]!, y[a]! - y[b]!);
      sumIdeal += D[a]![b]!;
    }
  }
  const scale = sumCoord > 1e-6 ? sumIdeal / sumCoord : 1;
  for (let i = 0; i < n; i++) {
    x[i] = x[i]! * scale;
    y[i] = y[i]! * scale;
  }

  breakTwinSymmetry(n, D, x, y);
  return { x, y };
}

/**
 * Deterministic symmetry-break for exact structural twins (vertices with identical MDS coords).
 * If MDS already separated groups along X (e.g. bipartite partitions), spread twins along Y
 * (the perpendicular tangent axis) in index order so partitions unfold into facing frontiers!
 */
function breakTwinSymmetry(n: number, D: Float64Array[], x: Float64Array, y: Float64Array): void {
  // Measure global variance along X vs Y
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i++) {
    varX += x[i]! * x[i]!;
    varY += y[i]! * y[i]!;
  }
  const collapsedY = varX > 1e-2 && varY < varX * 0.08;
  const collapsedX = varY > 1e-2 && varX < varY * 0.08;

  const visited = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (visited[i]) continue;
    const twins: number[] = [i];
    for (let j = i + 1; j < n; j++) {
      if (!visited[j] && Math.hypot(x[i]! - x[j]!, y[i]! - y[j]!) < 1e-2) {
        twins.push(j);
      }
    }
    if (twins.length > 1) {
      for (const idx of twins) visited[idx] = 1;
      const d01 = D[twins[0]!]![twins[1]!]!;
      const step = Math.max(48, Math.min(220, d01 * 0.45));
      if (collapsedY) {
        twins.forEach((idx, k) => {
          const offset = (k - (twins.length - 1) / 2) * step;
          y[idx] = y[idx]! + offset;
        });
      } else if (collapsedX) {
        twins.forEach((idx, k) => {
          const offset = (k - (twins.length - 1) / 2) * step;
          x[idx] = x[idx]! + offset;
        });
      } else {
        const radius = Math.max(40, d01 * 0.28);
        twins.forEach((idx, k) => {
          const angle = (2 * Math.PI * k) / twins.length;
          x[idx] = x[idx]! + Math.cos(angle) * radius;
          y[idx] = y[idx]! + Math.sin(angle) * radius;
        });
      }
    }
  }
}

/**
 * Centrality-weighted radial initialization for ungrouped planar/hub graphs.
 * Places high-degree hub(s) at the center and evenly distributes peripheral vertices around the rim.
 */
export function radialHubInit(n: number, degrees: number[], unitLen: number): Coords {
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  if (n <= 1) return { x, y };
  if (n === 2) {
    x[0] = -unitLen / 2;
    x[1] = unitLen / 2;
    return { x, y };
  }

  let minD = Infinity;
  let maxD = -Infinity;
  for (let i = 0; i < n; i++) {
    const d = degrees[i]!;
    if (d < minD) minD = d;
    if (d > maxD) maxD = d;
  }

  const hubs: number[] = [];
  const rim: number[] = [];
  for (let i = 0; i < n; i++) {
    const central = maxD > minD ? (degrees[i]! - minD) / (maxD - minD) : 0;
    if (central > 0.7 && maxD >= 3) hubs.push(i);
    else rim.push(i);
  }

  const r0 = Math.max(unitLen * 0.9, rim.length * 28);
  hubs.forEach((idx, k) => {
    const a = (2 * Math.PI * k) / Math.max(1, hubs.length);
    const r = hubs.length > 1 ? unitLen * 0.35 : 0;
    x[idx] = r * Math.cos(a);
    y[idx] = r * Math.sin(a);
  });
  rim.forEach((idx, k) => {
    const a = (2 * Math.PI * k) / Math.max(1, rim.length) - Math.PI / 2 + Math.PI / Math.max(1, rim.length);
    x[idx] = r0 * Math.cos(a);
    y[idx] = r0 * Math.sin(a);
  });
  return { x, y };
}

/**
 * Directional depth-seeded continuous initialization (used by variant 1 for a clean directional alternative
 * to radial/MDS placement). Seeds primary axis from directed topological/BFS depth and spreads siblings
 * along the cross axis by barycenter.
 */
export function directionalInit(
  n: number,
  adj: number[][],
  dirEdges: DirectedEdgeWeight[],
  unitLen: number,
): Coords {
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  if (n <= 1) return { x, y };

  const inDeg = new Int32Array(n);
  const outAdj: number[][] = Array.from({ length: n }, () => []);
  for (const e of dirEdges) {
    if (e.from === e.to) continue;
    outAdj[e.from]!.push(e.to);
    inDeg[e.to] = inDeg[e.to]! + 1;
  }

  // Pick deterministic source root(s): zero in-degree vertices if acyclic-like, else highest-degree hub
  const roots: number[] = [];
  for (let i = 0; i < n; i++) {
    if (inDeg[i] === 0 && outAdj[i]!.length > 0) roots.push(i);
  }
  if (roots.length === 0) {
    let best = 0;
    let bestDeg = -1;
    for (let i = 0; i < n; i++) {
      const d = adj[i]!.length;
      if (d > bestDeg) {
        bestDeg = d;
        best = i;
      }
    }
    roots.push(best);
  }

  // Compute continuous layer depth via BFS from roots
  const depth = new Int32Array(n).fill(-1);
  const queue: number[] = [];
  for (const r of roots) {
    depth[r] = 0;
    queue.push(r);
  }
  for (let head = 0; head < queue.length; head++) {
    const u = queue[head]!;
    const nextD = depth[u]! + 1;
    // Prefer forward directed neighbors first, then undirected neighbors
    for (const v of outAdj[u]!) {
      if (depth[v] === -1) {
        depth[v] = nextD;
        queue.push(v);
      }
    }
    for (const v of adj[u]!) {
      if (depth[v] === -1) {
        depth[v] = nextD;
        queue.push(v);
      }
    }
  }
  for (let i = 0; i < n; i++) {
    if (depth[i] === -1) depth[i] = 0;
  }

  const byLayer = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const d = depth[i]!;
    let list = byLayer.get(d);
    if (!list) {
      list = [];
      byLayer.set(d, list);
    }
    list.push(i);
  }

  for (const [layer, members] of byLayer.entries()) {
    const lx = layer * unitLen;
    members.forEach((idx, k) => {
      x[idx] = lx;
      y[idx] = (k - (members.length - 1) / 2) * unitLen * 0.85;
    });
  }

  // Center coordinates
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++) {
    cx += x[i]!;
    cy += y[i]!;
  }
  cx /= n;
  cy /= n;
  for (let i = 0; i < n; i++) {
    x[i] = x[i]! - cx;
    y[i] = y[i]! - cy;
  }
  return { x, y };
}

/**
 * Deterministic Gauss-Seidel Stress Majorization (SMACOF).
 * Bounds iteration count for large n to stay subsecond in worst cases.
 */
export function stressMajorization(
  n: number,
  idealDist: Float64Array[],
  weights: Float64Array[],
  init: Coords,
  maxIterations = 120,
): Coords {
  const x = new Float64Array(init.x);
  const y = new Float64Array(init.y);
  if (n <= 1) return { x, y };

  const iters = n > 140 ? Math.min(maxIterations, Math.max(25, Math.floor(14000 / n))) : maxIterations;

  // For very large n (> 220), restrict non-adjacent stress pairs to deterministic stride sample + all neighbors
  const useSparseSample = n > 220;
  const stride = useSparseSample ? Math.ceil(n / 80) : 1;

  const wSum = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const wi = weights[i]!;
    let s = 0;
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      if (useSparseSample && wi[j]! < 0.5 && (j % stride) !== (i % stride)) continue;
      s += wi[j]!;
    }
    wSum[i] = s || 1;
  }

  for (let iter = 0; iter < iters; iter++) {
    let maxMove = 0;
    for (let i = 0; i < n; i++) {
      let sx = 0;
      let sy = 0;
      const wi = weights[i]!;
      const di = idealDist[i]!;
      const xi = x[i]!;
      const yi = y[i]!;
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const w = wi[j]!;
        if (w <= 0) continue;
        if (useSparseSample && w < 0.5 && (j % stride) !== (i % stride)) continue;
        const dx = xi - x[j]!;
        const dy = yi - y[j]!;
        const d = Math.hypot(dx, dy);
        const target = di[j]!;
        if (d > 1e-6) {
          sx += w * (x[j]! + (target * dx) / d);
          sy += w * (y[j]! + (target * dy) / d);
        } else {
          const angle = (i * 2.3999632 + j * 1.17) % (2 * Math.PI);
          sx += w * (x[j]! + target * Math.cos(angle));
          sy += w * (y[j]! + target * Math.sin(angle));
        }
      }
      const nx = sx / wSum[i]!;
      const ny = sy / wSum[i]!;
      const move = Math.hypot(nx - xi, ny - yi);
      if (move > maxMove) maxMove = move;
      x[i] = nx;
      y[i] = ny;
    }
    if (maxMove < 1e-3 && iter > 18) break;
  }

  // Re-center
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++) {
    cx += x[i]!;
    cy += y[i]!;
  }
  cx /= n;
  cy /= n;
  for (let i = 0; i < n; i++) {
    x[i] = x[i]! - cx;
    y[i] = y[i]! - cy;
  }
  return { x, y };
}

/**
 * Rotate & orient continuous coordinates to align with principal axis, preferred flow, and aspect ratio.
 */
export function orientCoordinates(
  coords: Coords,
  dirEdges: DirectedEdgeWeight[],
  flow: 'TB' | 'BT' | 'LR' | 'RL' | undefined,
  aspect: number | undefined,
  flipAxis: boolean,
): void {
  const { x, y } = coords;
  const n = x.length;
  if (n < 2) return;

  // 1. Align principal axis of variance with horizontal X axis
  let cxx = 0;
  let cyy = 0;
  let cxy = 0;
  for (let i = 0; i < n; i++) {
    cxx += x[i]! * x[i]!;
    cyy += y[i]! * y[i]!;
    cxy += x[i]! * y[i]!;
  }
  const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  const cos = Math.cos(-theta);
  const sin = Math.sin(-theta);
  for (let i = 0; i < n; i++) {
    const nx = x[i]! * cos - y[i]! * sin;
    const ny = x[i]! * sin + y[i]! * cos;
    x[i] = nx;
    y[i] = ny;
  }

  // 2. Measure mean directed flow vector (weighted by primary cables)
  let fdx = 0;
  let fdy = 0;
  let fMagSum = 0;
  for (const e of dirEdges) {
    const dx = x[e.to]! - x[e.from]!;
    const dy = y[e.to]! - y[e.from]!;
    fdx += dx * e.weight;
    fdy += dy * e.weight;
    fMagSum += Math.hypot(dx, dy) * e.weight;
  }
  const hasDirFlow = fMagSum > 1e-3 && Math.hypot(fdx, fdy) > fMagSum * 0.12;

  const rotate90 = (): void => {
    for (let i = 0; i < n; i++) {
      const tx = x[i]!;
      x[i] = y[i]!;
      y[i] = -tx;
    }
    const tf = fdx;
    fdx = fdy;
    fdy = -tf;
  };
  const flipX = (): void => {
    for (let i = 0; i < n; i++) x[i] = -x[i]!;
    fdx = -fdx;
  };
  const flipY = (): void => {
    for (let i = 0; i < n; i++) y[i] = -y[i]!;
    fdy = -fdy;
  };

  if (flow) {
    const wantVert = flow === 'TB' || flow === 'BT';
    if (hasDirFlow) {
      // Align dominant directed flow axis with requested flow axis
      const flowIsVert = Math.abs(fdy) > Math.abs(fdx);
      if (wantVert !== flowIsVert) rotate90();
      if (flow === 'LR' && fdx < 0) flipX();
      if (flow === 'RL' && fdx > 0) flipX();
      if (flow === 'TB' && fdy < 0) flipY();
      if (flow === 'BT' && fdy > 0) flipY();
    } else {
      // No clear directed flow: align principal variance axis with requested flow axis
      if (wantVert) rotate90();
      canonicalSign(x, y, flow === 'RL', flow === 'BT');
    }
  } else {
    // Respect aspect preference (portrait < 0.85 -> prefer vertical principal axis)
    const wantPortrait = aspect !== undefined && aspect < 0.85;
    if (wantPortrait !== flipAxis) {
      rotate90();
    }
    // Orient directed flow cleanly forward (left-to-right / top-to-bottom) when present
    if (hasDirFlow) {
      if (Math.abs(fdx) >= Math.abs(fdy)) {
        if (fdx < 0) flipX();
      } else {
        if (fdy < 0) flipY();
      }
    } else {
      canonicalSign(x, y, false, false);
    }
  }
}

function canonicalSign(x: Float64Array, y: Float64Array, reverseX: boolean, reverseY: boolean): void {
  const n = x.length;
  let scoreX = 0;
  let scoreY = 0;
  for (let i = 0; i < n; i++) {
    const w = n - 1 - 2 * i;
    scoreX += w * x[i]!;
    scoreY += w * y[i]!;
  }
  const wantNegX = reverseX ? scoreX < 0 : scoreX > 0;
  const wantNegY = reverseY ? scoreY < 0 : scoreY > 0;
  if (wantNegX) {
    for (let i = 0; i < n; i++) x[i] = -x[i]!;
  }
  if (wantNegY) {
    for (let i = 0; i < n; i++) y[i] = -y[i]!;
  }
}
