/**
 * The tracks of one axis (rows or columns) in drawio pixels, for the snap of moved nodes. The tracks of the exported
 * geometry stay in their order. A snap can add tracks: before the first track, after the last track, or between two
 * tracks (to put a node that hits another node in its own track). The final numbers come from the order of the tracks.
 */
export interface Track { pos: number; start: number; end: number; old?: number }

export class AxisGrid {
  /** All tracks, in pixel order. */
  private readonly tracks: Track[];
  private readonly old: Track[];
  /** Channel bands of the exported geometry: channel n is between track n and track n+1. */
  private readonly channels: { index: number; start: number; end: number }[];
  /** The pitch of a new track outside the grid: one empty track and one channel. */
  private readonly unit: number;
  private readonly gap: number;

  constructor(tracks: { start: number; size: number }[], channels: { index: number; start: number; size: number }[], offset: number, emptyTrack: number) {
    this.old = tracks.map((t, i) => ({ pos: t.start + t.size / 2 + offset, start: t.start + offset, end: t.start + t.size + offset, old: i + 1 }));
    this.tracks = [...this.old];
    this.channels = channels.map(c => ({ index: c.index, start: c.start + offset, end: c.start + c.size + offset }));
    const inner = this.channels.filter(c => c.index > 0 && c.index < tracks.length).map(c => c.end - c.start).sort((a, b) => a - b);
    this.gap = inner.length ? inner[Math.floor(inner.length / 2)]! : 24;
    this.unit = emptyTrack;
  }

  get count(): number { return this.old.length; }
  /** The bands of all tracks, in the order of their final numbers. */
  bands(): { start: number; end: number }[] { return this.tracks.map(t => ({ start: t.start, end: t.end })); }
  oldTrack(n: number): Track { return this.old[n - 1]!; }
  /** The final number of a track, from 1. */
  number(t: Track): number { return this.tracks.indexOf(t) + 1; }
  /** The final number of an exported channel. Channel 0 stays above the first exported track. */
  channel(index: number): number {
    if (!this.old.length) return index;
    return index === 0 ? this.number(this.old[0]!) - 1 : this.number(this.old[Math.min(index, this.old.length) - 1]!);
  }
  /** The exported channel whose band holds the pixel coordinate (1 px tolerance). */
  channelAt(at: number): number | undefined {
    return this.channels.find(c => at >= c.start - 1 && at <= c.end + 1)?.index;
  }

  /**
   * Candidate tracks: the tracks of the grid and enough virtual tracks before and after it to hold `at`.
   * A virtual track has no `old` and is not in the grid until `keep` adds it.
   */
  private candidates(from: number, to: number): Track[] {
    const first = this.tracks[0], last = this.tracks.at(-1);
    if (!first || !last) return [];
    const pitch = this.unit + this.gap;
    const before = Math.max(0, Math.ceil((first.start - from) / pitch) + 1);
    const after = Math.max(0, Math.ceil((to - last.end) / pitch) + 1);
    const out: Track[] = [];
    for (let k = before; k >= 1; k--) {
      const end = first.start - this.gap - (k - 1) * pitch;
      out.push({ pos: end - this.unit / 2, start: end - this.unit, end });
    }
    out.push(...this.tracks);
    for (let k = 1; k <= after; k++) {
      const start = last.end + this.gap + (k - 1) * pitch;
      out.push({ pos: start + this.unit / 2, start, end: start + this.unit });
    }
    return out;
  }

  /** Add the chosen virtual tracks, and the virtual tracks between them and the grid, so that the distance stays. */
  private keep(list: Track[], chosen: Track[]): void {
    const firstReal = list.findIndex(t => this.tracks.includes(t));
    const lastReal = list.length - 1 - [...list].reverse().findIndex(t => this.tracks.includes(t));
    const lo = Math.min(...chosen.map(t => list.indexOf(t))), hi = Math.max(...chosen.map(t => list.indexOf(t)));
    const add = [...list.slice(Math.min(lo, firstReal), firstReal), ...list.slice(lastReal + 1, Math.max(hi, lastReal) + 1)];
    for (const t of add) if (!this.tracks.includes(t)) this.tracks.push(t);
    this.tracks.sort((a, b) => a.pos - b.pos);
  }

  /**
   * The span of `length` tracks for a box centre. One track: the track whose band holds the centre (the nearest one
   * when two bands hold it); a centre between two tracks of the grid gets a new track at the centre, with the band
   * `half` to each side, so that the order of the centres stays. Else, and for a span: the span whose centre is
   * nearest (on a tie, the first), with new tracks outside the grid where it needs them.
   */
  snap(centre: number, length: number, half = this.unit / 2): Track[] {
    const first = this.tracks[0], last = this.tracks.at(-1);
    if (length === 1 && first && last) {
      const holding = this.tracks.filter(t => centre >= t.start - 1e-9 && centre <= t.end + 1e-9);
      if (holding.length) return [holding.reduce((b, t) => Math.abs(t.pos - centre) < Math.abs(b.pos - centre) ? t : b)];
      if (centre > first.start && centre < last.end) return this.insertAt(centre, 1, half);
    }
    const list = this.candidates(centre, centre);
    let best = 0, bestDistance = Infinity;
    for (let s = 0; s + length <= list.length; s++) {
      const mid = (list[s]!.start + list[s + length - 1]!.end) / 2, d = Math.abs(mid - centre);
      if (d < bestDistance - 1e-9) { best = s; bestDistance = d; }
    }
    const chosen = list.slice(best, best + length);
    // A new track outside the grid is at the centre of the node (within its band), so that nodes that share it later
    // keep the order of their centres.
    if (length === 1 && !this.tracks.includes(chosen[0]!) && centre >= chosen[0]!.start && centre <= chosen[0]!.end) chosen[0]!.pos = centre;
    this.keep(list, chosen);
    return chosen;
  }

  /** Add `count` new tracks at the pixel place `at`, in pixel order between the tracks around it. */
  insertAt(at: number, count: number, half: number): Track[] {
    const out: Track[] = [];
    for (let k = 0; k < count; k++) out.push({ pos: at + k * 1e-3, start: at - half, end: at + half });
    this.tracks.push(...out);
    this.tracks.sort((x, y) => x.pos - y.pos);
    return out;
  }

  /**
   * Add `count` new tracks after `after` (or before `before`), at `at` when it is between `after` and the next exported
   * track: the order of the centres stays when several nodes go next to one node.
   */
  insertNear(at: number, count: number, half: number, where: { after: Track } | { before: Track }): Track[] {
    // The bounds are the exported tracks around the place: new tracks between them stay in the order of their places.
    const i = this.tracks.indexOf('after' in where ? where.after : where.before);
    const lo = 'after' in where ? where.after.pos : this.tracks.slice(0, i).reverse().find(t => t.old !== undefined)?.pos ?? -Infinity;
    const hi = 'after' in where ? this.tracks.slice(i + 1).find(t => t.old !== undefined)?.pos ?? Infinity : where.before.pos;
    const step = Math.min(1e-3, (hi - lo) / (count + 2));
    const pos = Math.min(Math.max(at, lo + step), hi - step * (count + 1));
    return this.insertAt(pos, count, half).map((t, k) => Object.assign(t, { pos: pos + k * step }));
  }

  /** The tracks that the pixel range covers by at least half of their size; at least the nearest track. */
  cover(from: number, to: number): Track[] {
    const list = this.candidates(from, to);
    const covered = list.filter(t => Math.min(to, t.end) - Math.max(from, t.start) >= (t.end - t.start) / 2 - 1e-9);
    const chosen = covered.length ? list.slice(list.indexOf(covered[0]!), list.indexOf(covered.at(-1)!) + 1) : this.snapList(list, (from + to) / 2);
    this.keep(list, chosen);
    return chosen;
  }
  private snapList(list: Track[], centre: number): Track[] {
    return [list.reduce((b, t) => Math.abs(t.pos - centre) < Math.abs(b.pos - centre) ? t : b)];
  }

  /**
   * The track at a frame edge: `start` is the first track inside a left or top edge, `end` the last track inside a
   * right or bottom edge. The edge is nearest to the middle of the gap between that track and its neighbour.
   * `distance` is from the edge to that middle; `half` is half the size of the larger track at that boundary.
   */
  snapEdge(at: number, side: 'start' | 'end'): { track: Track; distance: number; half: number } {
    let best: { track: Track; distance: number; half: number } | undefined;
    this.tracks.forEach((t, i) => {
      const prev = this.tracks[i - 1], next = this.tracks[i + 1];
      const middle = side === 'start' ? (prev ? (prev.end + t.start) / 2 : t.start - this.gap / 2) : (next ? (t.end + next.start) / 2 : t.end + this.gap / 2);
      const distance = Math.abs(at - middle);
      // Half a track: of the larger of the two tracks at the boundary (a track that only spans cover can be 0 px).
      const other = side === 'start' ? prev : next, half = Math.max(t.end - t.start, other ? other.end - other.start : 0) / 2;
      if (!best || distance < best.distance - 1e-9) best = { track: t, distance, half };
    });
    return best!;
  }

  /** Take out tracks that `insert` added. */
  remove(tracks: Track[]): void {
    for (const t of tracks) { const i = this.tracks.indexOf(t); if (i >= 0 && t.old === undefined) this.tracks.splice(i, 1); }
  }
}
