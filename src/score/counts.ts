import type { LayoutLink, LayoutModel } from '../model/index.js';
import { pathBends, routedBends, routedFamily } from '../layout/objective.js';
import { drawn, overlayCrossingPairs, overlayCrossingPoints, portKey, type Drawn } from '../layout/read/crossings.js';
import { effectiveLayer, routed } from './model.js';
import type { ScoreCounts } from './types.js';
import { sharedTrackPairs } from '../layout/overlay-tracks.js';
import { linkStrokeWidth } from '../theme/geometry.js';

/** Counts pairs on published overlay tracks, not the drawn mesh-bus runs. */
export function overlayTrackShares(links: readonly LayoutLink[], owners?: ReadonlySet<string>): number {
  const open = links.filter(link => effectiveLayer(link) === 'overlay' && link.removed !== true
    && link.meshBus === undefined && (link.path?.segments.length ?? 0) > 0);
  const pairs = sharedTrackPairs(open.map(link => ({ points: pointsOf(link), strokeWidth: linkStrokeWidth(link) })));
  return owners === undefined ? pairs.length
    : pairs.filter(([[i], [j]]) => owners.has(open[i]!.id) || owners.has(open[j]!.id)).length;
}

const pointsOf = (link: LayoutLink) => [link.path!.segments[0]!.from, ...link.path!.segments.map(segment => segment.to)];

/** When scoped, count each crossing with at least one path owned by the measured row. */
export function overlayCrossings(links: readonly LayoutLink[], owners?: ReadonlySet<string>): ScoreCounts['overlay']['crossings'] {
  const open = links.filter(link => link.path!.segments.length > 0);
  const includes = owners === undefined ? undefined : (i: number, j: number) => owners.has(open[i]!.id) || owners.has(open[j]!.id);
  return {
    pairs: overlayCrossingPairs(open.map(link => link.path!.segments), includes),
    points: overlayCrossingPoints(open.map((link): Drawn => drawn(pointsOf(link),
      [portKey(link.attachments!.from), portKey(link.attachments!.to)])), includes),
  };
}

/**
 * The raw counts of each link family, beside Q and never inside it (Q reads only the routed layer). The score evaluates the published
 * geometry and never repairs it, so every count reads the links' published `path.segments` (an overlay drawn over a body by
 * `layout.overlayOverBodies` counts as drawn). A bend is a change of direction or a reversal (`pathBends`): a zero-length or collinear piece is no bend. The shared readers do the counting: `routedBends`/`routedFamily` for the routed turns,
 * `overlayCrossingPairs` and `overlayCrossingPoints` for the overlay crossings, and the routed crossings that Q already counts
 * (`routedCrossings`).
 * The overlay family is the attached overlay links (by `effectiveLayer`, as the routed family) that carry a path, are not removed and are no mesh-bus member. Mesh-bus overlay links are counted apart
 * (`meshBusLinks`, by the same test) and take no part in the overlay bent, turns or crossings. `visible` keeps the overlay links a reader
 * counts: all of them for the score, the drawn ones for the room choice (`drawnTally`, field-2026-12 ticket 45); a routed link is always drawn.
 */
export function counts(model: LayoutModel, routedCrossings: number, visible: (link: LayoutLink) => boolean = () => true): ScoreCounts {
  const overlayLink = (link: LayoutLink): boolean => effectiveLayer(link) === 'overlay' && link.attachments !== undefined && link.path !== undefined && link.removed !== true && visible(link);
  const overlays = model.links.filter(link => overlayLink(link) && link.meshBus === undefined);
  const turns = overlays.map(link => pathBends(link) ?? 0);
  const kept = new Set(model.links.filter(routed).map(link => link.id));
  const family = routedFamily(new Map([...routedBends(model)].filter(([id]) => kept.has(id))));
  return {
    routed: { links: kept.size, bent: family.bent, turns: family.turns, crossings: routedCrossings },
    overlay: {
      links: overlays.length, bent: turns.filter(bends => bends > 0).length,
      turns: turns.reduce((sum, bends) => sum + bends, 0),
      crossings: overlayCrossings(overlays),
      meshBusLinks: model.links.filter(link => overlayLink(link) && link.meshBus !== undefined).length,
    },
  };
}
