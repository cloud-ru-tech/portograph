import type { Rect } from '../model/geometry.js';
import type { LabelBand, LayoutModel } from '../model/layout.js';
import { frameSubtreeCells, orderedFrameIds } from '../model/model.js';
import { bottom, right } from '../geometry/planar.js';
import { titleBandFootprints } from './bands.js';
import { busBandHeight } from './bus-room.js';
import { deriveFrames } from './frames.js';
import { GROUP_PADDING } from './group-padding.js';
import { isCantonFrame } from './read/canton.js';
import { tierGapMin } from './skeleton-graph.js';
import { PLACEMENT_EPS } from './tolerance.js';
import { frameTitleChoice, GROUP_LABEL_GEOMETRY, measureTitle } from './title-room.js';

/**
 * The height the bands that stand in one tier gap ask of it (architecture-2 ticket 57): a canton title band on the gap's edge and an
 * across-frames mesh bus band in it. Each band is held by its sub-tier, not by a group box, so the gap holds the frame margin, the band
 * and a margin more: 20 + band + 20. Two bus bands that face each other in one gap (the bars of a join on adjacent rows) are added, never
 * compared: 20 + upper band + lower band + 20 (mesh-bus.md, section 11.5); a canton band on the same edge as a bus band is added to it.
 * Stage 6 seats this floor. The tier-gap plan reads it again on the final x spans before 7f solves the gaps.
 */
export function gapBandDemand(model: LayoutModel, above: number, below: number): number {
  const edge = edgeNeeds(model);
  const lower = edge.below.get(above), upper = edge.above.get(below);
  const singleEdge = edge.busBelow.has(above) && edge.busAbove.has(below)
    ? lower! + upper! - 2 * GROUP_PADDING : Math.max(lower ?? 0, upper ?? 0);
  const facing = facingTitleDemand(model, above, below);
  return facing > tierGapMin(model) ? Math.max(facing, singleEdge) : singleEdge;
}

/** The frame chain of a title, from the outermost frame to its own frame. */
function titleAncestors(model: LayoutModel, group: string): string[] {
  const ancestors: string[] = [], frames = model.document.frames ?? {};
  for (let id: string | undefined = group; id !== undefined && Object.hasOwn(frames, id); id = frames[id]!.parent) ancestors.unshift(id);
  return ancestors;
}

function titleTier(model: LayoutModel, group: string, side: 'top' | 'bottom', host?: string): number {
  if (!isCantonFrame(model, group)) return model.groups[host ?? group]!.tier!;
  const tiers = frameSubtreeCells(model.document, group).map(cell => model.groups[cell]!.tier!);
  return (side === 'top' ? Math.min : Math.max)(...tiers);
}

/**
 * Two facing bands that share x require the outward reach of both owners plus the group margin.
 * A tier group or flank holds its band inside its own box. A rank cell holds its frame's band
 * inside the tier. An enclosing frame can extend into the gap, and a canton band adds to that
 * reach. Count each side relative to its tier boundary, where its in-tier room is already paid.
 */
function facingTitleDemand(model: LayoutModel, above: number, below: number): number {
  const titled = model.freeze?.titleSides?.filter(({ group, side, host, refused }) =>
    side !== null && refused !== true && titleTier(model, group, side, host) === (side === 'bottom' ? above : below));
  if (!titled?.length) return 0;
  const upper = model.tierBands.find(tier => tier.tier === above)?.bounds;
  const lower = model.tierBands.find(tier => tier.tier === below)?.bounds;
  if (upper === undefined || lower === undefined) return 0;
  const labelBands = titleBandFootprints(model);
  const touched = new Set(titled.map(item => item.group));
  const upperTitles = labelBands.filter(band => band.side === 'bottom' && titleTier(model, band.group, band.side, band.host) === above);
  const lowerTitles = labelBands.filter(band => band.side === 'top' && titleTier(model, band.group, band.side, band.host) === below);
  if (!upperTitles.length || !lowerTitles.length) return 0;
  const boxes = new Map((deriveFrames({ ...model, labelBands }) ?? []).map(frame => [frame.id, frame.box]));
  const ownerBox = (band: LabelBand, ancestors: string[], other: string[]): Rect => {
    const id = ancestors.find(frame => !other.includes(frame));
    return id === undefined ? model.groups[band.host ?? band.group]!.bounds! : boxes.get(id)!;
  };
  let need = 0;
  for (const a of upperTitles) for (const b of lowerTitles) {
    if (!touched.has(a.group) && !touched.has(b.group)) continue;
    if (Math.min(right(a.bounds), right(b.bounds)) - Math.max(a.bounds.x, b.bounds.x) <= PLACEMENT_EPS) continue;
    const aFrames = titleAncestors(model, a.group), bFrames = titleAncestors(model, b.group);
    // A band cannot require a gap from one of its own enclosing frames.
    if (aFrames.includes(b.group) || bFrames.includes(a.group)) continue;
    const aBox = ownerBox(a, aFrames, bFrames), bBox = ownerBox(b, bFrames, aFrames);
    need = Math.max(need, bottom(aBox) - bottom(upper) + lower.y - bBox.y + GROUP_PADDING);
  }
  return need;
}

/** Whether a late move or a saved layout still holds the room for each facing title pair. */
export function facingTitleGapsHold(model: LayoutModel): boolean {
  if (!model.freeze?.titleSides?.length) return true;
  return model.tierBands.every((band, index) => {
    const next = model.tierBands[index + 1];
    return next === undefined || next.bounds!.y - bottom(band.bounds!) + PLACEMENT_EPS >= facingTitleDemand(model, band.tier, next.tier);
  });
}

/**
 * The needs of each edge: `below` keyed by the last sub-tier of a canton titled at the bottom (or the row of a bus on its bottom edge),
 * `above` by the first sub-tier of one titled at the top (or the row of a bus on its top edge).
 */
function edgeNeeds(model: LayoutModel): { below: Map<number, number>; above: Map<number, number>; busBelow: Set<number>; busAbove: Set<number> } {
  const below = new Map<number, number>(), above = new Map<number, number>();
  const busBelow = new Set<number>(), busAbove = new Set<number>();
  const frames = model.document.frames ?? {};
  for (const id of orderedFrameIds(model.document)) {
    // A canton with no label has no band (field-2026-12 ticket 19).
    const label = frames[id]!.label;
    if (!isCantonFrame(model, id) || label === undefined) continue;
    const side = frameTitleChoice(model, id).side!, tiers = frameSubtreeCells(model.document, id).map(cell => model.groups[cell]!.tier!);
    const tier = side === 'top' ? Math.min(...tiers) : Math.max(...tiers);
    const need = GROUP_PADDING + measureTitle(label).height + GROUP_LABEL_GEOMETRY.bandExtra + GROUP_PADDING;
    const map = side === 'top' ? above : below;
    map.set(tier, Math.max(map.get(tier) ?? 0, need));
  }
  for (const bus of model.meshBuses ?? []) {
    if (bus.placement !== 'across-frames' || bus.side === undefined) continue;
    const map = bus.side === 'top' ? above : below, height = busBandHeight(bus), known = map.get(bus.row);
    map.set(bus.row, known === undefined ? GROUP_PADDING + height + GROUP_PADDING : known + height);
    (bus.side === 'top' ? busAbove : busBelow).add(bus.row);
  }
  return { below, above, busBelow, busAbove };
}
