import type { NormalisedDocument } from '../model/document.js';
import { equal } from '../model/json-equality.js';
import type { LayoutModel, WrapOverlayCost, WrapOverlayCostProof, WrapRequest } from '../model/layout.js';
import { keptDuoLinkIds } from '../resolve/duos.js';
import { counts, overlayTrackShares } from '../score/counts.js';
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
 * Put the compared rows on one line and keep the prior retry choices. A previously refused row already stands on one line, but its proof
 * belongs to the original document, so use the same one-line control request rather than copying the proof into a different document.
 */
export function duoOverlayControlDocument(model: LayoutModel): NormalisedDocument {
  const sources = new Set(duoOverlayTargets(model).map(request => request.source));
  for (const request of model.wrapRequests ?? []) {
    if (request.state === 'refused' || request.state === 'one-line' && request.why === 'spent') sources.add(request.source);
  }
  const { groups, frames } = model.document;
  const oneLine = <T extends { lines?: NormalisedDocument['groups'][string]['lines'] }>(map: Record<string, T>) =>
    Object.fromEntries(Object.entries(map).map(([id, source]) => [id, sources.has(id) ? { ...source, lines: 1 as const } : source]));
  return { ...model.document, groups: oneLine(groups), ...(frames === undefined ? {} : { frames: oneLine(frames) }) };
}

/** Read the paths the router would publish, without running it. Use the same scene counts as the score. */
export function wrapOverlayCost(model: LayoutModel): WrapOverlayCost {
  const blockers = sharedBlockers(model);
  const links = model.links.filter(overlay).map(link => ({ ...link, path: publishedOverlayPath(model, link, blockers) }));
  const { turns, crossings } = counts({ ...model, links }, 0).overlay;
  return { bends: turns, ...crossings, shares: overlayTrackShares(links) };
}

export function overlayCostWorse(wrapped: WrapOverlayCost, oneLine: WrapOverlayCost): boolean {
  return wrapped.bends > oneLine.bends || wrapped.pairs > oneLine.pairs || wrapped.points > oneLine.points || wrapped.shares > oneLine.shares;
}

/** The comparison retains the same duo units, and each target cell truly stands on one line. */
export function holdsDuoOverlayControl(wrapped: LayoutModel, oneLine: LayoutModel): boolean {
  return duoOverlayTargets(wrapped).every(request => oneLine.wrapRequests?.some(control => control.source === request.source
    && control.state === 'one-line' && control.requested === 1 && equal(control.cells, request.cells))
    && request.units.filter(unit => unit.length === 2).every(([left, right]) =>
      Object.entries(wrapped.duos!.byId).some(([id, duo]) => duo.state === 'kept' && duo.left === left && duo.right === right
        && equal(duo, oneLine.duos?.byId[id]))));
}

/** One decision for the placement writer and both restore APIs. */
export function duoOverlayRefusal(wrapped: LayoutModel, oneLine: LayoutModel,
  cost: WrapOverlayCostProof['cost']): WrapOverlayCostProof['why'] | undefined {
  if (!overlayCostWorse(cost.wrapped, { bends: 0, pairs: 0, points: 0, shares: 0 })) return undefined;
  if (!holdsDuoOverlayControl(wrapped, oneLine)) return 'control';
  return overlayCostWorse(cost.wrapped, cost.oneLine) ? 'worse' : undefined;
}
