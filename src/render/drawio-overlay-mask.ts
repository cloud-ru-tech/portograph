import { EPS } from '../geometry/planar.js';
import type { Point, Rect } from '../model/geometry.js';
import { ANONYMOUS_DOT_SIZE } from '../theme/geometry.js';

type Interval = [from: number, to: number];

/** The draw.io SVG writer rounds path coordinates and dash lengths to 0.01 px at scale 1. */
const TICKS_PER_PX = 100;
/** A tiny author dash must not make an unbounded list of entries for one connector. */
const MAX_DASH_STEPS = 4096;

/** The oval shortens the drawn line by its radius, but keeps its centre on the terminal. */
export function ovalStrokePoints(points: readonly Point[], from: boolean, to: boolean): readonly Point[] {
  if (!from && !to) return points;
  const shifted = [...points];
  const trim = (end: Point, next: Point): Point => {
    const dx = next.x - end.x, dy = next.y - end.y;
    const length = Math.hypot(dx, dy);
    if (length <= EPS) return end;
    const share = (ANONYMOUS_DOT_SIZE / 2) / Math.max(1, length);
    return { x: end.x + dx * share, y: end.y + dy * share };
  };
  if (from && shifted.length > 1) shifted[0] = trim(points[0]!, points[1]!);
  if (to && shifted.length > 1) shifted[shifted.length - 1] = trim(points.at(-1)!, points.at(-2)!);
  return shifted;
}

/**
 * Project the intersection of a rectangle and the painted strip onto the path.
 * A dash stops across the stroke, so hide the full width where any of it enters the body.
 */
function bodyInterval(from: Point, to: Point, length: number, half: number, box: Rect): Interval | undefined {
  const x = box.x, y = box.y, right = x + box.width, bottom = y + box.height;
  if (Math.max(from.x, to.x) + half < x || Math.min(from.x, to.x) - half > right
    || Math.max(from.y, to.y) + half < y || Math.min(from.y, to.y) - half > bottom) return undefined;
  const ux = (to.x - from.x) / length, uy = (to.y - from.y) / length;
  const corners = [[x, y], [right, y], [right, bottom], [x, bottom]].map(([px, py]) => ({
    along: (px! - from.x) * ux + (py! - from.y) * uy,
    across: (py! - from.y) * ux - (px! - from.x) * uy,
  }));
  let low = Infinity, high = -Infinity;
  const include = (at: number): void => { low = Math.min(low, at); high = Math.max(high, at); };
  for (const [index, a] of corners.entries()) {
    if (Math.abs(a.across) <= half) include(a.along);
    const b = corners[(index + 1) % corners.length]!;
    for (const side of [-half, half]) {
      if ((a.across < side) === (b.across < side)) continue;
      include(a.along + (b.along - a.along) * (side - a.across) / (b.across - a.across));
    }
  }
  low = Math.max(0, low);
  high = Math.min(length, high);
  return high - low > EPS ? [low, high] : undefined;
}

function visibleIntervals(cuts: Interval[], length: number): Interval[] {
  const shown: Interval[] = [];
  let at = 0;
  cuts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (const [from, to] of cuts) {
    if (from > at) shown.push([at, from]);
    at = Math.max(at, to);
  }
  if (at < length) shown.push([at, length]);
  return shown;
}

/** One list of painted spans preserves the phase of a valid author dash across every cut. */
function dashedIntervals(shown: readonly Interval[], length: number, dash: string | undefined): Interval[] | undefined {
  if (dash === undefined || dash === 'none') return [...shown];
  const values = dash.split(' ').map(Number);
  if (values.every(value => value === 0)) return [...shown];
  const cycle = values.length % 2 === 0 ? values : [...values, ...values];
  const ink: Interval[] = [];
  let at = 0, index = 0;
  for (let step = 0; step < MAX_DASH_STEPS && at < length && index < shown.length; step++) {
    const next = at + cycle[step % cycle.length]!;
    if (step % 2 === 0 && next > at) {
      for (; index < shown.length; index++) {
        const [from, to] = shown[index]!;
        if (from >= next) break;
        const low = Math.max(from, at), high = Math.min(to, next);
        if (high > low) ink.push([low, high]);
        if (to > next) break;
      }
    }
    at = next;
  }
  return at >= length || index === shown.length ? ink : undefined;
}

function dashPattern(ink: readonly Interval[], length: number): string {
  const lengths: number[] = [];
  let end = 0;
  for (const [a, b] of ink) {
    const from = Math.round(a * TICKS_PER_PX), to = Math.round(b * TICKS_PER_PX);
    if (to <= from) continue;
    if (lengths.length > 0) lengths.push(from - end, to - from);
    else if (from > 0) lengths.push(0, from, to - from);
    else lengths.push(to);
    end = to;
  }
  // A final gap longer than the line prevents repetition on the exported run.
  if (lengths.length === 0) lengths.push(0);
  lengths.push(Math.ceil(length * TICKS_PER_PX) + 1);
  return lengths.map(value => value / TICKS_PER_PX).join(' ');
}

/** Turn body cutouts into one native dash pattern without changing the editable mxCell path. */
export function overlayStrokeMask(points: readonly Point[], bodies: readonly Rect[], width: number, dash?: string):
{ pattern: string; simplified: boolean } | undefined {
  if (width <= 0) return undefined;
  const cuts: Interval[] = [];
  let length = 0;
  for (let index = 1; index < points.length; index++) {
    const from = points[index - 1]!, to = points[index]!;
    const span = Math.hypot(to.x - from.x, to.y - from.y);
    if (span <= EPS) continue;
    for (const box of bodies) {
      const interval = bodyInterval(from, to, span, width / 2, box);
      if (interval !== undefined) cuts.push([
        Math.floor((length + interval[0]) * TICKS_PER_PX) / TICKS_PER_PX,
        Math.ceil((length + interval[1]) * TICKS_PER_PX) / TICKS_PER_PX,
      ]);
    }
    length += span;
  }
  if (cuts.length === 0) return undefined;
  const shown = visibleIntervals(cuts, length);
  const ink = dashedIntervals(shown, length, dash);
  return { pattern: dashPattern(ink ?? shown, length), simplified: ink === undefined };
}
