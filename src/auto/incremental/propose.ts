import { frameEnds } from '../../attachment.js';
import { enters, eps } from '../box.js';
import { chordHalos } from '../direct-lines.js';
import { separation } from '../frames.js';
import { routeLength } from '../detour-graph.js';
import { detourScene } from '../detour-scene.js';
import { compose, evaluate, extendTraces, type Metrics } from '../evaluate.js';
import { alignLinkLabels } from '../link-labels.js';
import { center } from '../place.js';
import { expand, overlaps } from '../routing/labels.js';
import { openings } from './gap.js';
import type { Kept } from './keep.js';
import type { Match } from './match.js';
import type { Relax } from './relax.js';
import type { LinkCause, PortCause } from './report.js';
import { inLine, seatOptions, segment, type Aim } from './seats.js';
import { apply, eligible, GAPS, holds, hull, membersOf, motion, outline, pinsOf, pushOf, rooms, violation, violations, type Motion, type Stage } from './stage.js';
import { lineFault, seatUnit, spotsFor, unitOf, type Far, type Places, type Spot, type Unit } from './units.js';
import { captioned, drawWire, fits, type WireWork } from './wires.js';
import type { Body, Drawing, Network, Pin, Point, Terminal, Wire } from '../types.js';

/** The places of one new object, and the seats of one port, that a search tries. */
const SPOTS = 6;
const SEATS = 4;
/** The checked runs (`WireWork.scans`) of the wires in one drawing: after the first number each link takes its first route
 * and no better one, and after the second the drawing fails. A mesh bus that dissolves can leave a hundred links. */
const CAREFUL = 5_000_000;
const MOST = 15_000_000;

/** One choice for each open question of an edit: the place and the port variant of each new object, and the seat of each
 * free port. A missing entry is 0, the best by the estimate. */
export type Choice = ReadonlyMap<string, number>;
/** What stands and what is open before the first choice. */
export interface Task { net: Network; old: Drawing; match: Match; kept: Kept; units: readonly Unit[]; released: ReadonlySet<string>; anywhere: boolean; back: boolean; unit: number; outward: boolean;
  /** The places of an object, by the choices before it: many drawings of one search differ only after them. */
  places: Map<string, Places> }
export function taskOf(net: Network, old: Drawing, match: Match, kept: Kept, { released, anywhere = false, order }: Relax, unit: number, outward: boolean): Task {
  const roots = net.items.filter(b => !kept.stage.bodies.has(b.id) && (b.parent === undefined || kept.stage.bodies.has(b.parent)));
  return { net, old, match, kept, units: roots.map(root => unitOf(net, root)), released, anywhere, back: !!order?.endsWith('back'), unit, outward, places: new Map() };
}
/** `moved`: the old nodes with another centre, and the sum of their ways in px. `pushed`: the effort of the moves (`effort`),
 * where the objects of the edit count without their way: the quality of their place comes first. A node that only grew
 * counts there only beside others that move (`pushOf`). `dragged`: the linked ports that went with a side of a grown node
 * or frame. `lost`: the preferred relations that held between the standing objects and do not hold now. */
export interface Drawn { drawing: Drawing; metrics: Metrics; moved: Motion; pushed: number; dragged: number; lost: number; obstructed: number; detours: number; astray: number; untidy: number;
  links: Map<string, LinkCause>; ports: Map<string, PortCause> }

/** The steps of a drawing, in their order. A step begins only when the one before it has no fault. */
export const STEPS = { growth: 0, place: 1, seat: 2, relation: 3, route: 4, check: 5 } as const;
/** Why there is no drawing. `step`: how far it came. `faults`: for each box, port, relation or link that failed there, the
 * objects where another choice can help. The last check names no objects. */
export interface Fault { errors: string[]; step: number; faults: ReadonlySet<string>[] }

/** One complete drawing for a choice, or the reasons why there is none. */
export function propose({ net, old, match, kept, units, released, anywhere, back, unit, outward, places }: Task, choice: Choice, counts: Map<string, number>, wireWork: WireWork): Drawn | Fault {
  let stage = kept.stage;
  for (const [id, count] of kept.growths) counts.set('grow ' + id, count);
  /** The boxes beside an object that this edit places or grows. */
  const beside = (id: string) => { const parent = net.items.find(b => b.id === id)!.parent; return net.items.filter(b => b.parent === parent && (kept.growths.has(b.id) || units.some(u => u.root === b))).map(b => b.id).concat(parent ?? []); };
  if (kept.refused.length) return { step: STEPS.growth, errors: kept.refused.map(r => r.error), faults: kept.refused.map(r => new Set([r.id, ...beside(r.id)])) };
  const errors: string[] = [], faults: Fault['faults'] = [];
  const moves = kept.stage.give !== undefined, ports = new Map(kept.ports);
  const picked = <T>(key: string, list: readonly T[]) => { counts.set(key, list.length); return list[Math.min(choice.get(key) ?? 0, list.length - 1)]; };
  const pins = new Map(net.pins.map(p => [p.id, p])), ends = frameEnds(net.items);
  const linksOf = new Map<string, { link: Network['links'][number]; other: Pin }[]>(net.pins.map(p => [p.id, []]));
  for (const link of net.links) { linksOf.get(link.from)!.push({ link, other: pins.get(link.to)! }); linksOf.get(link.to)!.push({ link, other: pins.get(link.from)! }); }
  /** The place of a port, or the middle of its owner while it has none. */
  const placeOf = (p: Pin) => { const at = stage.pins.get(p.id) ?? stage.bodies.get(p.owner); return at && center(at); };
  const farOf = (u: Unit): Far[] => { const own = new Set(u.pins.map(p => p.id)); return u.pins.flatMap(p => linksOf.get(p.id)!.flatMap(({ link, other }) => { const at = own.has(other.id) ? undefined : placeOf(other); return at ? [{ link, own: p.id, at }] : []; })); };

  /** The old places in a group of the objects that this drawing takes out of it. */
  const left = (group: string | undefined) => old.items.filter(b => b.kind !== 'mesh' && b.parent === group && kept.stage.bodies.get(b.id)?.parent !== group).map(center);
  const waiting = [...units], spots = new Map<string, ReturnType<typeof center>>();
  let before = '';
  const variants = [[0, outward], [1, outward], [0, !outward]] as const, variantOf = new Map<string, typeof variants[number]>();
  while (waiting.length) {
    // The object with the most links to standing objects first. Ties go by the order of the network, which is by id. In the reverse
    // order (`back`) the last of them comes first: a relation can hold it to another new object that must follow it.
    const next = waiting.reduce((a, b) => (back ? farOf(b).length <= farOf(a).length : farOf(b).length > farOf(a).length) ? b : a), id = next.root.id, far = farOf(next);
    waiting.splice(waiting.indexOf(next), 1);
    const was = released.has(id) ? old.items.find(b => b.id === id) : undefined;
    const here = stage, seatAt = (spot: Spot, [variant, turned]: typeof variants[number]) => settle(moves ? apply(here, spot) : here, next, seatUnit(net, next, far, spot.at, variant, turned));
    /** Why the unit cannot stand at a place in any variant: no room for its final size, or a relation of it or of what is in it. */
    const why = (spot: Spot, variant: typeof variants[number]) => { const seated = seatAt(spot, variant); return typeof seated === 'string' ? seated : violation(seated); };
    const misfit = (spot: Spot) => { const tried = variants.map(v => why(spot, v)); return tried.every(text => text !== undefined) ? tried[0] : undefined; };
    const { spots: found, refused } = places.get(before) ?? places.set(before, spotsFor(stage, next, far, unit, SPOTS, outward, was && center(was), misfit, anywhere ? left(next.root.parent) : undefined)).get(before)!;
    const spot = picked('place ' + id, found);
    const where = next.root.parent === undefined ? 'on the sheet' : 'in group ' + next.root.parent;
    const none = (why: string) => { errors.push(`No free place for ${next.root.kind} ${id} ${where}: ${why}`); faults.push(new Set([id, ...beside(id)])); before += JSON.stringify([id, 'none']); };
    if (!spot) { none(refused.slice(0, 3).join(', ') || 'no candidate'); continue; }
    // Only the variants that fit at this place are a question. When none fits, the first one gives the reason.
    const fit = variants.filter(v => why(spot, v) === undefined), variant = picked('variant ' + id, fit.length ? fit : variants)!, seated = seatAt(spot, variant);
    variantOf.set(id, variant);
    if (moves) stage = apply(stage, spot);
    if (typeof seated === 'string') { none(seated); continue; }
    stage = seated;
    spots.set(id, spot.at);
    before += JSON.stringify([id, choice.get('place ' + id) ?? 0, choice.get('variant ' + id) ?? 0]);
  }

  if (faults.length) return { step: STEPS.place, errors, faults };

  const aimsOf = (p: Pin): Aim[] => linksOf.get(p.id)!.flatMap(({ other }) => { const at = placeOf(other); return at && other.id !== p.id ? [{ at, inward: ends.inward(p, other) }] : []; });
  // Linked ports first: an idle one takes the room that stays.
  const loose = [...kept.loose].sort((a, b) => Number(b.pin.active) - Number(a.pin.active));
  for (const { pin, old: was } of loose) {
    const body = stage.bodies.get(pin.owner)!, options = eligible(stage, seatOptions(stage, body, pin, aimsOf(pin), unit, outward, was), pin.active ? SEATS : 1, { done: o => ({ bodies: o.bodies, pins: [...o.pins, o.seat, ...o.yielded] }), keys: o => [[o.seat.side, o.seat.textRotation, !!o.bodies.length, !!o.yielded.length].join()] });
    const option = pin.active ? picked('seat ' + pin.id, options) : options[0];
    if (!option) {
      const linked = pinsOf(stage, body.id).filter(p => p.active).map(p => p.id);
      faults.push(new Set([body.id]));
      errors.push(`No free place for port ${pin.id} on ${body.kind} ${body.id}: no side has room, and the box cannot grow beside ${linked.length ? 'linked ports ' + linked.slice(0, 4).join(', ') : 'its neighbours'}`);
      continue;
    }
    stage = apply(apply(stage, option), { bodies: [], pins: [option.seat, ...option.yielded] });
    for (const p of option.yielded) ports.set(p.id, 'yielded');
  }
  if (faults.length) return { step: STEPS.seat, errors, faults };
  for (const { pin } of loose) {
    const seat = stage.pins.get(pin.id)!, aims = aimsOf(pin), body = stage.bodies.get(pin.owner)!;
    const moved = pin.active && !pin.fan && !body.mesh && aims.length === 1 ? inLine(stage, body, seat, aims[0]!) : undefined;
    if (moved) stage = apply(stage, { bodies: [], pins: [moved] });
  }
  // The far ends of the new objects have their final places now.
  for (const u of units) {
    const [variant, turned] = variantOf.get(u.root.id)!, seated = settle(stage, u, seatUnit(net, u, farOf(u), moves ? center(stage.bodies.get(u.root.id)!) : spots.get(u.root.id)!, variant, turned));
    if (typeof seated !== 'string') stage = seated;
  }
  // The last way of each link is to stay: another way can already give its label the room.
  if (stage.give?.gaps) for (const link of net.links) if (kept.links.has(link.id)) {
    const ways = openings(stage, link), way = ways.length ? picked('gap ' + link.id, [...ways, { bodies: [], pins: [] }]) : undefined;
    if (way) stage = apply(stage, way);
  }
  const missed = violations(stage);
  if (missed.length) return { step: STEPS.relation, errors: missed.map(m => m.error), faults: missed.map(m => new Set(m.ids)) };
  return connect(net, old, match, kept, units, released, centreTitles(old, stage), unit, wireWork, ports);
}

/** The title of a frame that grew goes back to the middle when it stood there before and nothing is in the way. */
function centreTitles(old: Drawing, stage: Stage): Stage {
  const middle = (b: Body) => b.x + b.w / 2 - b.titleBox.w / 2, was = new Map(old.items.map(b => [b.id, b])), bodies: Body[] = [];
  for (const b of stage.bodies.values()) {
    const before = was.get(b.id);
    if (b.kind !== 'group' || !b.title.text || !before || before.w === b.w || Math.abs(middle(before) - before.titleBox.x) >= 1) continue;
    const { titleHalo: _behind, ...plain } = b, titleBox = { ...b.titleBox, x: middle(b) }, room = expand(titleBox, 4);
    const met = membersOf(stage, b.id).some(o => overlaps(room, outline(stage, o))) || pinsOf(stage, b.id).some(p => overlaps(room, p)) ||
      stage.wires.some(w => (w.labelBox && overlaps(room, w.labelBox)) || w.points.some((q, i) => i > 0 && enters(segment(w.points[i - 1]!, q), room)));
    if (!met) bodies.push({ ...plain, titleBox });
  }
  return apply(stage, { bodies, pins: [] });
}

/** Put the seated boxes of a unit on the stage, with the frames that hold them. The size is final here, so the room is
 * checked again. */
function settle(stage: Stage, { root }: Unit, seats: { bodies: Body[]; pins: Terminal[] }): Stage | string {
  const ids = new Set(seats.bodies.map(b => b.id)), box = hull([...seats.bodies, ...seats.pins]), gap = GAPS.at(-1)!;
  const others: Stage = { ...stage, bodies: new Map([...stage.bodies].filter(([id]) => !ids.has(id))), pins: new Map([...stage.pins].filter(([, p]) => !ids.has(p.owner))) };
  const free = rooms(others, root.parent, box, gap);
  return typeof free === 'string' ? free : apply(apply(others, free[0]!), seats);
}

/** The boxes that are new or differ from the previous drawing. */
function newBoxes(old: Drawing, stage: Stage) {
  const same = (a: { x: number; y: number; w: number; h: number } | undefined, b: { x: number; y: number; w: number; h: number }) => a && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
  const bodies = new Map(old.items.map(b => [b.id, b])), pins = new Map(old.pins.map(p => [p.id, p]));
  return {
    bodies: [...stage.bodies.values()].filter(b => b.kind !== 'group' && !same(bodies.get(b.id), b)),
    frames: [...stage.bodies.values()].filter(b => b.kind === 'group' && !same(bodies.get(b.id), b)),
    titles: [...stage.bodies.values()].filter(b => b.kind === 'group' && b.title.text && !same(bodies.get(b.id)?.titleBox, b.titleBox)),
    pins: [...stage.pins.values()].filter(p => !same(pins.get(p.id), p)),
  };
}

/** Whether a new or changed box stands on the old route, or on its label. */
function obstructed(w: Wire, stage: Stage, boxes: ReturnType<typeof newBoxes>, ends: ReturnType<typeof frameEnds>) {
  const runs = w.points.slice(1).map((b, i) => segment(w.points[i]!, b)), a = stage.pins.get(w.from)!, b = stage.pins.get(w.to)!;
  const crossed = (r: { x: number; y: number; w: number; h: number }) => runs.some(s => enters(s, r));
  if (boxes.bodies.some(crossed) || boxes.pins.some(p => p.id !== a.id && p.id !== b.id && crossed(p)) || (w.points.length > 2 && boxes.titles.some(f => crossed(f.titleBox)))) return true;
  // The rule of a link end on a frame (`frame-sides.ts`): an outward link stays out of its frame.
  if ([[a, b], [b, a]].some(([p, q]) => ends.onFrame(p!) && !ends.inward(p!, q!) && boxes.frames.some(f => f.id === p!.owner && crossed(f)))) return true;
  return !!w.labelBox && [...boxes.bodies, ...boxes.pins, ...boxes.titles.map(f => f.titleBox)].some(r => overlaps(r, w.labelBox!));
}

/** Draw the wires that have no route, finish the texts and the canvas, and check the whole drawing. */
function connect(net: Network, old: Drawing, match: Match, kept: Kept, units: readonly Unit[], released: ReadonlySet<string>, stage: Stage, unit: number, work: WireWork,
  ports: Map<string, PortCause>): Drawn | Fault {
  const scene = { items: net.items.map(b => stage.bodies.get(b.id)!), pins: net.pins.map(p => stage.pins.get(p.id)!) };
  const ends = frameEnds(net.items), boxes = newBoxes(old, stage), links = new Map(kept.links), wires = new Map<string, Wire>();
  const draw = (): Drawing => compose(net, scene, net.links.flatMap(l => wires.get(l.id) ?? []));
  let count = 0;
  const carried: Wire[] = [];
  for (const w of stage.wires) {
    const [a, b] = [w.from, w.to].map(id => { const p = center(kept.stage.pins.get(id)!), q = center(stage.pins.get(id)!); return { x: q.x - p.x, y: q.y - p.y }; }) as [Point, Point];
    if (Math.max(Math.abs(a.x), Math.abs(a.y), Math.abs(b.x), Math.abs(b.y)) > eps) {
      links.set(w.id, 'relaxed');
      // A wire between two ends that shifted together goes with them.
      if (Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps) carried.push({ ...w, points: w.points.map(p => ({ x: p.x + a.x, y: p.y + a.y })),
        ...(w.labelBox ? { labelBox: { ...w.labelBox, x: w.labelBox.x + a.x, y: w.labelBox.y + a.y } } : {}) });
    } else if (!obstructed(w, stage, boxes, ends)) wires.set(w.id, w);
    else { count++; links.set(w.id, 'obstructed'); }
  }
  for (const w of carried) if (fits(draw(), w, unit)) wires.set(w.id, w);
  // A label that changed its size, or whose place is taken, looks for a place beside the old route first.
  for (const link of net.links) {
    const w = wires.get(link.id);
    if (!w || !link.label || w.labelBox) continue;
    const d = draw(), others = { ...d, links: d.links.filter(l => l.id !== w.id) };
    const labelled = captioned(others, detourScene(others), w);
    if (labelled) wires.set(w.id, labelled); else wires.delete(w.id);
    links.set(link.id, 'edited');
  }
  const place = new Map(scene.pins.map(p => [p.id, center(p)]));
  const reach = (l: Network['links'][number]) => { const a = place.get(l.from)!, b = place.get(l.to)!; return Math.hypot(a.x - b.x, a.y - b.y); };
  // Short links first: a long one has more ways round. Equal lengths go by the order of the network, which is by content.
  const missing = net.links.filter(l => !wires.has(l.id)).map((l, i) => ({ l, i })).sort((a, b) => reach(a.l) - reach(b.l) || a.i - b.i).map(({ l }) => l);
  const seedsOf = (l: Network['links'][number]) => {
    const w = match.links.get(l.id) ?? match.former.get(l.id), a = place.get(l.from)!, b = place.get(l.to)!;
    if (!w) return [];
    const inner = w.points.slice(1, -1), near = Math.hypot(w.points[0]!.x - a.x, w.points[0]!.y - a.y) <= Math.hypot(w.points.at(-1)!.x - a.x, w.points.at(-1)!.y - a.y);
    return [[a, ...(near ? inner : inner.reverse()), b]];
  };
  const spent = work.exhausted, start = work.scans, used = () => work.scans - start;
  const redraw = (link: Network['links'][number]) => {
    const before = wires.get(link.id);
    searched.add(link.id);
    wires.delete(link.id);
    const w = drawWire(draw(), link, unit, work, before ? [before.points] : seedsOf(link), used() < CAREFUL) ?? before;
    if (w) wires.set(link.id, w);
    return !!w;
  };
  const bare = () => missing.filter(l => !wires.has(l.id));
  const searched = new Set<string>();
  const failed = (): Fault => ({ step: STEPS.route, faults: bare().filter(l => searched.has(l.id)).map(l => new Set([stage.pins.get(l.from)!.owner, stage.pins.get(l.to)!.owner])), errors: bare().map(l => `No free route for link ${l.id} beside the links that stay${work.exhausted > spent || used() >= MOST ? ' within the search limit' : ''}`) });
  for (const link of missing) if (used() >= MOST) return failed(); else redraw(link);
  // The second round gives each link one more search beside all the others. A link that has no route yet comes first,
  // since the drawing fails without it.
  const open = missing.length > 1 ? bare() : [];
  for (const link of open) if (used() >= MOST || !redraw(link)) return failed();
  if (bare().length) return failed();
  if (missing.length > 1) for (const link of missing) if (!open.includes(link) && used() < CAREFUL) redraw(link);
  const drawn = draw(), haloed: Drawing = { ...drawn, items: chordHalos(drawn) };
  const aligned = canvasOf(old, alignLinkLabels(haloed, new Set(links.keys())));
  // The colours are written in place, and the kept wires belong to every trial.
  const finished = { ...aligned, links: aligned.links.map(w => ({ ...w })) };
  extendTraces(net, finished, new Set(links.keys()));
  const { errors, metrics } = evaluate(net, finished);
  if (errors.length) return { step: STEPS.check, errors, faults: [] };
  // One node is the jog that is never a detour (`excursionUnits` of the placement trial).
  const detours = finished.links.filter(w => links.has(w.id) && w.from !== w.to && routeLength(w) - reach(w) > unit).length;
  const placed = new Set(units.flatMap(u => released.has(u.root.id) ? [] : u.items.map(b => b.id)));
  return { drawing: finished, metrics, obstructed: count, detours, ...untidyPlaces(old, stage, units), links, ports, ...motions(old, finished, placed), lost: match.lost(finished) };
}

/** How far the standing objects moved. `placed`: the objects of the edit. */
function motions(old: Drawing, { items, pins }: Drawing, placed: ReadonlySet<string>): Pick<Drawn, 'moved' | 'pushed' | 'dragged'> {
  const stood = { bodies: new Map(old.items.map(b => [b.id, b])) }, seats = new Map(old.pins.map(p => [p.id, p]));
  const grew = (b: Body) => { const was = stood.bodies.get(b.id); return !!was && (was.w !== b.w || was.h !== b.h) && holds(b, was); };
  const grown = new Set(items.filter(grew).map(b => b.id)), others = items.filter(b => !grown.has(b.id));
  const left = (p: Terminal) => { const was = seats.get(p.id); return p.active && was?.active && (was.side !== p.side || Math.hypot(center(was).x - center(p).x, center(was).y - center(p).y) > eps); };
  const way = (list: readonly Body[]) => motion(stood, { bodies: [...list], pins: [] });
  return { moved: way(items), dragged: pins.filter(p => grown.has(p.owner) && left(p)).length,
    pushed: pushOf({ nodes: way(others).nodes, way: way(others.filter(b => !placed.has(b.id))).way }, way(items.filter(b => grown.has(b.id)))) };
}

/** What a reader sees as untidy round the new and the grown boxes. `astray`: new items in line with no member of their
 * frame. `untidy`: another gap than the usual one of the row, a gap that is now smaller than the gap of an ordinary
 * placement, and names turned against those of the sheet. */
function untidyPlaces(old: Drawing, stage: Stage, units: readonly Unit[]) {
  const was = new Map(old.items.map(b => [b.id, b])), fresh = new Set(units.map(u => u.root.id));
  let count = 0, astray = 0;
  for (const b of stage.bodies.values()) {
    const before = was.get(b.id), others = membersOf(stage, b.parent).filter(o => o.id !== b.id), fault = fresh.has(b.id) ? lineFault(b, others) : 0;
    if (fault === 2) astray++; else count += fault;
    if (!fresh.has(b.id) && before && before.x === b.x && before.y === b.y && before.w === b.w && before.h === b.h) continue;
    for (const o of others) {
      const gap = separation(outline(stage, b), outline(stage, o)), had = before && !fresh.has(b.id) && was.has(o.id) ? separation(before, was.get(o.id)!) : Infinity;
      if (gap < Math.min(GAPS[0], had) - 1) count++;
    }
  }
  // A new or moved port name that is turned against the names of the sheet.
  const upright = (p: Terminal) => p.kind === 'named' && !p.turn && (p.side === 'N' || p.side === 'S') ? p.textRotation === undefined : undefined;
  const seats = new Map(old.pins.map(p => [p.id, p])), policy = old.pins.map(upright).find(turned => turned !== undefined);
  if (policy !== undefined) for (const p of stage.pins.values()) if (upright(p) === !policy && seats.get(p.id)?.textRotation !== p.textRotation) { count++; break; }
  return { astray, untidy: count };
}

/** The canvas grows and never shrinks, so the old picture stays where it was on the sheet. The sheet title keeps its
 * place unless the drawing now reaches it. */
function canvasOf(old: Drawing, d: Drawing): Drawing {
  const canvas = hull([old.canvas, d.canvas]), was = old.titleBox;
  if (!was || !d.titleBox || was.w !== d.titleBox.w || was.h !== d.titleBox.h) return { ...d, canvas };
  const room = expand(was, 6);
  const met = d.items.some(b => overlaps(room, b)) || d.pins.some(p => overlaps(room, p)) ||
    d.links.some(w => (w.labelBox && overlaps(room, w.labelBox)) || w.points.some((q, i) => i > 0 && enters(segment(w.points[i - 1]!, q), room)));
  return { ...d, canvas, ...(met || !holds(canvas, was) ? {} : { titleBox: was }) };
}

