import { eps } from '../box.js';
import { center } from '../place.js';
import type { Kept } from './keep.js';
import type { Match } from './match.js';
import { holds, violations, type Give } from './stage.js';
import type { Drawing, Network, Point, Rect } from '../types.js';

/** What may move at level 2. `released` nodes give up their place; the others give `give` (R-e of the design). `firm`: at
 * level 1, no standing box even grows. `anywhere`: at level 1 and for a clear gain after it, an object without a place beside
 * the others takes any free room of its frame. `order`: in which order the nodes that grow take
 * their size. */
export interface Relax { released: ReadonlySet<string>; give?: Give; firm?: boolean; anywhere?: boolean; order?: Order }
/** `rows`: the nodes that a required relation joins first, as `fittingOrder` says. `plain`: the order of the network. Only the check of the
 * edit corpus uses the plain ones, so that it does not share a blind spot with the search. */
export type Order = 'rows' | 'rows back' | 'plain' | 'plain back';

/** The standing nodes that a level 2 drawing may move by name: at most so many ends of the edit, and so many of their
 * neighbours, the nearest first. */
const TOUCHED = 4;
const NEIGHBOURS = 4;

/** The standing nodes round an edit. `touched`: a link of them, a port or a neighbour on a link is new, changed or gone, or
 * their places break a placement relation.
 * `beside`: the other nodes in the group of a touched or a new node. `labels`: a link that needs a route has a label. */
export interface Nearby { touched: string[]; beside: string[]; labels: boolean }

export function nearby(net: Network, old: Drawing, match: Match, kept: Kept): Nearby {
  const items = new Map(net.items.map(b => [b.id, b])), stands = (id: string) => items.get(id)?.kind === 'node' && match.bodies.has(id);
  const ownerOf = new Map([...old.pins, ...net.pins].map(p => [p.id, p.owner])), weight = new Map<string, number>();
  const touch = (pin: string) => { const id = ownerOf.get(pin)!; weight.set(id, (weight.get(id) ?? 0) + 1); };
  const stays = new Set([...match.links.values()].map(w => w.id));
  for (const l of net.links) if (kept.links.has(l.id)) { touch(l.from); touch(l.to); }
  for (const w of old.links) if (!stays.has(w.id)) { touch(w.from); touch(w.to); }
  for (const { pin } of kept.loose) if (pin.active) touch(pin.id);
  for (const id of new Set(violations(kept.stage).flatMap(v => v.ids))) weight.set(id, (weight.get(id) ?? 0) + 1);
  // A node with many changed links can gain most. Ties go by the id.
  const touched = [...weight].filter(([id]) => stands(id)).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([id]) => id);
  const fresh = net.items.filter(b => !match.bodies.has(b.id)), groups = new Set([...touched.map(id => items.get(id)!.parent), ...fresh.map(b => b.parent)]);
  const at = touched.map(id => center(match.bodies.get(id)!));
  const away = (id: string) => { const c = center(match.bodies.get(id)!); return Math.min(Infinity, ...at.map(p => Math.hypot(p.x - c.x, p.y - c.y))); };
  const known = new Set(touched);
  const beside = net.items.filter(b => stands(b.id) && !known.has(b.id) && b.parent !== undefined && groups.has(b.parent)).map(b => ({ id: b.id, way: away(b.id) }))
    .sort((a, b) => a.way - b.way || (a.id < b.id ? -1 : 1)).map(b => b.id);
  return { touched: touched.slice(0, TOUCHED), beside: beside.slice(0, NEIGHBOURS), labels: net.links.some(l => l.label && kept.links.has(l.id)) };
}

/** Whether a drawing leaves alone all that the author did not change: each node keeps its centre, or moves it by `most` px at
 * most, each frame and bus still holds its old box, and each port or link end of them that had a link keeps its place, on
 * its node when that moved. */
export function leavesAlone({ bodies, pins, edit }: Match, next: Pick<Drawing, 'items' | 'pins'>, most = 0): boolean {
  const away = (a: Rect, b: Rect) => ({ x: center(b).x - center(a).x, y: center(b).y - center(a).y }), shifts = new Map<string, Point>();
  for (const b of next.items) if (b.kind === 'node' && bodies.has(b.id)) shifts.set(b.id, away(bodies.get(b.id)!, b));
  const near = (p: Point, q: Point) => Math.abs(p.x - q.x) <= eps && Math.abs(p.y - q.y) <= eps, still = { x: 0, y: 0 };
  return next.items.every(b => {
    const was = bodies.get(b.id), by = shifts.get(b.id) ?? still;
    return !was || edit.touched.has(b.id) || ((near(by, still) || Math.hypot(by.x, by.y) <= most + eps) && holds(b, { ...was, x: was.x + by.x, y: was.y + by.y }));
  }) && next.pins.every(p => { const was = pins.get(p.id); return !was?.active || !p.active || edit.touched.has(p.owner) || (p.side === was.side && near(away(was, p), shifts.get(p.owner) ?? still)); });
}

/** The limits of a short shift, in size units: how far a node that the author did not change moves at most, about a third of the
 * width of a usual node, and how much shorter the longest way of a changed one gets for it at least. */
const SHIFT = 1 / 2;
const SAVED = 1;

/** Whether a drawing moves the unchanged nodes only a very short way, and saves a changed node a long one of `first`. The
 * caller compares the rest (`noWorse`). */
export function shortShift(match: Match, first: Drawing, next: Drawing, unit: number): boolean {
  const longest = ({ items }: Drawing) => Math.max(0, ...items.map(b => {
    const was = match.bodies.get(b.id);
    return was && b.kind === 'node' && match.edit.touched.has(b.id) ? Math.hypot(center(b).x - center(was).x, center(b).y - center(was).y) : 0;
  }));
  return longest(first) - longest(next) >= SAVED * unit && leavesAlone(match, next, SHIFT * unit);
}

/** The steps of a repair, the smallest change first. The searches of one step are compared; the first step with a valid
 * drawing ends the repair. */
export function repairs({ touched, beside, labels }: Nearby): Relax[][] {
  const none = new Set<string>();
  return [
    // The boxes grow with their linked ports. No node moves.
    [{ released: none, give: { ports: true } }],
    // The two ends of a link part for its label. The objects behind them keep their rows.
    ...(labels ? [[{ released: none, give: { ports: true, gaps: true } }]] : []),
    // The nodes beside a new or a grown box shift aside, as a row does; or the frames beside a frame that grows shift too,
    // each with all that is in it; or one node looks for another place. The least motion decides. The two shifts come
    // first, since on a large sheet the searches of the nodes can use up all the work (`LAST_SCANS`).
    [{ released: none, give: { ports: true, nodes: true } }, { released: none, give: { ports: true, nodes: true, frames: true, gaps: true } },
      ...[...touched, ...beside].map((id): Relax => ({ released: new Set([id]), give: { ports: true } }))],
  ];
}
