import { frameEnds } from '../../attachment.js';
import { labelSpot } from '../angular.js';
import { enters } from '../box.js';
import { chordHalos } from '../direct-lines.js';
import { separation } from '../frames.js';
import { routeLength } from '../detour-graph.js';
import { detourScene } from '../detour-scene.js';
import { correctEndExits } from '../end-exit.js';
import { compose, evaluate, extendTraces, sizeUnit, type Metrics } from '../evaluate.js';
import { alignLinkLabels } from '../link-labels.js';
import { center, seatedOutward } from '../place.js';
import { expand, overlaps } from '../routing/labels.js';
import { keepPrevious, type Kept } from './keep.js';
import { matchPrevious } from './match.js';
import { describe, IncrementalLayoutError, type IncrementalReport, type LinkCause } from './report.js';
import { inLine, seatOptions, segment, type Aim } from './seats.js';
import { apply, GAPS, hold, holds, hull, meets, membersOf, outline, pinsOf, type Stage } from './stage.js';
import { lineFault, seatUnit, spotsFor, unitOf, violation, type Far, type Unit } from './units.js';
import { drawWire, labelRoom, type WireWork } from './wires.js';
import type { Candidate } from '../ranking.js';
import type { Body, Drawing, Network, Pin, Terminal, Wire } from '../types.js';

export { IncrementalLayoutError, type IncrementalReport } from './report.js';

/** The complete drawings that one edit can try, and the places of one new object among them (R4). */
const PROPOSALS = 48;
const SPOTS = 6;
/** The seats of one port that the search tries. */
const SEATS = 4;
/** The price of one untidy place, in units of the cost of a drawing: about one crossing on a sheet of ten links. */
const UNTIDY = 0.4;
/** The search starts no other drawing after this many checked runs (`WireWork.scans`): some seconds of work. */
const SCANS = 5_000_000;

/** One choice for each open question of an edit: the place and the port variant of each new object, and the seat of each
 * free port. A missing entry is 0, the best by the estimate. */
type Choice = ReadonlyMap<string, number>;
interface Trial { drawing: Drawing; metrics: Metrics; obstructed: number; detours: number; astray: number; untidy: number; links: Map<string, LinkCause>; counts: Map<string, number> }
interface Refused { errors: string[]; counts: Map<string, number> }

/**
 * Draw an edited topology on the previous drawing (levels 0 and 1 of the design). Everything that the edit does not
 * touch stays in its old coordinates: nodes, frames, linked ports and wires. Removed objects leave their gap. A new
 * object takes free space near its neighbours, and a frame grows for it when no sibling has to move. An old link gets
 * another route only when a new object stands on it.
 *
 * The choices of an edit are few, so the search is a descent: it changes one choice, draws the whole sheet and keeps
 * the better drawing. Stage 5 (`evaluate`) checks each drawing in full. Fewer new routes of old links win first, then
 * fewer clear detours of the drawn links, then fewer new objects out of every row and column of their frame, then the
 * cost of the whole drawing with a small price for each untidy place (`untidyPlaces`). The cost alone would buy a
 * crossing with a roundabout, which direct lines never do, or with a node out of its row, which it does not measure. No
 * partial route and no estimate selects a result.
 */
export function layoutIncrement(net: Network, old: Drawing, released: ReadonlySet<string> = new Set()): { candidate: Candidate; report: IncrementalReport } {
  const match = matchPrevious(net, old), kept = keepPrevious(net, old, match, released);
  if (kept.refused.length) throw new IncrementalLayoutError(kept.refused);
  const roots = net.items.filter(b => !kept.stage.bodies.has(b.id) && (b.parent === undefined || kept.stage.bodies.has(b.parent)));
  const units = roots.map(root => unitOf(net, root)), unit = sizeUnit(net), outward = seatedOutward(old.pins);
  const work: IncrementalReport['work'] = { proposals: 0, refused: 0, wires: 0, scans: 0, exhausted: 0 }, reasons = new Set<string>();
  const wireWork: WireWork = { wires: 0, scans: 0, exhausted: 0 };

  function attempt(choice: Choice): Trial | Refused {
    work.proposals++;
    const counts = new Map<string, number>(), result = propose(net, old, kept, units, choice, counts, unit, outward, wireWork);
    if ('drawing' in result) return { ...result, counts };
    work.refused++;
    for (const error of result.errors) if (reasons.size < 20) reasons.add(error);
    return { ...result, counts };
  }
  const priceOf = (t: Trial) => t.metrics.cost + UNTIDY * t.untidy;
  /** Whether `a` is better: a valid drawing, then the order above. */
  const better = (a: Trial | Refused, b: Trial | Refused) => 'drawing' in a && (!('drawing' in b) ||
    (a.obstructed - b.obstructed || a.detours - b.detours || a.astray - b.astray || priceOf(a) - priceOf(b) + 1e-9) < 0);

  let choice: Choice = new Map(), best = attempt(choice);
  const tried = new Set<string>(['']);
  const keyOf = (c: Choice) => [...c].filter(([, n]) => n).sort(([a], [b]) => a < b ? -1 : 1).map(([k, n]) => k + '=' + n).join('|');
  for (let improved = true; improved;) {
    improved = false;
    // The questions in a fixed order: places, port variants, seats (the ids are sorted in the network).
    for (const [key, count] of best.counts) for (let n = 0; n < count; n++) {
      const next = new Map([...choice, [key, n]]), id = keyOf(next);
      if (tried.has(id) || work.proposals >= PROPOSALS || wireWork.scans >= SCANS) continue;
      tried.add(id);
      const trial = attempt(next);
      if (!better(trial, best)) continue;
      best = trial; choice = next; improved = true;
    }
  }
  if (!('drawing' in best)) throw new IncrementalLayoutError([...reasons]);
  work.wires = wireWork.wires; work.scans = wireWork.scans; work.exhausted = wireWork.exhausted;
  const { drawing, metrics, links } = best;
  const base: Candidate = { engine: 'general', variant: -1, strategy: 'incremental', drawing, metrics };
  const { candidate } = links.size ? correctEndExits(net, base, new Set(links.keys())) : { candidate: base };
  const report = describe(net, old, candidate.drawing, match, { links, ports: kept.ports }, kept.changed || units.length ? 1 : 0, work);
  return { candidate, report };
}

/** One complete drawing for a choice, or the reasons why there is none. */
function propose(net: Network, old: Drawing, kept: Kept, units: readonly Unit[], choice: Choice, counts: Map<string, number>, unit: number, outward: boolean,
  wireWork: WireWork): Omit<Trial, 'counts'> | { errors: string[] } {
  let stage = kept.stage;
  const picked = <T>(key: string, list: readonly T[]) => { counts.set(key, list.length); return list[Math.min(choice.get(key) ?? 0, list.length - 1)]; };
  const pins = new Map(net.pins.map(p => [p.id, p])), ends = frameEnds(net.items);
  const linksOf = new Map<string, { link: Network['links'][number]; other: Pin }[]>(net.pins.map(p => [p.id, []]));
  for (const link of net.links) { linksOf.get(link.from)!.push({ link, other: pins.get(link.to)! }); linksOf.get(link.to)!.push({ link, other: pins.get(link.from)! }); }
  /** The place of a port, or the middle of its owner while it has none. */
  const placeOf = (p: Pin) => { const at = stage.pins.get(p.id) ?? stage.bodies.get(p.owner); return at && center(at); };
  const farOf = (u: Unit): Far[] => { const own = new Set(u.pins.map(p => p.id)); return u.pins.flatMap(p => linksOf.get(p.id)!.flatMap(({ link, other }) => { const at = own.has(other.id) ? undefined : placeOf(other); return at ? [{ link, own: p.id, at }] : []; })); };

  const waiting = [...units], spots = new Map<string, ReturnType<typeof center>>();
  const variantOf = (u: Unit) => picked('variant ' + u.root.id, [[0, outward], [1, outward], [0, !outward]] as const)!;
  while (waiting.length) {
    // The object with the most links to standing objects first. Ties go by the order of the network, which is by id.
    const next = waiting.reduce((a, b) => farOf(b).length > farOf(a).length ? b : a), id = next.root.id, far = farOf(next);
    waiting.splice(waiting.indexOf(next), 1);
    const { spots: found, refused } = spotsFor(stage, next, far, unit, SPOTS, outward), spot = picked('place ' + id, found);
    const where = next.root.parent === undefined ? 'on the sheet' : 'in group ' + next.root.parent;
    if (!spot) return { errors: [`No free place for ${next.root.kind} ${id} ${where}: ${refused.slice(0, 3).join(', ') || 'no candidate'}`] };
    const [variant, turned] = variantOf(next), seats = seatUnit(net, next, far, spot.at, variant, turned);
    const seated = settle(stage, next, seats);
    if (typeof seated === 'string') return { errors: [`No free place for ${next.root.kind} ${id} ${where}: ${seated}`] };
    stage = seated;
    spots.set(id, spot.at);
  }

  const aimsOf = (p: Pin): Aim[] => linksOf.get(p.id)!.flatMap(({ other }) => { const at = placeOf(other); return at && other.id !== p.id ? [{ at, inward: ends.inward(p, other) }] : []; });
  // Linked ports first: an idle one takes the room that stays.
  const loose = [...kept.loose].sort((a, b) => Number(b.pin.active) - Number(a.pin.active));
  for (const { pin, old: was } of loose) {
    const body = stage.bodies.get(pin.owner)!, options = seatOptions(stage, body, pin, aimsOf(pin), unit, outward, was).slice(0, pin.active ? SEATS : 1);
    const option = pin.active ? picked('seat ' + pin.id, options) : options[0];
    if (!option) {
      const linked = pinsOf(stage, body.id).filter(p => p.active).map(p => p.id);
      return { errors: [`No free place for port ${pin.id} on ${body.kind} ${body.id}: no side has room, and the box cannot grow beside ${linked.length ? 'linked ports ' + linked.slice(0, 4).join(', ') : 'its neighbours'}`] };
    }
    stage = apply(apply(stage, option), { bodies: [], pins: [option.seat] });
  }
  for (const { pin } of loose) {
    const seat = stage.pins.get(pin.id)!, aims = aimsOf(pin), body = stage.bodies.get(pin.owner)!;
    const moved = pin.active && !pin.fan && !body.mesh && aims.length === 1 ? inLine(stage, body, seat, aims[0]!) : undefined;
    if (moved) stage = apply(stage, { bodies: [], pins: [moved] });
  }
  // The far ends of the new objects have their final places now.
  for (const u of units) {
    const [variant, turned] = variantOf(u), seated = settle(stage, u, seatUnit(net, u, farOf(u), spots.get(u.root.id)!, variant, turned));
    if (typeof seated !== 'string') stage = seated;
  }
  const missed = violation(stage);
  if (missed) return { errors: [missed] };
  return connect(net, old, kept, units, stage, unit, wireWork);
}

/** Put the seated boxes of a unit on the stage, with the frames that hold them. The size is final here, so the room is
 * checked again. */
function settle(stage: Stage, { root }: Unit, seats: { bodies: Body[]; pins: Terminal[] }): Stage | string {
  const ids = new Set(seats.bodies.map(b => b.id)), box = hull([...seats.bodies, ...seats.pins]), gap = GAPS.at(-1)!;
  const others: Stage = { ...stage, bodies: new Map([...stage.bodies].filter(([id]) => !ids.has(id))), pins: new Map([...stage.pins].filter(([, p]) => !ids.has(p.owner))) };
  const wall = meets(others, root.parent, box, gap);
  if (wall) return wall;
  const frames = hold(others, root.parent, box, gap);
  return typeof frames === 'string' ? frames : apply(apply(others, frames), seats);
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
function connect(net: Network, old: Drawing, kept: Kept, units: readonly Unit[], stage: Stage, unit: number, work: WireWork): Omit<Trial, 'counts'> | { errors: string[] } {
  const scene = { items: net.items.map(b => stage.bodies.get(b.id)!), pins: net.pins.map(p => stage.pins.get(p.id)!) };
  const ends = frameEnds(net.items), boxes = newBoxes(old, stage), links = new Map(kept.links), wires = new Map<string, Wire>();
  const former = new Map(old.links.map(w => [w.id, w]));
  let count = 0;
  for (const w of stage.wires) {
    if (!obstructed(w, stage, boxes, ends)) { wires.set(w.id, w); continue; }
    count++;
    links.set(w.id, 'obstructed');
  }
  const draw = (): Drawing => compose(net, scene, net.links.flatMap(l => wires.get(l.id) ?? []));
  // A label that changed its size, or whose place is taken, looks for a place beside the old route first.
  for (const link of net.links) {
    const w = wires.get(link.id);
    if (!w || !link.label || w.labelBox) continue;
    const d = draw(), others = { ...d, links: d.links.filter(l => l.id !== w.id) };
    const labelBox = labelSpot(link.label, w.points, labelRoom(others, detourScene(others), w.points));
    if (labelBox) wires.set(w.id, { ...w, labelBox }); else wires.delete(w.id);
    links.set(link.id, 'edited');
  }
  const place = new Map(scene.pins.map(p => [p.id, center(p)]));
  const reach = (l: Network['links'][number]) => { const a = place.get(l.from)!, b = place.get(l.to)!; return Math.hypot(a.x - b.x, a.y - b.y); };
  // Short links first: a long one has more ways round. Equal lengths go by the order of the network, which is by content.
  const missing = net.links.filter(l => !wires.has(l.id)).map((l, i) => ({ l, i })).sort((a, b) => reach(a.l) - reach(b.l) || a.i - b.i).map(({ l }) => l);
  const seedsOf = (l: Network['links'][number]) => {
    const w = former.get(l.id), a = place.get(l.from)!, b = place.get(l.to)!;
    if (!w) return [];
    const inner = w.points.slice(1, -1), near = Math.hypot(w.points[0]!.x - a.x, w.points[0]!.y - a.y) <= Math.hypot(w.points.at(-1)!.x - a.x, w.points.at(-1)!.y - a.y);
    return [[a, ...(near ? inner : inner.reverse()), b]];
  };
  const failed: string[] = [], spent = work.exhausted;
  // The second round gives each link one more search beside all the others.
  for (const round of [0, 1]) for (const link of missing) {
    const before = wires.get(link.id);
    if (round && missing.length < 2) break;
    wires.delete(link.id);
    const w = drawWire(draw(), link, unit, work, before ? [before.points] : seedsOf(link)) ?? before;
    if (w) wires.set(link.id, w);
    else if (round || missing.length < 2) failed.push(`No free route for link ${link.id} beside the links that stay${work.exhausted > spent ? ' within the search limit' : ''}`);
  }
  if (failed.length) return { errors: failed };
  const drawn = draw(), haloed: Drawing = { ...drawn, items: chordHalos(drawn) };
  const aligned = canvasOf(old, alignLinkLabels(haloed, new Set(links.keys())));
  // The colours are written in place, and the kept wires belong to every trial.
  const finished = { ...aligned, links: aligned.links.map(w => ({ ...w })) };
  extendTraces(net, finished, new Set(links.keys()));
  const { errors, metrics } = evaluate(net, finished);
  if (errors.length) return { errors };
  // One node is the jog that is never a detour (`excursionUnits` of the placement trial).
  const detours = finished.links.filter(w => links.has(w.id) && w.from !== w.to && routeLength(w) - reach(w) > unit).length;
  return { drawing: finished, metrics, obstructed: count, detours, ...untidyPlaces(old, stage, units), links };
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

/** The report of an input without an edit: the previous drawing itself is the result. */
export function unchanged(net: Network, drawing: Drawing): IncrementalReport {
  return describe(net, drawing, drawing, matchPrevious(net, drawing), { links: new Map(), ports: new Map() }, 0, { proposals: 0, refused: 0, wires: 0, scans: 0, exhausted: 0 });
}

/** The report of the ordinary layout that `allowFull` permits after an incremental one found no drawing. */
export function fullReport(net: Network, old: Drawing, next: Drawing, reasons: string[]): IncrementalReport {
  return describe(net, old, next, matchPrevious(net, old), { links: new Map(), ports: new Map() }, 'full', { proposals: 0, refused: 0, wires: 0, scans: 0, exhausted: 0 }, reasons);
}
