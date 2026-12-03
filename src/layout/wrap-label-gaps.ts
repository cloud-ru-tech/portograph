import { EPS } from '../geometry/planar.js';
import type { LayoutLink, LayoutModel } from '../model/layout.js';
import { effectiveLayer } from '../score/model.js';
import { measureText } from '../text/index.js';
import { pathStrokeWidth } from '../theme/geometry.js';
import { candidateCopy } from './decide.js';
import type { AuthoredLabelGapDemand } from './gap-room.js';
import { LINK_LABEL_GEOMETRY } from './link-label-geometry.js';
import { produceLinkLabels } from './link-labels.js';
import { overlayLabelPath } from './overlay-paths.js';
import { PlacementRefusal } from './placement-refusal.js';
import { findPort } from './row-paths.js';
import { exteriorLabelInterval } from './wrap-label-room.js';

/** The grain of the least floor of a shared exterior gap (px): the search stops when the floor that holds is this close to one that does not. */
export const EXTERIOR_GAP_GRAIN = 1;
/** The first step of the bracket above the growth the gap takes anyway (px); each next step is twice the last. */
export const EXTERIOR_GAP_FIRST_STEP = 16;

/**
 * The labelled exterior links of the placed wraps (field ticket 28), by the tier above their gap: a routed far-line drop or an overlay link
 * that leaves the row's tier (`exteriorLabelInterval`). Their labels stand only in that gap, so they compete for it.
 */
function exteriorLabels(model: LayoutModel): Map<number, LayoutLink[]> {
  const result = new Map<number, LayoutLink[]>();
  if (!model.rowWraps?.length) return result;
  for (const link of model.links) {
    if ((model.document.links[link.sourceIndex]?.label ?? '') === '' || link.removed === true || link.meshBus !== undefined
      || link.attachments === undefined || exteriorLabelInterval(model, link) === undefined) continue;
    const from = model.nodes[link.attachments.from.node]!, to = model.nodes[link.attachments.to.node]!;
    const upper = from.bounds!.y <= to.bounds!.y ? from : to;
    const tier = model.groups[model.document.nodes[upper.id]!.group]!.tier!;
    result.set(tier, [...(result.get(tier) ?? []), link]);
  }
  return result;
}

/**
 * The exterior labels that stage 9 would omit or shorten on `model`, by the tier above their gap. Stage 9 itself places them, on a copy
 * (R1): each exterior link takes the path placement reserved for it (an overlay link its published chord, `overlayLabelPath`; a far-line
 * drop the straight run between its anchors, as 7f reads it), and a link whose route is not known yet draws nothing. A label is a fault
 * when it is omitted or shortened.
 */
export function exteriorLabelFaults(model: LayoutModel): Map<number, string[]> {
  const faults = new Map<number, string[]>(), byGap = exteriorLabels(model);
  if (!byGap.size) return faults;
  const trial = candidateCopy(model), exterior = new Set([...byGap.values()].flat().map(link => link.id));
  for (const link of trial.links) {
    if (!exterior.has(link.id) || link.path !== undefined) continue;
    if (effectiveLayer(link) === 'overlay') { link.path = overlayLabelPath(trial, link); continue; }
    const from = findPort(trial, link.attachments!.from)?.anchor, to = findPort(trial, link.attachments!.to)?.anchor;
    if (from === undefined || to === undefined) continue;
    link.path = { owner: { ...link.owner }, layer: 'routed', fixed: true, ...pathStrokeWidth(link),
      segments: [{ from: { ...from }, to: { ...to }, owner: { ...link.owner } }] };
  }
  trial.labels = trial.labels.filter(label => label.role !== 'link');
  produceLinkLabels(trial);
  for (const [tier, links] of byGap) {
    const lost = links.filter(link => trial.labels.some(label => label.role === 'link' && label.owner.kind === 'link'
      && label.owner.id === link.id && (label.omitted === true || label.tooltip !== undefined))).map(link => link.id);
    if (lost.length) faults.set(tier, lost);
  }
  return faults;
}

/**
 * The least floor in `(base, cap]` that `holds`, to `EXTERIOR_GAP_GRAIN`, or `undefined` when the cap does not hold. The bracket doubles a
 * step from `base` until a floor holds; bisection then closes in on the last floor that did not (R4: both loops end on a count). The floor
 * returned is one that held.
 */
export function leastHoldingFloor(base: number, cap: number, holds: (floor: number) => boolean): number | undefined {
  let failed = base, found: number | undefined;
  for (let step = EXTERIOR_GAP_FIRST_STEP; failed < cap - EPS; step *= 2) {
    const floor = Math.min(cap, base + step);
    if (holds(floor)) { found = floor; break; }
    failed = floor;
  }
  if (found === undefined) return undefined;
  let held: number = found;
  const reads = Math.ceil(Math.log2(Math.max(1, (held - failed) / EXTERIOR_GAP_GRAIN)));
  for (let read = 0; read < reads; read++) {
    const mid: number = (failed + held) / 2;
    if (holds(mid)) held = mid; else failed = mid;
  }
  return held;
}

/**
 * Field ticket 28, re-check 2: the labels that compete for one exterior gap of a placed wrap are reserved together. 7f reserves the
 * largest room one label asks (`reserveLinkLabelRoom`), but labels whose chords stand side by side in one gap need more than any one of
 * them: stage 9 places them in link order, each an obstacle for the next. When stage 9 would omit or shorten one (`exteriorLabelFaults`),
 * the gap takes the least floor, to its grain, at which it places them all whole (`leastHoldingFloor`), from the pre-solve draft as for
 * an authored junction label (`replace`); the cap is the sum of their lengths, the room in which they stand end to end. A gap that no
 * floor up to the cap settles keeps its growth, and stage 9 decides. `keeps` judges the result as a whole (the junction labels): a search
 * it refuses is undone. The chord order stays as it is (field ticket 54).
 */
export function reserveExteriorLabelGaps(model: LayoutModel, demand: AuthoredLabelGapDemand, replace: () => void, keeps: () => boolean): void {
  const first = exteriorLabelFaults(model);
  if (!first.size) return;
  const saved = new Map(demand.minimum), savedSetBy = new Map(demand.setBy);
  for (const tier of [...first.keys()].sort((a, b) => a - b)) {
    const faults = exteriorLabelFaults(model).get(tier);
    if (faults === undefined) continue;
    const links = exteriorLabels(model).get(tier) ?? [];
    const was = demand.minimum.get(tier), base = demand.reserved.get(tier) ?? 0;
    const cap = base + links.reduce((sum, link) => sum + measureText(model.document.links[link.sourceIndex]!.label!,
      { fontSize: LINK_LABEL_GEOMETRY.fontSize, weight: LINK_LABEL_GEOMETRY.fontWeight }).width + 2 * LINK_LABEL_GEOMETRY.shortenMargin, 0);
    const holds = (floor: number): boolean => {
      demand.minimum.set(tier, floor);
      try { replace(); } catch (error) { if (error instanceof PlacementRefusal) return false; throw error; }
      return !exteriorLabelFaults(model).has(tier);
    };
    const floor = leastHoldingFloor(base, cap, holds);
    if (floor === undefined) { if (was === undefined) demand.minimum.delete(tier); else demand.minimum.set(tier, was); }
    else {
      demand.minimum.set(tier, floor);
      demand.setBy.set(tier, `the exterior labels of a placed wrap (${links.map(link => link.id).join(', ')})`);
    }
    replace();
  }
  if (keeps()) return;
  demand.minimum.clear();
  for (const [tier, floor] of saved) demand.minimum.set(tier, floor);
  demand.setBy.clear();
  for (const [tier, why] of savedSetBy) demand.setBy.set(tier, why);
  replace();
}
