/**
 * Planar helpers re-exported for score modules, plus the shared broad-phase span reject and
 * stroke-aware segment-to-area reach predicates read by both `src/score/gates.ts` and `src/score/scene.ts` (R1, R10).
 */
export * from '../geometry/planar.js';

import type { PathSegment, Rect } from '../model/index.js';
import { type Area, areaSegment, areaSegmentDistance } from '../geometry/oriented.js';
import { EPS, bottom, right } from '../geometry/planar.js';

/** A rejection box kept by its far edges; `measurable` is false beyond `REJECT_LIMIT`. */
export interface Span { x: number; y: number; right: number; bottom: number; measurable: boolean }

/**
 * Coordinate magnitude beyond which a pair is measured instead of rejected.
 *
 * The measured tests build parametric slabs and projections from differences of coordinates. Two
 * coordinates further apart than this cancel, and the test can then report a contact that is not
 * there. A rejection bound cannot reproduce such an answer, so a pair that reaches this magnitude
 * skips the reject and is measured, exactly as it was before. Below it one subtraction is accurate
 * to 2^-27 px, which the reject's own one-pixel margin covers many times over. No diagram this
 * pipeline lays out comes near the limit.
 */
export const REJECT_LIMIT = 2 ** 26;

export const measurable = (x: number, y: number, far: number, low: number): boolean =>
  x > -REJECT_LIMIT && y > -REJECT_LIMIT && far < REJECT_LIMIT && low < REJECT_LIMIT;

export const span = (x: number, y: number, far: number, low: number): Span =>
  ({ x, y, right: far, bottom: low, measurable: measurable(x, y, far, low) });

export const rectSpan = (box: Rect): Span => span(box.x, box.y, right(box), bottom(box));

export const segmentSpan = (item: PathSegment): Span => span(
  Math.min(item.from.x, item.to.x), Math.min(item.from.y, item.to.y),
  Math.max(item.from.x, item.to.x), Math.max(item.from.y, item.to.y));

export const pathSpan = (segments: readonly PathSegment[]): Span => {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const item of segments) {
    minX = Math.min(minX, item.from.x, item.to.x);
    minY = Math.min(minY, item.from.y, item.to.y);
    maxX = Math.max(maxX, item.from.x, item.to.x);
    maxY = Math.max(maxY, item.from.y, item.to.y);
  }
  return span(minX, minY, maxX, maxY);
};

export const apart = (a: Span, b: Span, reach: number): boolean => a.measurable && b.measurable
  && (a.x - b.right > reach || b.x - a.right > reach || a.y - b.bottom > reach || b.y - a.bottom > reach);

/** True when `segment` comes strictly closer than `reach` (at published tolerance `EPS`) to `area`. */
export const segmentWithinReach = (segment: PathSegment, area: Area, reach: number): boolean =>
  areaSegmentDistance(segment, area) < reach - EPS;

/**
 * True when `segment` penetrates `area` (closed centreline contact) or its painted reach (`reach` px)
 * enters `area` (`segmentWithinReach`). Shared by scene counters and G3's stroke-to-area distance test.
 */
export const segmentHitsArea = (segment: PathSegment, area: Area, reach: number): boolean =>
  areaSegment(segment, area) || (reach > 0 && segmentWithinReach(segment, area, reach));

/**
 * The pieces of `segment` outside the open interior of `box`, in order along the segment (Liang-Barsky clip of the inside part). A
 * segment that never enters the interior is one piece; one that lies inside it whole is none.
 */
export function piecesOutside(segment: PathSegment, box: Rect): PathSegment[] {
  const dx = segment.to.x - segment.from.x, dy = segment.to.y - segment.from.y;
  let enter = 0, leave = 1;
  for (const [p, q] of [[-dx, segment.from.x - box.x], [dx, right(box) - segment.from.x], [-dy, segment.from.y - box.y], [dy, bottom(box) - segment.from.y]] as const) {
    if (Math.abs(p) <= EPS) { if (q <= EPS) return [segment]; continue; }
    const t = q / p;
    if (p < 0) enter = Math.max(enter, t); else leave = Math.min(leave, t);
  }
  if (leave - enter <= EPS) return [segment];
  const at = (t: number) => ({ x: segment.from.x + dx * t, y: segment.from.y + dy * t });
  return [...(enter > EPS ? [{ ...segment, to: at(enter) }] : []), ...(leave < 1 - EPS ? [{ ...segment, from: at(leave) }] : [])];
}
