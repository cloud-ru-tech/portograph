import { frameEnds } from '../../attachment.js';
import { labelSpot } from '../angular.js';
import { detourScene, span, type DetourScene } from '../detour-scene.js';
import { crossingSine, enters, isBend } from '../evaluate.js';
import { center } from '../place.js';
import { alignLinkLabels } from '../link-labels.js';
import { expand, overlaps } from '../routing/labels.js';
import { Heap } from '../routing/search.js';
import { hits } from '../routing/visibility.js';
import { clearance, combinedRadius, mergedRun, nearSegment, shallowSine, sharePin } from '../strokes.js';
import { laneStep } from '../lanes.js';
import { onLinkSide, outerEdge, reverses } from '../terminal.js';
import { segment } from './seats.js';
import { holds, hull, normal } from './stage.js';
import type { Body, Cable, Drawing, Point, Rect, Terminal, Wire } from '../types.js';

/** One new wire in a drawing whose other wires are fixed.
 *
 * The ordinary routers draw all links of a sheet together. Here every other wire is an obstacle that a new wire can
 * cross, as stage 5 permits: at a proper crossing, never at a bend and never along the other wire. The checks use the
 * predicates of stage 5 (`enters`, `crossingSine`, `mergedRun`, `nearSegment`), so the two agree; stage 5 still judges
 * the whole drawing.
 *
 * The prices are those of the detour graph: one size unit for a turn or a crowded bend, two for a crossing. */

/** Counted work of the wires of one incremental layout. */
export interface WireWork { wires: number; scans: number; exhausted: number }
/** The runs between two sites that one search can check: the search of a first route, and the search of a better one. A
 * search that ends here keeps the best wire that it has. */
const FIRST = 600_000;
const EXACT = 150_000;
/** The distances, in px, of a turn from the obstacle that it goes round. */
const OFFSETS = [9, 22] as const;
/** The lengths, in px, of a straight lead from the name box of a port to its first turn. */
const LEADS = [10, 22, 40, 70] as const;

interface Priced { points: Point[]; price: number }

/** The best wire for `cable` in `d`, which must not hold that link. `seeds` are ready routes to compare, such as the old
 * route of a link that turned round. Without `careful` the first route found is good enough. `halo` permits a straight
 * link behind a group title. */
export function drawWire(d: Drawing, cable: Cable, unit: number, work: WireWork, seeds: readonly Point[][] = [], careful = true, halo = true): Wire | undefined {
  const pins = new Map(d.pins.map(p => [p.id, p])), items = new Map(d.items.map(b => [b.id, b]));
  const a = pins.get(cable.from)!, b = pins.get(cable.to)!, u = items.get(a.owner)!, v = items.get(b.owner)!;
  const sides = frameEnds(d.items), scene = detourScene(d);
  work.wires++;
  const ends = [onLinkSide(a, sides.inward(a, b)), onLinkSide(b, sides.inward(b, a))] as const;
  /** The frames that the wire must stay in or out of because one of its ends stands on them. */
  const inside = [[a, b, u], [b, a, v]].flatMap(([p, q, f]) => sides.inward(p as Terminal, q as Terminal) ? [f as Body] : []);
  const outside = [[a, b, u], [b, a, v]].flatMap(([p, q, f]) => sides.onFrame(p as Terminal) && !sides.inward(p as Terminal, q as Terminal) ? [f as Body] : []);
  /** Frames that hold neither end: a turn in one of them is a foreign turn. */
  const foreign = scene.frames.filter(f => !sides.within(a.owner, f.id) && !sides.within(b.owner, f.id));
  const titles = new Set<Rect>(scene.frames.map(f => f.titleBox));
  const step = edgePrices(scene, cable, a, b, u, v, inside, outside, titles, unit);
  const finish = ({ points, price }: Priced): (Priced & { wire: Wire }) | undefined => {
    const wire: Wire = { ...cable, points };
    if (!cable.label) return { points, price, wire };
    const labelled = captioned(d, scene, wire);
    return labelled && { points, price, wire: labelled };
  };
  const priceOf = (points: Point[], chord = false) => {
    let price = 0;
    for (let i = 1; i < points.length; i++) {
      price += step(points[i - 1]!, points[i]!, i === 1, i === points.length - 1, chord && halo);
      if (i > 1 && isBend(points[i - 2]!, points[i - 1]!, points[i]!)) price += unit * (foreign.some(f => hits(points[i - 1]!, points[i - 1]!, f)) ? 1.7 : 1);
    }
    return price + bounce(points, a, b, unit);
  };
  let best: ReturnType<typeof finish>, bare: boolean;
  const offer = (points: Point[], price: number) => {
    if (!Number.isFinite(price) || (best && price >= best.price)) return;
    const done = finish({ points, price });
    if (done) best = done; else bare = true;
  };
  for (const points of [...seeds, [center(a), center(b)]]) offer(points, priceOf(points, points.length === 2));
  // Every other route has a turn, so it costs at least one unit more than the straight line.
  const direct = Math.hypot(center(a).x - center(b).x, center(a).y - center(b).y);
  if (best && (!careful || best.price <= direct + unit)) return best.wire;
  for (const reach of [Math.max(5 * unit, direct / 2), Infinity]) {
    bare = false;
    const search = searchWire(d, scene, a, b, ends, inside, outside, foreign, step, unit, reach);
    // Any route bounds the search of the best one, so look for one fast when there is none.
    for (const haste of best ? [1] : careful ? [3, 1] : [3]) {
      const points = search(best?.price ?? Infinity, haste, work);
      if (points) offer(points, priceOf(points));
      else if (haste > 1) break;
    }
    // A wider search finds the same route again when only its label has no place.
    if (best || bare) break;
  }
  return best?.wire;
}

/** Whether a finished wire can stand in `d`, which must not hold it: the test of `drawWire` for a ready route. */
export function fits(d: Drawing, wire: Wire, unit: number): boolean {
  const pins = new Map(d.pins.map(p => [p.id, p])), items = new Map(d.items.map(b => [b.id, b])), { points, labelBox } = wire;
  const a = pins.get(wire.from)!, b = pins.get(wire.to)!, u = items.get(a.owner)!, v = items.get(b.owner)!, sides = frameEnds(d.items), scene = detourScene(d);
  const ends = [[a, b, u], [b, a, v]] as [Terminal, Terminal, Body][];
  const inside = ends.flatMap(([p, q, f]) => sides.inward(p, q) ? [f] : []), outside = ends.flatMap(([p, q, f]) => sides.onFrame(p) && !sides.inward(p, q) ? [f] : []);
  const step = edgePrices(scene, wire, a, b, u, v, inside, outside, new Set(scene.frames.map(f => f.titleBox)), unit);
  return points.every((q, i) => i === 0 || Number.isFinite(step(points[i - 1]!, q, i === 1, i === points.length - 1, points.length === 2))) &&
    (!labelBox || labelRoom(d, scene, points)(labelBox));
}

/** A short lead that turns back at its first bend. */
function bounce(points: readonly Point[], a: Terminal, b: Terminal, unit: number) {
  if (points.length < 3) return 0;
  const from = points.length > 3 && holds(a, { ...points[1]!, w: 0, h: 0 }) ? points.slice(1) : points;
  const to = [...from].reverse(), back = to.length > 3 && holds(b, { ...to[1]!, w: 0, h: 0 }) ? to.slice(1) : to;
  return [from, back].reduce((n, z) => n + (z.length > 2 && reverses(z[0]!, z[1]!, z[2]!) ? 1.5 * unit : 0), 0);
}

type Step = (p: Point, q: Point, first: boolean, last: boolean, halo?: boolean, most?: number) => number;
/** The price of one straight run, or Infinity where stage 5 would refuse it or the price reaches `most`. */
function edgePrices(scene: DetourScene, cable: Cable, a: Terminal, b: Terminal, u: Body, v: Body, inside: readonly Body[], outside: readonly Body[],
  titles: ReadonlySet<Rect>, unit: number): Step {
  const self = { ...cable, points: [] } as Wire, owners = new Map([...scene.pins.values()].map(p => [p as Rect, p.owner]));
  return (p, q, first, last, halo = false, most = Infinity) => {
    const length = Math.hypot(p.x - q.x, p.y - q.y), run = segment(p, q), box = span(p, q);
    if (!length) return Infinity;
    const hidden = (first && holds(a, { ...q, w: 0, h: 0 })) || (last && holds(b, { ...p, w: 0, h: 0 }));
    if (inside.some(f => !holds(f, box)) || outside.some(f => enters(run, f))) return Infinity;
    let price = length;
    const wall = scene.blocked(box, r => {
      if ((first && r === a) || (last && r === b)) return false;
      const own = (first && (r === u || owners.get(r) === u.id)) || (last && (r === v || owners.get(r) === v.id));
      const room = own ? (r === u || r === v ? 0 : 1) : clearance;
      if (!enters(run, room ? expand(r, room) : r)) return false;
      if (halo && titles.has(r)) { price += 0.8 * unit; return false; }
      return true;
    });
    if (wall) return Infinity;
    const stopped = scene.occupied(box, s => {
      const shared = sharePin(self, s.w), radius = combinedRadius(cable, s.w);
      const sine = crossingSine(p, q, s.a, s.b);
      if (sine === 0) {
        // Links of one port meet at its centre and nowhere else.
        const joint = [...(first ? [p] : []), ...(last ? [q] : [])].some(c => [[s.a, s.i === 0], [s.b, s.i === s.w.points.length - 2]]
          .some(([e, end]) => end && Math.hypot((e as Point).x - c.x, (e as Point).y - c.y) < 1e-5));
        if (!shared || !joint) return true;
      }
      if (!hidden && mergedRun(p, q, s.a, s.b, radius, shared)) return true;
      if (sine) price += (2 + (sine < shallowSine ? 1.5 : 0)) * unit;
      else if (!shared && mergedRun(p, q, s.a, s.b, 6)) price += unit;
      if (s.bend && nearSegment(s.a, p, q)) price += unit;
      return price >= most;
    });
    return stopped ? Infinity : price;
  };
}

/** `wire` with a place for its label in `d`, which must not hold it: a level box first, then the places of the label
 * stage, where a label can turn along its run. */
export function captioned(d: Drawing, scene: DetourScene, wire: Wire): Wire | undefined {
  const { points } = wire, { w, h } = wire.label!, labelBox = labelSpot(wire.label!, points, labelRoom(d, scene, points));
  if (labelBox) return { ...wire, labelBox };
  // The label stage moves a label from a reserved place, here the middle of the wire. The canvas can still grow.
  const c = center(hull(points.map(p => ({ ...p, w: 0, h: 0 })))), reserved: Wire = { ...wire, labelBox: { x: c.x - w / 2, y: c.y - h / 2, w, h } };
  const placed = alignLinkLabels({ ...d, canvas: expand(hull([d.canvas, reserved.labelBox!]), w), links: [...d.links, reserved] }, new Set([wire.id])).links.at(-1)!;
  return placed === reserved ? undefined : placed;
}

/** Whether a label box is clear beside a wire: the solids, the borders of frames, the other wires and their labels. */
export function labelRoom(d: Drawing, scene: DetourScene, own: readonly Point[]) {
  return (r: Rect) => {
    const box = expand(r, 3);
    if (scene.blocked(box, o => overlaps(o, box)) || scene.occupied(box, s => hits(s.a, s.b, box))) return false;
    if (d.items.some(b => b.kind === 'group' && overlaps(box, b) && !holds(b, box))) return false;
    // Only the run beside the label can touch it.
    return own.slice(1).filter((q, i) => hits(own[i]!, q, r)).length <= 1;
  };
}

/** A search of the shortest priced path over turning sites: round each obstacle, on the leads of the two ends, and where
 * these lines meet. `bound` is the price of a known route. With `haste` above 1 the first route found is good enough. */
function searchWire(d: Drawing, scene: DetourScene, a: Terminal, b: Terminal, ends: readonly [Terminal, Terminal], inside: readonly Body[],
  outside: readonly Body[], foreign: readonly Body[], step: Step, unit: number, reach: number) {
  const area = Number.isFinite(reach) ? expand(hull([a, b]), reach) : undefined;
  const sites: Point[] = [], extra: number[] = [], seen = new Set<string>();
  const add = (p: Point) => {
    const key = p.x.toFixed(2) + ',' + p.y.toFixed(2), at = { ...p, w: 0, h: 0 };
    if (seen.has(key)) return;
    seen.add(key);
    if ((area && !holds(area, at)) || inside.some(f => !holds(expand(f, -5), at)) || outside.some(f => holds(f, at))) return;
    if (scene.blocked(at, r => overlaps(at, expand(r, clearance + 1))) || scene.occupied(expand(at, 2), s => nearSegment(p, s.a, s.b))) return;
    // A turn on the line of a frame reads as a joint of the frame.
    if (scene.frames.some(f => holds(expand(f, 5), at) && !holds(expand(f, -5), at))) return;
    sites.push(p);
    extra.push(foreign.some(f => holds(f, at)) ? 1.7 * unit : unit);
  };
  const leads = ends.map(t => {
    const edge = outerEdge(t), n = normal[t.side], c = center(t);
    return LEADS.map(k => edge.normal === 'x' ? { x: edge.depth + n.x * k, y: c.y } : { x: c.x, y: edge.depth + n.y * k });
  }) as [Point[], Point[]];
  for (const list of leads) list.forEach(add);
  // A node and its ports are one obstacle: the corners of each port would only repeat those of the node.
  const held = new Map<string, Rect[]>();
  for (const p of d.pins) if (scene.items.get(p.owner)!.kind !== 'group') held.set(p.owner, [...(held.get(p.owner) ?? []), p]);
  const solids = [
    ...d.items.map(b => b.kind === 'group' ? b : hull([b, ...(held.get(b.id) ?? [])])), ...scene.frames.map(f => f.titleBox), ...(d.titleBox ? [d.titleBox] : []),
    ...d.pins.filter(p => scene.items.get(p.owner)!.kind === 'group'), ...d.links.flatMap(w => w.labelBox ?? []),
  ].filter(r => !area || overlaps(area, r));
  for (const p of leads[0]) for (const q of leads[1]) { add({ x: p.x, y: q.y }); add({ x: q.x, y: p.y }); }
  for (const r of solids) for (const gap of OFFSETS) {
    const box = expand(r, gap), xs = [box.x, box.x + box.w], ys = [box.y, box.y + box.h];
    for (const x of xs) for (const y of ys) add({ x, y });
    // Level and vertical runs from the ends past this obstacle.
    for (const p of [leads[0][0]!, leads[1][0]!]) { for (const x of xs) add({ x, y: p.y }); for (const y of ys) add({ x: p.x, y }); }
  }
  // The lanes of a shared port: points on its edge that its box hides.
  const lanes = ends.map((t): Point[] => {
    if (!t.fan) return [];
    const flat = t.side === 'N' || t.side === 'S', c = center(t), n = normal[t.side], size = flat ? t.w : t.h, gap = laneStep(size, 5);
    return [-2, -1, 1, 2].map(k => flat ? { x: c.x + k * gap, y: c.y + n.y * t.h / 2 } : { x: c.x + n.x * t.w / 2, y: c.y + k * gap });
  }) as [Point[], Point[]];
  // 0 is the start, 1 the end, then the lanes of the start, the lanes of the end and the sites.
  const points = [center(a), center(b), ...lanes[0], ...lanes[1], ...sites], first = 2 + lanes[0].length, second = first + lanes[1].length;
  const goal = points[1]!, rest = points.map(p => Math.hypot(p.x - goal.x, p.y - goal.y));
  const count = points.length;
  // Most runs between two sites are blocked, and a check costs much more than a length. So a run waits in the queue with
  // the price that it has on free ground, and the check comes only when that price is the least one.
  return (bound: number, haste: number, work: WireWork): Point[] | undefined => {
    const cost = new Float64Array(count).fill(Infinity), prev = new Int32Array(count).fill(-1), closed = new Uint8Array(count);
    const heap = new Heap();
    const limit = haste > 1 ? FIRST : EXACT;
    let left = limit;
    const open = (i: number) => {
      closed[i] = 1;
      const p = points[i]!, atStart = i === 0, atEnd = i >= first && i < second;
      for (let j = 1; j < count; j++) {
        if (closed[j] || (j > 1 && j < first && !atStart) || (atEnd && j !== 1)) continue;
        const q = points[j]!, least = cost[i]! + Math.hypot(p.x - q.x, p.y - q.y) + (j < second ? 0 : extra[j - second]!);
        if (least < cost[j]! && least + rest[j]! < bound) heap.push(least + haste * rest[j]!, i * count + j);
      }
    };
    cost[0] = 0;
    open(0);
    while (heap.size && !closed[1]) {
      const code = heap.pop();
      // A negative entry is a site whose price is known.
      if (code < 0) { if (!closed[-code]) open(-code); continue; }
      const i = Math.floor(code / count), j = code % count;
      if (closed[j]) continue;
      if (left-- <= 0) { work.exhausted++; work.scans += limit; return; }
      const turn = j < second ? 0 : extra[j - second]!, most = Math.min(cost[j]!, bound - rest[j]!) - cost[i]! - turn;
      const price = cost[i]! + step(points[i]!, points[j]!, i === 0 || (i > 1 && i < first), j === 1 || (j >= first && j < second), false, most) + turn;
      if (price >= cost[j]! || price + rest[j]! >= bound) continue;
      cost[j] = price; prev[j] = i;
      heap.push(price + haste * rest[j]!, -j);
    }
    work.scans += limit - left;
    if (prev[1]! < 0) return;
    const path: Point[] = [];
    for (let k = 1; k >= 0; k = prev[k]!) path.push(points[k]!);
    return path.reverse().filter((p, i, z) => i === 0 || i === z.length - 1 || isBend(z[i - 1]!, p, z[i + 1]!) || (i === 1 && a.fan) || (i === z.length - 2 && b.fan));
  };
}
