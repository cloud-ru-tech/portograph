import type { LayoutModel, PathSegment, WrapRefusalProof } from '../model/layout.js';
import { linkIds } from '../model/link-ids.js';
import { pillId, sceneCounters } from '../score/scene.js';
import { publishedOverlayPath, sharedBlockers } from './overlay-paths.js';
import { strictCrossing } from './read/crossings.js';
import { hasPlacedCantonWrap, wrapCanton } from './read/lines.js';
import { compareId, portId } from './skeleton-graph.js';
import { paintedWrapContact, provedRefusal, wrapOverlayHead, wrapOverlayPill } from './wrap-refusal-proof.js';
import { WrapPlacementRefusal } from './placement-refusal.js';

const overlay = (link: LayoutModel['links'][number]): boolean => link.layer === 'overlay' && link.technique !== 'stub'
  && link.removed !== true && link.meshBus === undefined && link.attachments !== undefined;

/** Only a wrapped canton member with overlays needs a 7f preview at the placement boundary. */
export const needsCantonOverlayProof = (model: LayoutModel): boolean => hasPlacedCantonWrap(model) && model.links.some(overlay);

const runOf = ({ from, to }: PathSegment) => ({ from, to });

/** Check the paths 7f left before accepting a placement or sending a connector to the router. */
export function proveCantonOverlays(model: LayoutModel): void {
  const blockers = sharedBlockers(model), ids = linkIds(model.document);
  const links = model.links.filter(overlay).sort((a, b) => compareId(a.id, b.id))
    .map(link => ({ ...link, path: publishedOverlayPath(model, link, blockers) }));
  const byId = new Map(links.map(link => [ids[link.sourceIndex]!, link]));
  const pills = new Map(Object.values(model.nodes).flatMap(node => node.ports.flatMap(port => port.pill === undefined ? []
    : [[pillId(node.id, port), { ref: port.ref, box: port.pill.bounds }] as const])));
  const contacts = sceneCounters({ ...model, links }).linkOverForeignPill;
  const fault = (group: string): WrapRefusalProof | undefined => {
    const heads = new Map<string, typeof links>();
    for (const link of links) {
      const head = wrapOverlayHead(model, group, link);
      if (head === undefined) continue;
      const fan = heads.get(head) ?? [];
      for (const other of fan) for (const a of other.path.segments) for (const b of link.path.segments) if (strictCrossing(a, b)) {
        return { kind: 'overlay-crossed', links: [other.id, link.id], runs: [runOf(a), runOf(b)] };
      }
      fan.push(link);
      heads.set(head, fan);
    }
    for (const [linkId, pill] of contacts) {
      const link = byId.get(linkId), port = pills.get(pill);
      if (link !== undefined && port !== undefined && wrapOverlayPill(model, group, link, port.ref.node)) {
        const run = link.path.segments.find(segment => paintedWrapContact(link, segment, port.box));
        if (run !== undefined) return { kind: 'overlay-pill', link: link.id, port: portId(port.ref), run: runOf(run), box: port.box };
      }
    }
    return undefined;
  };
  const refused = (model.wrapRequests ?? []).flatMap(request => {
    if (request.state !== 'wrap' || wrapCanton(model, model.groups[request.group]) === undefined) return [];
    const proof = fault(request.group);
    return proof === undefined ? [] : [{ source: request.source, ...provedRefusal(proof) }];
  });
  if (refused.length) throw new WrapPlacementRefusal(refused, 'bundles');
}
