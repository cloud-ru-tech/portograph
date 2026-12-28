import { placementErrors, isViolation } from '../../placement/measure.js';
import { enters } from '../box.js';
import { placeGrid } from '../grid.js';
import { center, placeScene } from '../place.js';
import { expand, overlaps } from '../routing/labels.js';
import { crosses, segment } from './seats.js';
import { apply, bottom, GAPS, hull, INNER, membersOf, motion, outline, right, rooms, type Change, type Stage } from './stage.js';
import type { Body, Cable, Item, Network, Pin, Placement, Point, Rect, Terminal } from '../types.js';

/** A new item with everything in it. All its boxes are new, so it gets its place as one block. */
export interface Unit { root: Item; items: Item[]; pins: Pin[] }
/** Where the far end of a link of the unit stands, and whether that place is final. */
export interface Far { link: Cable; own: string; at: Point }

export function unitOf(net: Network, root: Item): Unit {
  const ids = new Set([root.id]);
  // Parents come before their members only by chance: repeat until no item is added.
  for (let size = 0; size !== ids.size;) { size = ids.size; for (const b of net.items) if (b.parent !== undefined && ids.has(b.parent)) ids.add(b.id); }
  return { root, items: net.items.filter(b => ids.has(b.id)), pins: net.pins.filter(p => ids.has(p.owner)) };
}

const STAND_IN = ':far:';
/** Seat the ports of a unit for the places of the far ends, with its middle at `at`. The rules of the ordinary placer
 * (`placeScene`) decide the size and the seats. Each far end takes part as a small box at its place. */
export function seatUnit(net: Network, unit: Unit, far: readonly Far[], at: Point, variant: number, outward: boolean): Change {
  const ids = new Set(unit.items.map(b => b.id)), own = new Map(unit.pins.map(p => [p.id, p]));
  const inside = net.links.filter(l => own.has(l.from) && own.has(l.to)), linked = new Set([...inside.flatMap(l => [l.from, l.to]), ...far.map(f => f.own)]);
  const items: Item[] = unit.items.map(b => { const { parent, ...rest } = b; return parent !== undefined && ids.has(parent) ? { ...b } : rest; });
  // A port whose far end has no place yet stands as an idle one and gets its seat later.
  const pins: Pin[] = unit.pins.map(p => ({ ...p, active: linked.has(p.id) }));
  const links: Cable[] = [...inside], points = new Map<string, Point>();
  for (const [i, f] of far.entries()) {
    const id = STAND_IN + i;
    points.set(id, f.at);
    items.push({ id, kind: 'node', title: { text: '', font: 12, weight: 400, lineHeight: 1, w: 0, h: 1 }, margin: 0, w: 1, h: 1 });
    pins.push({ id, owner: id, kind: 'anonymous', active: true, w: 1, h: 1 });
    links.push(f.link.from === f.own ? { ...f.link, from: f.own, to: id } : { ...f.link, from: id, to: f.own });
  }
  const pack = (mini: Network): Placement => {
    const placed: Placement = {}, members = mini.items.filter(b => ids.has(b.id));
    if (members.length === 1) { const { id, w, h } = members[0]!; placed[id] = { x: 0, y: 0, w, h }; }
    else Object.assign(placed, placeGrid({ ...mini, items: members, pins: mini.pins.filter(p => own.has(p.id)), links: inside, peers: [], pull: [] }, 0));
    const { x, y, w, h } = placed[unit.root.id]!;
    for (const b of members) { const r = placed[b.id]!; r.x += at.x - x - w / 2; r.y += at.y - y - h / 2; }
    for (const b of mini.items) if (points.has(b.id)) { const p = points.get(b.id)!; placed[b.id] = { x: p.x - b.w / 2, y: p.y - b.h / 2, w: b.w, h: b.h }; }
    return placed;
  };
  const scene = placeScene({ items, pins, links, peers: [], flow: net.flow }, pack, variant, outward);
  const parents = new Map(unit.items.map(b => [b.id, b])), bodies: Body[] = [], terminals: Terminal[] = [];
  for (const b of scene.items) {
    const item = parents.get(b.id);
    if (item) bodies.push({ ...item, x: b.x, y: b.y, w: b.w, h: b.h, titleBox: b.titleBox });
  }
  for (const p of scene.pins) if (own.has(p.id)) terminals.push({ ...p, active: own.get(p.id)!.active });
  return { bodies, pins: straighten(bodies, terminals, far, net) };
}

/** Slide each port that faces its one far end until the link is level or vertical, where its face has room. */
function straighten(bodies: readonly Body[], pins: Terminal[], far: readonly Far[], net: Network): Terminal[] {
  const uses = new Map<string, number>();
  for (const l of net.links) for (const id of [l.from, l.to]) uses.set(id, (uses.get(id) ?? 0) + 1);
  for (const f of far) {
    const i = pins.findIndex(p => p.id === f.own), p = pins[i]!, body = bodies.find(b => b.id === p.owner)!;
    if (uses.get(p.id) !== 1 || body.mesh) continue;
    const flat = p.side === 'N' || p.side === 'S', axis = flat ? 'x' : 'y', size = flat ? 'w' : 'h';
    const next = { ...p, [axis]: f.at[axis] - p[size] / 2 };
    if (next[axis] < body[axis] + 4 || next[axis] + next[size] > body[axis] + body[size] - 4) continue;
    // The port keeps its place in the order of its face.
    const low = Math.min(p[axis], next[axis]) - 4, high = Math.max(p[axis], next[axis]) + p[size] + 4;
    if (overlaps(next, body.titleBox) || pins.some(q => q.owner === p.owner && q.id !== p.id &&
      (q.side === p.side ? q[axis] < high && q[axis] + q[size] > low : overlaps(expand(q, 4), next)))) continue;
    pins[i] = next;
  }
  return pins;
}

export interface Spot extends Change { at: Point }

/** Two centres in one line, in px (`level` of the direct lines). */
const LINE = 1;
/** The row or the column of `b` among `others`: the usual distance between its members, in px, from box to box. It is
 * undefined for a line with one member, or when the members stand far apart and make no visible row. */
export function usualGap(b: Rect, others: readonly Rect[], flat: boolean): number | undefined {
  const [at, size, across, deep] = flat ? ['x', 'w', 'y', 'h'] as const : ['y', 'h', 'x', 'w'] as const;
  const line = [b, ...others.filter(o => Math.abs(o[across] + o[deep] / 2 - b[across] - b[deep] / 2) < LINE)].sort((p, q) => p[at] - q[at]);
  const gaps = line.slice(1).map((o, i) => o[at] - line[i]![at] - line[i]![size]).filter(g => g >= GAPS.at(-1)! && g <= 4 * GAPS[0]).sort((p, q) => p - q);
  return gaps[Math.floor((gaps.length - 1) / 2)];
}

/** How a new box stands among the members of its frame: 0 in a row or a column at the usual gap of that line, 1 in line
 * at another gap, 2 out of every line. */
export function lineFault(box: Rect, others: readonly Rect[]): 0 | 1 | 2 {
  if (!others.length) return 0;
  let fault: 0 | 1 | 2 = 2;
  for (const flat of [true, false]) {
    const [at, size, across, deep] = flat ? ['x', 'w', 'y', 'h'] as const : ['y', 'h', 'x', 'w'] as const;
    const line = others.filter(o => Math.abs(o[across] + o[deep] / 2 - box[across] - box[deep] / 2) < LINE);
    if (!line.length) continue;
    const near = line.map(o => ({ o, gap: Math.max(o[at] - box[at] - box[size], box[at] - o[at] - o[size]) })).sort((p, q) => p.gap - q.gap)[0]!;
    const usual = usualGap(near.o, line, flat);
    if (usual === undefined || Math.abs(near.gap - usual) < 2 * LINE) return 0;
    fault = 1;
  }
  return fault;
}

/** The best places for a unit in its parent, for the whole-drawing comparison, and why other places were refused.
 *
 * The candidates stand in line with the far ends and with the members of the frame, or beside them at a fixed gap. A
 * place never moves an object: it is free, or the frame grows into free space (`hold`). The estimate only orders the
 * candidates; the caller draws each one in full and compares the drawings. At level 2 the neighbours of a place can
 * shift, and a place with less motion comes first. `was` is the old centre of a released object. With `left`, the old
 * centres of the objects that are not in the frame now, an object without a place looks at all free room of its frame. */
export function spotsFor(stage: Stage, unit: Unit, far: readonly Far[], unitSize: number, limit: number, outward: boolean, was: Point | undefined, left?: readonly Point[]): { spots: Spot[]; refused: string[] } {
  const { net } = stage, parent = unit.root.parent, frame = parent === undefined ? undefined : stage.bodies.get(parent);
  const siblings = membersOf(stage, parent), refused = new Map<string, number>();
  const start = far.length ? { x: far.reduce((n, f) => n + f.at.x, 0) / far.length, y: far.reduce((n, f) => n + f.at.y, 0) / far.length }
    : frame ? center(frame) : siblings.length ? center(hull(siblings)) : { x: 0, y: 0 };
  // The size of the unit for far ends above, below, left and right of it.
  const reach = 4 * unitSize, sizes = [[0, reach], [0, -reach], [reach, 0], [-reach, 0]].map(([x, y]) => {
    const seated = seatUnit(net, unit, far, { x: start.x + x!, y: start.y + y! }, 0, outward);
    const root = seated.bodies.find(b => b.id === unit.root.id)!, box = hull([...seated.bodies, ...seated.pins]);
    return { w: root.w, h: root.h, left: root.x - box.x, right: right(box) - right(root), top: root.y - box.y, bottom: bottom(box) - bottom(root) };
  });
  const sizeAt = (p: Point) => { const dx = p.x - start.x, dy = p.y - start.y; return sizes[Math.abs(dy) >= Math.abs(dx) ? (dy >= 0 ? 0 : 1) : dx >= 0 ? 2 : 3]!; };
  const most = { w: Math.max(...sizes.map(s => s.w + s.left + s.right)), h: Math.max(...sizes.map(s => s.h + s.top + s.bottom)) };
  const mates = (net.relations?.statements ?? []).filter(s => s.ids.includes(unit.root.id)).flatMap(s => s.ids.flatMap(id => stage.bodies.get(id) ?? []));
  const around = siblings.map(b => ({ b, box: outline(stage, b) }));
  const everything = hull([...stage.bodies.values()]), area = (r: Rect) => r.w * r.h;
  const found: { at: Point; box: Rect; change: Change; score: number; fault: number }[] = [], tried = new Set<string>();
  const usual = siblings.map(b => ({ b, row: usualGap(b, siblings.filter(o => o !== b), true), column: usualGap(b, siblings.filter(o => o !== b), false) }));
  /** Collect the free places at each line of the members and the far ends. `free`: at the lines of the free room in the frame
   * too, which are its inner edges and the middles of the objects that left. */
  const look = (free: boolean) => GAPS.forEach((gap, level) => {
    const xs = new Set<number>(was ? [start.x, was.x] : [start.x]), ys = new Set<number>(was ? [start.y, was.y] : [start.y]);
    for (const f of far) { xs.add(f.at.x); ys.add(f.at.y); }
    for (const b of mates) ys.add(center(b).y);
    if (free) for (const p of left!) { xs.add(p.x); ys.add(p.y); }
    if (free && frame) for (const s of sizes) {
      xs.add(frame.x + INNER + s.left + s.w / 2); xs.add(right(frame) - INNER - s.right - s.w / 2);
      for (const y of [frame.y + INNER, bottom(frame.titleBox) + 4]) ys.add(y + s.top + s.h / 2);
      for (const y of [bottom(frame) - INNER, frame.titleBox.y - 4]) ys.add(y - s.bottom - s.h / 2);
    }
    if (frame) { xs.add(center(frame).x); ys.add(center(frame).y); }
    for (const { b, box } of around) {
      xs.add(center(b).x); ys.add(center(b).y);
      for (const s of sizes) {
        xs.add(box.x - gap - s.right - s.w / 2); xs.add(right(box) + gap + s.left + s.w / 2);
        ys.add(box.y - gap - s.bottom - s.h / 2); ys.add(bottom(box) + gap + s.top + s.h / 2);
      }
    }
    for (const { b, row, column } of usual) for (const s of sizes) {
      if (row !== undefined) { xs.add(b.x - row - s.w / 2); xs.add(right(b) + row + s.w / 2); }
      if (column !== undefined) { ys.add(b.y - column - s.h / 2); ys.add(bottom(b) + column + s.h / 2); }
    }
    // A large frame gives many lines: keep the ones nearest to the far ends, and at level 2, where a frame can grow
    // without end, also those nearest to the frame. Equal distances go by the coordinate.
    const nearest = (values: Set<number>, to: number, count: number) => [...values].sort((a, b) => Math.abs(a - to) - Math.abs(b - to) || a - b).slice(0, count);
    const home = frame ? center(frame) : start;
    const near = (values: Set<number>, axis: 'x' | 'y') => stage.give ? new Set([...nearest(values, start[axis], 24), ...nearest(values, home[axis], 12)]) : nearest(values, start[axis], 70);
    for (const x of near(xs, 'x')) for (const y of near(ys, 'y')) {
      const key = x + ',' + y;
      if (tried.has(key)) continue;
      const s = sizeAt({ x, y }), body = { x: x - s.w / 2, y: y - s.h / 2, w: s.w, h: s.h };
      const box = { x: body.x - s.left, y: body.y - s.top, w: s.w + s.left + s.right, h: s.h + s.top + s.bottom };
      const room = rooms(stage, parent, box, gap);
      if (typeof room === 'string') { refused.set(room, (refused.get(room) ?? 0) + 1); continue; }
      tried.add(key);
      for (const change of room) {
      const grown = hull([everything, box, ...change.bodies]);
      const { nodes, way } = motion(stage, change);
      // A released object leaves its old place only for a better one.
      const off = was ? Math.hypot(x - was.x, y - was.y) : 0;
      let score = nodes + (way + off) / unitSize + (off > LINE ? 1 : 0) + 0.5 * level + 3 * Math.log(area(grown) / area(everything));
      for (const next of change.bodies) {
        const was = stage.bodies.get(next.id)!;
        score += 0.5 * Math.log(area(next) / area(was));
        for (const w of stage.wires) if (!touches(w.points, was) && touches(w.points, next)) score += 0.5;
      }
      const fault = lineFault(body, siblings);
      score += [0, 0.5, 1.5][fault]!;
      for (const w of stage.wires) if (touches(w.points, expand(box, 3)) || (w.labelBox && overlaps(w.labelBox, box))) score += 6;
      for (const f of far) {
        const to = f.at, way = segment({ x, y }, to);
        score += Math.hypot(to.x - x, to.y - y) / unitSize;
        for (const b of stage.bodies.values()) if (b.kind !== 'group' && enters(way, b) && !overlaps(expand(b, 2), { ...to, w: 0, h: 0 })) score += 1.5;
        for (const w of stage.wires) if (w.points.some((q, i) => i > 0 && crosses({ x, y }, to, w.points[i - 1]!, q))) score += 0.7;
        if (net.flow) {
          const forward = f.link.from === f.own ? 1 : -1, d = { TB: to.y - y, BT: y - to.y, LR: to.x - x, RL: x - to.x }[net.flow] * forward;
          if (d <= 0) score += 2;
        }
      }
      found.push({ at: { x, y }, box, change, score, fault });
      }
    }
  });
  look(false);
  // Nothing beside the members. The frame can still have room that no member points to.
  if (!found.length && left) look(true);
  found.sort((a, b) => a.score - b.score || a.at.x - b.at.x || a.at.y - b.at.y);
  const spots: Spot[] = [], taken: Point[] = [];
  // Half of the places can stand out of line, so that a place in line always takes part when there is one.
  let loose = 0;
  for (const { at, change, fault } of found) {
    if (spots.length === limit) break;
    if (fault === 2 && loose >= limit / 2) continue;
    if (taken.some(p => Math.abs(p.x - at.x) < most.w / 2 && Math.abs(p.y - at.y) < most.h / 2)) continue;
    const broken = relationFault(stage, unit, change, at, sizeAt(at));
    if (broken) { refused.set(broken, (refused.get(broken) ?? 0) + 1); continue; }
    taken.push(at);
    if (fault === 2) loose++;
    spots.push({ at, ...change });
  }
  return { spots, refused: [...refused].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([text]) => text) };
}

const touches = (points: readonly Point[], r: Rect) => points.some((q, i) => i > 0 && enters(segment(points[i - 1]!, q), r));

/** The first required relation that the unit would break at `at`. Only relations between items with a place count now. */
function relationFault(stage: Stage, unit: Unit, change: Change, at: Point, size: { w: number; h: number; top: number; bottom: number }): string | undefined {
  const { net } = stage;
  if (!net.relations) return;
  const next = apply(stage, change), { root } = unit;
  const body: Body = { ...root, x: at.x - size.w / 2, y: at.y - size.h / 2, w: size.w, h: size.h, titleBox: { ...at, w: 1, h: 1 } };
  const height = { y: body.y - size.top, h: size.h + size.top + size.bottom };
  const own = net.pins.filter(p => p.owner === root.id).map((p): Terminal => ({ ...p, side: 'N', x: at.x, w: 1, ...height }));
  return violation(apply(next, { bodies: [body], pins: own }));
}

/** The first missed requirement between the items that have a place. A statement on an item without one is not judged. */
export function violation(stage: Stage): string | undefined {
  const { net, bodies, pins } = stage;
  return net.relations && placementErrors(net.relations, { items: [...bodies.values()], pins: [...pins.values()] }).find(isViolation);
}

/** Each requirement that the boxes break, with its items. */
export function violations({ net, bodies, pins }: Stage): { ids: readonly string[]; error: string }[] {
  const { relations } = net, scene = { items: [...bodies.values()], pins: [...pins.values()] };
  return relations?.requirements.flatMap(r => { const error = placementErrors({ ...relations, requirements: [r] }, scene).find(isViolation); return error ? [{ ids: r.ids, error }] : []; }) ?? [];
}
