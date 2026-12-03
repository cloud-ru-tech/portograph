import type { LayoutLink, LayoutModel } from '../../model/layout.js';
import { pathBends } from '../objective.js';
import { touchesPlacedWrap } from './lines.js';

/**
 * The overlay links of a placed wrap that publish with a bend (`pathBends`, R7). One predicate for the note `ROW_WRAP_CHORD_BENT` and for the
 * score counter `rowWraps.bentOverlay` (R1; row-wrap.md, Section 10).
 */
export function bentWrapChords(model: LayoutModel): LayoutLink[] {
  if (model.rowWraps === undefined) return [];
  return model.links.filter(link => link.layer === 'overlay' && (pathBends(link) ?? 0) > 0 && touchesPlacedWrap(model, link));
}

/** The counters of the row wrap for ticket 08 (row-wrap.md, Section 10), read from the published model. */
export interface RowWrapCounts {
  /** Placed wraps (`rowWraps`). */
  rows: number;
  /** The lines of all placed wraps. */
  lines: number;
  /** Far-line ends: the stems of all placed wraps. */
  farLineEnds: number;
  /** Overlay links of a placed wrap that publish with a bend (`bentWrapChords`). */
  bentOverlay: number;
}

/** Absent when no group writes the key (`wrapRequests` absent), so the score of an unkeyed sheet keeps its fields. */
export function rowWrapCounts(model: LayoutModel): RowWrapCounts | undefined {
  if (model.wrapRequests === undefined) return undefined;
  const wraps = model.rowWraps ?? [];
  return { rows: wraps.length, lines: wraps.reduce((sum, wrap) => sum + wrap.lines, 0),
    farLineEnds: wraps.reduce((sum, wrap) => sum + wrap.stems.length, 0), bentOverlay: bentWrapChords(model).length };
}
