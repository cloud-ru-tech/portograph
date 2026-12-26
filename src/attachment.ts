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
  // Compare each group with one earlier group, and move that mark at each doubled distance: a loop
  // meets its mark, and the walk needs no memory.
  let mark: string | undefined, steps = 0, next = 1;
  for (let id: string | undefined = other; id !== undefined; id = parentOf(id)) {
    if (id === frame) return true;
    if (id === mark) throw new Error(`The groups around ${other} hold each other`);
    if (++steps === next) { mark = id; next *= 2; }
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
    /** Whether an item is group `frame` or is in it. A link with two such ends runs inside that frame. */
    within: (id: string, frame: string) => leavesInward(frame, id, parentOf),
  };
}

/** Whether a link of the scene ends on a frame. The extra tries of the search that only such ends need
 * read this, so a sheet with no link end on a frame gets none of them. A declared group port with no link is no
 * such end, but it is new input: its box has room in its frame, so only a sheet with no unnamed end on a group and
 * no declared group port keeps its drawing (ADR-0033). */
export function hasFrameEnd({ items, pins }: { items: Iterable<{ id: string; kind: string }>; pins: readonly { owner: string; active: boolean }[] }) {
  const ends = frameEnds(items);
  return pins.some(p => p.active && ends.onFrame(p));
}

/** Whether an unnamed end or a declared port stands on a frame, also a port with no link. Without one, a sheet keeps
 * its drawing (ADR-0033). */
export function hasFramePin({ items, pins }: { items: Iterable<{ id: string; kind: string }>; pins: readonly { owner: string }[] }) {
  return pins.some(frameEnds(items).onFrame);
}
