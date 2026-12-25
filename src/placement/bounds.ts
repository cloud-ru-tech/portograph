/** `to >= from + gap`, in px. */
export interface Bound { from: number; to: number; gap: number }

/**
 * Lower bounds and their least solution from a common zero: the longest distances. Bounds come in units; a unit that
 * closes a positive cycle leaves the system as it was. A bound can have a negative gap, so two bounds fix a distance.
 * The caller keeps every gap a multiple of a power of two (`half`), so the sums are exact and a zero cycle stays zero.
 */
export class Bounds {
  /** The least solution, by vertex. */
  readonly at: number[] = [];
  private readonly out: Bound[][] = [];

  vertex() { this.out.push([]); return this.at.push(0) - 1; }

  /** Take all bounds that `unit` gives, with the vertices that it makes, or nothing. */
  add(unit: () => readonly Bound[]): boolean {
    const at = [...this.at], out = this.out.map(list => list.length);
    const held = unit().every(bound => { this.out[bound.from]!.push(bound); return this.raise(bound); });
    if (held) return true;
    this.at.length = this.out.length = at.length;
    at.forEach((value, v) => { this.at[v] = value; this.out[v]!.length = out[v]!; });
    return false;
  }

  /** The largest value that `v` can take while every other vertex stays: Infinity when nothing depends on it. */
  latest(v: number) { return this.out[v]!.reduce((n, b) => Math.min(n, this.at[b.to]! - b.gap), Infinity); }

  /**
   * One new bound on a solved system. Raise the vertex with the largest rise first: an old bound never passes on a
   * larger rise than it got, so each vertex moves once. A rise that comes back to the source is a positive cycle.
   */
  private raise({ from, to, gap }: Bound): boolean {
    const { at } = this, waiting = new Map<number, number>(), done = new Set<number>();
    const offer = (v: number, value: number) => {
      if (!done.has(v) && value > (waiting.get(v) ?? at[v]!)) waiting.set(v, value);
    };
    offer(to, at[from]! + gap);
    while (waiting.size) {
      let next = -1, most = 0;
      for (const [v, value] of waiting) if (value - at[v]! > most) { most = value - at[v]!; next = v; }
      if (next === from) return false;
      at[next] = waiting.get(next)!;
      waiting.delete(next);
      done.add(next);
      for (const b of this.out[next]!) offer(b.to, at[next]! + b.gap);
    }
    return true;
  }
}

/** A length rounded up to half a pixel, so that sums of lengths are exact. The allowance takes float noise, below `eps`. */
export const half = (length: number) => Math.ceil(length * 2 - 1e-9) / 2;
