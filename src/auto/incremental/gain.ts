import { encounters } from '../crossing.js';
import { severeExcess } from '../detour.js';
import { excursionUnits, visibleExcess } from '../placement-trial.js';
import type { Drawn } from './propose.js';
import type { Nearby, Relax } from './relax.js';
import { lineFault } from './units.js';

/** The clear gain (I1 of the design): when a level 2 drawing replaces a valid level 1 drawing.
 *
 * Only crossings and severe detours count, never the cost alone. Both are counted on the links of the edit too: an old
 * drawing that was poor before the edit gives no permission to draw it again. A link of the edit is one that the author
 * added or changed, or that ends on a new or changed object (`AuthoredEdit.wires`); a link that only lost its route is
 * none. A gain is never bought: the drawing has no
 * more bends, no more clear detours and no more objects out of their row and column than the one of level 1. */
export interface GainLimit {
  /** The least number of crossings that go, in all and for each moved node. */
  crossings: number;
  perNode: number;
  /** The most nodes that can move to remove a severe detour (`severeExcess`). */
  detourNodes: number;
}
export const GAIN: GainLimit = { crossings: 3, perNode: 2, detourNodes: 1 };
/** The removal of a severe detour can add this many crossings: the least roundabout, two size units, costs as much as
 * one crossing (the prices of `drawWire`). */
const ADDED = 1;

/** `crossings`, `detours`: how many fewer than at level 1, the smaller number of the whole sheet and of the links of the
 * edit. `nodes`: how many more moved. `calm`: nothing else got worse. */
export interface Gain { drawn: Drawn; crossings: number; detours: number; nodes: number; calm: boolean }

function faults({ drawing }: Drawn, own: ReadonlySet<string>, unit: number) {
  const { links } = drawing, visible = visibleExcess(drawing);
  let all = 0, mine = 0, severe = 0, mineSevere = 0, clear = 0;
  for (const [i, w] of links.entries()) for (const o of links.slice(0, i)) encounters(o.points, w.points, () => { all++; if (own.has(w.id) || own.has(o.id)) mine++; });
  for (const [id, { length, excess }] of visible) {
    // One node is the jog that is never a detour (`excursionUnits` of the placement trial).
    if (excess > excursionUnits * unit) clear++;
    if (excess >= severeExcess(length, unit)) { severe++; if (own.has(id)) mineSevere++; }
  }
  return { all, mine, severe, mineSevere, clear };
}

/** Whether `next` is no worse to read than `base`: no more crossings, bends, clear detours and objects out of every row and
 * column. Each node and frame counts there, not only the new ones: an unchanged node can leave its row, and a frame that
 * grows can lose its own. */
export function noWorse(base: Drawn, next: Drawn, unit: number): boolean {
  const none = new Set<string>(), was = faults(base, none, unit), now = faults(next, none, unit);
  const alone = ({ drawing }: Drawn) => { const items = drawing.items.filter(b => b.kind !== 'mesh'); return items.filter(b => lineFault(b, items.filter(o => o !== b && o.parent === b.parent)) === 2).length; };
  return now.all <= was.all && now.clear <= was.clear && next.metrics.bends <= base.metrics.bends && next.astray <= base.astray && alone(next) <= alone(base);
}

/** The measure of drawings against `base`. `own`: the links of the edit. */
export function gainOf(base: Drawn, own: ReadonlySet<string>, unit: number) {
  const was = faults(base, own, unit);
  return (drawn: Drawn): Gain => {
    const now = faults(drawn, own, unit);
    return { drawn, crossings: Math.min(was.all - now.all, was.mine - now.mine), detours: Math.min(was.severe - now.severe, was.mineSevere - now.mineSevere), nodes: Math.max(0, drawn.moved.nodes - base.moved.nodes),
      calm: now.clear <= was.clear && drawn.astray <= base.astray && drawn.metrics.bends <= base.metrics.bends };
  };
}

/** Whether the links of the edit have enough crossings or a severe detour, so that a gain is possible at all. */
export function hopeful(base: Drawn, own: ReadonlySet<string>, unit: number, limit: GainLimit) {
  if (!own.size) return false;
  const { mine, mineSevere } = faults(base, own, unit);
  return mine >= limit.crossings || mineSevere > 0;
}

export function passes({ crossings, detours, nodes, calm }: Gain, limit: GainLimit) {
  return calm && ((detours >= 0 && crossings >= Math.max(limit.crossings, limit.perNode * nodes)) || (detours > 0 && nodes <= limit.detourNodes && crossings >= -ADDED));
}

/** The order of two gains, the better first: a calm one, then what stays when each moved node costs two crossings. A
 * severe detour counts as three. */
export function byGain(a: Gain, b: Gain) {
  const surplus = ({ crossings, detours, nodes }: Gain) => crossings + 3 * detours - 2 * nodes;
  return Number(b.calm) - Number(a.calm) || surplus(b) - surplus(a);
}

/** The nodes that the search for a gain tries, one at a time. On the edit corpus the first four give 305 of the 325 gains
 * that eight nodes, pairs of nodes and shifted rows give together, with less than half of the drawings. */
const TRIED = 4;

/** The searches for a gain: each of the nodes nearest to the edit looks for another place or other sides for its ports. */
export function gainSteps({ touched, beside }: Nearby): Relax[] {
  return [...touched, ...beside].slice(0, TRIED).map(id => ({ released: new Set([id]), give: { ports: true } }));
}
