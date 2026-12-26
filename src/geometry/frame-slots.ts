import { ALIGN_TOLERANCE } from './align.js';
import type { Side, TrackRange } from '../layout-file/types.js';
import type { GroupGeometry, TrackGeometry } from './types.js';

/** Only whole pitches on a track are usable. The title on this side also cuts the track. */
export interface FrameRun {
  id: string;
  side: Side;
  count: number;
  pitch: number;
  range: TrackRange;
  title: number;
}

export function growFrameTracks(sizes: number[], runs: FrameRun[]): void {
  // Process overlapping ranges in a stable order. Identical needs are interchangeable.
  const sorted = [...runs].sort((a, b) => a.range.end - a.range.start - (b.range.end - b.range.start)
    || a.range.start - b.range.start || b.pitch - a.pitch || b.count - a.count || b.title - a.title);
  for (const { count, pitch, range: { start, end }, title } of sorted) {
    const tracks = Array.from({ length: end - start + 1 }, (_, i) => start + i);
    // Channels within a span cannot hold a point. Spread missing length over the tracks alone.
    const short = (count + 1) * pitch + title - tracks.reduce((n, i) => n + sizes[i]!, 0);
    if (short > 0) for (const i of tracks) sizes[i]! += Math.ceil(short / tracks.length);
    const capacity = (i: number) => Math.floor(sizes[i]! / pitch);
    const missing = count - tracks.reduce((n, i) => n + capacity(i), 0);
    if (missing <= 0) continue;
    // Each extra pitch costs least on the track with the longest remainder. Ties go
    // to the centre, then the lower index. At most one addition per missing place.
    const cost = (i: number) => (capacity(i) + 1) * pitch - sizes[i]!;
    const distance = (i: number) => Math.abs(2 * i - start - end);
    for (let k = 0; k < missing; k++) {
      const i = tracks.reduce((a, b) => cost(b) < cost(a) || (cost(b) === cost(a) && distance(b) < distance(a)) ? b : a);
      sizes[i] = (capacity(i) + 1) * pitch;
    }
  }
}

export interface FramePlaces {
  even: number[];
  fits: (at: number) => boolean;
  remaining: (at: number) => number;
  after: (at: number, count: number) => number[] | undefined;
}

export function framePlaces(run: FrameRun, group: GroupGeometry, tracks: TrackGeometry[], gap: number): FramePlaces {
  const { range, pitch, count } = run;
  const title = group.label.box;
  const free = tracks.slice(range.start - 1, range.end).flatMap((t): [number, number][] => {
    const a = t.start, b = a + t.size;
    return run.title ? [[a, Math.min(b, title.x - gap)], [Math.max(a, title.x + title.w + gap), b]] : [[a, b]];
  }).map(([a, b]) => ({ lo: a, hi: b })).filter(t => t.hi - t.lo >= pitch);
  // Distribute ordered points by whole capacity, then centre each selected run
  // within its interval. Adjacent boxes keep at least a full pitch.
  const spread = (n: number, start = -Infinity) => {
    const spans = free.map(({ lo, hi }) => ({ lo: Math.max(lo, start), hi }));
    const slots = spans.map(t => Math.max(0, Math.floor((t.hi - t.lo) / pitch)));
    const total = slots.reduce((a, b) => a + b, 0);
    if (total < n) return undefined;
    let used = 0, offset = 0;
    return spans.flatMap(({ lo, hi }, i) => {
      offset += slots[i]!;
      const take = Math.round(offset * n / total) - used;
      used += take;
      return Array.from({ length: take }, (_, j) => lo + (j + 0.5) * (hi - lo) / take);
    });
  };
  return {
    even: spread(count) ?? [],
    fits: at => free.some(t => at >= t.lo + pitch / 2 - ALIGN_TOLERANCE && at <= t.hi - pitch / 2 + ALIGN_TOLERANCE),
    remaining: at => free.reduce((n, t) => n + Math.max(0, t.hi - Math.max(t.lo, at)), 0),
    after: (at, n) => n ? spread(n, at + pitch / 2) : [],
  };
}
