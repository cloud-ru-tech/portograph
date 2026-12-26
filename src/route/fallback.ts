/**
 * The fallback router: libavoid routes the `auto` links around the node boxes.
 * Optional local hand-layout routing worker (runtime/avoid-worker.mjs).
 * libavoid runs in a worker thread (`runtime/avoid-worker.mjs`) with a finite deadline: libavoid work is synchronous,
 * so only the end of a thread can stop it. The host gives all shapes, pins and endpoints.
 */
import { Worker } from 'node:worker_threads';
import type { Endpoint, InputDocument } from '../schema.js';
import type { Side } from '../layout-file/types.js';
import type { Box, Geometry } from '../geometry/types.js';
import type { RoutePoint } from './types.js';
import { endpointKey, endpointPort } from '../layout-file/ends.js';
import { framePortBoxes, portBox } from '../geometry/port-box.js';
import { segmentHitsBox } from '../geometry/label-check.js';
import { COLLISION_EPSILON } from '../geometry/rotated-box.js';
import { endKey, linkEnds } from './frame-pins.js';
import type { FramePin, LinkEnd } from './frame-pins.js';
import { autoFrameFaults } from './check-frame.js';
import { authoredLanes } from './fallback-lanes.js';
import type { PathInfo } from './validate.js';
import { withoutMidpoints } from '../auto/terminal.js';

/** libavoid `ConnDirFlags`. */
const DIRECTION: Record<Side, number> = { N: 1, S: 2, W: 4, E: 8 };
/** Distance between a node box and the routes that libavoid makes around it. */
const CLEARANCE = 8;
/** Pixel room for a directed pin to establish a visible run on leaving its name box. */
const PIN_LEAD = 5;
/** Pixel margin between a fallback route and its endpoint frame or a title backdrop. */
const STROKE_CLEARANCE = 3;
/** Horizontal pixels added on each side of the measured title by its SVG backdrop. */
const TITLE_BACKDROP = 2;
/** Pixel allowance for rounding the returned coordinates of a directed pin. */
const PIN_TOLERANCE = 1e-6;
const PARAMETERS: Record<string, number> = { segmentPenalty: 50, idealNudgingDistance: 10, shapeBufferDistance: 0 };
/** Nudge the last parts of routes apart, but keep the routes of one named port on its one point. */
const OPTIONS: Record<string, boolean> = { nudgeOrthogonalSegmentsConnectedToShapes: true, nudgeSharedPathsWithCommonEndPoint: false };
/** Default deadline for one fallback batch. */
export const FALLBACK_TIMEOUT_MS = 10_000;
const WORKER_URL = new URL('../../runtime/avoid-worker.mjs', import.meta.url);

export interface FallbackLink { id: string; from: Endpoint; to: Endpoint }
/** A named port that the channel router already placed: the fallback uses the same point and side. */
export interface FixedPoint { at: RoutePoint; side: Side }
export interface FallbackRoute { id: string; points: RoutePoint[]; fromSide: Side; toSide: Side; from: string; to: string }
export interface FallbackFailure { id: string; ids?: string[]; code: 'fallback-end' | 'fallback-failed' | 'fallback-timeout'; reason: string }
export interface FallbackResult { portPoints: Map<string, FixedPoint[]>; routes: FallbackRoute[]; failed: FallbackFailure[] }

interface Pin { classId: number; x: number; y: number; directions: number; exclusive: boolean }
interface Shape { id: string; x: number; y: number; w: number; h: number; pins: Pin[] }
type BatchEnd = { shape: string; classId: number } | { x: number; y: number };
interface Answer { id: string; points: RoutePoint[] }
interface Connector { id: string; from: BatchEnd; to: BatchEnd }
// Stable insertion into libavoid, including numeric-looking ids.
const byId = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
interface Batch { parameters: Record<string, number>; options: Record<string, boolean>; shapes: Shape[]; connectors: Connector[] }

function frameWalls({ x, y, w, h }: Box, inward: boolean): Box[] {
  const d = STROKE_CLEARANCE;
  if (!inward) return [{ x: x - d, y: y - d, w: w + 2 * d, h: h + 2 * d }];
  return [
    { x: x - d, y: y - d, w: w + 2 * d, h: 2 * d },
    { x: x - d, y: y + h - d, w: w + 2 * d, h: 2 * d },
    { x: x - d, y, w: 2 * d, h },
    { x: x + w - d, y, w: 2 * d, h },
  ];
}

function addPortShapes(shapes: Map<string, Shape>, ports: ReturnType<typeof framePortBoxes>, pins: Map<string, FramePin>) {
  const shapeOf = new Map<string, string>();
  const byPort = new Map<string, [string, FramePin][]>();
  for (const [key, pin] of pins) byPort.set(pin.port, [...byPort.get(pin.port) ?? [], [key, pin]]);
  for (const [port, { box, side }] of ports) {
    const ends = byPort.get(port) ?? [];
    const horizontal = side === 'N' || side === 'S', along = horizontal ? 0 : 1;
    const start = horizontal ? box.x : box.y, size = horizontal ? box.w : box.h;
    const positions = [...new Set(ends.map(([, p]) => p.anchor[along]))].sort((a, b) => a - b);
    // One strip per distinct fan coordinate, so both pins of a self-link have
    // different shapes. Extend the strips normally to establish each pin's lead.
    const stripOf = new Map<number, string>();
    const cuts = [start, ...positions.slice(1).map((pos, i) => (pos + positions[i]!) / 2), start + size];
    for (let i = 0; i + 1 < cuts.length; i++) {
      const lo = cuts[i]!, span = cuts[i + 1]! - lo, id = `port:${port}:${i}`;
      const b = !ends.length ? box : horizontal
        ? { x: lo, y: box.y - PIN_LEAD, w: span, h: box.h + 2 * PIN_LEAD }
        : { x: box.x - PIN_LEAD, y: lo, w: box.w + 2 * PIN_LEAD, h: span };
      shapes.set(id, { id, ...b, pins: [] });
      const position = positions[i];
      if (position !== undefined) stripOf.set(position, id);
    }
    for (const [key, end] of ends) shapeOf.set(key, stripOf.get(end.anchor[along])!);
  }
  return shapeOf;
}

/**
 * Route `links` with libavoid.
 * - `used`: for each `<owner kind>:<owner id>:<side>`, the coordinates that the channel router uses there.
 * - `fixed`: named ports that the channel router placed. A fallback link at such a port starts at that point and side.
 * A named port that only fallback links use gets one point, on the side that faces the mean centre of its other ends.
 * All links at one named port share it.
 */
export async function routeFallback(input: InputDocument, geo: Geometry, links: FallbackLink[], used: Map<string, number[]>, fixed: Map<string, FixedPoint>, framePins: Map<string, FramePin>, authored: readonly PathInfo[], timeoutMs = FALLBACK_TIMEOUT_MS): Promise<FallbackResult> {
  const result: FallbackResult = { portPoints: new Map(), routes: [], failed: [] };
  if (!links.length) return result;
  const nodeBox = new Map(geo.nodes.map(n => [n.id, n.box]));
  const groupBox = new Map(geo.groups.map(g => [g.id, g.box]));
  const ownerOf = (e: Endpoint) => 'group' in e ? { kind: 'group' as const, id: e.group, box: groupBox.get(e.group) } : { kind: 'node' as const, id: e.node, box: nodeBox.get(e.node) };
  const portBoxes = framePortBoxes(geo);
  const titles = geo.groups.map(g => ({ id: g.id, box: {
    x: g.label.box.x - TITLE_BACKDROP, y: g.label.box.y, w: g.label.box.w + 2 * TITLE_BACKDROP, h: g.label.box.h,
  } }));
  const nodePills = new Map(geo.nodes.map(n => [n.id, n.portPills]));
  const nodeNames = (geo.ports ?? []).flatMap(p => {
    const size = p.node === undefined ? undefined : nodePills.get(p.node)?.[p.id];
    return size ? [{ id: p.id, box: portBox(size, p.side, p.at) }] : [];
  });
  const routable = (framePins.size ? [...links].sort(byId) : links).filter(l => {
    for (const which of linkEnds) {
      const e = l[which], o = ownerOf(e);
      if (!o.box) { result.failed.push({ id: l.id, code: 'fallback-end', ids: [o.id], reason: `${o.kind} ${o.id} has no box in the geometry` }); return false; }
      const port = endpointPort(e);
      if ('group' in e && port && (!portBoxes.has(port) || !framePins.has(endKey(l.id, which)))) {
        result.failed.push({ id: l.id, code: 'fallback-end', ids: [o.id, port], reason: `group port ${port} has no placed pin` });
        return false;
      }
    }
    return true;
  });
  if (!routable.length) return result;

  const taken = new Map([...used].map(([k, v]) => [k, [...v]]));
  const take = (key: string, side: Side, p: RoutePoint) => taken.set(key, [...(taken.get(key) ?? []), side === 'N' || side === 'S' ? p[0] : p[1]]);
  /** A free place on one side: the middle of the largest gap between the points there. */
  const freeSpot = (key: string, box: Box, side: Side): RoutePoint => {
    const horizontal = side === 'N' || side === 'S';
    const lo = horizontal ? box.x : box.y, hi = lo + (horizontal ? box.w : box.h);
    const list = [...(taken.get(key) ?? [])].sort((a, b) => a - b);
    const marks = [lo, ...list.filter(c => c > lo && c < hi), hi];
    let best = (lo + hi) / 2, size = -1;
    for (let i = 0; i + 1 < marks.length; i++) if (marks[i + 1]! - marks[i]! > size) { size = marks[i + 1]! - marks[i]!; best = (marks[i]! + marks[i + 1]!) / 2; }
    const at = side === 'N' ? box.y : side === 'S' ? box.y + box.h : side === 'W' ? box.x : box.x + box.w;
    return horizontal ? [best, at] : [at, best];
  };
  const centre = (b: Box): RoutePoint => [b.x + b.w / 2, b.y + b.h / 2];
  const facing = (box: Box, towards: RoutePoint): Side => {
    const [cx, cy] = centre(box), dx = towards[0] - cx, dy = towards[1] - cy;
    return Math.abs(dx) * box.h > Math.abs(dy) * box.w ? (dx > 0 ? 'E' : 'W') : (dy > 0 ? 'S' : 'N');
  };

  const shapes = new Map<string, Shape>();
  // Shape insertion order and connector order affect libavoid tie-breaks. On a
  // group-port batch use link IDs above, then shape IDs below.
  for (const n of geo.nodes) {
    const b = n.box;
    shapes.set(n.id, { id: n.id, x: b.x - CLEARANCE, y: b.y - CLEARANCE, w: b.w + 2 * CLEARANCE, h: b.h + 2 * CLEARANCE, pins: [] });
  }
  const shapeOf = addPortShapes(shapes, portBoxes, framePins);
  let classId = 1;
  const pin = (node: string, at: RoutePoint, side: Side, cls: number, exclusive: boolean) =>
    shapes.get(node)!.pins.push({ classId: cls, x: at[0], y: at[1], directions: DIRECTION[side], exclusive });

  // Named ports used by fallback links: one point each.
  const otherCentres = new Map<string, RoutePoint[]>();
  for (const l of routable) for (const [e, o, which] of [[l.from, l.to, 'from'], [l.to, l.from, 'to']] as const) {
    const key = endpointKey(e, l.id, which);
    if (!('node' in e) || e.port === undefined) continue;
    otherCentres.set(key, [...(otherCentres.get(key) ?? []), centre(ownerOf(o).box!)]);
  }
  const portEnd = new Map<string, { end: BatchEnd; side: Side; at: RoutePoint }>();
  for (const [key, centres] of otherCentres) {
    const node = key.slice(0, key.indexOf('.'));
    const box = nodeBox.get(node)!;
    let at: RoutePoint, side: Side;
    const known = fixed.get(key);
    if (known) ({ at, side } = known);
    else {
      const mean: RoutePoint = [centres.reduce((s, c) => s + c[0], 0) / centres.length, centres.reduce((s, c) => s + c[1], 0) / centres.length];
      side = facing(box, mean);
      at = freeSpot(`node:${node}:${side}`, box, side);
      take(`node:${node}:${side}`, side, at);
    }
    const cls = classId++;
    pin(node, at, side, cls, false);
    result.portPoints.set(key, [{ side, at }]);
    portEnd.set(key, { end: { shape: node, classId: cls }, side, at });
  }

  const endFor = (e: Endpoint, other: Endpoint, link: string, which: LinkEnd): BatchEnd => {
    const key = endpointKey(e, link, which);
    const frame = framePins.get(endKey(link, which));
    if (frame) {
      const shape = shapeOf.get(endKey(link, which))!, cls = classId++;
      pin(shape, frame.anchor, frame.exit, cls, true);
      result.portPoints.set(frame.port, [{ side: frame.side, at: frame.at }]);
      return { shape, classId: cls };
    }
    const named = portEnd.get(key);
    if (named) return named.end;
    const o = ownerOf(e);
    if (o.kind === 'group') {
      const box = o.box!, side = facing(box, centre(ownerOf(other).box!));
      const at = freeSpot(`group:${o.id}:${side}`, box, side);
      take(`group:${o.id}:${side}`, side, at);
      result.portPoints.set(key, [{ side, at }]);
      return { x: at[0], y: at[1] };
    }
    // A bare node end: pins on all four sides, one class; libavoid selects the side.
    const cls = classId++;
    const candidates: FixedPoint[] = [];
    result.portPoints.set(key, candidates);
    for (const side of ['N', 'E', 'S', 'W'] as Side[]) {
      const key2 = `node:${o.id}:${side}`, at = freeSpot(key2, o.box!, side);
      take(key2, side, at);
      candidates.push({ side, at });
      pin(o.id, at, side, cls, true);
    }
    return { shape: o.id, classId: cls };
  };
  // Each set of frame constraints gets its own libavoid router. A wall for one
  // connector must not block a different connector that is allowed to cross it.
  const regions = new Map<string, { walls: Shape[]; outside: Box[]; connectors: Connector[] }>();
  for (const l of routable) {
    const connector = { id: l.id, from: endFor(l.from, l.to, l.id, 'from'), to: endFor(l.to, l.from, l.id, 'to') };
    const limits = new Map<string, boolean>();
    for (const which of linkEnds) {
      const pin = framePins.get(endKey(l.id, which));
      if (pin) limits.set(portBoxes.get(pin.port)!.frame.id, pin.side !== pin.exit);
    }
    const ordered = [...limits].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0); // Last key: frame id.
    const key = JSON.stringify(ordered);
    let region = regions.get(key);
    if (!region) {
      const walls = ordered.flatMap(([id, inward]) => frameWalls(groupBox.get(id)!, inward).map((box, i) =>
        ({ id: `wall:${id}:${i}`, ...box, pins: [] })));
      const outside = ordered.flatMap(([id, inward]) => inward ? [] : frameWalls(groupBox.get(id)!, false));
      region = { walls, outside, connectors: [] };
      regions.set(key, region);
    }
    region.connectors.push(connector);
  }
  const allShapes = [...shapes.values()];
  if (framePins.size) allShapes.sort(byId);
  const titleShapes = titles.map(({ id, box }) => ({
    id: 'title:' + id, x: box.x - STROKE_CLEARANCE, y: box.y - STROKE_CLEARANCE,
    w: box.w + 2 * STROKE_CLEARANCE, h: box.h + 2 * STROKE_CLEARANCE, pins: [],
  })).sort(byId);
  const batches: Batch[] = [...regions.values()].map(({ walls, outside, connectors }) => {
    // Title avoidance is scoped to auto links that end at a named group port.
    const candidates = walls.length ? [...allShapes, ...titleShapes] : allShapes;
    const attached = new Set(connectors.flatMap(c => [c.from, c.to]).flatMap(e => 'shape' in e ? [e.shape] : []));
    // The full outside obstacle covers its contents. Internal shape edges must
    // not become visibility lines through that obstacle.
    const visible = candidates.filter(s => attached.has(s.id) || !outside.some(b =>
      s.x >= b.x && s.x + s.w <= b.x + b.w && s.y >= b.y && s.y + s.h <= b.y + b.h));
    return { parameters: PARAMETERS, options: walls.length ? { ...OPTIONS, nudgeOrthogonalSegmentsConnectedToShapes: false } : OPTIONS,
      shapes: [...visible, ...walls], connectors };
  });

  const nearAuthored = authoredLanes(framePins.size ? authored : []);
  const directed = new Map(batches.flatMap(batch => batch.connectors
    .filter(c => linkEnds.some(which => framePins.has(endKey(c.id, which))))
    .map(connector => [connector.id, { batch, connector }] as const)));
  const retry = (routes: Answer[]): Batch[] => routes.flatMap(r => {
    const directedLink = directed.get(r.id);
    if (!directedLink) return [];
    const lanes = nearAuthored(r.points);
    if (!lanes.length) return [];
    const { batch, connector } = directedLink;
    const guards = lanes.map(({ box }, i) => ({ id: 'authored:' + i, ...box, pins: [] }));
    return [{ ...batch, shapes: [...batch.shapes, ...guards], connectors: [connector] }];
  });

  let answer: Answer[];
  try {
    answer = await runWorker(batches, timeoutMs, retry);
  } catch (error) {
    const timeout = error instanceof FallbackTimeout;
    for (const l of routable) result.failed.push({
      id: l.id, code: timeout ? 'fallback-timeout' : 'fallback-failed',
      reason: timeout ? `libavoid did not finish the ${routable.length} auto link${routable.length === 1 ? '' : 's'} in ${timeoutMs} ms` : `libavoid failed: ${error instanceof Error ? error.message : String(error)}`,
    });
    return result;
  }
  const answers = new Map(answer.map(a => [a.id, a.points]));
  for (const l of routable) {
    const pts = answers.get(l.id) ?? [];
    const from = framePins.get(endKey(l.id, 'from')), to = framePins.get(endKey(l.id, 'to'));
    const groupPin = from ?? to;
    const failed = (reason: string, ids?: string[]) => result.failed.push({ id: l.id, code: 'fallback-failed', reason, ...(ids ? { ids } : {}) });
    const closeToPin = (p: RoutePoint, q: RoutePoint) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= PIN_TOLERANCE;
    const a = ownerOf(l.from), b = ownerOf(l.to);
    const endSide = (frame: FramePin | undefined, box: Box, at: RoutePoint) => frame
      ? closeToPin(at, frame.anchor) ? frame.side : undefined
      : sideAt(box, at);
    const fromSide = pts.length >= 2 ? endSide(from, a.box!, pts[0]!) : undefined;
    const toSide = pts.length >= 2 ? endSide(to, b.box!, pts.at(-1)!) : undefined;
    if (!fromSide || !toSide) {
      const blocked = (!fromSide && from) || (!toSide && to) || groupPin;
      failed(blocked ? `libavoid did not reach the directed pin at group port ${blocked.port}` : 'libavoid gave no route that starts and ends on the boxes of its ends',
        blocked ? [portBoxes.get(blocked.port)!.frame.id, blocked.port] : undefined);
      continue;
    }
    const points = [...(from ? [from.at] : []), ...pts, ...(to ? [to.at] : [])];
    if (groupPin) {
      const fault = autoFrameFaults(input, portBoxes, l, { points })[0];
      if (fault) { failed(fault.message, [fault.group, fault.port]); continue; }
      const close = nearAuthored(pts)[0];
      if (close) {
        failed(`the route at group port ${groupPin.port} runs too close to the authored lane of ${close.link}`,
          [portBoxes.get(groupPin.port)!.frame.id, groupPin.port, close.link]);
        continue;
      }
      // libavoid can return an intersecting or diagonal straight line when it finds no path.
      // Test its visible pieces, so the two hidden centre-to-pin leads can meet their boxes.
      const nodeEnds = [endpointPort(l.from), endpointPort(l.to)];
      const obstacles = [...portBoxes].map(([id, p]) => ({ id, box: p.box }))
        .concat(titles, nodeNames.filter(p => !nodeEnds.includes(p.id))).sort(byId);
      // At a node port the pin stays on the body, under its own name. The group-port
      // pins are already on their painted edges and can be checked for re-entry.
      const hit = obstacles.find(o => pts.slice(1).some((p, i) => segmentHitsBox(pts[i]!, p, o.box)));
      if (hit) { failed(`the route at group port ${groupPin.port} goes through the name box of ${hit.id}`, [portBoxes.get(groupPin.port)!.frame.id, groupPin.port, hit.id]); continue; }
      if (pts.slice(1).some((p, i) => Math.abs(pts[i]![0] - p[0]) > COLLISION_EPSILON && Math.abs(pts[i]![1] - p[1]) > COLLISION_EPSILON)) {
        failed(`libavoid gave no orthogonal route for group port ${groupPin.port}`, [groupPin.port]); continue;
      }
    }
    const line = groupPin ? withoutMidpoints(points.map(([x, y]) => ({ x, y }))).map(({ x, y }): RoutePoint => [x, y]) : points;
    result.routes.push({ id: l.id, points: line, fromSide, toSide, from: endpointKey(l.from, l.id, 'from'), to: endpointKey(l.to, l.id, 'to') });
  }
  return result;
}

class FallbackTimeout extends Error {}

/** Give each affected connector one retry for authored lane clearance, under the same deadline. */
function runWorker(batches: Batch[], timeoutMs: number, retry: (routes: Answer[]) => Batch[]): Promise<Answer[]> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return Promise.reject(new Error('fallbackTimeoutMs must be a positive finite number'));
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_URL);
    let done = false;
    const finish = (fn: () => void) => { if (done) return; done = true; clearTimeout(timer); void worker.terminate(); fn(); };
    const timer = setTimeout(() => finish(() => reject(new FallbackTimeout())), timeoutMs);
    let first: Answer[] | undefined;
    worker.on('message', (m: { ok: boolean; routes?: Answer[]; error?: string }) => {
      if (done) return;
      if (!m.ok || !m.routes) return finish(() => reject(new Error(m.error ?? 'worker failed')));
      const routes = m.routes;
      if (first) {
        const merged = [...first, ...routes];
        return finish(() => resolve(merged));
      }
      try {
        const next = retry(routes);
        if (!next.length) return finish(() => resolve(routes));
        first = routes;
        worker.postMessage(next);
      } catch (error) {
        finish(() => reject(error));
      }
    });
    worker.on('error', e => finish(() => reject(e)));
    worker.on('exit', code => finish(() => reject(new Error(`worker stopped with code ${code}`))));
    worker.postMessage(batches);
  });
}

/** The side of `box` that `p` is on, or undefined. */
function sideAt(box: Box, p: RoutePoint): Side | undefined {
  const e = 0.5;
  if (Math.abs(p[1] - box.y) < e && p[0] >= box.x - e && p[0] <= box.x + box.w + e) return 'N';
  if (Math.abs(p[1] - box.y - box.h) < e && p[0] >= box.x - e && p[0] <= box.x + box.w + e) return 'S';
  if (Math.abs(p[0] - box.x) < e && p[1] >= box.y - e && p[1] <= box.y + box.h + e) return 'W';
  if (Math.abs(p[0] - box.x - box.w) < e && p[1] >= box.y - e && p[1] <= box.y + box.h + e) return 'E';
  return undefined;
}
