import { frameEnds } from '../attachment.js';
import { seatLinks, type SeatStrategy } from './block-chords.js';
import { approach, visibleRuns } from './clearance.js';
import { outward } from './crossing.js';
import { graphWork, keepsClearance } from './detour.js';
import { detourGraph, pointTolerance, routeLength, shortEdge } from './detour-graph.js';
import { detourScene, withinSceneLimit } from './detour-scene.js';
import { parallels } from './direct-lines.js';
import { defects, ends as endShapes } from './end-shape.js';
import { compose, crossingSine, enters, finishDrawing, isBend, sizeUnit } from './evaluate.js';
import { finalLabels } from './final-labels.js';
import { foreignPairs } from './foreign-turn.js';
import { lanePitch, laneStep } from './lanes.js';
import { alignLinkLabels, keepsLabelBorders } from './link-labels.js';
import { center, seatedName } from './place.js';
import { keepsPreferences } from './preferences.js';
import type { Candidate } from './ranking.js';
import { expand } from './routing/labels.js';
import { clearance } from './strokes.js';
import { exitBox, isDot, leadTurn, outerEdge, outerMidpoint, visiblePath, visibleTerminal } from './terminal.js';
import type { Body, Drawing, Face, Network, Point, Rect, Terminal, Wire } from './types.js';

/** Straight lines at the ends on a frame (ADR-0033): the `port-lines` revision.
 *
 * A shared port on a frame holds several links on each side, and an end can leave inward. The chord of a node link
 * (`direct-lines.ts`) has no lane for the first and no direction for the second, so these links stayed combs. Here each
 * link keeps its own lane on the edge of the box (`lanes.ts`), in the order of the directions to the partners, and runs
 * straight from there where the way is free. A link without a free way takes one square turn, its present route, or, in
 * the pass on the leader, the shortest route of the detour search.
 *
 * The side of the other end comes from the seat rule of direct lines (`seatLinks`): this pass has no seat rule of its
 * own. Each copy is a whole drawing. It replaces the drawing only when it passes every check, costs less and keeps every
 * guard of `check`. The pass does not move a link at a shared port of a node, but another candidate can win with the straight
 * lines, so the drawing of that port can change. A sheet with no end on a frame has no link for this pass. */

const opposite = { N: 'S', S: 'N', E: 'W', W: 'E' } as const;
const normals = { N: { x: 0, y: -1 }, S: { x: 0, y: 1 }, W: { x: -1, y: 0 }, E: { x: 1, y: 0 } } as const;

/** The sides that the seat rule tries for the other ends, in a fixed order (R3): the present ones, then the sides that
 * face the port. A link alone also tries the two other sides, since the way over the back of its node can be the free one. */
const facing: readonly SeatStrategy[] = ['fixed', 'near', 'x', 'y'];
const anySide: readonly SeatStrategy[] = [...facing, '-x', '-y'];
/** How a link without a free line is drawn: `keep` its present route, `level` the small steps of that route, take the
 * `short`est route, or a route in the `lanes` between the bodies. */
type Way = 'keep' | 'level' | 'short' | 'lanes';
/** The ways of each mode: one attempt with all links keeps the other routes, and only the leader gets the detour search. */
const waysOf: Record<'joint' | 'ports' | 'bent', readonly Way[]> = { joint: ['keep'], ports: ['keep', 'level'], bent: ['keep', 'level', 'short', 'lanes'] };
/** A step between two parallel runs shorter than this, in px, is no turn that the way asks for: two lanes of a port. */
const smallStep = 2 * lanePitch;
/** Edges that the detour search may test for one link in one copy (R4). Half of `routeProbes`: a link has up to twelve copies here. */
const probeLimit = 100_000;
/** The sine of the angle below which two runs are parallel, or square to each other. No unit: 0.0016 px over a step of 16 px.
 * The slots and lanes of a drawing carry rounding errors of up to `pointTolerance` at each end of a run. */
const angleTolerance = 1e-4;
/** Two costs this near are one cost: the same drawing summed in another order. In units of `Metrics.cost`. */
const costTie = 1e-9;
/** How many candidates of one search family get the pass port by port. As the shortlist of `refineCandidates`. */
export const portShortlist = 6;

export interface PortLineWork {
  /** Candidates that the pass started on. */
  drawings: number;
  /** Whole-drawing checks. At most 4 for each start of `joint`, and `portLineBound` for each other start. */
  checked: number;
  changed: number;
  /** Runs of the detour search, and the edges that they tested. */
  searches: number;
  probes: number;
  /** Runs that stopped at their limit of edges (`probeLimit`) or of scans, so a shorter route can exist. */
  probeStops: number;
  scanStops: number;
  /** Passes that reached their limit of exchanges with a pair of links left that crosses. */
  exchangeStops: number;
}
export const portLineWork = (): PortLineWork => ({ drawings: 0, checked: 0, changed: 0, searches: 0, probes: 0, probeStops: 0, scanStops: 0, exchangeStops: 0 });

/** The most whole-drawing checks of one pass with `links` links at `ports` ports (R4): the joint attempt and one attempt for
 * each port try four seats, a link alone tries six, each with `ways` ways, each port tries one other order of its lanes, and
 * at most `links` exchanges of two lanes run. */
export const portLineBound = (links: number, ports: number, mode: 'ports' | 'bent') =>
  ((1 + ports) * facing.length + links * anySide.length) * waysOf[mode].length + (mode === 'bent' ? ports : 0) + links;

const pinsOf = (d: Pick<Drawing, 'pins'>) => new Map(d.pins.map(p => [p.id, p]));

/** The links of this pass, in network order (the content rank of the solver, R3): an end on a frame, two different
 * ports, and no shared port of a node. Without `labels`, a link with a label waits for the leader, with its parallel links. */
export function portLinks(net: Network, d: Drawing, labels = true): string[] {
  const ends = frameEnds(d.items), pins = pinsOf(d);
  const all = net.links.filter(w => {
    const pair = [pins.get(w.from)!, pins.get(w.to)!];
    return w.from !== w.to && pair.some(ends.onFrame) && pair.every(p => ends.onFrame(p) || !p.fan);
  });
  const waits = new Set(labels ? [] : all.filter(w => w.label).map(w => w.id));
  if (waits.size) for (const set of parallelSets(d, all.map(w => w.id))) if (set.some(id => waits.has(id))) for (const id of set) waits.add(id);
  return all.filter(w => !waits.has(w.id)).map(w => w.id);
}
/** The sets of two or more of the links `ids` between the same two owners and through the same ports on frames. They
 * change as one, as in direct lines: a half straight set reads as two kinds of link. Links from one node to two ports of
 * one group are two kinds of link already, so each port has its own set. The links between two ports of one group are
 * a set too. Direct lines has no set for one owner (`parallels`), because it has no chord from a node to itself; the
 * links of this pass have two different ports (`portLinks`), so a link from a port to itself is in no set. */
const parallelSets = (d: Drawing, ids: readonly string[]) => {
  const own = new Set(ids), ends = frameEnds(d.items), pins = pinsOf(d), links = new Map(d.links.map(w => [w.id, w]));
  const framed = (w: Wire) => [w.from, w.to].filter(p => ends.onFrame(pins.get(p)!)).sort();
  const within = d.links.filter(w => own.has(w.id) && pins.get(w.from)!.owner === pins.get(w.to)!.owner && framed(w).length === 2).map(w => w.id);
  return [...parallels(d).values(), within].flatMap(set => {
    const ports = new Map<string, string[]>();
    for (const id of set) if (own.has(id)) {
      const key = JSON.stringify(framed(links.get(id)!));
      if (!ports.has(key)) ports.set(key, []);
      ports.get(key)!.push(id);
    }
    return [...ports.values()];
  }).filter(set => set.length > 1);
};

/** The turns of a wire that a reader sees: the turn from the centre of a port to a lane stands inside its box. */
export function visibleBends(pins: ReadonlyMap<string, Terminal>, w: Wire) {
  const p = visiblePath(w.points, visibleTerminal(pins.get(w.from)!), visibleTerminal(pins.get(w.to)!), w);
  return p.filter((q, i) => i > 1 && isBend(p[i - 2]!, p[i - 1]!, q)).length;
}

/** Whether no moved wire runs beside another wire for longer than before, below the clearance of two strokes
 * (`approach`). The wires of one port count too: their lanes stand side by side, so two near directions would merge. */
export function keepsApart(before: Drawing, after: Drawing, moved: ReadonlySet<string>) {
  const runsOf = (d: Drawing) => {
    const pins = pinsOf(d);
    return new Map(d.links.map(w => [w.id, visibleRuns(w, pins.get(w.from), pins.get(w.to))]));
  };
  const old = runsOf(before), now = runsOf(after);
  const longest = (runs: typeof old, a: string, b: string) => {
    let length = 0;
    for (const s of runs.get(a)!) for (const t of runs.get(b)!) length = Math.max(length, approach(s, t)?.length ?? 0);
    return length;
  };
  for (const id of moved) for (const other of now.keys()) {
    if (other === id) continue;
    const near = longest(now, id, other);
    if (near && near > longest(old, id, other) + pointTolerance) return false;
  }
  return true;
}

/** How a link leaves the painted name of one of its ends, read as the exports paint it (`visiblePath`): how far its line runs
 * `along` the outline of the name, where nobody can tell it from the box, and the length of its `lead`, from the name to
 * the first turn. */
function leaves(w: Wire, pins: ReadonlyMap<string, Terminal>, end: 'from' | 'to') {
  const box = visibleTerminal(pins.get(w[end])!), path = visiblePath(w.points, visibleTerminal(pins.get(w.from)!), visibleTerminal(pins.get(w.to)!), w);
  if (isDot(box)) return { along: 0, lead: Infinity };
  let along = 0;
  for (const [i, b] of path.entries()) if (i) for (const [x, y, w, h] of [['x', 'y', 'w', 'h'], ['y', 'x', 'h', 'w']] as const) {
    const a = path[i - 1]!;
    if (![box[x], box[x] + box[w]].some(edge => Math.abs(a[x] - edge) <= pointTolerance && Math.abs(b[x] - edge) <= pointTolerance)) continue;
    along += Math.max(0, Math.min(Math.max(a[y], b[y]), box[y] + box[h]) - Math.max(Math.min(a[y], b[y]), box[y]));
  }
  const turn = leadTurn(end === 'from' ? path : path.reverse());
  return { along, lead: turn ? Math.hypot(turn[1].x - turn[0].x, turn[1].y - turn[0].y) : Infinity };
}
const repeats = (w: Wire) => w.points.filter((p, i) => i > 0 && shortEdge(p, w.points[i - 1]!)).length;
/** Whether the new route of a link leaves both ends clear: no longer run along the outline of a name, no lead shorter than a
 * lane pitch, and no repeated point, which the count of bends would misread. What the old route had can stay. */
function leavesClear(old: Wire, was: ReadonlyMap<string, Terminal>, now: Wire, pins: ReadonlyMap<string, Terminal>) {
  return repeats(now) <= repeats(old) && (['from', 'to'] as const).every(end => {
    const a = leaves(old, was, end), b = leaves(now, pins, end);
    return b.along <= a.along + pointTolerance && b.lead >= Math.min(a.lead, lanePitch) - pointTolerance;
  });
}

/** Both port lines and later slides keep the painted leads, hairpins and hooks of each moved wire. */
export function keepsPortExits(old: Wire, was: ReadonlyMap<string, Terminal>, now: Wire, pins: ReadonlyMap<string, Terminal>) {
  const hooks = (at: typeof pins, w: Wire) => {
    const shape = endShapes(w, at.get(w.from)!, at.get(w.to)!);
    return shape ? defects(shape) : 0;
  };
  return leavesClear(old, was, now, pins) && hooks(pins, now) <= hooks(was, old);
}

/** One end of a link in a copy: where the visible line starts, and the side to which it leaves. `lane`: the start is a
 * lane on the edge of a shared port, not the centre of the pin. */
interface Exit { pin: Terminal; side: Face; at: Point; lane: boolean }
const start = (e: Exit) => e.lane ? [center(e.pin), e.at] : [e.at];
/** The exit of a link that runs from it to `next`. A shared port gives each link a lane. The one link of a side starts at the
 * centre, but when that line would leave the painted name through another edge, it starts at the middle of the edge that it
 * leaves to, as a lane does. The end correction gives the same place to a port of a node (`outerMidpoint`). */
function settled(e: Exit, next: Point, framed: boolean): Exit {
  if (e.lane || !framed || isDot(e.pin)) return e;
  const pin = { ...e.pin, side: e.side }, { point } = exitBox([e.at, next], visibleTerminal(pin)), edge = outerEdge(pin);
  return Math.abs(point[edge.normal] - edge.depth) <= pointTolerance ? e : { ...e, at: outerMidpoint(pin), lane: true };
}

/** A straight link following a slide of one end. Shared lanes move only with both
 * ends. On a frame, keep the same direction and long-name exit rule as port lines. */
export function followingChord(a: Terminal, b: Terminal, ends: ReturnType<typeof frameEnds>) {
  if (a.fan || b.fan) return;
  const exit = (pin: Terminal, far: Terminal) => {
    const side = ends.inward(pin, far) ? opposite[pin.side] : pin.side;
    return settled({ pin, side, at: center(pin), lane: false }, center(far), ends.onFrame(pin));
  };
  const from = exit(a, b), to = exit(b, a);
  if (!outward({ ...a, side: from.side }, from.at, to.at) || !outward({ ...b, side: to.side }, to.at, from.at)) return;
  return [...start(from), ...start(to).reverse()];
}

/** The order of the lanes of one side: by the directions to the partners (`bearing`), by the directions in which the links
 * leave now (`departure`), or the present lanes with an exchange at the port `swap` between the two links that move. */
type Lanes = 'bearing' | 'departure' | { swap: string };
const from = (w: Pick<Wire, 'from' | 'points'>, pin: string) => w.from === pin ? w.points : [...w.points].reverse();

/** Where each end on a frame leaves its port in a copy. The links of one side of a port stand in the order of their
 * directions from its centre: to the partner, or, with `departure`, to the first point of the present route, for a link
 * that goes round something. Last tie-break: network order. When a link of the side is not in `moved`, all keep their lanes,
 * and `swap` gives each of the two moved links the lane of the other at that port. */
function exits(net: Network, seats: ReadonlyMap<string, Terminal>, old: ReadonlyMap<string, Wire>, ends: ReturnType<typeof frameEnds>,
  moved: ReadonlySet<string>, lanes: Lanes) {
  const banks = new Map<string, { pin: Terminal; side: Face; links: { id: string; far: Terminal }[] }>(), found = new Map<string, Exit>();
  for (const w of net.links) for (const [p, q] of [[w.from, w.to], [w.to, w.from]] as const) {
    const pin = seats.get(p)!, far = seats.get(q)!;
    if (!ends.onFrame(pin)) continue;
    const side = ends.inward(pin, far) ? opposite[pin.side] : pin.side, key = p + '\u0000' + side;
    if (!banks.has(key)) banks.set(key, { pin, side, links: [] });
    banks.get(key)!.links.push({ id: w.id, far });
  }
  for (const { pin, side, links } of banks.values()) {
    const c = center(pin), n = normals[side], row = n.x === 0;
    const angle = ({ id, far }: { id: string; far: Terminal }) => {
      const route = from(old.get(id)!, pin.id), p = lanes === 'departure' ? route[2] ?? route[1]! : center(far);
      return Math.atan2(row ? p.x - c.x : p.y - c.y, (p.x - c.x) * n.x + (p.y - c.y) * n.y);
    };
    const whole = typeof lanes === 'string' && links.every(l => moved.has(l.id)), step = laneStep(row ? pin.w : pin.h, links.length);
    const order = whole ? links.map((l, i) => ({ l, i, a: angle(l) })).sort((p, q) => p.a - q.a || p.i - q.i).map(({ l }) => l) : links;
    const pair = typeof lanes === 'object' && lanes.swap === pin.id ? links.map(l => l.id).filter(id => moved.has(id)) : [];
    const laneOf = (id: string) => pair.length === 2 && pair.includes(id) ? pair.find(other => other !== id)! : id;
    order.forEach(({ id }, m) => {
      const along = (m - (links.length - 1) / 2) * step;
      const at = links.length === 1 ? c : !whole ? exitBox(from(old.get(laneOf(id))!, pin.id), pin).point
        : { x: c.x + n.x * pin.w / 2 + (row ? along : 0), y: c.y + n.y * pin.h / 2 + (row ? 0 : along) };
      found.set(id + '\u0000' + pin.id, { pin, side, at, lane: links.length > 1 });
    });
  }
  return (pin: Terminal, id: string): Exit => found.get(id + '\u0000' + pin.id) ?? { pin, side: pin.side, at: center(pin), lane: false };
}

/** The present route `points` from the lane of `e`: a square first run moves with the lane, a slanted one turns about its
 * next point. Undefined when the end moved, or when the next run cannot follow. */
function slide(points: Point[], e: Exit): Point[] | undefined {
  if (!shortEdge(points[0]!, center(e.pin))) return;
  if (!e.lane) return points;
  const at = exitBox(points, e.pin).point, [first, lane, next, after] = points;
  if (shortEdge(at, e.at)) return points;
  if (!next || !after || !shortEdge(lane!, at)) return;
  const [along, across] = normals[e.side].x === 0 ? ['x', 'y'] as const : ['y', 'x'] as const;
  if (Math.abs(next[along] - lane![along]) > pointTolerance) return [first!, e.at, ...points.slice(2)];
  if (points.length < 5 || Math.abs(after[across] - next[across]) > pointTolerance) return;
  const turn = { ...next, [along]: e.at[along] };
  // The lane is now level with the next run: no step is left between them.
  return [first!, e.at, ...(shortEdge(turn, after) ? points.slice(4) : [turn, ...points.slice(3)])];
}

/** `points` without its small steps: of the two parallel runs beside a step, the shorter one that can move takes the line of
 * the other. The run outside it takes up the step: it keeps its direction and stays at least a lane pitch long, or gets
 * longer. If not, a link would turn at its lane and run along its own box. A run at an end stays (`first` and `last` are
 * the indexes of the two exits). `hidden`: how much of the run at each exit stands under the painted name. Each round
 * removes two points. */
export function level(points: readonly Point[], first: number, last: number, hidden: readonly [number, number] = [0, 0]): Point[] {
  const p = [...points];
  const run = (i: number) => ({ x: p[i + 1]!.x - p[i]!.x, y: p[i + 1]!.y - p[i]!.y });
  const size = (i: number) => { const { x, y } = run(i); return Math.hypot(x, y); };
  const straight = (i: number, j: number) => { const a = run(i), b = run(j); return Math.abs(a.x * b.y - a.y * b.x) <= angleTolerance * size(i) * size(j); };
  const square = (i: number, j: number) => { const a = run(i), b = run(j); return Math.abs(a.x * b.x + a.y * b.y) <= angleTolerance * size(i) * size(j); };
  for (let i = first + 1; i + 2 <= last; i++) {
    if (size(i) >= smallStep || !square(i - 1, i) || !straight(i - 1, i + 1)) continue;
    const step = run(i), a = run(i - 1), c = run(i + 1);
    if (a.x * c.x + a.y * c.y <= 0) continue;
    const takes = (j: number) => {
      if (!straight(j, i)) return false;
      const { x, y } = run(j), under = (j === first ? hidden[0] : 0) + (j === last - 1 ? hidden[1] : 0);
      const length = Math.hypot(x + step.x, y + step.y) - under;
      return x * (x + step.x) + y * (y + step.y) > 0 && length >= Math.min(size(j) - under, lanePitch);
    };
    const before = i - 1 > first && takes(i - 2), after = i + 2 < last && takes(i + 2);
    if (!before && !after) continue;
    if (before && (!after || size(i - 1) <= size(i + 1))) p[i - 1] = { x: p[i - 1]!.x + step.x, y: p[i - 1]!.y + step.y };
    else p[i + 2] = { x: p[i + 2]!.x - step.x, y: p[i + 2]!.y - step.y };
    p.splice(i, 2);
    last -= 2;
    i = first;
  }
  return p;
}

/** Whether the line through `points` keeps the clearance of a new chord (`blocked`, direct-lines.ts) from every body, name,
 * label and port that it does not end on. */
function screen(d: Drawing, moved: ReadonlySet<string>) {
  const solids: { r: Rect; owner?: string }[] = d.items.map(b => b.kind === 'group' ? { r: expand(b.titleBox, clearance) } : { r: expand(b, clearance), owner: b.id });
  if (d.titleBox) solids.push({ r: expand(d.titleBox, clearance) });
  for (const w of d.links) if (w.labelBox && !moved.has(w.id)) solids.push({ r: expand(w.labelBox, clearance) });
  return (a: Exit, b: Exit, points: readonly Point[]) => points.slice(1).every((q, i) => {
    const p = points[i]!, run = { a: p, b: q, minX: Math.min(p.x, q.x), maxX: Math.max(p.x, q.x), minY: Math.min(p.y, q.y), maxY: Math.max(p.y, q.y) };
    const own = (owner?: string) => owner !== undefined && ((i === 0 && owner === a.pin.owner) || (i === points.length - 2 && owner === b.pin.owner));
    return !solids.some(({ r, owner }) => !own(owner) && enters(run, r)) &&
      !d.pins.some(t => t.id !== a.pin.id && t.id !== b.pin.id && enters(run, t.owner === a.pin.owner || t.owner === b.pin.owner ? t : expand(t, clearance)));
  });
}

/** The route of the detour search between two exits. A port on a frame is a small node for it: the box is an obstacle, and
 * the link starts at its lane on the edge. `d` holds the seats, and only the wires that the route must respect. */
function around(net: Network, d: Drawing, w: Wire, a: Exit, b: Exit, unit: number, way: 'short' | 'lanes', work: PortLineWork): Point[] | undefined {
  const items = [...d.items], pins = d.pins.filter(p => p.id !== a.pin.id && p.id !== b.pin.id), owners = new Map(d.items.map(t => [t.id, t]));
  const wire: Wire = { ...w, points: [a.at, ...w.points.slice(a.lane ? 2 : 1, b.lane ? -2 : -1), b.at] };
  delete wire.labelBox;
  delete wire.labelSegment;
  for (const [end, e] of [['from', a], ['to', b]] as const) {
    const owner = owners.get(e.pin.owner)!;
    // The search moves an unnamed end over the sides of its node. The seat rule has decided them, so a pin here is named.
    const pin: Terminal = { ...e.pin, side: e.side, kind: 'named' };
    if (owner.kind === 'group') {
      const { x, y, w: width, h } = e.pin, id = '\u0000' + end;
      const box: Body = { ...owner, id, kind: 'node', x, y, w: width, h, titleBox: { x, y, w: 0, h: 0 } };
      delete box.parent;
      items.push(box);
      Object.assign(pin, { id, owner: id }, e.lane ? { ...e.at, w: 0, h: 0 } : {});
      delete pin.fan;
      wire[end] = id;
    }
    pins.push(pin);
  }
  const scene = { ...d, items, pins, links: [...d.links.filter(l => l.id !== w.id), wire] };
  const search = detourGraph(scene, wire, unit, detourScene(scene, net));
  if (!search) return;
  const budget = graphWork(probeLimit), route = search(budget, routeLength(w), way === 'lanes');
  work.searches++;
  work.probes += budget.probes;
  if (budget.exhausted) work.probeStops++;
  if (budget.scanExhausted) work.scanStops++;
  return route?.points;
}

/** The pass on one drawing. `joint`: only the attempt with every link at once, for each candidate of a search. Else also
 * port by port and link by link, and with `bent` the detour search and the labelled links, for the leader. */
export function portLines(net: Network, base: Candidate, work: PortLineWork, mode: 'joint' | 'ports' | 'bent'): Candidate | undefined {
  const bent = mode === 'bent', all = withinSceneLimit(base.drawing) ? portLinks(net, base.drawing, bent) : [];
  const ends = frameEnds(base.drawing.items), cables = new Map(net.links.map(w => [w.id, w])), unit = sizeUnit(net), align = finalLabels(net);
  const companions = parallelSets(base.drawing, all);
  let best = base;
  const turning = (ids: readonly string[]) => {
    const pins = pinsOf(best.drawing), links = new Map(best.drawing.links.map(w => [w.id, w]));
    return ids.some(id => visibleBends(pins, links.get(id)!) > 0);
  };
  const ports = new Map<string, string[]>(), at = pinsOf(base.drawing);
  for (const id of all) for (const p of [cables.get(id)!.from, cables.get(id)!.to]) if (ends.onFrame(at.get(p)!)) {
    if (!ports.has(p)) ports.set(p, []);
    ports.get(p)!.push(id);
  }
  const cross = (a: string, b: string) => {
    const [p, q] = [a, b].map(id => best.drawing.links.find(w => w.id === id)!.points);
    return p!.some((v, i) => i > 0 && q!.some((t, j) => j > 0 && !!crossingSine(p![i - 1]!, v, q![j - 1]!, t)));
  };
  /** The pairs of links of each port, in network order (R3). */
  const pairs = mode === 'joint' ? [] : [...ports].flatMap(([port, ids]) => ids.flatMap((b, i) => ids.slice(0, i).map(a => [port, a, b] as const)));
  const turns = turning(all);
  if (!turns && !pairs.some(([, a, b]) => cross(a, b))) return;
  work.drawings++;

  /** A copy of the leader with new seats, lanes and routes for `ids`. Undefined when it cannot be drawn, or when `seen`
   * holds the same seats: two strategies often give one seat. */
  function route(ids: readonly string[], strategy: SeatStrategy, way: Way, lanes: Lanes, seen: Set<string>): Drawing | undefined {
    const d = best.drawing, moved = new Set(ids), old = new Map(d.links.map(w => [w.id, w]));
    const result = seatLinks(d, [...ids], moved, strategy, { net, outward: best.portOrientation === 'outward' });
    // A chord of two nodes that gave up its seat places its label in direct lines, not here.
    if (!result || [...result.released].some(id => old.get(id)!.label)) return;
    const was = pinsOf(d), pins = pinsOf(result.drawing);
    const seats = ids.map(id => [old.get(id)!.from, old.get(id)!.to].map(p => { const t = pins.get(p)!; return [t.side, t.x, t.y]; })).join();
    // `straight`: every link of these seats had a free way, so another way draws the same copy again.
    if (seen.has(way + seats) || seen.has('straight' + seats)) return;
    seen.add(way + seats);
    // The name of a node keeps clear of its ports on their new sides.
    const turned = new Set(result.drawing.pins.filter(p => p.side !== was.get(p.id)!.side).map(p => p.owner));
    const items = result.drawing.items.map(b => b.kind === 'node' && turned.has(b.id) ? { ...b, titleBox: seatedName(b, result.drawing.pins) } : b);
    const seated = { ...result.drawing, items }, clear = screen(seated, moved), exit = exits(net, pins, old, ends, moved, lanes);
    const done = new Map<string, Point[]>(), left: { w: Wire; a: Exit; b: Exit }[] = [];
    const framed = (e: Exit) => ends.onFrame(e.pin);
    const join = (a: Exit, middle: readonly Point[], b: Exit) =>
      [...start(settled(a, middle[0] ?? b.at, framed(a))), ...middle, ...start(settled(b, middle.at(-1) ?? a.at, framed(b))).reverse()];
    const open = (a: Exit, b: Exit, middle: readonly Point[]) => {
      const from = settled(a, middle[0] ?? b.at, framed(a)).at, to = settled(b, middle.at(-1) ?? a.at, framed(b)).at, points = [from, ...middle, to];
      return outward({ ...a.pin, side: a.side }, from, points[1]!) && outward({ ...b.pin, side: b.side }, to, points.at(-2)!) && clear(a, b, points);
    };
    const all = ids.map(id => { const w = old.get(id)!; return { w, a: exit(pins.get(w.from)!, id), b: exit(pins.get(w.to)!, id) }; });
    const straight = new Set(all.filter(({ a, b }) => open(a, b, [])).map(({ w }) => w.id));
    // Parallel links become chords together or not at all.
    for (const set of companions) if (!set.every(id => straight.has(id))) for (const id of set) straight.delete(id);
    for (const { w, a, b } of all) {
      const row = normals[a.side].x === 0, corner = row ? { x: a.at.x, y: b.at.y } : { x: b.at.x, y: a.at.y };
      if (straight.has(w.id)) done.set(w.id, join(a, [], b));
      else if (row !== (normals[b.side].x === 0) && open(a, b, [corner])) done.set(w.id, join(a, [corner], b));
      else left.push({ w, a, b });
    }
    if (!left.length) seen.add('straight' + seats);
    for (const { w, a, b } of left) {
      let points: Point[] | undefined;
      if (way === 'keep' || way === 'level') {
        const same = [w.from, w.to].every(p => pins.get(p)!.side === was.get(p)!.side);
        const half = same ? slide(w.points, a) : undefined;
        points = half && slide([...half].reverse(), b)?.reverse();
        if (points && way === 'level') {
          // A lane stands on the edge of its box, so nothing of its run is hidden.
          const under = (e: Exit, path: readonly Point[]) => {
            if (e.lane || isDot(e.pin)) return 0;
            const { point } = exitBox(path, visibleTerminal(e.pin));
            return Math.hypot(point.x - path[0]!.x, point.y - path[0]!.y);
          };
          points = level(points, a.lane ? 1 : 0, points.length - (b.lane ? 2 : 1), [under(a, points), under(b, [...points].reverse())]);
        }
      } else {
        // The links that still wait for a route do not close the way.
        const waits = new Set(left.filter(l => l.w !== w && !done.has(l.w.id)).map(l => l.w.id));
        const links = seated.links.filter(l => !waits.has(l.id)).map(l => ({ ...l, points: done.get(l.id) ?? l.points }));
        const found = around(net, { ...seated, links }, w, a, b, unit, way, work);
        points = found && join(a, found.slice(1, -1), b);
      }
      if (!points) return;
      done.set(w.id, points);
    }
    const links = seated.links.map(w => {
      const copy = { ...w, points: done.get(w.id) ?? w.points };
      delete copy.trace;
      return copy;
    });
    const hints = new Map(links.map(w => [w.id, w.labelBox]));
    const drawn = alignLinkLabels(compose(net, { items, pins: seated.pins }, links), moved);
    // A label finds a place on the new route, or the copy is refused: the old place names nothing now.
    if (drawn.links.some(w => moved.has(w.id) && w.labelBox && w.labelBox === hints.get(w.id))) return;
    return { ...drawn, ...compose(net, { items, pins: seated.pins }, drawn.links) };
  }

  /** The guards past the cost, which must stay below `limit`: no measure that hides a line gets worse, whatever the bends save. */
  function check(drawing: Drawing, limit: number): Candidate | undefined {
    const d = best.drawing, now = new Map(drawing.links.map(w => [w.id, w]));
    const moved = d.links.filter(w => JSON.stringify(now.get(w.id)!.points) !== JSON.stringify(w.points));
    if (!moved.length) return;
    work.checked++;
    const { errors, metrics: m } = finishDrawing(net, drawing), b = best.metrics;
    if (errors.length || m.cost >= limit - costTie || m.shallowCrossings > b.shallowCrossings || m.crowdedBends > b.crowdedBends) return;
    if (!keepsPreferences(net, d, drawing) || foreignPairs(drawing) > foreignPairs(d)) return;
    const was = pinsOf(d), pins = pinsOf(drawing), ids = new Set(moved.map(w => w.id));
    // The detour search can still find a free line for one of a parallel set.
    for (const set of companions) if (set.some(id => ids.has(id))) {
      const straight = (links: ReadonlyMap<string, Wire>, at: typeof pins) => set.filter(id => !visibleBends(at, links.get(id)!)).length;
      const count = straight(now, pins);
      if (count < set.length && count > straight(new Map(d.links.map(w => [w.id, w])), was)) return;
    }
    if (moved.some(w => !keepsPortExits(w, was, now.get(w.id)!, pins)) || !keepsApart(d, drawing, ids)) return;
    if (!keepsClearance(d, drawing, moved, undefined, w => visibleBends(pins, w) > 0)) return;
    if (drawing.links.some(w => w.labelBox) && !keepsLabelBorders(align(d), align(drawing))) return;
    const next: Candidate = { ...best, drawing, metrics: m, selectionCost: m.cost };
    delete next.stabilityCost;
    delete next.alsoFoundBy;
    return next;
  }

  /** Try each seat and each way for `ids`. The least cost wins; on a tie the first in the fixed order. */
  function attempt(ids: readonly string[], seats: readonly SeatStrategy[], lanes: Lanes = 'bearing') {
    const seen = new Set<string>();
    let winner: Candidate | undefined;
    for (const way of lanes !== 'bearing' ? waysOf.joint : waysOf[mode]) for (const strategy of seats) {
      const drawing = route(ids, strategy, way, lanes, seen), next = drawing && check(drawing, winner?.metrics.cost ?? best.metrics.cost);
      if (next) winner = next;
    }
    if (winner) best = winner;
  }

  if (turns) attempt(all, facing);
  if (mode !== 'joint') {
    for (const ids of ports.values()) if (ids.length < all.length && turning(ids)) attempt(ids, facing);
    // Then each link that still turns, with its parallel links.
    const single = new Set(all.filter(id => !companions.some(set => set.includes(id))));
    for (const id of all) {
      const unit = single.has(id) ? [id] : companions.find(set => set[0] === id);
      if (unit && turning(unit)) attempt(unit, anySide);
    }
    // A link that goes round something can leave on the other side of its neighbour: give the lanes the order in which they leave.
    if (bent) for (const ids of ports.values()) if (ids.length > 1) attempt(ids, ['fixed'], 'departure');
    // A side with a link that does not move keeps its lanes, so two links that move can cross in front of the port.
    let left = all.length;
    for (const [port, a, b] of pairs) if (cross(a, b)) {
      if (!left--) {
        work.exchangeStops++;
        break;
      }
      attempt([a, b], ['fixed'], { swap: port });
    }
  }
  if (best === base) return;
  work.changed++;
  const revisions = base.revisions ?? [];
  return { ...best, revisions: revisions.at(-1) === 'port-lines' ? revisions : [...revisions, 'port-lines'] };
}

/** The pass on the drawings of one search family, before any ranking, so that the ranking compares placements with their
 * straight lines. Each drawing gets the joint attempt, and the best `portShortlist` ones after it the pass port by port.
 * The order of equal costs is the order of the proposals. A list of its own (the starts with the pull, `search.ts`) gets
 * the pass apart, with its own shortlist, so that it takes no place of another list. */
export function straightenPorts(net: Network, candidates: readonly Candidate[], work: PortLineWork) {
  const apply = (list: readonly Candidate[], mode: 'joint' | 'ports') => {
    for (const c of list) {
      const next = portLines(net, c, work, mode);
      if (next) Object.assign(c, next);
    }
  };
  apply(candidates, 'joint');
  apply([...candidates].sort((a, b) => a.metrics.cost - b.metrics.cost).slice(0, portShortlist), 'ports');
}
