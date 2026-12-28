import { placementErrors, isViolation } from '../../placement/measure.js';
import { eps } from '../box.js';
import { GAP, PAD } from '../grid/layout.js';
import { separation } from '../frames.js';
import { expand, overlaps } from '../routing/labels.js';
import type { Body, Face, Network, Rect, Terminal, Wire } from '../types.js';

/** The boxes and the wires of an incremental layout in progress. A stage is never changed: `apply` gives a copy with
 * some boxes replaced (CODING_STANDARDS R2). Items that still wait for a place are absent. */
export interface Stage {
  net: Network;
  bodies: ReadonlyMap<string, Body>;
  pins: ReadonlyMap<string, Terminal>;
  /** The wires of the previous drawing that are kept. */
  wires: readonly Wire[];
  /** What the standing objects may give up. Absent at level 1: nothing. */
  give?: Give;
  /** No standing box grows and no port gives its place to another one: the first try after a removal. */
  firm?: boolean;
}
/** The freedom of level 2, the smallest first. `ports`: a side with linked ports can move outward with them, while the
 * centre of a node stays. `nodes`: a node can shift aside for a box beside it. `frames`: a frame can too, with all that
 * is in it. `gaps`: the ends of a link can part until its label has room between them. */
export interface Give { ports?: boolean; nodes?: boolean; frames?: boolean; gaps?: boolean }
export interface Change { bodies: Body[]; pins: Terminal[] }

export const apply = (stage: Stage, { bodies, pins }: Change): Stage => ({
  ...stage,
  bodies: bodies.length ? new Map([...stage.bodies, ...bodies.map(b => [b.id, b] as const)]) : stage.bodies,
  pins: pins.length ? new Map([...stage.pins, ...pins.map(p => [p.id, p] as const)]) : stage.pins,
});

/** The lists of `values` by a key, made once for each map: a map of a stage never changes. */
function lists<T>(key: (value: T) => string | undefined) {
  const known = new WeakMap<ReadonlyMap<string, T>, Map<string | undefined, T[]>>();
  return (map: ReadonlyMap<string, T>, id: string | undefined): readonly T[] => {
    let found = known.get(map);
    if (!found) {
      known.set(map, found = new Map());
      for (const value of map.values()) { const k = key(value), list = found.get(k); if (list) list.push(value); else found.set(k, [value]); }
    }
    return found.get(id) ?? [];
  };
}
const byOwner = lists<Terminal>(p => p.owner), byParent = lists<Body>(b => b.parent);

export const right = (r: Rect) => r.x + r.w;
export const bottom = (r: Rect) => r.y + r.h;
export const hull = (list: readonly Rect[]): Rect => {
  const x = Math.min(...list.map(r => r.x)), y = Math.min(...list.map(r => r.y));
  return { x, y, w: Math.max(...list.map(right)) - x, h: Math.max(...list.map(bottom)) - y };
};
export const holds = (outer: Rect, inner: Rect) => inner.x >= outer.x - eps && inner.y >= outer.y - eps &&
  right(inner) <= right(outer) + eps && bottom(inner) <= bottom(outer) + eps;

export const pinsOf = (stage: Stage, owner: string) => byOwner(stage.pins, owner);
/** A body with its terminals. */
export const outline = (stage: Stage, body: Body): Rect => hull([body, ...pinsOf(stage, body.id)]);
export const membersOf = (stage: Stage, parent: string | undefined) => byParent(stage.bodies, parent);

/** The distances, in px, that a new box keeps from its neighbours, best first: the gap of an ordinary placement, then
 * two smaller ones for a full frame. The least one leaves room for a link with its clearance on both sides. */
export const GAPS = [GAP, 20, 12] as const;
/** The room of a member inside its frame, in px, that needs no growth. `fitFrames` keeps the same. */
export const INNER = 8;

/** Whether the name of a node stands in its box and clear of its ports. */
export const nameClear = (body: Body, titleBox: Rect, pins: readonly Terminal[]) => holds(body, titleBox) && !pins.some(p => overlaps(p, titleBox));
/** How far each side of a node must move outward, so that its name has room between the ports: 3 px beside it and 2 px
 * above and below it. The inner halves of two sides count each for its own side, as in `seatedName`. */
export function nameShortage(body: Body, pins: readonly Terminal[]) {
  const flat = (p: Terminal) => p.side === 'N' || p.side === 'S';
  const deep = (side: Face) => pins.reduce((n, p) => p.side === side ? Math.max(n, Math.ceil((flat(p) ? p.h : p.w) / 2)) : n, 0);
  return { wide: Math.max(0, Math.ceil((deep('W') + deep('E') + body.title.w + 6 - body.w) / 2)), high: Math.max(0, Math.ceil((deep('N') + deep('S') + body.title.h + 4 - body.h) / 2)) };
}

/** Move the sides of a frame outward. The title keeps its place along the frame and goes with its edge. A terminal on a
 * side that moves goes with the side. */
export function stretch(stage: Stage, body: Body, by: Partial<Record<Face, number>>): Change {
  const { N = 0, S = 0, W = 0, E = 0 } = by, t = body.titleBox;
  const titled = body.kind === 'group' ? (t.y + t.h / 2 > body.y + body.h / 2 ? S : -N) : (S - N) / 2;
  const next: Body = { ...body, x: body.x - W, y: body.y - N, w: body.w + W + E, h: body.h + N + S,
    titleBox: { ...t, x: t.x + (body.kind === 'node' ? (E - W) / 2 : 0), y: t.y + titled } };
  const shift = { N: [0, -N], S: [0, S], W: [-W, 0], E: [E, 0] } as const;
  const pins = pinsOf(stage, body.id).filter(p => shift[p.side].some(d => d))
    .map(p => ({ ...p, x: p.x + shift[p.side][0], y: p.y + shift[p.side][1] }));
  return { bodies: [next], pins };
}

/** The effort of a drawing where some nodes only grew. While no other node moves, a grown one can shift its centre freely:
 * its linked ports count more. When others move, all motion counts. */
export const pushOf = (others: Motion, grown: Motion) => others.nodes ? effort({ nodes: others.nodes + grown.nodes, way: others.way + grown.way }) : 0;

/** The first missed requirement between the items that have a place. A row counts with those, and an `above` statement only when each
 * of its items has one. `open`: the boxes that do not have their final size yet, and whether they get higher. A row counts without
 * them, since they can follow it. An `above` statement counts with the ones that keep their height. */
export function violation({ net: { relations }, bodies, pins }: Stage, open?: ReadonlyMap<string, boolean>): string | undefined {
  if (!relations) return;
  // The end of a new link has its seat last. Until then its node counts without it.
  const measured = relations.measured.map(m => ({ ...m, pins: m.pins.filter(id => pins.has(id)) }));
  const requirements = relations.requirements.map(r => ({ ...r, ids: r.operator === 'sameRow' ? r.ids.filter(id => bodies.has(id) && !open?.has(id)) : r.ids })).filter(r => r.ids.length > 1);
  return placementErrors({ ...relations, measured, requirements }, { items: [...bodies.values()].filter(b => !open?.get(b.id)), pins: [...pins.values()] }).find(isViolation);
}

/** Each requirement that the boxes break, with its items. */
export function violations({ net, bodies, pins }: Stage): { ids: readonly string[]; error: string }[] {
  const { relations } = net, scene = { items: [...bodies.values()], pins: [...pins.values()] };
  return relations?.requirements.flatMap(r => { const error = placementErrors({ ...relations, requirements: [r] }, scene).find(isViolation); return error ? [{ ids: r.ids, error }] : []; }) ?? [];
}

/** The heights of the objects that a relation measures. Two choices with the same heights keep the same relations. */
const heights = (stage: Stage) => [(stage.net.relations?.measured ?? []).flatMap(({ id }) => { const b = stage.bodies.get(id); return b ? [b.y + b.h / 2, outline(stage, b).y, bottom(outline(stage, b))] : []; }).join()];
/** The one cut of a list of choices for the search. The choices that break no required relation come first. A choice that breaks
 * one can hold it after another box of the relation grows or moves too, so the relation gives the order and refuses nothing.
 *
 * Objects take their choices one after the other, and one of them can need a choice that looks poor before the others have
 * theirs. So these stay: the first `limit` ones that hold the relations, the first `limit` ones of the list, and the first one
 * with each key (`keys`). `done` is the complete change of a choice. `open`: as in `violation`. The final drawing has the full check. */
export function eligible<T extends Change>(stage: Stage, list: readonly T[], limit: number, { done = change => change, open, keys }: { done?: (change: T) => Change; open?: ReadonlyMap<string, boolean>; keys?: (change: T) => string[] } = {}): T[] {
  const related = !!stage.net.relations?.requirements.length && list.length > 1, after = related ? new Map(list.map(change => [change, apply(stage, done(change))])) : undefined;
  const good = after ? list.filter(change => !violation(after.get(change)!, open)) : list, holds = new Set(good), first = new Set([...list.slice(0, limit), ...good.slice(0, limit)]), seen = new Set<string>();
  return [...good, ...list.filter(change => !holds.has(change))].filter(change => {
    const own = keys?.(change) ?? (after ? heights(after.get(change)!) : []), fresh = own.some(key => !seen.has(key));
    if (!first.has(change) && !fresh) return false;
    for (const key of own) seen.add(key);
    return true;
  });
}

/** The parts of a growth that the left or the upper side takes, the best first. Two equal parts keep the centre. */
const SHARES = [0.5, 1, 0, 0.75, 0.25];

/** The ways to make `body` larger by `wide` and `high` px, the best first, or the reason why there is none. This is the one
 * rule for a node and a frame, whatever makes them grow: a side with a linked port stays, and no neighbour moves. With
 * `give`, less motion of the others comes first, then linked ports that stay, then the old centre.
 * `room` makes the room round the grown box. `centre`: only the growth that keeps the centre (I4 of the design). `level`: a
 * height for the new centre that a relation asks for. */
export function growths(stage: Stage, body: Body, { wide, high }: { wide: number; high: number }, room: (next: Stage, grown: Body) => Change | string, centre = false, level?: number): Change[] | string {
  const parts = (n: number) => (n ? centre ? [0.5] : SHARES : [0]).map(part => { const low = Math.ceil(part * n); return [low, n - low] as const; });
  // A bus has its title at its left end, so it grows to the right.
  const across = body.mesh && !centre ? [[0, wide] as const] : parts(wide);
  const upright = parts(high), off = level === undefined ? 0 : level - body.y - body.h / 2;
  // A growth that is too small for that height is as large as it must be, so the box still holds its old place.
  const least = Math.max(high, 2 * Math.abs(off));
  if (!centre && off && !upright.some(([N, S]) => Math.abs((S - N) / 2 - off) < eps)) upright.push([least / 2 - off, least / 2 + off]);
  return sides(stage, body, across.flatMap(([W, E]) => upright.map(([N, S]) => ({ N, S, W, E }))), room);
}
/** The same for given moves of the sides. */
export function sides(stage: Stage, body: Body, moves: readonly Partial<Record<Face, number>>[], room: (next: Stage, grown: Body) => Change | string): Change[] | string {
  if (stage.firm) return 'the edit only removes objects';
  const found: { change: Change; key: number[] }[] = [];
  let reason: string | undefined;
  for (const [i, by] of moves.entries()) {
    const change = stretch(stage, body, by), linked = change.pins.filter(p => p.active), [grown] = change.bodies;
    if (linked.length && !stage.give?.ports) { reason ??= `linked port ${linked[0]!.id} holds its side`; continue; }
    const next = apply(stage, change), outer = room(next, grown!);
    if (typeof outer === 'string') { reason ??= outer; continue; }
    const others = motion(next, { ...outer, bodies: outer.bodies.filter(b => b.id !== body.id) }), own = motion(stage, change);
    found.push({ change: merge(change, outer), key: [pushOf(others, own), Math.sign(linked.length), own.way, i] });
  }
  if (!found.length) return reason ?? 'no side can move';
  return found.sort((a, b) => a.key.reduce((n, v, i) => n || v - b.key[i]!, 0)).map(({ change }) => change);
}

/** `id` and all that is in it, `v` px aside. */
export function shift(stage: Stage, id: string, v: { x: number; y: number }): Change {
  const ids = new Set([id]), bodies: Body[] = [], pins: Terminal[] = [];
  for (let size = 0; size !== ids.size;) { size = ids.size; for (const b of stage.bodies.values()) if (b.parent !== undefined && ids.has(b.parent)) ids.add(b.id); }
  for (const b of stage.bodies.values()) if (ids.has(b.id)) bodies.push({ ...b, x: b.x + v.x, y: b.y + v.y, titleBox: { ...b.titleBox, x: b.titleBox.x + v.x, y: b.titleBox.y + v.y } });
  for (const p of stage.pins.values()) if (ids.has(p.owner)) pins.push({ ...p, x: p.x + v.x, y: p.y + v.y });
  return { bodies, pins };
}

/** The ways to make room: all to one side, or apart. */
const WAYS: readonly (readonly Face[])[] = [['N'], ['S'], ['W'], ['E'], ['W', 'E'], ['N', 'S']];
/** The outward direction of each side. */
export const normal = { N: { x: 0, y: -1 }, S: { x: 0, y: 1 }, W: { x: -1, y: 0 }, E: { x: 1, y: 0 } } as const;
export const merge = (a: Change, b: Change): Change => {
  const bodies = new Set(b.bodies.map(o => o.id)), pins = new Set(b.pins.map(o => o.id));
  return { bodies: [...a.bodies.filter(o => !bodies.has(o.id)), ...b.bodies], pins: [...a.pins.filter(o => !pins.has(o.id)), ...b.pins] };
};

/** One moved node counts as much as this way, in px, when two motions are compared: many short moves, as of a row that
 * makes room, disturb a reader less than a few long ones. */
const NODE_WAY = 40;
export interface Motion { nodes: number; way: number }
export const effort = ({ nodes, way }: Motion) => NODE_WAY * nodes + way;
/** What a change moves: the nodes with another centre, and the sum of their ways in px. */
export function motion(stage: Pick<Stage, 'bodies'>, change: Change): Motion {
  let nodes = 0, way = 0;
  for (const b of change.bodies) {
    const was = stage.bodies.get(b.id);
    if (!was || b.kind !== 'node') continue;
    const d = Math.hypot(b.x + b.w / 2 - was.x - was.w / 2, b.y + b.h / 2 - was.y - was.h / 2);
    if (d > eps) { nodes++; way += d; }
  }
  return { nodes, way };
}

/** The ways to make room for `box` among the members of `parent`, or the reason why there is none.
 *
 * At level 1 no member moves: the place is free, or it is no place. With `give`, the members in the way shift to one
 * side, or apart to both sides, each by the least distance, and push the next ones as far as needed. A frame shifts as
 * one block. Then the frame grows, and it makes room for itself among its own neighbours in the same manner. The way
 * with the least motion comes first (`effort`). `was` is the old box of `self`: a member that stood nearer than `gap`
 * can stay so near. */
export function rooms(stage: Stage, parent: string | undefined, box: Rect, gap: number, self?: string, was?: Rect): Change[] | string {
  const { give } = stage, wall = meets(stage, parent, box, gap, self, was);
  if (!wall) {
    const grown = hold(stage, parent, [box], gap);
    return typeof grown === 'string' ? grown : [grown];
  }
  if (!give?.nodes && !give?.frames) return wall;
  const members = membersOf(stage, parent).filter(b => b.id !== self).map(b => ({ b, box: outline(stage, b) }));
  const found: Change[] = [];
  let reason = wall;
  const middle = (r: Rect, face: Face) => (r.x + r.w / 2) * normal[face].x + (r.y + r.h / 2) * normal[face].y, ref = was ?? box;
  /** The members on the side of `face`. A member goes away from the box and never past it: the order of a row stays. */
  const ahead = (face: Face) => members.filter(m => middle(m.box, face) >= middle(ref, face) - eps);
  for (const faces of WAYS) {
    // On two sides, a member level with the box goes with the first one.
    const pushed = new Map(faces.flatMap((face, i) => [...push(ahead(face).filter(m => !i || !ahead(faces[0]!).includes(m)), box, gap, face, was)]));
    const moved = members.filter(m => pushed.has(m.b.id)), fixed = moved.find(m => m.b.kind === 'group' ? !give.frames : !give.nodes);
    if (fixed) { reason = `${fixed.b.kind} ${fixed.b.id} is in the way`; continue; }
    const change = moved.reduce<Change>((c, m) => merge(c, shift(stage, m.b.id, pushed.get(m.b.id)!)), { bodies: [], pins: [] });
    const next = apply(stage, change), still = meets(next, parent, box, gap, self, was);
    if (still) { reason = still; continue; }
    const grown = hold(next, parent, [box, ...moved.map(m => outline(next, next.bodies.get(m.b.id)!))], gap);
    if (typeof grown === 'string') { reason = grown; continue; }
    found.push(merge(change, grown));
  }
  // Equal motions go by the order of `WAYS`.
  return found.length ? byMotion(stage, found) : reason;
}
/** The changes with the least motion first. */
export const byMotion = (stage: Stage, list: Change[]) => list.map((change, i) => ({ change, i, ...motion(stage, change) }))
  .sort((a, b) => effort(a) - effort(b) || a.i - b.i).map(({ change }) => change);

/** How far each member shifts toward `face` so that `box` keeps `gap` px from all of them. Two members keep the
 * distance that they had, or `gap` when it was larger. */
export function push(members: readonly { b: Body; box: Rect }[], box: Rect, gap: number, face: Face, was?: Rect) {
  const flat = face === 'W' || face === 'E', sign = face === 'E' || face === 'S' ? 1 : -1, way = new Map<string, number>();
  const at = (r: Rect, d: number): Rect => flat ? { ...r, x: r.x + sign * d } : { ...r, y: r.y + sign * d };
  /** The shift of `r` that puts it `room` px beyond `wall`. */
  const beyond = (r: Rect, wall: Rect, room: number) => Math.ceil(flat
    ? sign > 0 ? right(wall) + room - r.x : right(r) + room - wall.x
    : sign > 0 ? bottom(wall) + room - r.y : bottom(r) + room - wall.y);
  for (const m of members) { const room = roomOf(gap, m.box, was); if (separation(box, m.box) < room - eps) way.set(m.b.id, beyond(m.box, box, room)); }
  // A shift only grows, and a member goes at most past each other one, so the rounds end.
  for (let round = 0, open = true; open && round <= members.length; round++) {
    open = false;
    for (const m of members) for (const by of members) {
      const d = way.get(by.b.id), now = way.get(m.b.id) ?? 0;
      if (by === m || !d) continue;
      const room = Math.min(gap, separation(by.box, m.box)), wall = at(by.box, d);
      if (separation(wall, at(m.box, now)) >= room - eps) continue;
      const need = beyond(m.box, wall, room);
      if (need > now) { way.set(m.b.id, need); open = true; }
    }
  }
  return new Map([...way].map(([id, d]) => [id, { x: flat ? sign * d : 0, y: flat ? 0 : sign * d }]));
}

/** The frames that grow so that `parent` holds each box of `content`, or the reason why they cannot. A new group without a
 * box yet needs no growth: it gets its frame round its members (`wrap`). At level 1 a frame
 * grows only when no sibling moves and no linked port leaves its place: it keeps `gap` px from each sibling, or the
 * smaller distance that it had. */
export function hold(stage: Stage, parent: string | undefined, boxes: readonly Rect[], gap: number): Change | string {
  if (parent === undefined) return { bodies: [], pins: [] };
  const frame = stage.bodies.get(parent);
  if (!frame) return { bodies: [], pins: [] };
  const content = hull(boxes), t = frame.titleBox, need = expand(content, INNER);
  const titled = frame.title.text ? t.h + 10 : 0, below = t.y + t.h / 2 > frame.y + frame.h / 2;
  const by: Partial<Record<Face, number>> = {};
  if (need.x < frame.x - eps) by.W = Math.ceil(frame.x - content.x + PAD);
  if (right(need) > right(frame) + eps) by.E = Math.ceil(right(content) - right(frame) + PAD);
  if (need.y < frame.y - eps) by.N = Math.ceil(frame.y - content.y + PAD + (below ? 0 : titled));
  if (bottom(need) > bottom(frame) + eps) by.S = Math.ceil(bottom(content) - bottom(frame) + PAD + (below ? titled : 0));
  const change: Change = Object.keys(by).length ? stretch(stage, frame, by) : { bodies: [], pins: [] };
  const next = change.bodies[0] ?? frame;
  if (frame.title.text && boxes.some(r => overlaps(expand(next.titleBox, 4), r))) return `the title of group ${parent} is in the way`;
  if (!change.bodies.length) return change;
  if (stage.firm) return `group ${parent} does not grow after a removal`;
  const linked = stage.give?.ports ? undefined : pinsOf(stage, parent).find(p => p.active && by[p.side]);
  if (linked) return `group ${parent} cannot grow: linked port ${linked.id} holds its side`;
  const own = pinsOf(stage, parent).map(p => change.pins.find(q => q.id === p.id) ?? p), box = hull([next, ...own]);
  for (const other of membersOf(stage, frame.parent)) if (other.id !== parent) {
    const span = outline(stage, other);
    if (separation(box, span) >= roomOf(gap, span, outline(stage, frame)) - eps) continue;
    if (!stage.give?.frames) return `group ${parent} cannot grow: ${other.kind} ${other.id} is in the way`;
    const outer = rooms(apply(stage, change), frame.parent, box, gap, parent, outline(stage, frame));
    return typeof outer === 'string' ? outer : merge(change, outer[0]!);
  }
  const outer = hold(apply(stage, change), frame.parent, [box], gap);
  return typeof outer === 'string' ? outer : merge(change, outer);
}

/** The distance to keep from a neighbour: `gap` px, or the smaller distance that the box at `was` had. */
const roomOf = (gap: number, neighbour: Rect, was?: Rect) => was ? Math.min(gap, separation(was, neighbour)) : gap;

/** Why a box cannot stand beside the members of its parent, or undefined. */
export function meets(stage: Stage, parent: string | undefined, box: Rect, gap: number, self?: string, was?: Rect): string | undefined {
  for (const other of membersOf(stage, parent)) if (other.id !== self) {
    const span = outline(stage, other);
    if (separation(box, span) < roomOf(gap, span, was) - eps) return `${other.kind} ${other.id} is in the way`;
  }
  if (parent !== undefined) for (const p of pinsOf(stage, parent)) if (separation(box, p) < INNER - eps) return `port ${p.id} is in the way`;
  return undefined;
}
