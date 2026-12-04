import type { NormalisedDocument } from '../model/document.js';
import { equal } from '../model/json-equality.js';
import type { LayoutModel, WrapOverlayCost, WrapOverlayCostProof, WrapRequest } from '../model/layout.js';
import { keptDuoLinkIds } from '../resolve/duos.js';
import { overlayCrossings, overlayTrackShares } from '../score/counts.js';
import { pathBends } from './objective.js';
import { publishedOverlayPath, sharedBlockers } from './overlay-paths.js';

type Selected = Extract<WrapRequest, { state: 'wrap' }>;
const overlay = (link: LayoutModel['links'][number]): boolean => link.layer === 'overlay' && link.technique !== 'stub'
  && link.removed !== true && link.meshBus === undefined && link.attachments !== undefined;

/** Only a wrapped duo row with a link beyond an intact unit takes a paired measurement. */
export function duoOverlayTargets(model: LayoutModel): Selected[] {
  if (model.rowWraps === undefined || model.duos === undefined) return [];
  const candidates = (model.wrapRequests ?? []).filter((request): request is Selected => request.state === 'wrap'
    && request.units.some(unit => unit.length === 2));
  if (!candidates.length) return [];
  const inner = keptDuoLinkIds(model);
  const touched = new Set(model.links.filter(link => overlay(link) && !inner.has(link.id))
    .flatMap(link => [link.attachments!.from, link.attachments!.to].map(ref => model.document.nodes[ref.node]!.group)));
  return candidates.filter(({ group }) => touched.has(group));
}

/**
 * Put only the measured source on one line and keep the prior retry choices. A previously refused row already stands on one line, but its proof
 * belongs to the original document, so use the same one-line control request rather than copying the proof into a different document.
 */
export function duoOverlayControlDocument(model: LayoutModel, source: string): NormalisedDocument {
  const counts = new Map<string, number>([[source, 1]]);
  for (const request of model.wrapRequests ?? []) {
    if (counts.has(request.source)) continue;
    // The control only runs placement. Keep the other auto rows at the counts
    // the budget already measured, without importing proofs of a different document.
    if (request.requested === 'auto') counts.set(request.source, request.state === 'wrap' ? request.lines : 1);
    else if (request.state === 'refused' || request.state === 'one-line' && request.why === 'spent') counts.set(request.source, 1);
  }
  const { groups, frames } = model.document;
  const oneLine = <T extends { lines?: NormalisedDocument['groups'][string]['lines'] }>(map: Record<string, T>) =>
    Object.fromEntries(Object.entries(map).map(([id, group]) => [id, counts.has(id) ? { ...group, lines: counts.get(id)! } : group]));
  return { ...model.document, groups: oneLine(groups), ...(frames === undefined ? {} : { frames: oneLine(frames) }) };
}

/** Read the paths the router would publish, without running it. */
export function wrapOverlayPaths(model: LayoutModel): LayoutModel['links'] {
  const blockers = sharedBlockers(model);
  return model.links.filter(overlay).map(link => ({ ...link, path: publishedOverlayPath(model, link, blockers) }));
}

/** Bind the path owners to the wrapped cell's checked stage-4 members and their resolved ends. */
export function wrapOverlayOwners(model: LayoutModel, group: string): Set<string> {
  const nodes = new Set(model.groups[group]?.rowOrder);
  const inner = keptDuoLinkIds(model);
  return new Set(model.links.filter(link => overlay(link) && !inner.has(link.id)
    && [link.attachments!.from, link.attachments!.to].some(end => nodes.has(end.node))).map(link => link.id));
}

/** Bends of owned paths, and crossings and shares that involve at least one of them. */
export function wrapOverlayCost(links: readonly LayoutModel['links'][number][], owners: ReadonlySet<string>): WrapOverlayCost {
  const bends = links.reduce((sum, link) => sum + (owners.has(link.id) ? pathBends(link) ?? 0 : 0), 0);
  return { bends, ...overlayCrossings(links, owners), shares: overlayTrackShares(links, owners) };
}

export function overlayCostWorse(wrapped: WrapOverlayCost, oneLine: WrapOverlayCost): boolean {
  return wrapped.bends > oneLine.bends || wrapped.pairs > oneLine.pairs || wrapped.points > oneLine.points || wrapped.shares > oneLine.shares;
}

function holdsDuoUnits(wrapped: LayoutModel, oneLine: LayoutModel, request: Selected): boolean {
  return request.units.filter(unit => unit.length === 2).every(([left, right]) =>
    Object.entries(wrapped.duos!.byId).some(([id, duo]) => duo.state === 'kept' && duo.left === left && duo.right === right
      && equal(duo, oneLine.duos?.byId[id])));
}

/** One decision for the placement writer and both restore APIs. */
export function duoOverlayRefusal(wrapped: LayoutModel, oneLine: LayoutModel, request: Selected,
  cost: WrapOverlayCostProof['cost']): WrapOverlayCostProof['why'] | undefined {
  if (!overlayCostWorse(cost.wrapped, { bends: 0, pairs: 0, points: 0, shares: 0 })) return undefined;
  const comparisons = new Map(oneLine.wrapRequests?.map(item => [item.source, item]));
  const control = comparisons.get(request.source);
  if (control?.state !== 'one-line' || control.requested !== 1 || !equal(control.cells, request.cells)) return undefined;
  // A placement that stopped wrapping another row does not isolate this source's cost.
  const other = (wrapped.wrapRequests ?? []).filter((item): item is Selected => item.source !== request.source && item.state === 'wrap');
  if (other.length !== (oneLine.wrapRequests ?? []).filter(item => item.state === 'wrap').length
    || other.some(item => !equal(item.requested === 'auto' ? { ...item, requested: item.lines } : item, comparisons.get(item.source)))) return undefined;
  if (!holdsDuoUnits(wrapped, oneLine, request)) return 'control';
  return overlayCostWorse(cost.wrapped, cost.oneLine) ? 'worse' : undefined;
}
