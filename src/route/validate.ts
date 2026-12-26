import type { Box } from '../geometry/types.js';
import type { RoutePoint } from './types.js';
import { intersection, nodeHit, sides } from '../geometry/segments.js';
import { COLLISION_EPSILON } from '../geometry/rotated-box.js';

/** One straight piece of a route. `points` are the attachment points that the piece starts or ends at. */
interface Piece { link: string; a: RoutePoint; b: RoutePoint; points: string[] }

/** `owners`: the end nodes of the route (its own nodes, which it may touch at its ports). */
export interface PathInfo { id: string; points: RoutePoint[]; from: string; to: string; owners?: string[] }

const EPS = 0.5;

/** Whether a parallel leg shares a positive length with a border within the given centreline clearance in px. */
export function followsNodeBorder(points: RoutePoint[], box: Box, clearance: number): boolean {
  return sides(box).some(({ a, b }) => {
    const along = a[1] === b[1] ? 0 : 1, across = along === 0 ? 1 : 0;
    const lo = Math.min(a[along], b[along]), hi = Math.max(a[along], b[along]);
    return points.slice(1).some((end, i) => {
      const start = points[i]!;
      return Math.abs(start[across] - end[across]) <= COLLISION_EPSILON &&
        Math.abs(start[across] - a[across]) <= clearance + COLLISION_EPSILON &&
        Math.min(hi, Math.max(start[along], end[along])) -
          Math.max(lo, Math.min(start[along], end[along])) > COLLISION_EPSILON;
    });
  });
}

function pieces(paths: PathInfo[]): Piece[] {
  const result: Piece[] = [];
  for (const p of paths) {
    const n = p.points.length;
    for (let i = 0; i + 1 < n; i++) {
      const points: string[] = [];
      if (i === 0) points.push(p.from);
      if (i === n - 2) points.push(p.to);
      result.push({ link: p.id, a: p.points[i]!, b: p.points[i + 1]!, points });
    }
  }
  return result;
}

/**
 * Pairs of links that share a part of a line (collinear overlap longer than 0.5 px).
 * Two pieces that leave or enter the same attachment point can overlap: they are one port.
 */
export interface Overlap { a: string; b: string; from: RoutePoint; to: RoutePoint }

export function overlaps(paths: PathInfo[]): Overlap[] {
  const found = new Set<string>();
  const result: Overlap[] = [];
  const buckets = new Map<string, { piece: Piece; at: number; lo: number; hi: number }[]>();
  const diagonal: Piece[] = [];
  for (const piece of pieces(paths)) {
    const { a, b } = piece;
    const horizontal = Math.abs(a[1] - b[1]) < 1e-9;
    if (!horizontal && Math.abs(a[0] - b[0]) >= 1e-9) { diagonal.push(piece); continue; }
    const at = horizontal ? a[1] : a[0];
    const lo = Math.min(horizontal ? a[0] : a[1], horizontal ? b[0] : b[1]);
    const hi = Math.max(horizontal ? a[0] : a[1], horizontal ? b[0] : b[1]);
    const key = `${horizontal ? 'h' : 'v'}${Math.round(at)}`;
    for (const k of [key, `${horizontal ? 'h' : 'v'}${Math.round(at) - 1}`, `${horizontal ? 'h' : 'v'}${Math.round(at) + 1}`]) {
      for (const other of buckets.get(k) ?? []) {
        if (other.piece.link === piece.link || Math.abs(other.at - at) >= EPS) continue;
        if (Math.min(hi, other.hi) - Math.max(lo, other.lo) <= EPS) continue;
        if (piece.points.some(p => other.piece.points.includes(p))) continue;
        const pair = [other.piece.link, piece.link].sort() as [string, string];
        const id = pair.join('\u0000');
        if (found.has(id)) continue;
        found.add(id);
        const s = Math.max(lo, other.lo), e = Math.min(hi, other.hi);
        result.push({ a: pair[0], b: pair[1], from: horizontal ? [s, at] : [at, s], to: horizontal ? [e, at] : [at, e] });
      }
    }
    let list = buckets.get(key);
    if (!list) buckets.set(key, list = []);
    list.push({ piece, at, lo, hi });
  }
  // Diagonal pieces (direct links): two on one line that share a length longer than EPS. A diagonal and an
  // orthogonal piece can only meet at a point.
  for (let i = 0; i < diagonal.length; i++) for (let j = 0; j < i; j++) {
    const p = diagonal[i]!, q = diagonal[j]!;
    if (p.link === q.link || p.points.some(x => q.points.includes(x))) continue;
    if (intersection({ a: p.a, b: p.b }, { a: q.a, b: q.b })?.kind !== 'overlap') continue;
    const d: RoutePoint = [p.b[0] - p.a[0], p.b[1] - p.a[1]], len = Math.hypot(d[0], d[1]);
    const t = (x: RoutePoint) => ((x[0] - p.a[0]) * d[0] + (x[1] - p.a[1]) * d[1]) / len;
    const lo = Math.max(0, Math.min(t(q.a), t(q.b))), hi = Math.min(len, Math.max(t(q.a), t(q.b)));
    if (hi - lo <= EPS) continue;
    const pair = [q.link, p.link].sort() as [string, string];
    const id = pair.join('\u0000');
    if (found.has(id)) continue;
    found.add(id);
    const at = (s: number): RoutePoint => [p.a[0] + d[0] * s / len, p.a[1] + d[1] * s / len];
    result.push({ a: pair[0], b: pair[1], from: at(lo), to: at(hi) });
  }
  return result;
}

/**
 * The nodes that a route goes through, with the shared rule `nodeHit`: any contact with a foreign node box, or a part
 * inside the open box of one of its own end nodes (`path.owners`). Works for orthogonal and diagonal pieces.
 */
export function throughNodes(path: PathInfo, nodes: { id: string; box: Box }[]): string[] {
  const own = new Set(path.owners ?? []);
  return nodes.filter(n => path.points.slice(1).some((p, i) => nodeHit({ a: path.points[i]!, b: p }, n.box, own.has(n.id)) !== undefined)).map(n => n.id);
}
