import { EPS, bottom, vertical } from '../geometry/planar.js';
import type { LayoutLink, LayoutModel, PathSegment } from '../model/layout.js';
import { effectiveLayer } from '../score/model.js';
import { placedWrapOf, stemOf } from './read/lines.js';

export interface LabelInterval { low: number; high: number }

/**
 * The common gap of a far-line label. The wrapped box holds its stem, and the far box can hold
 * stacked bars. Neither interior lends length to the label. Read the placed stem by its port id.
 */
export function farLineLabelInterval(model: LayoutModel, link: LayoutLink): LabelInterval | undefined {
  if (!model.rowWraps?.length || link.layer !== 'routed') return undefined;
  let interval: LabelInterval | undefined;
  for (const end of ['from', 'to'] as const) {
    const stem = stemOf(model, link, end);
    if (stem === undefined) continue;
    const farNode = link.attachments![end === 'from' ? 'to' : 'from'].node;
    const farBox = model.groups[model.document.nodes[farNode]!.group]!.bounds!;
    interval ??= { low: -Infinity, high: Infinity };
    if (stem.from.y > stem.to.y) {
      interval.low = Math.max(interval.low, bottom(farBox));
      interval.high = Math.min(interval.high, stem.to.y);
    } else {
      interval.low = Math.max(interval.low, stem.to.y);
      interval.high = Math.min(interval.high, farBox.y);
    }
  }
  return interval;
}

/**
 * The common gap of the label of an overlay link that leaves a placed wrap for another tier (field ticket 28, review 1). Its published
 * chord can pass over the bodies of the other lines, which carry no label; so, as for a routed far-line link, the label stands only
 * between the wrapped box and the box of the far end. The tier of each group decides, not a stem: an overlay end has none.
 */
export function wrapOverlayLabelInterval(model: LayoutModel, link: LayoutLink): LabelInterval | undefined {
  if (!model.rowWraps?.length || effectiveLayer(link) !== 'overlay' || link.meshBus !== undefined || !link.attachments) return undefined;
  let interval: LabelInterval | undefined;
  for (const end of ['from', 'to'] as const) {
    const own = model.document.nodes[link.attachments[end].node]?.group;
    const far = model.document.nodes[link.attachments[end === 'from' ? 'to' : 'from'].node]?.group;
    if (own === undefined || far === undefined || placedWrapOf(model, own) === undefined) continue;
    const box = model.groups[own]?.bounds, farBox = model.groups[far]?.bounds;
    if (box === undefined || farBox === undefined || model.groups[own]!.tier === model.groups[far]!.tier) continue;
    interval ??= { low: -Infinity, high: Infinity };
    if (bottom(farBox) <= box.y + EPS) {
      interval.low = Math.max(interval.low, bottom(farBox));
      interval.high = Math.min(interval.high, box.y);
    } else {
      interval.low = Math.max(interval.low, bottom(box));
      interval.high = Math.min(interval.high, farBox.y);
    }
  }
  return interval;
}

/** The exterior interval of a link's label on a placed wrap: a routed far-line drop or an overlay link that leaves the row's tier. */
export function exteriorLabelInterval(model: LayoutModel, link: LayoutLink): LabelInterval | undefined {
  return farLineLabelInterval(model, link) ?? wrapOverlayLabelInterval(model, link);
}

/**
 * Whether 7f may give up the label room of `link` (ticket 27). It may not for an exterior label of a placed wrap (field ticket 28): a
 * routed far-line drop or an overlay link that leaves the row's tier. Its window is the part of its run inside the gap between the
 * wrapped box and the far box (`exteriorLabelInterval`), which grows at least one to one with that gap, so the tier-gap solve settles it;
 * a room still short is refused at publication by the reservation replay. The writer (`giveUpGapRooms`) and the guard of the record
 * (`labelRoomUnsettledFault`) read this one rule (R1, R5): a record that names such a label is one the writer cannot produce.
 */
export function labelRoomMayBeGivenUp(model: LayoutModel, link: LayoutLink): boolean {
  return exteriorLabelInterval(model, link) === undefined;
}

/**
 * A far-line member of a placed bundle asks for its exterior label room like any other far-line link (ADR-0014 rule 2, amended by
 * field ticket 28). Its label must stand outside the wrapped box, and only placement can open that gap. 7e keeps the other bundle
 * members. 7f, stage 9 and both restore checks read this one test and `farLineLabelInterval` (R1).
 */
export function farLineBundleMember(model: LayoutModel, link: LayoutLink): boolean {
  return link.bundle !== undefined && farLineLabelInterval(model, link) !== undefined;
}

/**
 * Clip the candidate, not the published path or the index that names its support: the part of `run` whose y lies in the interval. A
 * horizontal run has no such part; a diagonal (an overlay chord) is cut at the two y values.
 */
export function exteriorLabelRun(interval: LabelInterval, run: PathSegment): PathSegment | undefined {
  const dy = run.to.y - run.from.y;
  if (Math.abs(dy) <= EPS) return undefined;
  const low = Math.max(interval.low, Math.min(run.from.y, run.to.y));
  const high = Math.min(interval.high, Math.max(run.from.y, run.to.y));
  if (high - low <= EPS) return undefined;
  const [from, to] = run.from.y <= run.to.y ? [low, high] : [high, low];
  const at = (y: number) => vertical(run) ? run.from.x : run.from.x + (run.to.x - run.from.x) * (y - run.from.y) / dy;
  return { ...run, from: { x: at(from), y: from }, to: { x: at(to), y: to } };
}
