import { encounters } from '../crossing.js';
import { isMeshTap } from '../mesh.js';
import { center } from '../place.js';
import type { Match, Unreliable } from './match.js';
import type { Drawing, Face, Network, Point, Size } from '../types.js';

/** What an incremental layout did to the previous drawing. The moves, sizes and wires come from a comparison of the two
 * drawings, not from the steps that made them (CODING_STANDARDS R5); only the causes come from the steps. */

/** `new`: a link that was not there. `edited`: the author changed its ends, its direction or its content, or one of its end
 * objects or its bus. `obstructed`: a new or changed object stands on the old route. `relaxed`: an object at the link gave
 * up its place, at level 2 or in a full layout. */
export type LinkCause = 'new' | 'edited' | 'obstructed' | 'relaxed';
/** `spare`: the first link of an idle port. `edited`: the label, the links or the owner of the port changed. `grown`: an
 * idle port on a side of a box that grew. `yielded`: an idle port that gave its place to a port with a link. `relaxed`:
 * a linked port of a node that gave up its place or grew for the edit (level 2). */
export type PortCause = 'spare' | 'edited' | 'grown' | 'yielded' | 'relaxed';
export interface ObjectChange { nodes: string[]; groups: string[]; ports: string[]; links: string[] }
export interface PortPlace extends Point { side: Face }

export interface IncrementalReport {
  /** 0: no geometric edit. 1: the other objects stay. 2: objects near the edit moved, because no drawing at level 1 was
   * valid or for a clear gain (`gain`), or level 1 had one only in the free room of a group: then only objects of the edit moved, and less, or an
   * unchanged node moved a very short way and saved a changed one a long way. `full`: an ordinary layout, because `allowFull` permits it. */
  level: 0 | 1 | 2 | 'full';
  added: ObjectChange;
  removed: ObjectChange;
  /** Nodes that were in both drawings and have another centre. The distance is in px. */
  movedNodes: { id: string; from: Point; to: Point; distance: number }[];
  /** Nodes and groups in both drawings with another size, or a group with another place. */
  resized: { id: string; kind: 'node' | 'group' | 'mesh'; from: Size; to: Size }[];
  /** Ports in both drawings with another side or place. A port that only went with its node is not here. */
  movedPorts: { id: string; from: PortPlace; to: PortPlace; cause: PortCause }[];
  /** Every link of the author with a new route, the links that were not there too. A link in a mesh bus has the route of
   * the taps of its two nodes. */
  reroutedLinks: { id: string; cause: LinkCause }[];
  /** Repeated or derived names that are in both inputs and prove no identity. Their old geometry was not reused. */
  unreliable: Unreliable[];
  crossings: { before: number; after: number };
  /** How many crossings and severe detours fewer than in the drawing with every node in place, which was valid too. Only
   * for a move that is a clear gain. */
  gain?: { crossings: number; detours: number };
  /** Set when the edit added so many crossings that a full layout can be clearer (`RISE`). */
  warning?: string;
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

/** An edit that adds at least this many crossings, and at least this part of the crossings before it, gets a warning.
 * Ordinary edits add fewer: the sheet lost its form, for example a mesh bus that is now single links. */
const RISE = 10;
const RISE_PART = 0.5;
const risen = (before: number, after: number) => after - before >= RISE && after - before >= RISE_PART * before;

export interface Causes { links: ReadonlyMap<string, LinkCause>; ports: ReadonlyMap<string, PortCause> }

/** `wires`: the wires of the drawing that show the link. */
interface Route { bus: boolean; wires: string[]; runs: Point[][] }
/** The route of each link of the author, by its id. A link in a mesh bus has no wire of its own: its route is the taps of
 * its two nodes, in the order of the nodes, since a bus shows no direction. The taps are no links of the author. */
function routes(d: Pick<Drawing, 'items' | 'pins' | 'links'>): Map<string, Route> {
  const pins = new Map(d.pins.map(p => [p.id, p])), items = new Map(d.items.map(b => [b.id, b])), found = new Map<string, Route>(), taps = new Map<string, Drawing['links']>();
  for (const w of d.links) {
    if (!isMeshTap(w, pins, items)) { found.set(w.id, { bus: false, wires: [w.id], runs: [w.points] }); continue; }
    const bus = pins.get(w.to)!.owner;
    taps.set(bus, [...(taps.get(bus) ?? []), w]);
  }
  for (const b of d.items) for (const [id, ...ends] of b.mesh ?? []) {
    // An end reads `node` or `node.port`. An id can hold a dot, so the longest owner is the right one.
    const tapOf = (end: string) => (taps.get(b.id) ?? []).filter(w => { const { owner } = pins.get(w.from)!; return end === owner || end.startsWith(owner + '.'); })
      .sort((p, q) => pins.get(q.from)!.owner.length - pins.get(p.from)!.owner.length)[0];
    const own = ends.flatMap(end => tapOf(end) ?? []).map(w => ({ w, owner: pins.get(w.from)!.owner })).sort((p, q) => p.owner < q.owner ? -1 : p.owner > q.owner ? 1 : 0);
    found.set(id, { bus: true, wires: own.map(({ w }) => w.id), runs: own.map(({ w }) => w.points) });
  }
  return found;
}
const sameRun = (a: readonly Point[], b: readonly Point[]) => a.length === b.length && a.every((p, k) => near(p, b[k]!));
/** Whether two routes look the same. A link that only turned round has the same picture. */
const sameRoute = (a: Route, b: Route) => a.bus === b.bus && a.runs.length === b.runs.length &&
  a.runs.every((run, i) => sameRun(run, b.runs[i]!) || sameRun([...run].reverse(), b.runs[i]!));

/** `level`: what the search did. 1 becomes 0 when the accepted drawing shows no change of geometry (R5). */
export function describe(net: Network, old: Drawing, next: Drawing, match: Match, causes: Causes, level: 1 | 2 | 'full',
  work: IncrementalReport['work'], fallback?: string[]): IncrementalReport {
  const byId = <T extends { id: string }>(list: readonly T[]) => [...list].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const keptBodies = new Set([...match.bodies.values()].map(b => b.id)), keptPins = new Set([...match.pins.values()].map(p => p.id));
  const before = routes(old), after = routes(next), { edit } = match;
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
    if (from.side !== to.side || !near({ x: from.x + way.x, y: from.y + way.y }, to)) movedPorts.push({ id: p.id, from, to, cause: edit.spare.has(p.id) ? 'spare' : causes.ports.get(p.id) ?? (edit.touched.has(p.owner) ? 'edited' : was.active ? 'relaxed' : 'grown') });
  }
  const reroutedLinks = [...after].sort(([a], [b]) => a < b ? -1 : 1).flatMap(([id, route]) => {
    const was = before.get(match.partners.get(id) ?? '');
    if (was && sameRoute(was, route)) return [];
    // What the author did to a link comes first. Then the reason of the step that drew it. A link that goes into a bus or
    // out of one has no other reason than the edit of the bus.
    return [{ id, cause: edit.added.has(id) ? 'new' as const : edit.edited.has(id) ? 'edited' as const : route.wires.map(wire => causes.links.get(wire)).find(cause => cause !== undefined) ?? (was?.bus === route.bus ? 'relaxed' as const : 'edited' as const) }];
  });
  const added = objects(net, match.bodies, match.pins, [...edit.added].sort()), removed = objects(old, keptBodies, keptPins, [...edit.removed].sort());
  const still = ![movedNodes, resized, movedPorts, reroutedLinks, ...Object.values(added), ...Object.values(removed)].some(list => list.length);
  const crossings = { before: countCrossings(old), after: countCrossings(next) };
  return {
    level: level === 1 && still ? 0 : level, added, removed,
    movedNodes, resized, movedPorts, reroutedLinks, unreliable: match.unreliable,
    crossings, ...(level !== 'full' && risen(crossings.before, crossings.after)
      ? { warning: `The edit raised the crossings from ${crossings.before} to ${crossings.after}. A full layout can be clearer.` } : {}), ...(fallback ? { fallback } : {}), work,
  };
}
