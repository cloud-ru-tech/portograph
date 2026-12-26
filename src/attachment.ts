/** Which side of a group frame a link end belongs to (ADR-0033, CODING_STANDARDS R1).
 *
 * An end on a frame of G leaves *inward* when the owner of the other end is G or is in G at any
 * depth, else *outward*. The group tree of the topology decides it, never a coordinate, so no
 * drawing stores it. This module is the one owner of the rule, for the automatic and the hand path:
 * a router, a pass or a check reads the answer here and does not derive it again. */

/** The group that directly holds an item, or undefined at the root. */
export type ParentOf = (id: string) => string | undefined;

/** Whether a link end on the frame of group `frame` leaves inward: `other`, the owner of the other
 * end, is the group itself or is in it at any depth. A duo is one more level of the parents. */
export function leavesInward(frame: string, other: string, parentOf: ParentOf): boolean {
  const seen = new Set<string>();
  for (let id: string | undefined = other; id !== undefined; id = parentOf(id)) {
    if (id === frame) return true;
    if (seen.has(id)) throw new Error(`The groups around ${other} hold each other`);
    seen.add(id);
  }
  return false;
}

/** Whether a port or a link end with this owner stands on a frame. Read the owner, never the kind of
 * the pin: an unnamed group end and a named group port are both on a frame. */
export function onFrame(owner: { kind: string } | undefined): boolean {
  return owner?.kind === 'group';
}

/** Both answers for the pins of one network or drawing. */
export function frameEnds(items: Iterable<{ id: string; kind: string; parent?: string }>) {
  const byId = new Map<string, { kind: string; parent?: string }>();
  for (const item of items) byId.set(item.id, item);
  const parentOf: ParentOf = id => byId.get(id)?.parent;
  const framed = (pin: { owner: string }) => onFrame(byId.get(pin.owner));
  return {
    /** Whether `pin` is on a frame. */
    onFrame: framed,
    /** Whether the link end on `pin` leaves inward, when the link has its other end on `other`.
     * False for a pin that is not on a frame. */
    inward: (pin: { owner: string }, other: { owner: string }) =>
      framed(pin) && leavesInward(pin.owner, other.owner, parentOf),
  };
}
