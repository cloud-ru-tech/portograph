import type { Side } from '../model/geometry.js';
import type { LayoutModel } from '../model/layout.js';
import { measurePortPill } from '../text/index.js';
import { DEFAULT_STROKE_WIDTHS } from '../theme/geometry.js';
import { nodeGap } from './skeleton-graph.js';

/**
 * Visible wire between two facing named pills. Without it the two pills' outer edges meet and the
 * link between them is drawn entirely behind them, which is a connection a reader cannot see.
 */
export const PILL_WIRE_GAP = 8;

/** How far the widest named pill on `side` of node `id` reaches past the face, with half its stroke. */
export function pillProtrusion(model: LayoutModel, id: string, side: Side): number {
  return Math.max(0, ...model.nodes[id]!.ports
    .filter(port => port.side === side && port.ref.anonymous !== true)
    .map(port => measurePortPill(port.ref.name!).width / 2 + DEFAULT_STROKE_WIDTHS.pill / 2));
}

/**
 * The floor of the gap between two row neighbours `a` (left) and `b` (right) that their bodies and facing pills need: the stroke-aware
 * node clearance, or the two facing named pills with their visible wire. Only a facing *pair* of pills needs the wire; one pill opposite
 * a bare side keeps the node clearance. `rowGap` and the duo strip read this one function (pair.md Section 3, R1).
 */
export function facingPillFloor(model: LayoutModel, a: string, b: string): number {
  const left = pillProtrusion(model, a, 'right'), right = pillProtrusion(model, b, 'left');
  return Math.max(nodeGap(model, a, b), left + right + (left > 0 && right > 0 ? PILL_WIRE_GAP : 0));
}
