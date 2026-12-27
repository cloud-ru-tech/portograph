import { enters } from './box.js';
import { boxesOverlap } from '../geometry/rotated-box.js';
import { bodySpans, haloOrder } from './halo.js';
import { labelArea } from './link-labels.js';
import type { Body, Drawing, Point, Wire } from './types.js';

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
 * `lines` is the drawn path of each link by id. The order depends on the drawing, never on the order of its lists (R3).
 */
export function drawioTree(d: Pick<Drawing, 'items' | 'links' | 'pins'>, lines: ReadonlyMap<string, readonly Point[]>): { order: Body[]; parents: Map<string, string | undefined> } {
  const items = new Map(d.items.map(b => [b.id, b])), owners = new Map(d.pins.map(t => [t.id, items.get(t.owner)!]));
  /** The body and the frames around it, the innermost first. */
  const chain = (b: Body | undefined) => {
    const up: Body[] = [];
    for (; b; b = b.parent === undefined ? undefined : items.get(b.parent)) up.push(b);
    return up;
  };
  const held = d.links.map(w => {
    const from = owners.get(w.from)!, to = owners.get(w.to)!, other = new Set(chain(to));
    const holders = chain(from).filter(b => other.has(b) && (b.kind === 'group' || from === to)).map(b => b.id);
    return { w, holders, over: holders.length ? covering(d.items, lines.get(w.id)!, w) : [] };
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
  const children = new Map<string | undefined, Body[]>();
  for (const b of haloOrder(d)) children.set(b.parent, [...children.get(b.parent) ?? [], b]);
  const order: Body[] = [];
  const visit = (b: Body) => { order.push(b); siblings(children.get(b.id) ?? []).forEach(visit); };
  siblings(children.get(undefined) ?? []).forEach(visit);

  /** `list` with each body after the siblings that must paint first. A contradiction costs as few links as the next step can.
   * `list` is in the order of `haloOrder`, which is total and decides the rest. */
  function siblings(list: Body[]) {
    const left = [...list], done: Body[] = [], unmet = new Map(list.map(b => [b.id, 0]));
    const change = (b: Body, sign: 1 | -1) => { for (const [id, n] of before.get(b.id) ?? []) if (unmet.has(id)) unmet.set(id, unmet.get(id)! + sign * n); };
    for (const b of list) change(b, 1);
    while (left.length) {
      let best = 0;
      for (let i = 1; i < left.length && unmet.get(left[best]!.id)!; i++) if (unmet.get(left[i]!.id)! < unmet.get(left[best]!.id)!) best = i;
      const [next] = left.splice(best, 1);
      done.push(next!);
      change(next!, -1);
    }
    return done;
  }

  const spans = bodySpans(d, order);
  return { order, parents: new Map(held.map(({ w, holders, over }) =>
    [w.id, holders.find(id => over.every(b => spans.get(b.id)!.start <= spans.get(id)!.end))])) };
}

/** The bodies that hide a part of a link when they paint after it: the line enters them, or its painted label
 * (`labelArea`, turned with its run) reaches into them. */
function covering(bodies: readonly Body[], line: readonly Point[], w: Wire): Body[] {
  const label = w.label && labelArea(w);
  const runs = line.slice(1).map((b, i) => {
    const a = line[i]!;
    return { a, b, minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x), minY: Math.min(a.y, b.y), maxY: Math.max(a.y, b.y) };
  });
  return bodies.filter(b => (label && boxesOverlap(label, b)) || runs.some(run => enters(run, b)));
}
