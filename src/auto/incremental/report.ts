import { encounters } from '../crossing.js';
import { center } from '../place.js';
import type { Match, Unreliable } from './match.js';
import type { Cable, Drawing, Face, Item, Network, Pin, Point, Size } from '../types.js';

/** What an incremental layout did to the previous drawing. The moves, sizes and wires come from a comparison of the two
 * drawings, not from the steps that made them (CODING_STANDARDS R5); only the causes come from the steps. */

/** `new`: a link that was not there. `edited`: its ends, its direction, its label or one of its end objects changed.
 * `obstructed`: a new or changed object stands on the old route. `relaxed`: an end object gave up its place. */
export type LinkCause = 'new' | 'edited' | 'obstructed' | 'relaxed';
/** `spare`: the first link of an idle port. `edited`: the label, the links or the owner of the port changed. `grown`: an
 * idle port on a side of a box that grew. `yielded`: an idle port that gave its place to a port with a link. `relaxed`:
 * a linked port of a node that gave up its place or grew for the edit (level 2). */
export type PortCause = 'spare' | 'edited' | 'grown' | 'yielded' | 'relaxed';
export interface ObjectChange { nodes: string[]; groups: string[]; ports: string[]; links: string[] }
export interface PortPlace extends Point { side: Face }

export interface IncrementalReport {
  /** 0: no geometric edit. 1: the other objects stay. 2: objects near the edit moved, because no drawing at level 1 was
   * valid or for a clear gain (`gain`). `full`: an ordinary layout, because `allowFull` permits it. */
  level: 0 | 1 | 2 | 'full';
  added: ObjectChange;
  removed: ObjectChange;
  /** Nodes that were in both drawings and have another centre. The distance is in px. */
  movedNodes: { id: string; from: Point; to: Point; distance: number }[];
  /** Nodes and groups in both drawings with another size, or a group with another place. */
  resized: { id: string; kind: 'node' | 'group' | 'mesh'; from: Size; to: Size }[];
  /** Ports in both drawings with another side or place. A port that only went with its node is not here. */
  movedPorts: { id: string; from: PortPlace; to: PortPlace; cause: PortCause }[];
  /** Every link with a new route, the links that were not there too. */
  reroutedLinks: { id: string; cause: LinkCause }[];
  /** Repeated or derived names that are in both inputs and prove no identity. Their old geometry was not reused. */
  unreliable: Unreliable[];
  crossings: { before: number; after: number };
  /** How many crossings and severe detours fewer than in the drawing with every node in place, which was valid too. Only
   * for a move that is a clear gain. */
  gain?: { crossings: number; detours: number };
  /** Why no drawing kept the other objects in place. Only with the level `full`. */
  fallback?: string[];
  /** The complete drawings that were compared and those that failed a check. Then the work on single wires: the wires
   * drawn, the straight runs checked, and the searches that ended at their limit. */
  work: { proposals: number; refused: number; wires: number; scans: number; exhausted: number };
}

/** No drawing of the edited topology keeps the other objects in place. Each reason names an object or a failed check. */
export class IncrementalLayoutError extends Error {
  readonly code = 'INCREMENTAL_FAILED';
  constructor(readonly reasons: string[]) {
    super('No valid drawing keeps the other objects in place. ' + reasons.map(text => text.replace(/\.$/, '')).join('; ') + '. Permit a full layout to place all objects again.');
    this.name = 'IncrementalLayoutError';
  }
}

/** Less than this, in px, is no move: the roundoff of a centre that is computed from a grown box. */
const STILL = 1e-6;
const near = (a: Point, b: Point) => Math.abs(a.x - b.x) <= STILL && Math.abs(a.y - b.y) <= STILL;

export function countCrossings(d: Pick<Drawing, 'links'>): number {
  let count = 0;
  for (const [i, w] of d.links.entries()) for (const other of d.links.slice(0, i)) encounters(other.points, w.points, () => { count++; });
  return count;
}

export interface Causes { links: ReadonlyMap<string, LinkCause>; ports: ReadonlyMap<string, PortCause> }

export function describe(net: Network, old: Drawing, next: Drawing, match: Match, causes: Causes, level: IncrementalReport['level'],
  work: IncrementalReport['work'], fallback?: string[]): IncrementalReport {
  const byId = <T extends { id: string }>(list: readonly T[]) => [...list].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const keptBodies = new Set([...match.bodies.values()].map(b => b.id)), keptPins = new Set([...match.pins.values()].map(p => p.id));
  // A link in a mesh bus has no wire of its own, and the taps of a bus are no links of the author.
  const linked = (d: { items: readonly Item[]; pins: readonly Pin[]; links: readonly Cable[] }) => {
    const buses = new Set(d.items.filter(b => b.mesh).map(b => b.id)), taps = new Set(d.pins.filter(p => buses.has(p.owner)).map(p => p.id));
    return new Set([...d.links.filter(w => !taps.has(w.from) && !taps.has(w.to)).map(w => w.id), ...d.items.flatMap(b => b.mesh?.map(([id]) => id) ?? [])]);
  };
  const oldLinks = linked(old), newLinks = linked(net), only = (a: ReadonlySet<string>, b: ReadonlySet<string>) => [...a].filter(id => !b.has(id)).sort();
  const named = (list: readonly { id: string; kind: string }[]) => (kind: string, kept: { has(id: string): boolean }) => list.filter(b => b.kind === kind && !kept.has(b.id)).map(b => b.id).sort();
  const objects = (d: Pick<Network, 'items' | 'pins'>, bodies: { has(id: string): boolean }, pins: { has(id: string): boolean }, links: string[]): ObjectChange => ({
    nodes: named(d.items)('node', bodies), groups: named(d.items)('group', bodies), ports: named(d.pins)('named', pins), links,
  });
  const movedNodes: IncrementalReport['movedNodes'] = [], resized: IncrementalReport['resized'] = [], movedPorts: IncrementalReport['movedPorts'] = [];
  for (const b of byId(next.items)) {
    const was = match.bodies.get(b.id);
    if (!was) continue;
    const from = center(was), to = center(b);
    if (b.kind === 'node' && !near(from, to)) movedNodes.push({ id: b.id, from, to, distance: Math.hypot(to.x - from.x, to.y - from.y) });
    if (was.w !== b.w || was.h !== b.h || (b.kind !== 'node' && !near(was, b))) resized.push({ id: b.id, kind: b.kind, from: { w: was.w, h: was.h }, to: { w: b.w, h: b.h } });
  }
  const bodies = new Map(next.items.map(b => [b.id, b]));
  for (const p of byId(next.pins)) {
    const was = match.pins.get(p.id);
    if (!was || p.kind !== 'named') continue;
    const from = { side: was.side, ...center(was) }, to = { side: p.side, ...center(p) }, a = match.bodies.get(p.owner), b = bodies.get(p.owner)!;
    // The way of a node that kept its size is the way of its ports.
    const way = a && a.w === b.w && a.h === b.h ? { x: b.x - a.x, y: b.y - a.y } : { x: 0, y: 0 };
    if (from.side !== to.side || !near({ x: from.x + way.x, y: from.y + way.y }, to)) movedPorts.push({ id: p.id, from, to, cause: causes.ports.get(p.id) ?? (was.active ? 'relaxed' : 'grown') });
  }
  const reroutedLinks = byId(next.links).flatMap(w => {
    const was = match.links.get(w.id), same = was && was.points.length === w.points.length && was.points.every((p, i) => near(p, w.points[i]!));
    return same ? [] : [{ id: w.id, cause: causes.links.get(w.id) ?? (oldLinks.has(w.id) ? 'edited' as const : 'new' as const) }];
  });
  return {
    level, added: objects(net, match.bodies, match.pins, only(newLinks, oldLinks)), removed: objects(old, keptBodies, keptPins, only(oldLinks, newLinks)),
    movedNodes, resized, movedPorts, reroutedLinks, unreliable: match.unreliable,
    crossings: { before: countCrossings(old), after: countCrossings(next) }, ...(fallback ? { fallback } : {}), work,
  };
}
