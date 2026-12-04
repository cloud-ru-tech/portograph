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

/** A cross-section fits only when its centre lies inside the body inset by its normal reach. */
function bodyInterval(from: Point, to: Point, length: number, half: number, box: Rect): Interval | undefined {
  const dx = to.x - from.x, dy = to.y - from.y;
  const insetX = half * Math.abs(dy) / length, insetY = half * Math.abs(dx) / length;
  let low = 0, high = 1;
  for (const [origin, delta, min, max] of [
    [from.x, dx, box.x + insetX, box.x + box.width - insetX],
    [from.y, dy, box.y + insetY, box.y + box.height - insetY],
  ] as const) {
    if (min > max) return undefined;
    if (delta === 0) {
      if (origin < min || origin > max) return undefined;
    } else {
      const a = (min - origin) / delta, b = (max - origin) / delta;
      low = Math.max(low, Math.min(a, b));
      high = Math.min(high, Math.max(a, b));
      if (low >= high) return undefined;
    }
  }
  return [low * length, high * length];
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

/** Turn rectangular cutouts into one native dash pattern without changing the editable mxCell path. */
export function overlayStrokeMask(points: readonly Point[], boxes: readonly Rect[], width: number, dash?: string):
{ pattern: string; simplified: boolean } | undefined {
  if (width <= 0 || boxes.length === 0) return undefined;
  const cuts: Interval[] = [];
  let length = 0;
  for (let index = 1; index < points.length; index++) {
    const from = points[index - 1]!, to = points[index]!;
    const span = Math.hypot(to.x - from.x, to.y - from.y);
    if (span <= EPS) continue;
    for (const box of boxes) {
      const interval = bodyInterval(from, to, span, width / 2, box);
      if (interval === undefined) continue;
      // Round inward, so quantizing a gap never removes paint beyond its contained span.
      const start = Math.ceil((length + interval[0]) * TICKS_PER_PX);
      const end = Math.floor((length + interval[1]) * TICKS_PER_PX);
      if (start < end) cuts.push([start / TICKS_PER_PX, end / TICKS_PER_PX]);
    }
    length += span;
  }
  if (cuts.length === 0) return undefined;
  const shown = visibleIntervals(cuts, length);
  const ink = dashedIntervals(shown, length, dash);
  return { pattern: dashPattern(ink ?? shown, length), simplified: ink === undefined };
}
