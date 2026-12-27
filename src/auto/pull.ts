import { frameEnds } from '../attachment.js';
import type { Network, Pin } from './types.js';

/** Two items that a pin on a frame joins as placement neighbours: their ids, the lesser first. */
export type Pull = readonly [string, string];

/**
 * The pull through a port (ADR-0033): the item beyond an outward end and the item beyond an inward end of one pin on a
 * frame are placement neighbours, as if one link joined them. A packer then puts the member at the side of the frame
 * where the port is, and the item outside near it. Without this a packer sees only a link from the item outside to the
 * frame and a link from the frame to the member, and the member can stand anywhere in the frame.
 *
 * - A far end on another frame passes the pull on: the neighbours are the items beyond that pin, on its other side.
 *   So a chain through nested frames and a link between two frames side by side reach the members. A far pin with
 *   nothing beyond it gives its own frame.
 * - A link between two pins of one frame runs inside it and passes nothing on. This holds for a self-link too.
 * - An item is never a neighbour of a frame that holds it.
 *
 * The group tree and the links decide the pairs, never a coordinate (`frameEnds`, the one owner of the direction).
 * Each pair comes once, also for parallel links, and the pairs are in the order of their ids, so the order of the
 * input has no effect (R3). The list is empty on a sheet with no pin on a frame that has links on both sides.
 *
 * The work is counted in `work.visits` (R4): the far pins of each pin and side are read once, and the items beyond
 * them are one set for each pin and side. So the visits are at most twice the links plus the items that the sets
 * hold, and never the count of the paths through a chain of ports. Each pair of sets gives its products once.
 *
 * One search computes the pairs once and gives them to each scene (`SearchJob.pull`, `SceneOptions.pull`).
 */
export function pullPairs(net: Pick<Network, 'items' | 'pins' | 'links'>, work: { visits: number } = { visits: 0 }): Pull[] {
  const ends = frameEnds(net.items);
  const pins = new Map(net.pins.map(p => [p.id, p]));
  // The far pins of each pin on a frame, by the side on which its link leaves. Parallel links give one far pin.
  const far = new Map<string, { inward: Set<Pin>; outward: Set<Pin> }>();
  for (const link of net.links) for (const [id, other] of [[link.from, link.to], [link.to, link.from]] as const) {
    const pin = pins.get(id)!, end = pins.get(other)!;
    if (!ends.onFrame(pin) || end.owner === pin.owner) continue;
    if (!far.has(id)) far.set(id, { inward: new Set(), outward: new Set() });
    far.get(id)![ends.inward(pin, end) ? 'inward' : 'outward'].add(end);
  }
  if (!far.size) return [];
  // The items beyond a pin on one side: one set for each pin and side, made once.
  // A step through a far pin goes up to a frame that holds this one, across to a frame beside it, or down into a
  // frame, and after a step across or down every further step goes down. The group tree is finite, so this ends.
  const sets = new Map<string, ReadonlySet<string>>();
  const none: ReadonlySet<string> = new Set();
  const beyond = (pin: Pin, inward: boolean): ReadonlySet<string> => {
    const key = (inward ? 'i' : 'o') + pin.id, known = sets.get(key);
    if (known) return known;
    const list = far.get(pin.id)?.[inward ? 'inward' : 'outward'];
    let owners = none, own: Set<string> | undefined;
    for (const end of list ?? []) {
      work.visits++;
      const further = ends.onFrame(end) ? beyond(end, !ends.inward(end, pin)) : none;
      // The set of the one far pin of a link in a chain is the set of this pin too: no copy.
      if (further.size && list!.size === 1) { owners = further; break; }
      owners = own ??= new Set();
      if (!further.size) own.add(end.owner);
      else for (const id of further) { work.visits++; own.add(id); }
    }
    sets.set(key, owners);
    return owners;
  };
  const pairs = new Map<string, Pull>(), done = new Map<ReadonlySet<string>, Set<ReadonlySet<string>>>();
  for (const id of far.keys()) {
    const pin = pins.get(id)!, inside = beyond(pin, true);
    if (!inside.size) continue;
    const outside = beyond(pin, false);
    // The pins of a chain share their sets. Each pair of sets gives its products once.
    if (done.get(outside)?.has(inside)) continue;
    if (!done.has(outside)) done.set(outside, new Set());
    done.get(outside)!.add(inside);
    for (const a of outside) for (const b of inside) {
      if (ends.within(a, b) || ends.within(b, a)) continue;
      const pair: Pull = a < b ? [a, b] : [b, a];
      pairs.set(pair[0] + '\u0000' + pair[1], pair);
    }
  }
  // Last key: the second id. A pair is in the list once.
  return [...pairs.values()].sort((p, q) => p[0] < q[0] ? -1 : p[0] > q[0] ? 1 : p[1] < q[1] ? -1 : 1);
}
