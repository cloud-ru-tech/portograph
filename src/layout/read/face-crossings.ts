import type { LayoutLink, LayoutModel, LayoutPort, Point, Side } from '../../model/index.js';
import type { Piece } from '../../geometry/planar.js';
import { pathBends } from '../objective.js';
import { linkLayer } from '../link-layer.js';
import { compareId, portId } from '../skeleton-graph.js';
import { alongOf } from '../far-end-faults.js';
import { faceKey } from '../turn-order.js';
import { strictCrossing } from './crossings.js';

export const crossingLinks = (model: LayoutModel): LayoutLink[] => model.links.filter(link =>
  link.attachments !== undefined && link.technique !== 'stub' && !link.removed && link.meshBus === undefined && (link.path?.segments.length ?? 0) > 0);

interface End { port: LayoutPort; link: LayoutLink; line: Piece }
export interface FaceCrossing { node: string; side: Side; ends: readonly [End, End]; kind: 'routed/routed' | 'routed/overlay' | 'overlay/overlay' }

/** A pair-face match of the settled drawing. Move the anchors along the face and keep each drawn end's pill-tip offset. */
export function straightFaceMatches(model: LayoutModel, accepts: (link: LayoutLink) => boolean = () => true): FaceCrossing[] {
  const local = new Map(Object.values(model.nodes).flatMap(node => node.ports.map(port => [portId(port.ref), port] as const)));
  const faces = new Map<string, { node: string; side: Side; ends: End[] }>();
  for (const link of crossingLinks(model)) {
    if (!accepts(link) || pathBends(link) !== 0) continue;
    const { from, to } = link.attachments!, pieces = link.path!.segments;
    const first = pieces[0]!.from, last = pieces.at(-1)!.to;
    for (const [ref, near, far] of [[from, first, last], [to, last, first]] as const) {
      const port = local.get(portId(ref));
      if (port?.side === undefined || port.anchor === undefined) throw new Error(`Drawn end ${portId(ref)} has no face or anchor`);
      const key = faceKey(ref.node, port.side), face = faces.get(key) ?? { node: ref.node, side: port.side, ends: [] };
      face.ends.push({ port, link, line: { from: near, to: far } });
      faces.set(key, face);
    }
  }
  const matches: FaceCrossing[] = [];
  for (const { node, side, ends } of [...faces.values()].sort((a, b) => compareId(a.node, b.node) || compareId(a.side, b.side))) {
    const at = alongOf(side);
    ends.sort((a, b) => compareId(portId(a.port.ref), portId(b.port.ref)) || compareId(a.link.id, b.link.id));
    const exchanged = (one: End, other: End): Piece => ({
      from: { ...one.line.from, [at]: one.line.from[at] + other.port.anchor![at] - one.port.anchor![at] } satisfies Point,
      to: one.line.to,
    });
    for (const [i, a] of ends.entries()) for (let j = i + 1; j < ends.length; j++) {
      const b = ends[j]!;
      if (a.link === b.link || a.port === b.port || !strictCrossing(a.line, b.line) || strictCrossing(exchanged(a, b), exchanged(b, a))) continue;
      const one = linkLayer(a.link), two = linkLayer(b.link);
      const kind = one !== two ? 'routed/overlay' : one === 'routed' ? 'routed/routed' : 'overlay/overlay';
      matches.push({ node, side, ends: [a, b], kind });
    }
  }
  return matches;
}

export const faceCrossingId = (match: FaceCrossing): string => JSON.stringify([match.node, match.side, ...match.ends.map(end => end.link.id).sort(compareId)]);
