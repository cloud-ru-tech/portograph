import { nearestSlot } from '../direct.js';
import { enters } from '../box.js';
import { separation } from '../frames.js';
import { center, seatedName, sizeOnFace } from '../place.js';
import { expand, overlaps } from '../routing/labels.js';
import { apply, bottom, GAPS, holds, hull, membersOf, outline, pinsOf, right, rooms, stretch, type Change, type Stage } from './stage.js';
import type { Body, Face, Pin, Point, Rect, Terminal } from '../types.js';

/** Where a port stands that has no place yet: a spare port with its first link, a new port, or an unnamed end of a new
 * link on an old node (I4). Linked ports and the centre of the node stay. The box of the node can grow for the port. */

/** The other end of a link of the port. `inward`: the link leaves the port to the inside of its frame. */
export interface Aim { at: Point; inward: boolean }
/** `yielded`: idle ports that leave their place to this one, at their new places. */
export interface SeatOption extends Change { seat: Terminal; cost: number; yielded: Terminal[] }

export const normal = { N: { x: 0, y: -1 }, S: { x: 0, y: 1 }, W: { x: -1, y: 0 }, E: { x: 1, y: 0 } } as const;
const FACES = ['S', 'N', 'E', 'W'] as const;
const row = (side: Face) => side === 'N' || side === 'S';
/** The corner inset of a face, in px, as in `place.ts`. */
const CORNER = 4;
/** The free length in front of a new linked port, in px: a link can leave and turn there. */
const EXIT = 12;
const gapOf = (a: Pick<Pin, 'kind'>, b: Pick<Pin, 'kind'>) => a.kind === 'named' && b.kind === 'named' ? 4 : 9;
export const segment = (a: Point, b: Point) => ({ a, b, minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x), minY: Math.min(a.y, b.y), maxY: Math.max(a.y, b.y) });

const boxAt = (body: Rect, side: Face, size: { w: number; h: number }, at: number): Rect => row(side)
  ? { x: at - size.w / 2, y: (side === 'N' ? body.y : bottom(body)) - size.h / 2, ...size }
  : { x: (side === 'W' ? body.x : right(body)) - size.w / 2, y: at - size.h / 2, ...size };

interface Fit { at?: number; blocked: (readonly [number, number])[]; first: number; last: number }
/** The free place on one face nearest to `want`. */
function slot(stage: Stage, body: Body, pin: Pin, side: Face, size: { w: number; h: number }, want: number): Fit {
  const flat = row(side), half = (flat ? size.w : size.h) / 2, strip = boxAt(body, side, size, 0), out = normal[side];
  const span = (r: Rect): [number, number, number, number] => flat ? [r.x, right(r), r.y, bottom(r)] : [r.y, bottom(r), r.x, right(r)];
  const [, , low, high] = span(strip), reach = pin.active ? EXIT : 2, blocked: [number, number][] = [];
  const block = (r: Rect, gap: number, from: number, to: number) => {
    const [a, b, c, d] = span(r);
    if (c < to && d > from) blocked.push([a - gap - half, b + gap + half]);
  };
  for (const p of pinsOf(stage, body.id)) if (p.id !== pin.id) block(p, gapOf(p, pin), low, high);
  // The name of a node gives way to its ports (`named`). A frame title and a bus name hold their place.
  if (body.title.text && body.kind !== 'node') block(body.titleBox, 3, low, high);
  // A name box on a frame member can reach the title of the frame.
  const frame = body.parent === undefined ? undefined : stage.bodies.get(body.parent)!;
  if (frame?.title.text) block(frame.titleBox, 3, low, high);
  const lane = Math.min(0, flat ? out.y : out.x) * reach, ahead = Math.max(0, flat ? out.y : out.x) * reach;
  const others = [...membersOf(stage, body.parent).filter(b => b.id !== body.id), ...(body.kind === 'group' ? membersOf(stage, body.id) : [])];
  for (const b of others) {
    block(b, 2, low + lane, high + ahead);
    for (const p of pinsOf(stage, b.id)) block(p, 4, low + lane, high + ahead);
  }
  const [lo, hi] = span(body), first = (body.mesh ? right(body.titleBox) + 6 : lo) + CORNER + half, last = hi - CORNER - half;
  const at = nearestSlot(want, first, last, [...blocked]);
  return { ...(Number.isFinite(at) && (!frame || holds(frame, boxAt(body, side, size, at))) ? { at } : {}), blocked, first, last };
}

/** How badly a port at `from` on `side` serves its links, in px: the way to each other end, and the bodies and wires on it. */
function strain(stage: Stage, body: Body, from: Point, side: Face, aims: readonly Aim[], unit: number) {
  let cost = 0;
  for (const { at, inward } of aims) {
    const sign = inward ? -1 : 1, dx = at.x - from.x, dy = at.y - from.y, length = Math.hypot(dx, dy) || 1;
    const ahead = sign * (dx * normal[side].x + dy * normal[side].y) / length, way = segment(from, at);
    cost += length + (ahead <= 0.05 ? (2 - ahead) * unit : (1 - ahead) * 0.4 * unit);
    for (const b of stage.bodies.values()) if (b.kind !== 'group' && b.id !== body.id && !holds(expand(b, 1), { ...at, w: 0, h: 0 }) && enters(way, expand(b, 3))) cost += 1.5 * unit;
    for (const p of pinsOf(stage, body.id)) if (enters(way, p) && !holds(p, { ...from, w: 0, h: 0 })) cost += unit;
    for (const w of stage.wires) if (w.points.some((q, i) => i > 0 && crosses(from, at, w.points[i - 1]!, q))) cost += 0.6 * unit;
  }
  return cost;
}
const turn = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
export const crosses = (a: Point, b: Point, c: Point, d: Point) => turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0;

/** The places for `pin` on `body`, best first. A port with a link can take the place of idle ports, which then look for
 * another one on the same box: only linked ports stay (I4). `old` is the place that a spare port had. The list is empty
 * when no face has room and the node cannot grow. */
export function seatOptions(stage: Stage, body: Body, pin: Pin, aims: readonly Aim[], unit: number, outward: boolean, old?: Terminal): SeatOption[] {
  const found = freeSeats(stage, body, pin, aims, unit, outward, old), idle = pin.active && !body.mesh ? pinsOf(stage, body.id).filter(p => !p.active && p.id !== pin.id) : [];
  if (!idle.length) return found;
  const gone = new Set(idle.map(p => p.id)), bare = { ...stage, pins: new Map([...stage.pins].filter(([id]) => !gone.has(id))) };
  for (const option of freeSeats(bare, body, pin, aims, unit, outward, old)) {
    const met = idle.filter(p => separation(p, option.seat) < gapOf(p, pin));
    if (option.bodies.length || !met.length) continue;
    const leaving = new Set(met.map(p => p.id));
    let next: Stage | undefined = apply({ ...stage, pins: new Map([...stage.pins].filter(([id]) => !leaving.has(id))) }, { bodies: [], pins: [option.seat] });
    const yielded: Terminal[] = [];
    for (const p of met) {
      const place: SeatOption | undefined = next && freeSeats(next, body, p, [], unit, outward, p).find(o => !o.bodies.length);
      if (place) yielded.push(place.seat);
      next = place && apply(next!, { bodies: [], pins: [place.seat] });
    }
    if (next) found.push({ ...option, yielded, cost: option.cost + 0.3 * unit * met.length });
  }
  return ordered(found);
}
// Last tie-break: the order in which the faces, the turns and the idle ports are tried, which no input order changes.
const ordered = (list: SeatOption[]) => list.map((option, i) => ({ option, i })).sort((a, b) => a.option.cost - b.option.cost || a.i - b.i).map(({ option }) => option);

/** The places that no other port holds: each face, with the turn of the sheet or the other one. */
function freeSeats(stage: Stage, body: Body, pin: Pin, aims: readonly Aim[], unit: number, outward: boolean, old?: Terminal): SeatOption[] {
  const found: SeatOption[] = [], middle = center(body);
  const mean = (axis: 'x' | 'y') => aims.length ? aims.reduce((n, a) => n + a.at[axis], 0) / aims.length : old ? center(old)[axis] : middle[axis];
  const add = (from: Stage, host: Body, side: Face, size: ReturnType<typeof sizeOnFace>, at: number, change: Change, extra: number) => {
    const { textRotation: _turned, ...plain } = pin as Terminal;
    const seat: Terminal = { ...plain, ...size, side, ...boxAt(host, side, size, at) }, named = nameRoom(from, host, seat);
    if (!named) return;
    const grown = named.bodies.find(b => b.id === host.id) ?? host, more = grown.w - host.w + grown.h - host.h;
    found.push({ bodies: [...change.bodies, ...named.bodies], pins: [...change.pins, ...named.pins], seat: named.seat, yielded: [],
      cost: strain(from, grown, center(named.seat), side, aims, unit) + extra + (more ? 0.5 * unit + more : 0) });
  };
  if (old) {
    const size = sizeOnFace(pin, old.side, old.textRotation === -90), at = row(old.side) ? center(old).x : center(old).y;
    const fit = slot(stage, body, pin, old.side, size, at);
    if (fit.at === at) add(stage, body, old.side, size, at, { bodies: [], pins: [] }, -0.25 * unit);
  }
  for (const side of FACES) {
    if (body.mesh && !row(side)) continue;
    const want = mean(row(side) ? 'x' : 'y');
    const turns = [sizeOnFace(pin, side, outward), sizeOnFace(pin, side, !outward)];
    if (turns[0]!.textRotation === turns[1]!.textRotation) turns.pop();
    for (const [i, size] of turns.entries()) {
      const fit = slot(stage, body, pin, side, size, want), other = i * 0.3 * unit;
      if (fit.at !== undefined) { add(stage, body, side, size, fit.at, { bodies: [], pins: [] }, other); continue; }
      const wider = grow(stage, body, pin, side, size, fit);
      if (!wider) continue;
      const next = apply(stage, wider), host = next.bodies.get(body.id)!, again = slot(next, host, pin, side, size, want);
      if (again.at !== undefined) add(next, host, side, size, again.at, wider, other + 0.5 * unit + (host.w - body.w) + (host.h - body.h));
    }
  }
  return ordered(found);
}

/** `seat` moved along its face to the level of its one far end, when the place is free: the link gets straight. The two
 * ends of a new link take their seats one after the other, so the first one follows the second. */
export function inLine(stage: Stage, body: Body, seat: Terminal, { at, inward }: Aim): Terminal | undefined {
  const flat = row(seat.side), n = normal[seat.side], from = center(seat), axis = flat ? 'x' : 'y';
  if ((inward ? -1 : 1) * ((at.x - from.x) * n.x + (at.y - from.y) * n.y) <= 0) return;
  const fit = slot(stage, body, seat, seat.side, seat, at[axis]);
  return fit.at === at[axis] && at[axis] !== from[axis] ? { ...seat, [axis]: at[axis] - seat[flat ? 'w' : 'h'] / 2 } : undefined;
}

/** The node with room for its name beside the new `seat`: the name moves between the ports, and the box grows about its
 * centre when that is not enough. Undefined when a linked port on a side that would move holds the box. */
function nameRoom(stage: Stage, body: Body, seat: Terminal): (Change & { seat: Terminal }) | undefined {
  if (body.kind !== 'node' || !body.title.text || !overlaps(expand(body.titleBox, 2), seat)) return { bodies: [], pins: [], seat };
  const pins = [...pinsOf(stage, body.id).filter(p => p.id !== seat.id), seat];
  const deep = (side: Face) => pins.reduce((n, p) => p.side === side ? Math.max(n, Math.ceil((row(side) ? p.h : p.w) / 2)) : n, 0);
  const wide = Math.max(0, Math.ceil((deep('W') + deep('E') + body.title.w + 6 - body.w) / 2)), high = Math.max(0, Math.ceil((deep('N') + deep('S') + body.title.h + 4 - body.h) / 2));
  const out = normal[seat.side], moved = { ...seat, x: seat.x + out.x * wide, y: seat.y + out.y * high };
  const change = widen(stage, body, { W: wide, E: wide, N: high, S: high }, moved);
  if (!change) return;
  const next = apply(stage, change), host = next.bodies.get(body.id)!, all = [...pinsOf(next, body.id).filter(p => p.id !== seat.id), moved];
  const titleBox = seatedName(host, all);
  if (all.some(p => overlaps(p, titleBox)) || !holds(host, titleBox)) return;
  return { bodies: [...change.bodies.filter(b => b.id !== body.id), { ...host, titleBox }], pins: change.pins, seat: moved };
}

/** A node with its sides moved outward and the room for it, or undefined when a linked port on such a side, a neighbour
 * or a frame prevents it. `seat` is the new port on the moved side, when its place is known. */
function widen(stage: Stage, body: Body, by: Record<Face, number>, seat: Terminal | Pin): Change | undefined {
  if (!by.W && !by.E && !by.N && !by.S) return { bodies: [], pins: [] };
  if (!stage.give?.ports && pinsOf(stage, body.id).some(p => p.id !== seat.id && p.active && by[p.side])) return;
  const change = stretch(stage, body, by), next = apply(stage, change), box = hull([outline(next, change.bodies[0]!), ...('side' in seat ? [seat] : [])]);
  const free = rooms(next, body.parent, box, GAPS.at(-1)!, body.id, outline(stage, body));
  return typeof free === 'string' ? undefined : { bodies: [...change.bodies, ...free[0]!.bodies], pins: [...change.pins, ...free[0]!.pins] };
}

/** A node that grows on both sides of its centre until the face has a slot, or undefined. A linked port on a side that
 * would move holds the node: linked ports stay. */
function grow(stage: Stage, body: Body, pin: Pin, side: Face, size: { w: number; h: number }, { blocked, first, last }: Fit): Change | undefined {
  if (body.kind === 'group') return;
  const flat = row(side), half = (flat ? size.w : size.h) / 2;
  const [lo, hi] = flat ? [body.x, right(body)] : [body.y, bottom(body)];
  // The slot before the first blocked stretch or after the last one: the shorter growth, on both sides.
  const within = blocked.filter(([a, b]) => b > first - half && a < last + half);
  const before = Math.min(first, ...within.map(b => b[0])), after = Math.max(last, ...within.map(b => b[1]));
  const low = lo - (before - half - CORNER), high = after + half + CORNER - hi;
  const by = Math.ceil(Math.max(0, body.mesh ? high : Math.min(low, high)));
  if (!by) return;
  return widen(stage, body, flat ? { W: by, E: by, N: 0, S: 0 } : { N: by, S: by, W: 0, E: 0 }, pin);
}
