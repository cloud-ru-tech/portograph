import { enters } from './box.js';
import { center } from './place.js';
import { compactLabel } from './port-label.js';
import type { Point, Rect, Terminal, Wire } from './types.js';

/** Where a link end stands on its terminal, and where its ink starts (CODING_STANDARDS R1).
 *
 * A link ends at the centre of its terminal. The one exception is an *outer end*: the end
 * correction (`end-exit.ts`) can move the end of the one link on its side of a named port to the middle
 * of the outer edge of the painted name box (`outerMidpoint`): the edge through which that link leaves. An
 * inward link leaves through the edge inside the frame (`onLinkSide`). The wire stores the decision
 * (`Wire.outerEnds`), and the edge follows from the direction of the link (`attachment.ts`); stage 5,
 * smoothing and every export read it from there. */

/** The painted box of a terminal. A named port without a fan sits inside a larger
 * routing reservation: keep the centre and use the box of the name (a compact label,
 * `port-label.ts`; an old 10 px bold label fills its reservation). A port with a fan
 * paints its whole reservation to hide the fan. A dot has no name. */
export function visibleTerminal(t: Terminal): Terminal {
  const label = t.label;
  if (t.fan || !label || !compactLabel(t)) return t;
  const vertical = t.textRotation === -90;
  const w = Math.min(t.w, vertical ? label.h : label.w);
  const h = Math.min(t.h, vertical ? label.w : label.h);
  return { ...t, x: t.x + (t.w - w) / 2, y: t.y + (t.h - h) / 2, w, h };
}

/** How much wider than its box an upright label must be, in px, before a layout that records no turn reads as turned. */
const turnTolerance = 0.5;

/** Whether a port label is painted turned, bottom to top: the one owner for both exports and stage 5. An old layout
 * records only the box; there a box higher than wide, with a label wider than the box, holds a turned label. */
export function turnedLabel(t: Terminal): boolean {
  if (t.textRotation === -90) return true;
  const box = visibleTerminal(t);
  return t.label !== undefined && box.h > box.w && t.label.w > box.w + turnTolerance;
}

/** The outline of a painted port name, in px: the stroke width of the port box in the
 * SVG and draw.io exports. */
export const nameOutline = 1;

/** One end of a link: 0 at `from`, 1 at `to`. */
export type End = 0 | 1;

/** The stored decision: which ends of a wire are outer ends. */
export type OuterEnds = NonNullable<Wire['outerEnds']>;

/** Whether `value` is a known stored decision. Absent means no outer end. */
export function knownOuterEnds(value: unknown): value is OuterEnds | undefined {
  return value === undefined || value === 'from' || value === 'to' || value === 'both';
}

/** Whether end `end` of `w` is an outer end. */
export function isOuterEnd(w: Pick<Wire, 'outerEnds'>, end: End) {
  return w.outerEnds === 'both' || w.outerEnds === (end ? 'to' : 'from');
}

/** The decision with end `end` added. */
export function withOuterEnd(value: Wire['outerEnds'], end: End): OuterEnds {
  const other = end ? 'from' : 'to';
  return value === other || value === 'both' ? 'both' : end ? 'to' : 'from';
}

/** Whether a terminal can take an outer end: a named port without a fan. Such a port has one link, or on a frame at
 * most one link on each side. No fan means an absent one: no version stores a zero. A reader that has no topology cannot trust the stored `fan` and also counts the lanes
 * from the links (`laneCounts`, R5). */
export function takesOuterEnd(t: Pick<Terminal, 'kind' | 'fan'>) {
  return t.kind === 'named' && t.fan === undefined;
}

const opposite = { N: 'S', S: 'N', E: 'W', W: 'E' } as const;
/** `t` with the face through which one of its links leaves. `inward` comes from `frameEnds` (`attachment.ts`): an
 * inward link leaves to the inside of the frame. Every other link leaves through the face on which `t` stands. */
export function onLinkSide(t: Terminal, inward: boolean): Terminal {
  return inward ? { ...t, side: opposite[t.side] } : t;
}

/** The outer edge of the painted name box: its coordinate on the face normal and its
 * span along the face. For one link of a port on a frame, `t` comes from `onLinkSide`. */
export function outerEdge(t: Terminal) {
  const box = visibleTerminal(t), row = t.side === 'N' || t.side === 'S';
  const depth = t.side === 'N' ? box.y : t.side === 'S' ? box.y + box.h : t.side === 'W' ? box.x : box.x + box.w;
  const from = row ? box.x : box.y, to = row ? box.x + box.w : box.y + box.h;
  return { normal: row ? 'y' : 'x', along: row ? 'x' : 'y', depth, from, to } as const;
}

/** The middle of the outer edge of the painted name box. */
export function outerMidpoint(t: Terminal): Point {
  const point = center(t), edge = outerEdge(t);
  point[edge.normal] = edge.depth;
  return point;
}

/** The stored end point of end `end` of `w` on its terminal `t` (from `onLinkSide` on a frame). */
export function endPoint(t: Terminal, w: Pick<Wire, 'outerEnds'>, end: End): Point {
  return isOuterEnd(w, end) ? outerMidpoint(t) : center(t);
}

/** The points of `w` with each outer end at its terminal centre: the wire as the
 * search drew it. Length runs between terminal centres, so an outer end does not
 * change the length of a link. */
export function centredPoints(w: Pick<Wire, 'points' | 'outerEnds'>, a: Terminal, b: Terminal): Point[] {
  if (!w.outerEnds) return w.points;
  const points = w.points.slice();
  if (isOuterEnd(w, 0)) points[0] = center(a);
  if (isOuterEnd(w, 1)) points[points.length - 1] = center(b);
  return points;
}

/** How far, in px, a run from `at` to `next` goes outward from the face of `t`. Negative: inward. */
export function awayFromFace(t: Pick<Terminal, 'side'>, at: Point, next: Point) {
  switch (t.side) {
    case 'N': return at.y - next.y;
    case 'S': return next.y - at.y;
    case 'W': return at.x - next.x;
    case 'E': return next.x - at.x;
  }
}

/** Whether a run from `at` toward `next` leaves the face of `t` outward. */
export function leavesFace(t: Pick<Terminal, 'side'>, at: Point, next: Point) {
  return awayFromFace(t, at, next) > 0;
}

// Prototype screen from the visual review of short reversals, in px and degrees
// (end-shape.ts uses the same values for its hairpin and hook measure).
export const shortLead = 80;
export const reversal = 120;
export const angleDrift = 1e-10; // degrees of roundoff at an exact angle boundary

/** A lead from the end `a` to `b` that turns back at `b` toward `c`: a lead shorter
 * than `shortLead` and a turn wider than `reversal`. */
export function reverses(a: Point, b: Point, c: Point) {
  const x = b.x - a.x, y = b.y - a.y, u = c.x - b.x, v = c.y - b.y;
  const turn = Math.atan2(Math.abs(x * v - y * u), x * u + y * v) * 180 / Math.PI;
  return Math.hypot(x, y) < shortLead && turn > reversal + angleDrift;
}

/** Whether a path turns at `b`. A turn of at most `angleDrift` is roundoff: `b` is in the middle of a straight run. */
function turnsAt(a: Point, b: Point, c: Point) {
  const x = b.x - a.x, y = b.y - a.y, u = c.x - b.x, v = c.y - b.y;
  return Math.atan2(Math.abs(x * v - y * u), x * u + y * v) * 180 / Math.PI > angleDrift;
}

/** The lead of a path from `z[0]`: its start, the point where it first turns and the
 * next point after the turn (undefined when the path never turns). A repeated point or a
 * point in the middle of a straight run (`turnsAt`) does not end the lead, so stage 5 judges the turn that the ink shows. */
export function leadTurn(z: readonly Point[]): [Point, Point, Point] | undefined {
  const p = z.filter((q, i) => i === 0 || q.x !== z[i - 1]!.x || q.y !== z[i - 1]!.y);
  for (let k = 1; k + 1 < p.length; k++) {
    const a = p[k - 1]!, b = p[k]!, c = p[k + 1]!;
    if (turnsAt(a, b, c)) return [p[0]!, b, c];
  }
}

/** What is wrong with the line `z` from an outer end on `t` (from `onLinkSide`), in the order of the checks: its first run
 * does not leave the outer edge, it turns back within a short lead, or it enters the painted name. The lead runs to the
 * first turn that the ink shows. The one check of stage 5 and of the exports. */
export function outerEndFaults(t: Terminal, z: readonly Point[]): ('departure' | 'reversal' | 'name')[] {
  const lead = leadTurn(z), box = visibleTerminal(t);
  const inside = z.some((v, i) => {
    const u = z[i - 1];
    return !!u && enters({ a: u, b: v, minX: Math.min(u.x, v.x), maxX: Math.max(u.x, v.x), minY: Math.min(u.y, v.y), maxY: Math.max(u.y, v.y) }, box);
  });
  return [
    ...(leavesFace(t, z[0]!, z[1]!) ? [] : ['departure' as const]),
    ...(lead && reverses(...lead) ? ['reversal' as const] : []),
    ...(inside ? ['name' as const] : []),
  ];
}

/** A path without exact repeats and without the points in the middle of a straight run. Each turn (`turnsAt`)
 * stays, also a reversal. Do this before a clip: the clip rounds the start, and a run can then seem to turn at
 * such a point. */
export function withoutMidpoints(points: readonly Point[]): Point[] {
  const path: Point[] = [];
  for (const c of points) {
    const b = path.at(-1), a = path.at(-2);
    if (b && b.x === c.x && b.y === c.y) continue;
    if (a && b && !turnsAt(a, b, c)) path.pop();
    path.push(c);
  }
  return path;
}

/** Where a polyline leaves a box, walking from one end: the exit point and the index
 * of the next vertex. `left` is false when every later point is inside the box; then
 * the point is the first point. The one clip routine of the exports and the end
 * correction. */
export function exitBox(points: readonly Point[], box: Rect, coordinate: 'edge' | 'interpolated' = 'edge'): { point: Point; segment: number; next: number; left: boolean } {
  const inside = (p: Point) => p.x > box.x && p.x < box.x + box.w && p.y > box.y && p.y < box.y + box.h;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    // A repeated point cannot cross a boundary, even on a displaced pin.
    if ((coordinate === 'edge' && inside(b)) || (a.x === b.x && a.y === b.y)) continue;
    const dx = b.x - a.x, dy = b.y - a.y;
    const edgeX = dx > 0 ? box.x + box.w : box.x, edgeY = dy > 0 ? box.y + box.h : box.y;
    const tx = dx ? (edgeX - a.x) / dx : Infinity, ty = dy ? (edgeY - a.y) / dy : Infinity;
    // Hand exports store interpolated coordinates (including the last bit of
    // a draw.io pin). A displaced point may never reach the outgoing edge.
    if (coordinate === 'interpolated') {
      const t = Math.min(tx, ty);
      if (t > 1) continue;
      return { point: { x: a.x + t * dx, y: a.y + t * dy }, segment: i, next: t === 1 ? i + 1 : i, left: true };
    }
    // The crossed edge coordinate is written exactly, so draw.io pins land on 0 or 1.
    const point = tx <= ty
      ? { x: edgeX, y: a.y + Math.min(1, Math.max(0, tx)) * dy }
      : { x: a.x + Math.min(1, Math.max(0, ty)) * dx, y: edgeY };
    // A fan lane can already be exactly on the terminal boundary.
    // The pinned endpoint represents it, on either end of the edge.
    let next = i;
    while (next < points.length && Math.hypot(points[next]!.x - point.x, points[next]!.y - point.y) < 1e-6) next++;
    return { point, segment: i, next, left: true };
  }
  return { point: points[0]!, segment: 0, next: 1, left: false };
}

/** A dot: an unnamed port or a group end. The connector paints it; it has no box. */
export const isDot = (t: Pick<Terminal, 'kind'>) => t.kind !== 'named';

export type ClippingTerminal = Pick<Terminal, 'kind' | 'x' | 'y' | 'w' | 'h'>;

/** The drawn part of wire `w` (or of `points`, its smoothed path) between its painted
 * terminals `from` and `to` (`visibleTerminal`). At a port box it starts where the path
 * leaves the box. At a dot, and at an outer end (`Wire.outerEnds`, the stored decision),
 * it starts at the stored end point. */
export function visiblePath(points: readonly Point[], from: ClippingTerminal, to: ClippingTerminal, w?: Pick<Wire, 'outerEnds'>): Point[] {
  const leave = (p: readonly Point[], pin: ClippingTerminal, end: End) => isDot(pin) || (w && isOuterEnd(w, end)) ? { point: p[0]!, next: 1 } : exitBox(p, pin);
  const start = leave(points, from, 0);
  const reversed = [...points].reverse();
  const end = leave(reversed, to, 1);
  const lastIndex = points.length - end.next; // index of the vertex before the end exit point
  if (lastIndex < start.next) return [start.point, end.point];
  return [start.point, ...points.slice(start.next, lastIndex), end.point];
}

/** The visible length of a wire in px: its path between the painted names of its ends. */
export function visibleLength(w: Wire, a: Terminal, b: Terminal) {
  const path = visiblePath(w.points, visibleTerminal(a), visibleTerminal(b), w);
  let sum = 0;
  for (let i = 1; i < path.length; i++) sum += Math.hypot(path[i]!.x - path[i - 1]!.x, path[i]!.y - path[i - 1]!.y);
  return sum;
}
