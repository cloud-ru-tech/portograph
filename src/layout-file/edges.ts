import type { ResolvedGroup } from './types.js';

/**
 * The slot (nesting height) of each frame line among the frame lines on the same side of the same channel. `edge`
 * gives the channel index of the side of a group. Slot 0 is nearest to the track; a group is one slot above each
 * group nested in it on that edge. `tie` gives the edge set of a group (the id of its first group), from the edge
 * words: all groups of one set take the highest slot of the set, and their parents go out with them.
 *
 * `ok` is false when the sets cannot hold (a set needs a group outside and inside one line); `failed` gives the
 * channel index of each such edge. The layout check reports it as `group-edge`; the geometry step uses only layouts
 * without errors.
 */
export function edgeSlots(groups: ResolvedGroup[], edge: (g: ResolvedGroup) => number, isAncestor: (a: string, d: string) => boolean,
  tie: (g: ResolvedGroup) => string | undefined = () => undefined): { slots: Map<string, number>; ok: boolean; failed: number[] } {
  const result = new Map<string, number>();
  const byEdge = new Map<number, ResolvedGroup[]>();
  for (const g of groups) byEdge.set(edge(g), [...(byEdge.get(edge(g)) ?? []), g]);
  const failed: number[] = [];
  for (const [index, list] of byEdge) {
    const floor = new Map<string, number>();
    const sets = new Map<string, ResolvedGroup[]>();
    for (const g of list) { const t = tie(g); if (t !== undefined) sets.set(t, [...(sets.get(t) ?? []), g]); }
    // Each round raises at least one set by one slot; a slot is at most the number of groups on the edge.
    for (let round = 0; ; round++) {
      const local = new Map<string, number>();
      const slot = (g: ResolvedGroup): number => {
        const known = local.get(g.id);
        if (known !== undefined) return known;
        const inner = list.filter(d => isAncestor(g.id, d.id)).map(slot);
        const value = Math.max(floor.get(g.id) ?? 0, inner.length ? Math.max(...inner) + 1 : 0);
        local.set(g.id, value);
        return value;
      };
      list.forEach(slot);
      let changed = false;
      for (const members of sets.values()) {
        const top = Math.max(...members.map(g => local.get(g.id)!));
        for (const g of members) if (local.get(g.id)! < top) { floor.set(g.id, top); changed = true; }
      }
      if (!changed) { for (const [id, v] of local) result.set(id, v); break; }
      if (round > list.length + 1) { failed.push(index); for (const [id, v] of local) result.set(id, v); break; }
    }
  }
  return { slots: result, ok: !failed.length, failed };
}
