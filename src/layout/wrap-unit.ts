import type { Rect } from '../model/geometry.js';
import type { LayoutGroup, LayoutModel } from '../model/layout.js';
import { keptDuoEntries, keptDuos } from '../resolve/duos.js';
import { compareId } from './skeleton-graph.js';
import { duoFrameReservation, duoFrames, type DuoFrames } from './duo-frame.js';

/** A kept duo is one unit. List each unit at its first member in node id order. */
export function wrapUnits(model: LayoutModel, group: LayoutGroup): string[][] {
  const paired = new Map(keptDuos(model).flatMap(({ left, right }) => {
    const unit = [left, right];
    return [[left, unit] as const, [right, unit] as const];
  }));
  return [...group.nodes].sort(compareId).flatMap(id => {
    const unit = paired.get(id);
    if (unit === undefined) return [[id]];
    return id === (compareId(unit[0]!, unit[1]!) < 0 ? unit[0] : unit[1]) ? [unit] : [];
  });
}

/** Find the slot of either member before reducing the slot to its line. */
export function wrapUnitIndex(units: readonly string[][], node: string): number {
  return units.findIndex(unit => unit.includes(node));
}

/** Check that every unit occupies one run. The two members keep the duo's left-to-right order. */
export function standingWrapUnits(units: readonly string[][], order: readonly string[]): string[][] | undefined {
  const starts = new Map(units.map(unit => [unit[0], unit]));
  const standing: string[][] = [];
  for (let at = 0; at < order.length;) {
    const unit = starts.get(order[at]);
    if (unit === undefined || unit.some((node, inside) => node !== order[at + inside])) return undefined;
    standing.push(unit);
    starts.delete(order[at]);
    at += unit.length;
  }
  return starts.size === 0 ? standing : undefined;
}

/** Read the stage-5 frame rule on the selector's captured bodies and faces, before their translation. */
export function autoDuoFrames(model: LayoutModel, group: string): DuoFrames | undefined {
  const kept = keptDuoEntries(model).filter(([, duo]) => model.document.nodes[duo.left]!.group === group);
  return kept.length === 0 ? undefined : new Map(kept.map(([id, duo]) => [id, duoFrameReservation(model, duo)]));
}

/** Measure a singleton at its body and a duo at its reserved frame. No reader seats or resizes it. */
export function wrapUnitBoxes(model: LayoutModel, group: LayoutGroup, units: readonly string[][], pending?: DuoFrames): Rect[] | undefined {
  const frames = units.some(unit => unit.length === 2)
    ? new Map(duoFrames(model, pending, group).map(frame => [frame.duo.left, frame] as const)) : undefined;
  const boxes: Rect[] = [];
  for (const unit of units) {
    const first = model.nodes[unit[0]!]?.bounds;
    const frame = frames?.get(unit[0]!);
    const box = unit.length === 1 ? first : frame?.duo.right === unit[1] ? frame?.bounds : undefined;
    if (box == null || ![box.x, box.y, box.width, box.height].every(Number.isFinite)
      || box.width <= 0 || box.height <= 0) return undefined;
    boxes.push(box);
  }
  return boxes;
}
