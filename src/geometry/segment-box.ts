import { turnPoint } from './rotated-box.js';
import type { Box } from './types.js';

/** A point in drawing px. */
export interface XY { x: number; y: number }

const cross = (p: XY, q: XY, o: XY) => (q.x - p.x) * (o.y - p.y) - (q.y - p.y) * (o.x - p.x);
/** Whether `o`, on the line through `p` and `q`, lies within the segment `p`-`q`. */
const within = (p: XY, q: XY, o: XY) =>
  Math.min(p.x, q.x) <= o.x && o.x <= Math.max(p.x, q.x) && Math.min(p.y, q.y) <= o.y && o.y <= Math.max(p.y, q.y);

/** Whether the closed segments `a`-`b` and `c`-`d` share a point. Two collinear segments
 * share one only when their projections overlap: a segment far along the same line does
 * not meet. */
export function segmentsMeet(a: XY, b: XY, c: XY, d: XY): boolean {
  const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  return (d1 === 0 && within(c, d, a)) || (d2 === 0 && within(c, d, b)) ||
    (d3 === 0 && within(a, b, c)) || (d4 === 0 && within(a, b, d));
}

/** The distance in px from the point `p` to the segment `u`-`v`. */
export function pointSegmentDistance(p: XY, u: XY, v: XY): number {
  const dx = v.x - u.x, dy = v.y - u.y, len = dx * dx + dy * dy;
  const k = len ? Math.max(0, Math.min(1, ((p.x - u.x) * dx + (p.y - u.y) * dy) / len)) : 0;
  return Math.hypot(p.x - u.x - k * dx, p.y - u.y - k * dy);
}

/** The distance in px from the segment `a`-`b` to the box `r` (0 when they meet). A box
 * with a rotation is turned by it about its centre, as the exports paint a turned label.
 * The one segment-to-box distance of the end correction (contact with text, grazes). */
export function segmentBoxGap(a: XY, b: XY, r: Box): number {
  if (r.rotation) {
    const c: [number, number] = [r.x + r.w / 2, r.y + r.h / 2];
    const local = (p: XY): XY => { const [x, y] = turnPoint([p.x, p.y], c, -r.rotation!); return { x, y }; };
    return segmentBoxGap(local(a), local(b), { x: r.x, y: r.y, w: r.w, h: r.h });
  }
  const inside = (p: XY) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
  if (inside(a) || inside(b)) return 0;
  const corners = [{ x: r.x, y: r.y }, { x: r.x + r.w, y: r.y }, { x: r.x + r.w, y: r.y + r.h }, { x: r.x, y: r.y + r.h }];
  let gap = Infinity;
  for (let i = 0; i < 4; i++) {
    const c = corners[i]!, d = corners[(i + 1) % 4]!;
    if (segmentsMeet(a, b, c, d)) return 0;
    gap = Math.min(gap, pointSegmentDistance(c, a, b), pointSegmentDistance(a, c, d), pointSegmentDistance(b, c, d));
  }
  return gap;
}
