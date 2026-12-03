import type { LayoutModel, WrapOverlayClaim } from '../model/layout.js';
import { serializeLayoutModel, type SavedLayout } from '../model/model.js';
import { linkIds } from '../model/link-ids.js';
import { pillId, sceneCounters } from '../score/scene.js';
import { publishedOverlayPath, sharedBlockers } from './overlay-paths.js';
import { hasPlacedCantonWrap, wrapCanton } from './read/lines.js';
import { compareId, portId } from './skeleton-graph.js';
import { crossedWrapFeeds, provedRefusal, wrapHitsPill, wrapOverlayFeed } from './wrap-refusal-proof.js';
import { WrapPlacementRefusal } from './placement-refusal.js';

const overlay = (link: LayoutModel['links'][number]): boolean => link.layer === 'overlay' && link.technique !== 'stub'
  && link.removed !== true && link.meshBus === undefined && link.attachments !== undefined;

/** Only a wrapped canton member with overlays needs a 7f preview at the placement boundary. */
export const needsCantonOverlayProof = (model: LayoutModel): boolean => hasPlacedCantonWrap(model) && model.links.some(overlay);

/** Check the paths 7f left before accepting a placement or sending a connector to the router. */
export function proveCantonOverlays(model: LayoutModel): void {
  const blockers = sharedBlockers(model), ids = linkIds(model.document);
  const links = model.links.filter(overlay).sort((a, b) => compareId(a.id, b.id))
    .map(link => ({ ...link, path: publishedOverlayPath(model, link, blockers) }));
  const byId = new Map(links.map(link => [ids[link.sourceIndex]!, link]));
  const pills = new Map(Object.values(model.nodes).flatMap(node => node.ports.flatMap(port => port.pill === undefined ? []
    : [[pillId(node.id, port), { ref: port.ref, box: port.pill.bounds }] as const])));
  const contacts = sceneCounters({ ...model, links }).linkOverForeignPill;
  const fault = (group: string): WrapOverlayClaim | undefined => {
    const feeds = links.filter(link => wrapOverlayFeed(model, group, link));
    for (const [at, one] of feeds.entries()) for (const other of feeds.slice(at + 1)) {
      for (const [i, a] of one.path.segments.entries()) for (const [j, b] of other.path.segments.entries()) {
        if (crossedWrapFeeds(model, group, one, a, other, b)) return { kind: 'overlay-crossed', links: [one.id, other.id], pieces: [i, j] };
      }
    }
    for (const [linkId, pill] of contacts) {
      const link = byId.get(linkId), port = pills.get(pill);
      if (link !== undefined && port !== undefined) {
        const piece = link.path.segments.findIndex(segment => wrapHitsPill(model, group, link, segment, port.ref, port.box));
        if (piece >= 0) return { kind: 'overlay-pill', link: link.id, port: portId(port.ref), piece };
      }
    }
    return undefined;
  };
  const refused = (model.wrapRequests ?? []).flatMap(request => {
    if (request.state !== 'wrap' || wrapCanton(model, model.groups[request.group]) === undefined) return [];
    const claim = fault(request.group);
    return claim === undefined ? [] : [{ source: request.source, claim }];
  });
  if (!refused.length) return;
  // Keep the rejected publication only on refusal. The retry has different geometry and cannot vouch for a piece here.
  const layout: SavedLayout = JSON.parse(serializeLayoutModel({ ...model, runtime: { stages: [] } }));
  const paths = new Map(links.map(link => [link.id, link.path]));
  throw new WrapPlacementRefusal(refused.map(({ source, claim }) => ({
    source, ...provedRefusal({ ...claim, trial: { layout, paths: (claim.kind === 'overlay-crossed' ? claim.links : [claim.link])
      .map(link => ({ link, path: paths.get(link)! })) } }),
  })), 'bundles');
}
