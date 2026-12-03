import type { LayoutModel } from '../model/layout.js';
import { keptWrapSlotImprovement } from '../layout/wrap-slot-order.js';
import { PLACEMENT_EPS } from '../layout/tolerance.js';
import { readFaceOrderTrial } from '../layout/settled-face-judge.js';
import { guardRise, roomGuards, ROOM_SIZE_CAP } from '../layout/read/chord-room.js';

/** One extra whole-sheet layout has the same size limit as the room trial. */
export const WRAP_SLOT_SIZE_CAP = ROOM_SIZE_CAP;

/** The owner permits better chord geometry at equal bends and canvas, with no new loss. */
export function keepsWrapSlotTrial(base: LayoutModel, next: LayoutModel): boolean {
  if (!base.canvas || !next.canvas
    || Math.abs(base.canvas.width - next.canvas.width) > PLACEMENT_EPS
    || Math.abs(base.canvas.height - next.canvas.height) > PLACEMENT_EPS
    || !keptWrapSlotImprovement(base, next)) return false;
  const before = readFaceOrderTrial(base), after = readFaceOrderTrial(next);
  if (before.bends.size !== after.bends.size || [...before.bends].some(([id, turns]) =>
    !after.bends.has(id) || after.bends.get(id) !== turns)) return false;
  const omitted = new Set(base.labels.filter(label => label.omitted).map(label => label.id));
  const drawn = new Set(next.labels.filter(label => !label.omitted).map(label => label.id));
  const removed = new Set(before.snapshot.counters.removedLinkIds);
  const routedCrossings = ({ count, faint }: typeof before.snapshot.metrics.crossings): number => count - (faint ?? 0);
  return after.measures.layers.overlay < before.measures.layers.overlay
    && after.measures.layers.mixed <= before.measures.layers.mixed
    && after.measures.layers.routed <= before.measures.layers.routed
    && routedCrossings(after.snapshot.metrics.crossings) <= routedCrossings(before.snapshot.metrics.crossings)
    && (after.snapshot.counters.overlayTrackShares ?? 0) <= (before.snapshot.counters.overlayTrackShares ?? 0)
    && (after.snapshot.counters.labelBorderCrossings ?? 0) <= (before.snapshot.counters.labelBorderCrossings ?? 0)
    && [...after.findings.keys()].every(key => before.findings.has(key))
    && after.snapshot.counters.removedLinkIds.every(id => removed.has(id))
    && !next.labels.some(label => label.omitted && !omitted.has(label.id))
    && !base.labels.some(label => !label.omitted && !drawn.has(label.id))
    && guardRise(roomGuards(base), roomGuards(next)) === undefined
    && !(next.moveBeforeGrowRun?.failure !== undefined && base.moveBeforeGrowRun?.failure === undefined);
}
