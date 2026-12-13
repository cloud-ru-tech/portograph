import type { InputDocument } from '../schema.js';
import type { AttachEnd, ResolvedLayout } from '../layout-file/types.js';
import { linkLabelSize } from '../text/index.js';

/** Reserve space across the channels of a straight, facing node-to-node route. */
export function straightLabelSpace(input: InputDocument, layout: ResolvedLayout, padding: number, outer: (end: AttachEnd) => number = () => 0): Map<string, number> {
  const needs = new Map<string, number>();
  const nodes = new Map(layout.nodes.map(n => [n.id, n.rect]));
  for (const link of layout.links) {
    const label = input.links[link.index]?.label, route = link.route;
    if (!label || !route || route.from.owner.kind !== 'node' || route.to.owner.kind !== 'node') continue;
    const a = nodes.get(route.from.owner.id)!, b = nodes.get(route.to.owner.id)!;
    const horizontal = route.from.side === 'E' && route.to.side === 'W' || route.from.side === 'W' && route.to.side === 'E';
    const vertical = route.from.side === 'S' && route.to.side === 'N' || route.from.side === 'N' && route.to.side === 'S';
    if (!horizontal && !vertical) continue;
    const axis = horizontal ? 'v' : 'h';
    const acrossA = horizontal ? a.rows : a.cols, acrossB = horizontal ? b.rows : b.cols;
    if (acrossA.end < acrossB.start || acrossB.end < acrossA.start || route.channels.some(c => c.axis !== axis)) continue;
    const forward = route.from.side === 'E' || route.from.side === 'S';
    const from = horizontal ? a.cols : a.rows, to = horizontal ? b.cols : b.rows;
    const low = forward ? from : to, high = forward ? to : from;
    if (low.end >= high.start) continue;
    const size = linkLabelSize(label);
    const fraction = link.labelPosition ?? 0.5;
    // End labels can intentionally overlap their node; they do not request an infinite gap.
    const reach = fraction > 0 && fraction < 1 ? 2 * Math.min(fraction, 1 - fraction) : 1;
    // A channel may carry a multiline block taller than it is wide.
    // Keep its existing clearance as well as room for the turned caption.
    const along = horizontal || route.direct ? size.width : Math.max(size.width,size.height);
    // Existing tracks in the gap only add space. No node changes its cell or span.
    // A port pill at an end covers its outer half of the line (see "Ports" in the format).
    const perChannel = Math.ceil(((along + 2 * padding) / reach + outer(route.from) + outer(route.to)) / (high.start - low.end));
    for (let n = low.end; n < high.start; n++) {
      const key = `${axis}${n}`;
      needs.set(key, Math.max(needs.get(key) ?? 0, perChannel));
    }
  }
  return needs;
}
