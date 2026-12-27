import type { InputDocument } from '../schema.js';
import type { AttachEnd, ResolvedLayout } from '../layout-file/types.js';
import { onFrame } from '../attachment.js';
import { exitSide, opposite } from '../layout-file/ends.js';
import { adjacentChannel } from '../layout-file/route.js';
import { linkLabelSize } from '../text/index.js';

/** A straight caption needs space between the centres of its ends. A frame line
 * divides its channel, so widening the whole band cannot help an inward link. */
export function straightLabelSpace(input: InputDocument, layout: ResolvedLayout, padding: number, outer: (end: AttachEnd) => number) {
  const band = new Map<string, number>(), middle = new Map<string, number>(), inside = new Map<string, number>();
  const cells = new Map([...layout.nodes, ...layout.groups].map(n => [n.id, n.rect]));
  const reserve = (map: Map<string, number>, key: string, size: number) => map.set(key, Math.max(map.get(key) ?? 0, Math.ceil(size)));
  for (const link of layout.links) {
    const label = input.links[link.index]?.label, route = link.route;
    if (!label || !route) continue;
    const { from, to } = route;
    if ([from, to].some(e => onFrame(e.owner) && !e.placed)) continue;
    const start = exitSide(input, from, to), end = exitSide(input, to, from);
    if (start !== opposite[end]) continue;
    const horizontal = start === 'E' || start === 'W';
    const a = cells.get(from.owner.id)!, b = cells.get(to.owner.id)!;
    const acrossA = horizontal ? a.rows : a.cols, acrossB = horizontal ? b.rows : b.cols;
    const { axis, index: first } = adjacentChannel(a, from.side);
    if (acrossA.end < acrossB.start || acrossB.end < acrossA.start || route.channels.some(c => c.axis !== axis)) continue;
    const last = adjacentChannel(b, to.side).index;
    const [low, high] = start === 'E' || start === 'S' ? [first, last] : [last, first];
    if (low > high) continue;
    const size = linkLabelSize(label);
    const fraction = link.labelPosition ?? 0.5;
    // End labels can intentionally overlap their node. Do not request an infinite gap.
    const f = fraction > 0 && fraction < 1 ? fraction : 0.5;
    const along = horizontal || route.direct ? size.width : Math.max(size.width, size.height);
    const left = outer(from), right = outer(to);
    if (!onFrame(from.owner) && !onFrame(to.owner)) {
      const need = (along + 2 * padding) / (2 * Math.min(f, 1 - f)) + left + right;
      for (let n = low; n <= high; n++) reserve(band, axis + n, need / (high - low + 1));
      continue;
    }
    // A long name at just one end needs its own half-depth before its share
    // of the line can hold half the caption. Both halves are already reserved.
    const half = along / 2 + padding;
    const clear = Math.max((half + left) / f, (half + right) / (1 - f)) - left - right;
    const inward = start !== from.side ? from : end !== to.side ? to : undefined;
    if (inward) reserve(inside, inward.owner.id + ' ' + inward.side, clear);
    else for (let n = low; n <= high; n++) reserve(middle, axis + n, clear / (high - low + 1));
  }
  return { band, middle, inside };
}
