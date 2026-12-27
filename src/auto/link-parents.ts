import { enters } from './box.js';
import { boxesOverlap } from '../geometry/rotated-box.js';
import { bodySpans } from './halo.js';
import { labelArea } from './link-labels.js';
import type { Box } from '../geometry/types.js';
import type { Body, Drawing, Point, Wire } from './types.js';

/**
 * The draw.io parent of each link, by id: the body whose cell holds the edge, or `undefined` for the diagram layer.
 *
 * A link belongs to the nearest group or duo frame that holds both of its ends, so a person who moves, copies or deletes
 * the frame takes the link and its bends with it. An end on a frame is inside that frame: only an inward end has its
 * other end there. A link from a node to itself belongs to the node, since its bends must follow that node.
 * A line that runs outside the frame of its two ends stays with that frame too: its bends move, copy and fold with it.
 *
 * Only paint moves a link up. draw.io paints a cell with its parent, so a body that comes later than the subtree of the
 * parent covers the edge and its label. One rule decides that: walk up from the nearest owner to the first one after which
 * no body enters the line (`lines`, the drawn path by link id) or the painted label (`labelArea`, turned with its run).
 * The layer paints its edges last, so it always ends the walk. `order` is the body order of the export (`drawioOrder`).
 */
export function linkParents(d: Pick<Drawing, 'items' | 'links' | 'pins'>, lines: ReadonlyMap<string, readonly Point[]>, order: Body[]): Map<string, string | undefined> {
  const items = new Map(d.items.map(b => [b.id, b])), owners = new Map(d.pins.map(t => [t.id, items.get(t.owner)!]));
  const spans = bodySpans(d, order);
  const frames = (b: Body | undefined) => {
    const up: string[] = [];
    for (; b; b = b.parent === undefined ? undefined : items.get(b.parent)) if (b.kind === 'group') up.push(b.id);
    return up;
  };
  const covered = (id: string, line: readonly Point[], label: Box | undefined) => {
    const end = spans.get(id)!.end;
    return d.items.some(b => spans.get(b.id)!.start > end && ((label && boxesOverlap(label, b)) || line.some((q, i) => {
      const a = line[i - 1];
      return a && enters({ a, b: q, minX: Math.min(a.x, q.x), maxX: Math.max(a.x, q.x), minY: Math.min(a.y, q.y), maxY: Math.max(a.y, q.y) }, b);
    })));
  };
  const parent = (w: Wire) => {
    const from = owners.get(w.from)!, to = owners.get(w.to)!, other = new Set(frames(to));
    const holders = frames(from).filter(id => other.has(id));
    if (from === to && from.kind === 'node') holders.unshift(from.id);
    const line = lines.get(w.id)!, label = w.label && labelArea(w);
    return holders.find(id => !covered(id, line, label));
  };
  return new Map(d.links.map(w => [w.id, parent(w)]));
}
