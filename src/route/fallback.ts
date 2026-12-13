/**
 * The fallback router: libavoid routes the `auto` links around the node boxes.
 * Optional local hand-layout routing worker (runtime/avoid-worker.mjs).
 * libavoid runs in a worker thread (`runtime/avoid-worker.mjs`) with a finite deadline: libavoid work is synchronous,
 * so only the end of a thread can stop it. The host gives all shapes, pins and endpoints.
 */
import { Worker } from 'node:worker_threads';
import type { Endpoint } from '../schema.js';
import type { Side } from '../layout-file/types.js';
import type { Box, Geometry } from '../geometry/types.js';
import type { RoutePoint } from './types.js';

/** libavoid `ConnDirFlags`. */
const DIRECTION: Record<Side, number> = { N: 1, S: 2, W: 4, E: 8 };
/** Distance between a node box and the routes that libavoid makes around it. */
const CLEARANCE = 8;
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
export interface FallbackFailure { id: string; owner?: string; code: 'fallback-end' | 'fallback-failed' | 'fallback-timeout'; reason: string }
export interface FallbackResult { portPoints: Map<string, FixedPoint[]>; routes: FallbackRoute[]; failed: FallbackFailure[] }

/** The identity of an endpoint: `node.port#n` for a named port, else one point for each link end. */
export function endpointKey(e: Endpoint, link: string, which: 'from' | 'to'): string {
  return 'node' in e && e.port !== undefined ? `${e.node}.${e.port}#${e.ordinal ?? 1}` : `${link}:${which}`;
}

interface Pin { classId: number; x: number; y: number; directions: number; exclusive: boolean }
interface Shape { id: string; x: number; y: number; w: number; h: number; pins: Pin[] }
type BatchEnd = { shape: string; classId: number } | { x: number; y: number };
interface Batch { parameters: Record<string, number>; options: Record<string, boolean>; shapes: Shape[]; connectors: { id: string; from: BatchEnd; to: BatchEnd }[] }

/**
 * Route `links` with libavoid.
 * - `used`: for each `<owner kind>:<owner id>:<side>`, the coordinates that the channel router uses there.
 * - `fixed`: named ports that the channel router placed. A fallback link at such a port starts at that point and side.
 * A named port that only fallback links use gets one point, on the side that faces the mean centre of its other ends.
 * All links at one named port share it.
 */
export async function routeFallback(geo: Geometry, links: FallbackLink[], used: Map<string, number[]>, fixed: Map<string, FixedPoint>, timeoutMs = FALLBACK_TIMEOUT_MS): Promise<FallbackResult> {
  const result: FallbackResult = { portPoints: new Map(), routes: [], failed: [] };
  if (!links.length) return result;
  const nodeBox = new Map(geo.nodes.map(n => [n.id, n.box]));
  const groupBox = new Map(geo.groups.map(g => [g.id, g.box]));
  const ownerOf = (e: Endpoint) => 'group' in e ? { kind: 'group' as const, id: e.group, box: groupBox.get(e.group) } : { kind: 'node' as const, id: e.node, box: nodeBox.get(e.node) };
  const routable = links.filter(l => {
    for (const e of [l.from, l.to]) {
      const o = ownerOf(e);
      if (!o.box) { result.failed.push({ id: l.id, code: 'fallback-end', owner: o.id, reason: `${o.kind} ${o.id} has no box in the geometry` }); return false; }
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
  for (const n of geo.nodes) {
    const b = n.box;
    shapes.set(n.id, { id: n.id, x: b.x - CLEARANCE, y: b.y - CLEARANCE, w: b.w + 2 * CLEARANCE, h: b.h + 2 * CLEARANCE, pins: [] });
  }
  let classId = 1;
  const pin = (node: string, at: RoutePoint, side: Side, cls: number, exclusive: boolean) =>
    shapes.get(node)!.pins.push({ classId: cls, x: at[0], y: at[1], directions: DIRECTION[side], exclusive });

  // Named ports used by fallback links: one point each.
  const otherCentres = new Map<string, RoutePoint[]>();
  for (const l of routable) for (const [e, o, which] of [[l.from, l.to, 'from'], [l.to, l.from, 'to']] as const) {
    const key = endpointKey(e, l.id, which);
    if (key.includes(':')) continue;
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

  const endFor = (e: Endpoint, other: Endpoint, link: string, which: 'from' | 'to'): BatchEnd => {
    const key = endpointKey(e, link, which);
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
  const batch: Batch = {
    parameters: PARAMETERS,
    options: OPTIONS,
    shapes: [...shapes.values()],
    connectors: routable.map(l => ({ id: l.id, from: endFor(l.from, l.to, l.id, 'from'), to: endFor(l.to, l.from, l.id, 'to') })),
  };

  let answer: { id: string; points: RoutePoint[] }[];
  try {
    answer = await runWorker(batch, timeoutMs);
  } catch (error) {
    const timeout = error instanceof FallbackTimeout;
    for (const l of routable) result.failed.push({
      id: l.id, code: timeout ? 'fallback-timeout' : 'fallback-failed',
      reason: timeout ? `libavoid did not finish the ${routable.length} auto link${routable.length === 1 ? '' : 's'} in ${timeoutMs} ms` : `libavoid failed: ${error instanceof Error ? error.message : String(error)}`,
    });
    return result;
  }
  const byId = new Map(answer.map(a => [a.id, a.points]));
  for (const l of routable) {
    const pts = byId.get(l.id) ?? [];
    const a = ownerOf(l.from), b = ownerOf(l.to);
    const fromSide = pts.length >= 2 ? sideAt(a.box!, pts[0]!) : undefined, toSide = pts.length >= 2 ? sideAt(b.box!, pts[pts.length - 1]!) : undefined;
    if (!fromSide || !toSide) { result.failed.push({ id: l.id, code: 'fallback-failed', reason: 'libavoid gave no route that starts and ends on the boxes of its ends' }); continue; }
    result.routes.push({ id: l.id, points: pts, fromSide, toSide, from: endpointKey(l.from, l.id, 'from'), to: endpointKey(l.to, l.id, 'to') });
  }
  return result;
}

class FallbackTimeout extends Error {}

/** Run one batch in a new worker. The worker ends on each exit: answer, error or deadline. */
function runWorker(batch: Batch, timeoutMs: number): Promise<{ id: string; points: RoutePoint[] }[]> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return Promise.reject(new Error('fallbackTimeoutMs must be a positive finite number'));
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_URL);
    let done = false;
    const finish = (fn: () => void) => { if (done) return; done = true; clearTimeout(timer); void worker.terminate(); fn(); };
    const timer = setTimeout(() => finish(() => reject(new FallbackTimeout())), timeoutMs);
    worker.on('message', (m: { ok: boolean; routes?: { id: string; points: RoutePoint[] }[]; error?: string }) =>
      finish(() => (m.ok && m.routes ? resolve(m.routes) : reject(new Error(m.error ?? 'worker failed')))));
    worker.on('error', e => finish(() => reject(e)));
    worker.on('exit', code => finish(() => reject(new Error(`worker stopped with code ${code}`))));
    worker.postMessage(batch);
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
