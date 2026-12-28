import { nearestSlot } from '../direct.js';
import { enters } from '../box.js';
import { center, sizeOnFace } from '../place.js';
import { expand } from '../routing/labels.js';
import { apply, bottom, GAPS, hold, holds, meets, membersOf, outline, pinsOf, right, stretch, type Change, type Stage } from './stage.js';
import type { Body, Face, Pin, Point, Rect, Terminal } from '../types.js';

/** Where a port stands that has no place yet: a spare port with its first link, a new port, or an unnamed end of a new
 * link on an old node (I4). Linked ports and the centre of the node stay. The box of the node can grow for the port. */

/** The other end of a link of the port. `inward`: the link leaves the port to the inside of its frame. */
export interface Aim { at: Point; inward: boolean }
export interface SeatOption extends Change { seat: Terminal; cost: number }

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
  if (body.title.text) block(body.titleBox, 3, low, high);
  const lane = Math.min(0, flat ? out.y : out.x) * reach, ahead = Math.max(0, flat ? out.y : out.x) * reach;
  const others = [...membersOf(stage, body.parent).filter(b => b.id !== body.id), ...(body.kind === 'group' ? membersOf(stage, body.id) : [])];
  for (const b of others) {
    block(b, 2, low + lane, high + ahead);
    for (const p of pinsOf(stage, b.id)) block(p, 4, low + lane, high + ahead);
  }
  const [lo, hi] = span(body), first = (body.mesh ? right(body.titleBox) + 6 : lo) + CORNER + half, last = hi - CORNER - half;
  const at = nearestSlot(want, first, last, [...blocked]);
  const frame = body.parent === undefined ? undefined : stage.bodies.get(body.parent)!;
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

/** The places for `pin` on `body`, best first: each face, with the turn of the sheet or the other one. `old` is the place
 * that a spare port had. The list is empty when no face has room and the node cannot grow. */
export function seatOptions(stage: Stage, body: Body, pin: Pin, aims: readonly Aim[], unit: number, outward: boolean, old?: Terminal): SeatOption[] {
  const found: SeatOption[] = [], middle = center(body);
  const mean = (axis: 'x' | 'y') => aims.length ? aims.reduce((n, a) => n + a.at[axis], 0) / aims.length : old ? center(old)[axis] : middle[axis];
  const add = (from: Stage, host: Body, side: Face, size: ReturnType<typeof sizeOnFace>, at: number, change: Change, extra: number) => {
    const { textRotation: _turned, ...plain } = pin as Terminal;
    const seat: Terminal = { ...plain, ...size, side, ...boxAt(host, side, size, at) };
    found.push({ ...change, seat, cost: strain(from, host, center(seat), side, aims, unit) + extra });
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
  // Last tie-break: the order of the faces and turns above, which no input order changes.
  return found.map((option, i) => ({ option, i })).sort((a, b) => a.option.cost - b.option.cost || a.i - b.i).map(({ option }) => option);
}

/** A node that grows on both sides of its centre until the face has a slot, or undefined. A linked port on a side that
 * would move holds the node: linked ports stay. */
function grow(stage: Stage, body: Body, pin: Pin, side: Face, size: { w: number; h: number }, { blocked, first, last }: Fit): Change | undefined {
  if (body.kind === 'group') return;
  const flat = row(side), half = (flat ? size.w : size.h) / 2, sides = flat ? ['W', 'E'] as const : ['N', 'S'] as const;
  if (pinsOf(stage, body.id).some(p => p.id !== pin.id && p.active && sides.some(s => s === p.side))) return;
  const [lo, hi] = flat ? [body.x, right(body)] : [body.y, bottom(body)];
  // The slot before the first blocked stretch or after the last one: the shorter growth, on both sides.
  const within = blocked.filter(([a, b]) => b > first - half && a < last + half);
  const before = Math.min(first, ...within.map(b => b[0])), after = Math.max(last, ...within.map(b => b[1]));
  const low = lo - (before - half - CORNER), high = after + half + CORNER - hi;
  const by = Math.ceil(Math.max(0, body.mesh ? high : Math.min(low, high)));
  if (!by) return;
  const change = stretch(stage, body, flat ? { W: by, E: by } : { N: by, S: by });
  const next = apply(stage, change), box = outline(next, change.bodies[0]!);
  const gap = GAPS.at(-1)!;
  if (meets(next, body.parent, box, gap, body.id)) return;
  const frames = hold(next, body.parent, box, gap);
  return typeof frames === 'string' ? undefined : { bodies: [...change.bodies, ...frames.bodies], pins: [...change.pins, ...frames.pins] };
}
