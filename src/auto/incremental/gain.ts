import { encounters } from '../crossing.js';
import { severeExcess } from '../detour.js';
import { visibleExcess } from '../placement-trial.js';
import type { Drawn } from './propose.js';
import type { Nearby, Relax } from './relax.js';

/** The clear gain (I1 of the design): when a level 2 drawing replaces a valid level 1 drawing.
 *
 * Only crossings and severe detours count, never the cost alone. Both are counted on the links of the edit too: an old
 * drawing that was poor before the edit gives no permission to draw it again. */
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
 * edit. `nodes`: how many more moved. */
export interface Gain { drawn: Drawn; crossings: number; detours: number; nodes: number }

function faults({ drawing }: Drawn, own: ReadonlySet<string>, unit: number) {
  const { links } = drawing, visible = visibleExcess(drawing);
  let all = 0, mine = 0, severe = 0, mineSevere = 0;
  for (const [i, w] of links.entries()) for (const o of links.slice(0, i)) encounters(o.points, w.points, () => { all++; if (own.has(w.id) || own.has(o.id)) mine++; });
  for (const [id, { length, excess }] of visible) if (excess >= severeExcess(length, unit)) { severe++; if (own.has(id)) mineSevere++; }
  return { all, mine, severe, mineSevere };
}

/** The measure of drawings against `base`. `own`: the links of the edit. */
export function gainOf(base: Drawn, own: ReadonlySet<string>, unit: number) {
  const was = faults(base, own, unit);
  return (drawn: Drawn): Gain => {
    const now = faults(drawn, own, unit);
    return { drawn, crossings: Math.min(was.all - now.all, was.mine - now.mine), detours: Math.min(was.severe - now.severe, was.mineSevere - now.mineSevere), nodes: Math.max(0, drawn.moved.nodes - base.moved.nodes) };
  };
}

/** Whether the links of the edit have enough crossings or a severe detour, so that a gain is possible at all. */
export function hopeful(base: Drawn, unit: number, limit: GainLimit) {
  const { mine, mineSevere } = faults(base, new Set(base.links.keys()), unit);
  return mine >= limit.crossings || mineSevere > 0;
}

export function passes({ crossings, detours, nodes }: Gain, limit: GainLimit) {
  return (detours >= 0 && crossings >= Math.max(limit.crossings, limit.perNode * nodes)) || (detours > 0 && nodes <= limit.detourNodes && crossings >= -ADDED);
}

/** What stays of a gain when each moved node costs two crossings. A severe detour counts as three. */
export const surplus = ({ crossings, detours, nodes }: Gain) => crossings + 3 * detours - 2 * nodes;

/** The searches for a gain: each node near the edit alone, two together, and a new object between its neighbours. */
export function gainSteps({ touched, beside, news }: Nearby): Relax[] {
  const near = [...touched, ...beside], give = { ports: true };
  const pairs = touched.slice(0, 2).flatMap(a => near.filter(b => b !== a).slice(0, 3).map(b => [a, b]));
  return [
    ...near.map(id => ({ released: new Set([id]), give })),
    ...(news ? [{ released: new Set<string>(), give: { ports: true, nodes: true } }] : []),
    ...[...new Map(pairs.map(p => [[...p].sort().join('\0'), p])).values()].map(p => ({ released: new Set(p), give })),
  ];
}
