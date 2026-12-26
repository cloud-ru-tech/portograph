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
 */
export function pullPairs(net: Pick<Network, 'items' | 'pins' | 'links'>): Pull[] {
  const ends = frameEnds(net.items);
  const pins = new Map(net.pins.map(p => [p.id, p]));
  // The far pins of each pin on a frame, by the side on which its link leaves.
  const far = new Map<string, { inward: Pin[]; outward: Pin[] }>();
  for (const link of net.links) for (const [id, other] of [[link.from, link.to], [link.to, link.from]] as const) {
    const pin = pins.get(id)!, end = pins.get(other)!;
    if (!ends.onFrame(pin) || end.owner === pin.owner) continue;
    if (!far.has(id)) far.set(id, { inward: [], outward: [] });
    far.get(id)![ends.inward(pin, end) ? 'inward' : 'outward'].push(end);
  }
  if (!far.size) return [];
  // A step through a far pin goes up to a frame that holds this one, across to a frame beside it, or down into a
  // frame, and after a step across or down every further step goes down. The group tree is finite, so this ends.
  const beyond = (pin: Pin, inward: boolean): string[] => (far.get(pin.id)?.[inward ? 'inward' : 'outward'] ?? []).flatMap(end => {
    if (!ends.onFrame(end)) return [end.owner];
    const further = beyond(end, !ends.inward(end, pin));
    return further.length ? further : [end.owner];
  });
  const pairs = new Map<string, Pull>();
  for (const id of far.keys()) {
    const pin = pins.get(id)!, inside = beyond(pin, true);
    if (inside.length) for (const a of beyond(pin, false)) for (const b of inside) {
      if (ends.within(a, b) || ends.within(b, a)) continue;
      const pair: Pull = a < b ? [a, b] : [b, a];
      pairs.set(pair[0] + '\u0000' + pair[1], pair);
    }
  }
  // Last key: the second id. A pair is in the list once.
  return [...pairs.values()].sort((p, q) => p[0] < q[0] ? -1 : p[0] > q[0] ? 1 : p[1] < q[1] ? -1 : 1);
}
