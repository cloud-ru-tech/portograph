import type { CellRect, Channel, Jump, Segment, Side, Span2, TrackRange } from './types.js';

export const channelName = (c: Channel): string => `${c.axis}${c.index}`;
export const sameChannel = (a: Channel, b: Channel): boolean => a.axis === b.axis && a.index === b.index;

/** The channel next to one side of a rectangle of cells. */
export function adjacentChannel(rect: CellRect, side: Side): Channel {
  switch (side) {
    case 'N': return { axis: 'h', index: rect.rows.start - 1 };
    case 'S': return { axis: 'h', index: rect.rows.end };
    case 'W': return { axis: 'v', index: rect.cols.start - 1 };
    case 'E': return { axis: 'v', index: rect.cols.end };
  }
}

/** The tracks along a channel: an `h` channel runs along the columns, a `v` channel along the rows. */
export const along = (rect: CellRect, axis: Channel['axis']): TrackRange => axis === 'h' ? rect.cols : rect.rows;
/** A track range in half-track units (track t is at 2t-1). */
export const trackSpan = (r: TrackRange): Span2 => [2 * r.start - 1, 2 * r.end - 1];

/** Full route: adjacent channel of `from`, via, adjacent channel of `to`. Repeats in a row are kept one time. */
export function fullRoute(from: Channel, via: Channel[], to: Channel): Channel[] {
  const result: Channel[] = [];
  for (const c of [from, ...via, to]) if (!result.length || !sameChannel(result[result.length - 1]!, c)) result.push(c);
  return result;
}

/** Via without the adjacent channels at its ends (canonical form). */
export function canonicalVia(full: Channel[]): Channel[] {
  return full.slice(1, -1);
}

export type RouteShapeError = { kind: 'repeat'; channel: Channel } | { kind: 'turn'; a: Channel; b: Channel };

/** Grammar of the full route: each channel one time, and same-letter neighbours only at the start or the end. */
export function routeShapeErrors(full: Channel[]): RouteShapeError[] {
  const errors: RouteShapeError[] = [];
  const seen = new Set<string>();
  for (const c of full) {
    const name = channelName(c);
    if (seen.has(name)) errors.push({ kind: 'repeat', channel: c });
    seen.add(name);
  }
  const last = full.length - 1;
  for (let i = 0; i < last; i++) {
    const a = full[i]!, b = full[i + 1]!;
    if (a.axis === b.axis && i !== 0 && i + 1 !== last) errors.push({ kind: 'turn', a, b });
  }
  return errors;
}

const hull = (a: Span2, b: Span2): Span2 => [Math.min(a[0], b[0]), Math.max(a[1], b[1])];
const point = (n: number): Span2 => [n, n];

/**
 * The parts of a route in cell space. A route without shape errors is expected.
 * Each segment is the hull of its way in and its way out along the channel; a port is its full side span.
 */
export function routeParts(full: Channel[], fromRect: CellRect, toRect: CellRect): { segments: Segment[]; jumps: Jump[] } {
  const last = full.length - 1;
  const jumps: Jump[] = [];
  const startJump = last >= 1 && full[0]!.axis === full[1]!.axis;
  const endJump = last >= 2 && full[last - 1]!.axis === full[last]!.axis;
  if (startJump) jumps.push({ at: 'start', from: full[0]!, to: full[1]! });
  if (endJump) jumps.push({ at: 'end', from: full[last - 1]!, to: full[last]! });
  const segments: Segment[] = [];
  for (let i = 0; i <= last; i++) {
    const c = full[i]!;
    if (i === 0 && startJump) continue;
    if (i === last && endJump) continue;
    const enter: Span2 = i === 0 || (i === 1 && startJump) ? trackSpan(along(fromRect, c.axis)) : point(2 * full[i - 1]!.index);
    const exit: Span2 = i === last || (i === last - 1 && endJump) ? trackSpan(along(toRect, c.axis)) : point(2 * full[i + 1]!.index);
    segments.push({ channel: c, range: hull(enter, exit) });
  }
  return { segments, jumps };
}

/** The cells that a jump crosses: the tracks between its two channels, across the side span of the end rectangle. */
export function jumpCells(jump: Jump, endRect: CellRect): CellRect {
  const lo = Math.min(jump.from.index, jump.to.index) + 1, hi = Math.max(jump.from.index, jump.to.index);
  const across: TrackRange = { start: lo, end: hi };
  return jump.from.axis === 'v' ? { rows: endRect.rows, cols: across } : { rows: across, cols: endRect.cols };
}

/** True when a node rectangle blocks part of `segment`: the node spans across the channel there. */
export function blocks(rect: CellRect, segment: Segment): boolean {
  const { channel: c, range } = segment;
  const cross = c.axis === 'h' ? rect.rows : rect.cols;
  if (!(cross.start <= c.index && c.index < cross.end)) return false;
  const span = along(rect, c.axis);
  return range[0] < 2 * span.end && range[1] > 2 * (span.start - 1);
}
