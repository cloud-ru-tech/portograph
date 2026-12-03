import { EPS, bottom, vertical } from '../geometry/planar.js';
import type { LayoutLink, LayoutModel, PathSegment } from '../model/layout.js';
import { stemOf } from './read/lines.js';

interface LabelInterval { low: number; high: number }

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
 * A far-line member of a placed bundle asks for its exterior label room like any other far-line link (ADR-0014 rule 2, amended by
 * field ticket 28). Its label must stand outside the wrapped box, and only placement can open that gap. 7e keeps the other bundle
 * members. 7f, stage 9 and both restore checks read this one test and `farLineLabelInterval` (R1).
 */
export function farLineBundleMember(model: LayoutModel, link: LayoutLink): boolean {
  return link.bundle !== undefined && farLineLabelInterval(model, link) !== undefined;
}

/** Clip the candidate, not the published path or the index that names its support. */
export function exteriorLabelRun(interval: LabelInterval, run: PathSegment): PathSegment | undefined {
  if (!vertical(run)) return undefined;
  const low = Math.max(interval.low, Math.min(run.from.y, run.to.y));
  const high = Math.min(interval.high, Math.max(run.from.y, run.to.y));
  if (high - low <= EPS) return undefined;
  const [from, to] = run.from.y <= run.to.y ? [low, high] : [high, low];
  return { ...run, from: { ...run.from, y: from }, to: { ...run.to, y: to } };
}
