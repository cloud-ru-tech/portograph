import type { Box } from './types.js';
import { boxCorners, turnPoint } from './rotated-box.js';
import { segmentHitsBox } from './label-check.js';
import type { RoutePoint } from '../route/types.js';

type Point = RoutePoint;
export interface Line { a: Point; b: Point }
export type Intersection = { kind: 'point' | 'overlap'; at: Point };
// Machine-noise tolerances for segment arithmetic and coincident vertices, in geometry space.
const EPS = 1e-8;
const cross = (x: number, y: number, u: number, v: number) => x * v - y * u;

/** Intersect two nonzero, closed segments. Keep a point contact distinct from a shared length. */
export function intersection({ a, b }: Line, { a: c, b: d }: Line): Intersection | undefined {
  const dx = b[0] - a[0], dy = b[1] - a[1], ex = d[0] - c[0], ey = d[1] - c[1];
  const len = Math.hypot(dx, dy), otherLen = Math.hypot(ex, ey);
  if (!len || !otherLen) return;
  const x = c[0] - a[0], y = c[1] - a[1], det = cross(dx, dy, ex, ey);
  const at = (t: number): Point => [a[0] + t * dx, a[1] + t * dy];
  if (Math.abs(det) <= EPS * len * otherLen) {
    if (Math.abs(cross(x, y, dx, dy)) > EPS * len) return;
    const t = (x * dx + y * dy) / (len * len);
    const u = t + (ex * dx + ey * dy) / (len * len);
    const lo = Math.max(0, Math.min(t, u)), hi = Math.min(1, Math.max(t, u));
    if ((lo - hi) * len > EPS) return;
    return { kind: (hi - lo) * len > EPS ? 'overlap' : 'point', at: at((lo + hi) / 2) };
  }
  const t = cross(x, y, ex, ey) / det, u = cross(x, y, dx, dy) / det;
  if (t < -EPS / len || t > 1 + EPS / len || u < -EPS / otherLen || u > 1 + EPS / otherLen) return;
  return { kind: 'point', at: at(t) };
}

/** Count a crossing at a bend once. At a crossing the two paths alternate around the contact. */
export function crossesAt(at: Point, left: Set<Line>, right: Set<Line>): boolean {
  const rays: { angle: number; line: Set<Line> }[] = [];
  for (const line of [left, right]) for (const piece of line) for (const p of [piece.a, piece.b]) {
    if (samePoint(p, at)) continue;
    const angle = Math.atan2(p[1] - at[1], p[0] - at[0]);
    if (!rays.some(r => r.line === line && Math.abs(r.angle - angle) < EPS)) rays.push({ angle, line });
  }
  rays.sort((a, b) => a.angle - b.angle);
  if (rays.length < 4) return false;
  let changes = 0;
  for (let i = 0; i < rays.length; i++) {
    const r = rays[i]!, next = rays[(i + 1) % rays.length]!;
    if (r.line === next.line) continue;
    const gap = (next.angle - r.angle + 2 * Math.PI) % (2 * Math.PI);
    if (gap < EPS || 2 * Math.PI - gap < EPS) return false; // a shared length ends here
    changes++;
  }
  return changes >= 4;
}

export function sides(box: Box): Line[] {
  const corners = boxCorners(box);
  return corners.map((a, i) => ({ a, b: corners[(i + 1) % 4]! }));
}

export function inBox(p: Point, box: Box): boolean {
  const [x, y] = box.rotation ? turnPoint(p, [box.x + box.w / 2, box.y + box.h / 2], -box.rotation) : p;
  return x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h;
}

/** Any contact with the closed node box, including a corner or an entire segment inside it. */
export function boxContact(line: Line, box: Box, borders: Line[]): Point | undefined {
  if (inBox(line.a, box)) return line.a;
  for (const border of borders) {
    const hit = intersection(line, border);
    if (hit) return hit.at;
  }
}

export const samePoint = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;
/** A point in the intersection of two label boxes that overlap. */
export function overlapPoint(a: Box, b: Box): Point {
  // Every overlap has a corner inside the other box or two sides that meet, including rotated labels.
  const borders = sides(b);
  for (const side of sides(a)) {
    const hit = boxContact(side, b, borders);
    if (hit) return hit;
  }
  return borders[0]!.a; // b is inside a
}

/** Report the grid location where the route meets the painted label. */
export function labelHitPoint(line: Line, box: Box): Point {
  return boxContact(line, box, sides(box)) ?? line.b;
}

/**
 * The one node-contact rule for routes, used by the router and by the objective check.
 * A foreign node: any contact with the closed box (a touch, a corner, a run along a side) is a hit.
 * An end node of the route itself: only a part of positive length in the open interior is a hit, so that the
 * legal start on its side is not a hit, but a line that leaves at a shallow angle into the box is.
 */
export function nodeHit(line: Line, box: Box, own: boolean): Point | undefined {
  if (!own) return boxContact(line, box, sides(box));
  if (!segmentHitsBox(line.a, line.b, box)) return undefined;
  // The middle of the part inside the box (node boxes are not rotated).
  let lo = 0, hi = 1;
  for (const [k, low, high] of [[0, box.x, box.x + box.w], [1, box.y, box.y + box.h]] as const) {
    const d = line.b[k] - line.a[k];
    if (!d) continue;
    const t1 = (low - line.a[k]) / d, t2 = (high - line.a[k]) / d;
    lo = Math.max(lo, Math.min(t1, t2)); hi = Math.min(hi, Math.max(t1, t2));
  }
  const t = (lo + hi) / 2;
  return [line.a[0] + t * (line.b[0] - line.a[0]), line.a[1] + t * (line.b[1] - line.a[1])];
}
