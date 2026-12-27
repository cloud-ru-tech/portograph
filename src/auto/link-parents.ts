import { enters } from './box.js';
import { boxesOverlap } from '../geometry/rotated-box.js';
import { bodySpans, haloOrder } from './halo.js';
import type { Box } from '../geometry/types.js';
import type { Pin, Point, TreeBody, Wire } from './types.js';

/** What a cell tree reads of a drawing, so that the export of a hand layout can ask for one too. */
interface Tree<B extends TreeBody, W extends Pick<Wire, 'id' | 'from' | 'to' | 'points'>> {
  items: readonly B[]; links: readonly W[]; pins: readonly Pick<Pin, 'id' | 'owner'>[];
}

/**
 * The cell tree of a draw.io file: the bodies in the order in which draw.io paints them, and the parent of each link by id,
 * `undefined` for the diagram layer.
 *
 * A link belongs to the nearest group or duo frame that holds both of its ends, so a person who moves, copies, folds or
 * deletes the frame takes the link and its bends with it. An end on a frame is inside that frame: only an inward end has its
 * other end there. A link from a node to itself belongs to the node, since its bends must follow that node.
 * A line that runs outside the frame of its two ends stays with that frame too.
 *
 * draw.io paints a cell with its parent, so a body that comes after the subtree of the parent covers the link. One rule says
 * which bodies can do that (`covering`), and the order of the siblings puts them before that subtree. Two frames can ask for
 * opposite orders. Then the one that costs fewer links gives way, and such a link moves up to the first holder after which no
 * body covers it. The layer paints its links last, so it always ends that walk.
 *
 * `lines` is the drawn path of each link by id, and `label` the box of its painted label, turned with its run. The order depends on the drawing, never on the order of its lists (R3).
 */
export function drawioTree<B extends TreeBody, W extends Pick<Wire, 'id' | 'from' | 'to' | 'points'>>(
  d: Tree<B, W>, lines: ReadonlyMap<string, readonly Point[]>, label: (w: W) => Box | undefined,
): { order: B[]; parents: Map<string, string | undefined> } {
  const items = new Map(d.items.map(b => [b.id, b])), owners = new Map(d.pins.map(t => [t.id, items.get(t.owner)!]));
  /** The body and the frames around it, the innermost first. */
  const chain = (b: B | undefined) => {
    const up: B[] = [];
    for (; b; b = b.parent === undefined ? undefined : items.get(b.parent)) up.push(b);
    return up;
  };
  const held = d.links.map(w => {
    const from = owners.get(w.from)!, to = owners.get(w.to)!, other = new Set(chain(to));
    const holders = chain(from).filter(b => other.has(b) && (b.kind === 'group' || from === to)).map(b => b.id);
    return { w, holders, over: holders.length ? covering(d.items, lines.get(w.id)!, label(w)) : [] };
  });

  // `before.get(a)!.get(b)` is the number of links that need the subtree of `a` before the subtree of its sibling `b`.
  const before = new Map<string, Map<string, number>>();
  for (const { holders: [nearest], over } of held) {
    if (nearest === undefined) continue;
    const own = chain(items.get(nearest)).reverse(), pairs = new Map<string, string>();
    for (const body of over) {
      const other = chain(body).reverse(), k = other.findIndex((b, i) => b !== own[i]);
      // A frame around the holder paints before it, and a body inside the holder before the links of the holder.
      if (k >= 0 && k < own.length) pairs.set(other[k]!.id, own[k]!.id);
    }
    for (const [a, b] of pairs) {
      const row = before.get(a) ?? before.set(a, new Map()).get(a)!;
      row.set(b, (row.get(b) ?? 0) + 1);
    }
  }
  const children = new Map<string | undefined, B[]>();
  for (const b of haloOrder(d)) children.set(b.parent, [...children.get(b.parent) ?? [], b]);
  const order: B[] = [];
  const visit = (b: B) => { order.push(b); siblings(children.get(b.id) ?? []).forEach(visit); };
  siblings(children.get(undefined) ?? []).forEach(visit);

  /** `list` with each body after the siblings that must paint first. When each body waits for another one, there is a
   * contradiction. Then only a body of a contradiction that waits for nothing outside it can be next, so no other link pays for it.
   * Among these, the next one costs the fewest links, and then `list` decides, which is in the total order of `haloOrder`. */
  function siblings(list: B[]) {
    const left = [...list], done: B[] = [], unmet = new Map(list.map(b => [b.id, 0]));
    const change = (b: B, sign: 1 | -1) => { for (const [id, n] of before.get(b.id) ?? []) if (unmet.has(id)) unmet.set(id, unmet.get(id)! + sign * n); };
    /** The bodies of `left` that wait for `b`, directly or through others. */
    const waiting = (b: B) => {
      const found = new Set<string>(), todo = [b.id];
      for (const at of todo) for (const id of before.get(at)?.keys() ?? []) if (unmet.has(id) && !found.has(id)) { found.add(id); todo.push(id); }
      return found;
    };
    const contradicting = () => {
      const after = new Map(left.map(b => [b.id, waiting(b)]));
      return left.filter(b => left.every(a => !after.get(a.id)!.has(b.id) || after.get(b.id)!.has(a.id)));
    };
    for (const b of list) change(b, 1);
    while (left.length) {
      const next = left.find(b => !unmet.get(b.id)) ?? contradicting().reduce((a, b) => unmet.get(b.id)! < unmet.get(a.id)! ? b : a);
      done.push(next);
      left.splice(left.indexOf(next), 1);
      unmet.delete(next.id);
      change(next, -1);
    }
    return done;
  }

  const spans = bodySpans(d, order);
  return { order, parents: new Map(held.map(({ w, holders, over }) =>
    [w.id, holders.find(id => over.every(b => spans.get(b.id)!.start <= spans.get(id)!.end))])) };
}

/** The bodies that hide a part of a link when they paint after it: the line enters them, or its painted label reaches into them. */
function covering<B extends TreeBody>(bodies: readonly B[], line: readonly Point[], label: Box | undefined): B[] {
  const runs = line.slice(1).map((b, i) => {
    const a = line[i]!;
    return { a, b, minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x), minY: Math.min(a.y, b.y), maxY: Math.max(a.y, b.y) };
  });
  return bodies.filter(b => (label && boxesOverlap(label, b)) || runs.some(run => enters(run, b)));
}
