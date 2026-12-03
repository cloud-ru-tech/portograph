import type { GroupTitleSide } from '../../model/document.js';
import type { LayoutGroup, LayoutModel } from '../../model/layout.js';
import { frameNodes } from '../frames.js';
import { findPort } from '../row-paths.js';
import { portId } from '../skeleton-graph.js';

/**
 * Shared readers: the edge a title takes (ADR-0011): the horizontal edge with fewer routed link ports, so the title sits opposite
 * the links that enter it. Ties keep the top. Two modes count different ports, and a frame title and a cell title can land on
 * different edges for the same ports when a link runs inside the frame:
 *
 * - `groupTitleEdge` first reads the authored side, then counts every routed port of the group's nodes.
 *   Read for a group's own title and by the mesh bus.
 * - `automaticFrameTitleEdge` counts only the ports of links that cross the frame's boundary. A link between two cells of one
 *   frame is inside it and asks nothing of the title. The frame title resolver reads this when the author supplied no usable side.
 *
 * Both read frozen port topology (`naturalSide` first), so placement, publication and restore agree. A stub draws no path and
 * is not counted.
 */

/** The count of top and bottom ports of `members`, over the routed links; `crossingOnly` keeps only the links with one end outside `members`. */
function countPorts(model: LayoutModel, members: ReadonlySet<string>, crossingOnly: boolean): GroupTitleSide {
  const counts = { top: 0, bottom: 0 };
  for (const link of model.links) {
    if (link.layer !== 'routed' || link.technique === 'stub' || !link.attachments) continue;
    const ends = [link.attachments.from, link.attachments.to];
    if (crossingOnly && members.has(ends[0]!.node) === members.has(ends[1]!.node)) continue;
    for (const ref of ends) {
      if (!members.has(ref.node)) continue;
      const found = findPort(model, ref), side = found === undefined ? undefined : found.naturalSide ?? found.side;
      if (side === 'top' || side === 'bottom') counts[side]++;
    }
  }
  return counts.top > counts.bottom ? 'bottom' : 'top';
}

/** Mode `all ports`: the edge of a group's title, before any title is moved. */
export function groupTitleEdge(model: LayoutModel, group: LayoutGroup): GroupTitleSide {
  const requested = model.document.groups[group.id]?.titleSide;
  if (requested !== undefined) return model.freeze?.titleSides?.find(title => title.group === group.id)?.side ?? requested;
  return countPorts(model, new Set(group.nodes), false);
}

/** Mode `boundary-crossing ports`: the edge of a frame's title, before any title is moved. Reads every node of the frame's cells and child frames. */
export function automaticFrameTitleEdge(model: LayoutModel, frame: string): GroupTitleSide {
  return countPorts(model, new Set(frameNodes(model, frame)), true);
}

/** The routed ports crossing the duo boundary, each port once even when it feeds a fan. */
export function duoTitlePorts(model: LayoutModel, members: ReadonlySet<string>) {
  const ports = new Map<string, { node: string; port: NonNullable<ReturnType<typeof findPort>>; count: number }>();
  for (const link of model.links) {
    if (link.layer !== 'routed' || link.technique === 'stub' || !link.attachments) continue;
    const { from, to } = link.attachments;
    if (members.has(from.node) === members.has(to.node)) continue;
    const ref = members.has(from.node) ? from : to, port = findPort(model, ref);
    if (port === undefined) continue;
    const id = portId(ref), prior = ports.get(id);
    if (prior === undefined) ports.set(id, { node: ref.node, port, count: 1 });
    else prior.count++;
  }
  return ports;
}
