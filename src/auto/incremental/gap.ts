import { center } from '../place.js';
import { eps } from '../box.js';
import { apply, bottom, byMotion, eligible, GAPS, hold, meets, membersOf, merge, outline, push, right, shift, type Change, type Stage } from './stage.js';
import type { Cable, Face, Rect } from '../types.js';

/** The room, in px, that a line needs beyond the label that stands along it: a visible piece of the line at each end. */
const BESIDE = 12;
/** The ways to open one gap that a search tries. */
const WAYS = 4;

/** The ways to part the two ends of `link` until its label has room along a straight line between them, the least motion
 * first. The list is empty when no wider gap can help.
 *
 * A label never stands across the border of a frame, so each piece of the line between two borders counts alone. One
 * piece grows: what stands behind it shifts away from the other end, the node alone or a frame round it with all that is
 * in it. The next objects shift ahead of it as in `rooms`, and the frames grow. */
export function openings(stage: Stage, link: Cable): Change[] {
  const a = stage.pins.get(link.from)!, b = stage.pins.get(link.to)!, up = (id: string | undefined): string[] => id === undefined ? [] : [id, ...up(stage.bodies.get(id)!.parent)];
  const over = up(a.owner), under = up(b.owner), { label } = link;
  if (!label || over.includes(b.owner) || under.includes(a.owner)) return [];
  const space = (p: Rect, q: Rect, flat: boolean) => flat ? q.x - right(p) : q.y - bottom(p);
  // The axis on which the two boxes stand apart most. The line runs along it.
  const u = stage.bodies.get(a.owner)!, v = stage.bodies.get(b.owner)!;
  const { flat, sign } = [true, false].flatMap(flat => [1, -1].map(sign => ({ flat, sign, room: sign > 0 ? space(u, v, flat) : space(v, u, flat) }))).reduce((p, q) => q.room > p.room ? q : p);
  const p = center(a), q = center(b), length = Math.hypot(p.x - q.x, p.y - q.y), slant = (flat ? Math.abs(p.y - q.y) : Math.abs(p.x - q.x)) / length;
  const between = (p: Rect, q: Rect) => sign > 0 ? space(p, q, flat) : space(q, p, flat);
  // The borders from one end to the other: out of the frames of `a`, then into those of `b`.
  const outward = over.filter(id => !under.includes(id)), inward = under.filter(id => !over.includes(id)), box = (id: string) => stage.bodies.get(id)!;
  const inner = (ids: string[], pin: Rect, facing: (outer: Rect, inner: Rect) => number) => ids.map((id, i) => ({ id, room: i + 1 < ids.length ? facing(box(ids[i + 1]!), i ? box(id) : pin) : undefined }));
  const edge = (r: Rect, far: boolean) => flat ? (far ? right(r) : r.x) : far ? bottom(r) : r.y;
  const rest = between(outward.length > 1 ? box(outward.at(-1)!) : a, inward.length > 1 ? box(inward.at(-1)!) : b);
  const pieces = [
    ...inner(outward, a, (o, i) => sign * (edge(o, sign > 0) - edge(i, sign > 0))).map(piece => ({ ...piece, back: true })),
    ...inner(inward, b, (o, i) => sign * (edge(i, sign < 0) - edge(o, sign < 0))).map(piece => ({ ...piece, back: false })),
  ].map(({ id, room, back }) => ({ id, back, room: room ?? rest }));
  // Beside an upright line a level label is short. When it had that room and no place, it turns along the line.
  const turned = label.w * Math.sqrt(1 - slant * slant) + label.h * slant + BESIDE, level = label.h + BESIDE;
  const need = flat || pieces.some(piece => piece.room >= level) ? turned : level;
  if (pieces.some(piece => piece.room >= need)) return [];
  const ahead: Face = flat ? (sign > 0 ? 'E' : 'W') : sign > 0 ? 'S' : 'N', opposite = ({ N: 'S', S: 'N', E: 'W', W: 'E' } as const)[ahead];
  const free: Stage = { ...stage, give: { ports: true, nodes: true, frames: true } };
  return eligible(stage, byMotion(stage, pieces.flatMap(({ id, back, room }) => part(free, id, back ? opposite : ahead, Math.ceil(need - room)) ?? []))).slice(0, WAYS);
}

/** `id` goes `way` px toward `face`, and pushes the members of its frame that stand there. */
function part(stage: Stage, id: string, face: Face, way: number): Change | undefined {
  const body = stage.bodies.get(id)!, box = outline(stage, body), gap = GAPS.at(-1)!, edge = way - gap;
  // A wall that ends `way` px too near to the box: `push` moves the box off it, then the next ones.
  const wide = Math.max(0, edge) + 1;
  const wall = { E: { ...box, x: box.x + edge - wide, w: wide }, W: { ...box, x: right(box) - edge, w: wide }, S: { ...box, y: box.y + edge - wide, h: wide }, N: { ...box, y: bottom(box) - edge, h: wide } }[face];
  const members = membersOf(stage, body.parent).map(b => ({ b, box: outline(stage, b) })), far = { E: box.x, W: -right(box), S: box.y, N: -bottom(box) }[face];
  // Only what stands level with the box or beyond it goes with it.
  const beyond = members.filter(m => ({ E: m.box.x, W: -right(m.box), S: m.box.y, N: -bottom(m.box) })[face] >= far - eps);
  const moved = [...push(beyond, wall, gap, face)], next = moved.reduce<Change>((c, [m, v]) => merge(c, shift(stage, m, v)), { bodies: [], pins: [] });
  const after = apply(stage, next), boxes = moved.map(([m]) => ({ m, box: outline(after, after.bodies.get(m)!) }));
  if (boxes.some(o => meets(after, body.parent, o.box, gap, o.m, outline(stage, stage.bodies.get(o.m)!)))) return;
  const grown = hold(after, body.parent, boxes.map(o => o.box), gap);
  return typeof grown === 'string' ? undefined : merge(next, grown);
}
