/**
 * Local orthogonal cable router with link label placement.
 *
 * Every cable end gets its own lane: a short fan segment from the pin center to the
 * pin's outer edge, then a reserved straight run outward. Lanes of a shared pin are
 * spread across the pin box, so parallel and shared cables never share a length; the
 * fan segment is the only segment that can be diagonal and it stays inside the pin box.
 * A bounded weighted A* search on an adaptive grid connects the two lanes. Wires may
 * cross at right angles, but never share or closely shadow another wire's length, never
 * bend on another wire and never enter device bodies, ports, titles or link labels.
 * When no free route exists, the router moves the wires in the way and queues them
 * again. A wire moved three times keeps its route, and a fixed expansion budget bounds
 * the total work. Each labelled cable then gets a label box beside its own wire.
 */
import { frameEnds } from '../attachment.js';
import { eps } from './box.js';
import type { Body, Cable, Face, Network, Point, Rect, Scene, Terminal, Wire } from './types.js';
import { EAST, Grid, NORTH, SOUTH, WEST, axis, lowerBound, upperBound } from './routing/grid.js';
import { type LabelContext, RectIndex, expand, placeLabel } from './routing/labels.js';
import { type Endpoints, type Path, Searcher, type Window } from './routing/search.js';

export interface RouteOptions {
  /** Distance between neighbouring parallel tracks. */
  pitch?: number;
  /** Free space kept around devices, titles, labels and frame borders. */
  clearance?: number;
  /** Minimum distance between two parallel wires. */
  separation?: number;
  /** Distance between a link label and its own wire. */
  labelGap?: number;
  /** Largest routing grid, in nodes. Wider track spacing is used to stay below it. */
  maxGridNodes?: number;
  /** Total A* state expansions allowed for one call. */
  maxExpansions?: number;
  /** A* heuristic weight; values above 1 trade path length for speed. */
  heuristicWeight?: number;
}

interface End {
  pin: Terminal;
  dir: number;
  /** Start of the lane on the outer edge of the pin. */
  lane: Point;
  /** Lane coordinate along the outward direction where the reservation stops. */
  limit: number;
  id: number;
  /** Reserved lane edges and nodes from the lane start outward. */
  laneEdges: number[];
  laneNodes: number[];
  /** Lane edges the routed wire uses; the rest of the lane is released. */
  used: number;
  node: number;
}

interface Job {
  index: number;
  cable: Cable;
  a: End;
  b: End;
  path?: Path;
  points?: Point[];
  labelBox?: Rect;
  labelId?: number;
  /** How often other cables moved this one. */
  evictions: number;
  /** Nodes where this wire crosses another cable's lane. */
  crossed: number[];
}

const DIR_OF_FACE: Record<Face, number> = { E: EAST, W: WEST, S: SOUTH, N: NORTH };
const DX = [1, -1, 0, 0];
const DY = [0, 0, 1, -1];

function centerOf(r: Rect): Point { return { x: r.x + r.w / 2, y: r.y + r.h / 2 }; }

function finiteRect(r: Rect): boolean {
  return [r.x, r.y, r.w, r.h].every(Number.isFinite) && r.w >= 0 && r.h >= 0;
}

/** Distance from p along direction d to the border of r, when the ray starts inside r. */
function exitDistance(r: Rect, p: Point, d: number): number {
  switch (d) {
    case EAST: return Math.max(0, r.x + r.w - p.x);
    case WEST: return Math.max(0, p.x - r.x);
    case SOUTH: return Math.max(0, r.y + r.h - p.y);
    default: return Math.max(0, p.y - r.y);
  }
}

/** Distance along direction d from p to where the ray enters the open rectangle r, or Infinity. */
function rayHit(r: Rect, p: Point, d: number): number {
  if (d < 2) {
    if (!(p.y > r.y && p.y < r.y + r.h)) return Infinity;
    if (d === EAST) return r.x + r.w > p.x ? Math.max(0, r.x - p.x) : Infinity;
    return r.x < p.x ? Math.max(0, p.x - (r.x + r.w)) : Infinity;
  }
  if (!(p.x > r.x && p.x < r.x + r.w)) return Infinity;
  if (d === SOUTH) return r.y + r.h > p.y ? Math.max(0, r.y - p.y) : Infinity;
  return r.y < p.y ? Math.max(0, p.y - (r.y + r.h)) : Infinity;
}

function describeEnd(e: End): string { return `pin ${e.pin.id} (${e.pin.owner}, side ${e.pin.side})`; }

/**
 * Routes every cable as an orthogonal polyline from pin center to pin center and
 * reserves a label box for every labelled cable. Throws a descriptive Error when
 * the scene leaves no valid route or label spot.
 */
export function routeCables(net: Network, scene: Scene, options: RouteOptions = {}): Wire[] {
  const pitch = options.pitch ?? 8;
  const clear = options.clearance ?? 6;
  const sep = options.separation ?? Math.max(1, pitch * 0.6);
  const labelGap = options.labelGap ?? 3;
  if (!(pitch > 0 && clear >= 0 && sep >= 0 && labelGap >= 0)) throw new Error('routeCables: pitch must be positive and clearance, separation and labelGap must not be negative');

  const items = new Map<string, Body>();
  for (const b of scene.items) {
    if (!finiteRect(b)) throw new Error(`routeCables: item ${b.id} has no finite position`);
    items.set(b.id, b);
  }
  const pins = new Map<string, Terminal>();
  for (const p of scene.pins) {
    if (!finiteRect(p)) throw new Error(`routeCables: pin ${p.id} has no finite position`);
    pins.set(p.id, p);
  }
  const sides = frameEnds(scene.items);

  // Cable ends and their outward directions.
  const jobs: Job[] = [];
  const endsByPinDir = new Map<string, { end: End; other: Terminal }[]>();
  net.links.forEach((cable, index) => {
    const pa = pins.get(cable.from);
    const pb = pins.get(cable.to);
    if (!pa) throw new Error(`routeCables: cable ${cable.id} starts at unknown pin ${cable.from}`);
    if (!pb) throw new Error(`routeCables: cable ${cable.id} ends at unknown pin ${cable.to}`);
    if (pa.id === pb.id) throw new Error(`routeCables: cable ${cable.id} connects pin ${pa.id} to itself`);
    const dirFor = (p: Terminal, other: Terminal): number => {
      const out = DIR_OF_FACE[p.side];
      if (out === undefined) throw new Error(`routeCables: pin ${p.id} has unknown side ${String(p.side)}`);
      return sides.inward(p, other) ? out ^ 1 : out;
    };
    const mk = (p: Terminal, other: Terminal, side: number): End => ({
      pin: p, dir: dirFor(p, other), lane: centerOf(p), limit: 0, id: index * 2 + side, node: -1, laneEdges: [], laneNodes: [], used: -1,
    });
    const job: Job = { index, cable, a: mk(pa, pb, 0), b: mk(pb, pa, 1), evictions: 0, crossed: [] };
    jobs.push(job);
    for (const [end, other] of [[job.a, pb], [job.b, pa]] as const) {
      const key = `${end.pin.id}\u0000${end.dir}`;
      const list = endsByPinDir.get(key);
      if (list) list.push({ end, other });
      else endsByPinDir.set(key, [{ end, other }]);
    }
  });

  // Obstacles. Pins and devices keep wires out, titles keep wires and labels out.
  interface Obstacle { rect: Rect; raw: Rect; item?: string; pin?: string }
  const obstacles: Obstacle[] = [];
  const solids = new RectIndex(96);
  const frames: Body[] = [];
  for (const b of scene.items) {
    if (b.kind !== 'group') {
      obstacles.push({ rect: expand(b, clear), raw: b, item: b.id });
      solids.add(b);
    } else {
      frames.push(b);
    }
    if (b.titleBox && finiteRect(b.titleBox) && b.titleBox.w > 0 && b.titleBox.h > 0) {
      obstacles.push({ rect: expand(b.titleBox, clear), raw: b.titleBox, item: b.kind !== 'group' ? b.id : undefined });
      solids.add(b.titleBox);
    }
  }
  for (const p of scene.pins) {
    obstacles.push({ rect: expand(p, clear), raw: p, pin: p.id });
    solids.add(p);
  }

  // Lanes: spread the ends of a shared pin over its face and reserve a straight run.
  for (const list of endsByPinDir.values()) {
    const first = list[0];
    if (!first) continue;
    const pin = first.end.pin;
    const dir = first.end.dir;
    const vertical = dir >= 2;
    const across = (p: Rect) => (vertical ? p.x + p.w / 2 : p.y + p.h / 2);
    list.sort((p, q) => across(p.other) - across(q.other) || p.end.id - q.end.id);
    const k = list.length;
    const face = vertical ? pin.w : pin.h;
    const usable = Math.max(0, face - Math.min(4, face / 2));
    const step = k > 1 ? Math.min(pitch, usable / (k - 1)) : 0;
    const c = centerOf(pin);
    const ext = exitDistance(pin, c, dir);
    list.forEach(({ end }, m) => {
      const off = (m - (k - 1) / 2) * step;
      const lane = vertical
        ? { x: c.x + off, y: c.y + DY[dir]! * ext }
        : { x: c.x + DX[dir]! * ext, y: c.y + off };
      end.lane = lane;
      let hit = Infinity;
      for (const o of obstacles) {
        if (o.pin === pin.id || (o.item !== undefined && o.item === pin.owner)) continue;
        hit = Math.min(hit, rayHit(o.raw, lane, dir));
      }
      if (!(hit > 0.5)) throw new Error(`routeCables: ${describeEnd(end)} faces another object without space for a cable`);
      const want = clear + (k - 1) * pitch;
      // The lane reaches far enough for the wire to find a free bend in front of the pin,
      // and stops halfway to whatever it faces so two facing lanes never overlap.
      end.limit = Math.min(want + 3 * pitch, hit / 2);
    });
  }

  // Grid bounds.
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const grow = (r: Rect) => {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  };
  for (const b of scene.items) grow(b);
  for (const p of scene.pins) grow(p);
  for (const o of obstacles) grow(o.raw);
  if (!Number.isFinite(minX)) return [];
  let maxLabel = 0;
  for (const c of net.links) if (c.label) maxLabel = Math.max(maxLabel, c.label.w, c.label.h);
  const margin = Math.max(6 * pitch, maxLabel + 2 * pitch) + clear;
  const bounds: Rect = { x: minX - margin, y: minY - margin, w: maxX - minX + 2 * margin, h: maxY - minY + 2 * margin };

  const xv: number[] = [bounds.x, bounds.x + bounds.w];
  const yv: number[] = [bounds.y, bounds.y + bounds.h];
  for (const o of obstacles) {
    xv.push(o.rect.x, o.rect.x + o.rect.w);
    yv.push(o.rect.y, o.rect.y + o.rect.h);
  }
  for (const f of frames) {
    xv.push(f.x - clear, f.x + clear, f.x + f.w - clear, f.x + f.w + clear);
    yv.push(f.y - clear, f.y + clear, f.y + f.h - clear, f.y + f.h + clear);
  }
  for (const p of scene.pins) {
    const c = centerOf(p);
    xv.push(c.x);
    yv.push(c.y);
  }
  for (const list of endsByPinDir.values()) {
    for (const { end } of list) {
      const { lane, dir } = end;
      const along = dir < 2 ? xv : yv;
      const acrossV = dir < 2 ? yv : xv;
      acrossV.push(dir < 2 ? lane.y : lane.x);
      const base = dir < 2 ? lane.x : lane.y;
      const sign = dir === EAST || dir === SOUTH ? 1 : -1;
      along.push(base);
      for (let t = clear; t < end.limit; t += pitch) along.push(base + sign * t);
      along.push(base + sign * end.limit);
    }
  }
  // Size the grid before allocation. Spread filler tracks wider when the drawing is large.
  const maxNodes = options.maxGridNodes ?? 1_000_000;
  let fill = pitch;
  let xs = axis(xv, fill);
  let ys = axis(yv, fill);
  for (let k = 0; xs.length * ys.length > maxNodes && k < 8; k++) {
    fill *= 1.5;
    xs = axis(xv, fill);
    ys = axis(yv, fill);
  }
  if (xs.length * ys.length > maxNodes) {
    throw new Error(`routeCables: drawing needs a ${xs.length}x${ys.length} routing grid, above the limit of ${maxNodes} nodes`);
  }
  const grid = new Grid(xs, ys);

  // Static blocks.
  for (const o of obstacles) grid.forEdgesIn(o.rect, true, (e) => { grid.block[e] = 1; });
  const frameCost = pitch * 3;
  for (const f of frames) {
    const bands: [Rect, boolean][] = [
      [{ x: f.x - clear, y: f.y - clear, w: f.w + 2 * clear, h: 2 * clear }, true],
      [{ x: f.x - clear, y: f.y + f.h - clear, w: f.w + 2 * clear, h: 2 * clear }, true],
      [{ x: f.x - clear, y: f.y - clear, w: 2 * clear, h: f.h + 2 * clear }, false],
      [{ x: f.x + f.w - clear, y: f.y - clear, w: 2 * clear, h: f.h + 2 * clear }, false],
    ];
    for (const [band, horizontal] of bands) {
      grid.forEdgesIn(band, true, (e) => { if (grid.isHorizontal(e) === horizontal) grid.block[e] = 1; });
    }
    // Crossing a frame costs extra, so cables avoid unrelated groups when they can.
    const jLo = lowerBound(grid.ys, f.y);
    const jHi = lowerBound(grid.ys, f.y + f.h + 1e-9);
    for (const bx of [f.x, f.x + f.w]) {
      const i = lowerBound(grid.xs, bx) - 1;
      if (i < 0 || i >= grid.nx - 1) continue;
      for (let j = jLo; j < jHi; j++) {
        const e = j * (grid.nx - 1) + i;
        grid.extra[e] = (grid.extra[e] as number) + frameCost;
      }
    }
    const iLo = lowerBound(grid.xs, f.x);
    const iHi = lowerBound(grid.xs, f.x + f.w + 1e-9);
    for (const by of [f.y, f.y + f.h]) {
      const j = lowerBound(grid.ys, by) - 1;
      if (j < 0 || j >= grid.ny - 1) continue;
      for (let i = iLo; i < iHi; i++) {
        const e = grid.hCount + j * grid.nx + i;
        grid.extra[e] = (grid.extra[e] as number) + frameCost;
      }
    }
  }

  // Lane reservations.
  for (const job of jobs) {
    for (const end of [job.a, job.b]) {
      const start = grid.nodeAt(end.lane.x, end.lane.y);
      end.node = start;
      const base = end.dir < 2 ? grid.x(start) : grid.y(start);
      let n = start;
      grid.addTrunkNode(n, end.id, end.dir);
      end.laneNodes.push(n);
      for (;;) {
        const e = grid.edge(n, end.dir);
        if (e < 0) break;
        const v = grid.step(n, end.dir);
        const dist = Math.abs((end.dir < 2 ? grid.x(v) : grid.y(v)) - base);
        if (dist > end.limit + 1e-6) break;
        grid.addTrunkEdge(e, end.id);
        grid.addTrunkNode(v, end.id, end.dir);
        end.laneEdges.push(e);
        end.laneNodes.push(v);
        n = v;
      }
    }
  }
  // Keep other wires from shadowing a lane closely.
  for (let e = 0; e < grid.edgeCount; e++) {
    if (!grid.isTrunk(e)) continue;
    grid.forNearEdges(e, sep, (f) => { if (!grid.isTrunk(f)) grid.block[f] = 1; });
  }

  const costs = { bend: pitch * 4, cross: pitch * 2, lane: pitch * 8, conflict: pitch * 150 };
  const searcher = new Searcher(grid, costs, options.heuristicWeight ?? 2);
  const maxExpansions = options.maxExpansions ?? 4_000_000 + 40_000 * jobs.length;
  const perSearch = Math.max(20_000, Math.min(2_000_000, grid.nodeCount * 4));
  const labels = new RectIndex(96);
  const labelCtx: LabelContext = { grid, solids, labels, frames, bounds, pitch, gap: labelGap, clearance: clear };

  const full: Window = { i0: 0, i1: grid.nx - 1, j0: 0, j1: grid.ny - 1 };
  // A wire stays on its side of the frame of each of its ends (attachment.ts): an inward wire in the
  // frame, an outward wire out of it. The stage 5 check reads the same rule with the same tolerance.
  const region = (job: Job): { within: Window; holes: Window[] } => {
    const within = { ...full }, holes: Window[] = [];
    for (const [end, other] of [[job.a, job.b], [job.b, job.a]] as const) {
      if (!sides.onFrame(end.pin)) continue;
      const f = items.get(end.pin.owner)!;
      if (sides.inward(end.pin, other.pin)) {
        within.i0 = Math.max(within.i0, lowerBound(grid.xs, f.x - eps));
        within.i1 = Math.min(within.i1, upperBound(grid.xs, f.x + f.w + eps) - 1);
        within.j0 = Math.max(within.j0, lowerBound(grid.ys, f.y - eps));
        within.j1 = Math.min(within.j1, upperBound(grid.ys, f.y + f.h + eps) - 1);
      } else {
        // From the last track on or before one side of the frame to the first on or after the other.
        holes.push({ i0: upperBound(grid.xs, f.x + eps) - 1, i1: lowerBound(grid.xs, f.x + f.w - eps),
          j0: upperBound(grid.ys, f.y + eps) - 1, j1: lowerBound(grid.ys, f.y + f.h - eps) });
      }
    }
    return { within, holes };
  };
  const endpoints = (job: Job, holes: Window[]): Endpoints => ({
    wire: job.index, pinA: job.a.id, pinB: job.b.id, start: job.a.node, goal: job.b.node, exitDir: job.a.dir, enterDir: job.b.dir ^ 1,
    ...(holes.length ? { holes } : {}),
  });
  const windowFor = (job: Job, pad: number, within: Window): Window => {
    const i0 = Math.min(grid.ix(job.a.node), grid.ix(job.b.node));
    const i1 = Math.max(grid.ix(job.a.node), grid.ix(job.b.node));
    const j0 = Math.min(grid.jy(job.a.node), grid.jy(job.b.node));
    const j1 = Math.max(grid.jy(job.a.node), grid.jy(job.b.node));
    return { i0: Math.max(within.i0, i0 - pad), i1: Math.min(within.i1, i1 + pad), j0: Math.max(within.j0, j0 - pad), j1: Math.min(within.j1, j1 + pad) };
  };
  let routed = 0;
  const exhausted = (job: Job): Error => new Error(
    `routeCables: search limit reached at cable ${job.cable.id} (${searcher.expansions} of ${maxExpansions} expansions, ` +
    `${perSearch} per search) ` +
    `with ${routed} of ${jobs.length} cables placed; the drawing is too congested for orthogonal routing`);
  /**
   * Cheapest route in widening windows. Occupancy rules are soft with a high cost, so a
   * free route wins whenever one exists at a reasonable detour; otherwise the route with
   * the fewest conflicts names the wires to move.
   */
  const route = (job: Job): Path | null => {
    const { within, holes } = region(job);
    const ep = endpoints(job, holes);
    let best: Path | null = null;
    let bestScore = Infinity;
    for (const pad of [8, 32, -1]) {
      const left = maxExpansions - searcher.expansions;
      if (left <= 0) throw exhausted(job);
      const p = searcher.find(ep, pad < 0 ? within : windowFor(job, pad, within), true, Math.min(perSearch, left));
      if (!p) continue;
      const score = p.conflictEdges.length + p.conflictNodes.length;
      if (score === 0) return p;
      if (score < bestScore) { best = p; bestScore = score; }
    }
    if (!best && searcher.truncated) throw exhausted(job);
    return best;
  };

  const dirBetween = (a: number, b: number): number => (b === a + 1 ? EAST : b === a - 1 ? WEST : b > a ? SOUTH : NORTH);
  const commit = (job: Job, path: Path, delta: 1 | -1) => {
    const own = (e: number) => grid.isTrunk(e) && grid.isTrunkOf(e, job.a.id, job.b.id);
    path.edges.forEach((e) => {
      if (own(e)) return;
      if (delta > 0) grid.use[e] = job.index;
      else if (grid.use[e] === job.index) grid.use[e] = -1;
      grid.forNearEdges(e, sep, (f) => { grid.near[f] = (grid.near[f] as number) + delta; });
    });
    for (let k = 0; k + 1 < path.nodes.length; k++) {
      const a = path.nodes[k] as number;
      const b = path.nodes[k + 1] as number;
      const d = dirBetween(a, b);
      grid.dirUse[a * 4 + d] = (grid.dirUse[a * 4 + d] as number) + delta;
      grid.dirUse[b * 4 + (d ^ 1)] = (grid.dirUse[b * 4 + (d ^ 1)] as number) + delta;
      if (delta > 0 && k > 0) {
        const prev = path.nodes[k - 1] as number;
        const straight = dirBetween(prev, a) === d;
        if (straight && grid.trunkNodeA[a] !== -1 && !grid.isTrunkNodeOf(a, job.a.id, job.b.id)) job.crossed.push(a);
      }
    }
    for (const n of job.crossed) grid.cross[n] = (grid.cross[n] as number) + delta;
    if (delta < 0) job.crossed = [];
  };
  /** Frees the part of each lane that the routed wire does not use, or reserves it again. */
  const releaseLanes = (job: Job, path: Path | undefined) => {
    for (const end of [job.a, job.b]) {
      if (path) {
        const fromEnd = end === job.b;
        let k = 0;
        const m = path.edges.length;
        while (k < end.laneEdges.length && k < m && path.edges[fromEnd ? m - 1 - k : k] === end.laneEdges[k]) k++;
        end.used = k;
        for (let i = k; i < end.laneEdges.length; i++) grid.removeTrunkEdge(end.laneEdges[i] as number, end.id);
        for (let i = k + 1; i < end.laneNodes.length; i++) grid.removeTrunkNode(end.laneNodes[i] as number, end.id);
      } else if (end.used >= 0) {
        for (let i = end.used; i < end.laneEdges.length; i++) grid.addTrunkEdge(end.laneEdges[i] as number, end.id);
        for (let i = end.used + 1; i < end.laneNodes.length; i++) grid.addTrunkNode(end.laneNodes[i] as number, end.id, end.dir);
        end.used = -1;
      }
    }
  };
  const toPoints = (job: Job, path: Path): Point[] => {
    const raw: Point[] = [centerOf(job.a.pin)];
    for (const n of path.nodes) raw.push({ x: grid.x(n), y: grid.y(n) });
    raw.push(centerOf(job.b.pin));
    const out: Point[] = [];
    for (const p of raw) {
      const last = out[out.length - 1];
      if (last && last.x === p.x && last.y === p.y) continue;
      const prev = out[out.length - 2];
      // Preserve the clip point even on the straight middle lane of a fan.
      const face = (job.a.pin.fan && last === raw[1]) || (job.b.pin.fan && last === raw.at(-2));
      if (!face && last && prev && ((prev.x === last.x && last.x === p.x) || (prev.y === last.y && last.y === p.y))) out[out.length - 1] = p;
      else out.push(p);
    }
    return out;
  };
  const markLabel = (job: Job, box: Rect, delta: 1 | -1) => {
    grid.forEdgesIn(expand(box, clear), true, (e) => {
      grid.lab[e] = (grid.lab[e] as number) + delta;
      if (delta > 0) grid.labOwner[e] = job.index;
    });
  };
  const ripUp = (job: Job) => {
    if (job.path) {
      releaseLanes(job, undefined);
      commit(job, job.path, -1);
      routed--;
    }
    if (job.labelBox) markLabel(job, job.labelBox, -1);
    if (job.labelId !== undefined) labels.remove(job.labelId);
    job.path = undefined;
    job.points = undefined;
    job.labelBox = undefined;
    job.labelId = undefined;
  };

  // Order: aligned facing pairs first, so straight runs win; then primary cables; then short ones.
  const facing = (job: Job): boolean => {
    const { a, b } = job;
    if (a.dir !== (b.dir ^ 1)) return false;
    const ax = grid.x(a.node), ay = grid.y(a.node), bx = grid.x(b.node), by = grid.y(b.node);
    if (a.dir < 2) return ay === by && (bx - ax) * DX[a.dir]! > 0;
    return ax === bx && (by - ay) * DY[a.dir]! > 0;
  };
  const span = (job: Job) => Math.abs(job.a.lane.x - job.b.lane.x) + Math.abs(job.a.lane.y - job.b.lane.y);
  const order = [...jobs].sort((p, q) =>
    Number(facing(q)) - Number(facing(p)) || Number(q.cable.primary) - Number(p.cable.primary) || span(p) - span(q) || p.index - q.index);

  const queue: Job[] = [...order];
  let budget = jobs.length * 4 + 20;
  const nodeUsers = (n: number): number[] => {
    const out: number[] = [];
    for (const j of jobs) if (j.path && j.path.nodes.includes(n)) out.push(j.index);
    return out;
  };
  const blockersOf = (job: Job, path: Path): Set<number> => {
    const out = new Set<number>();
    for (const e of path.conflictEdges) {
      const u = grid.use[e] as number;
      if (u >= 0) out.add(u);
      if ((grid.lab[e] as number) > 0 && (grid.labOwner[e] as number) >= 0) out.add(grid.labOwner[e] as number);
      if ((grid.near[e] as number) > 0) grid.forNearEdges(e, sep, (f) => { if ((grid.use[f] as number) >= 0) out.add(grid.use[f] as number); });
    }
    for (const n of path.conflictNodes) for (const u of nodeUsers(n)) out.add(u);
    out.delete(job.index);
    for (const u of out) if (grid.pinned[u] === 1) out.delete(u);
    return out;
  };
  // A cable moved several times keeps its route from then on, so rerouting converges.
  grid.pinned = new Uint8Array(jobs.length);
  const evict = (job: Job, blockers: Iterable<number>, why: string) => {
    for (const b of blockers) {
      const other = jobs[b];
      if (!other) continue;
      if (++other.evictions >= 3) grid.pinned[b] = 1;
      if (--budget < 0) throw new Error(`routeCables: cable ${job.cable.id} ${why}; routing gave up after repeated rerouting (too congested)`);
      ripUp(other);
      queue.push(other);
    }
  };

  while (queue.length > 0) {
    const job = queue.shift() as Job;
    const path = route(job);
    if (!path) {
      throw new Error(`routeCables: no route for cable ${job.cable.id} from ${describeEnd(job.a)} to ${describeEnd(job.b)}; devices, ports, titles or frame borders enclose an end`);
    }
    if (path.conflictEdges.length + path.conflictNodes.length > 0) {
      // Remember the hot spot, move the wires in the way and try this cable again first.
      for (const e of path.conflictEdges) grid.history[e] = (grid.history[e] as number) + pitch;
      const blockers = blockersOf(job, path);
      if (blockers.size === 0 || --budget < 0) {
        throw new Error(`routeCables: no free route for cable ${job.cable.id} from ${describeEnd(job.a)} to ${describeEnd(job.b)} ` +
          `with ${routed} of ${jobs.length} cables placed; the drawing is too congested for orthogonal routing`);
      }
      evict(job, blockers, 'has no free route');
      queue.unshift(job);
      continue;
    }
    commit(job, path, 1);
    releaseLanes(job, path);
    routed++;
    job.path = path;
    job.points = toPoints(job, path);
    const label = job.cable.label;
    if (!label) continue;
    const size = { w: label.w, h: label.h };
    let spot = placeLabel(job.points, size, job.index, job.a.id, job.b.id, labelCtx, false);
    if (!spot) {
      const relaxed = placeLabel(job.points, size, job.index, job.a.id, job.b.id, labelCtx, true);
      if (!relaxed) throw new Error(`routeCables: no space for label "${label.text}" of cable ${job.cable.id} beside its route`);
      evict(job, relaxed.blockers, `label "${label.text}" has no free space`);
      spot = relaxed;
    }
    job.labelBox = spot.box;
    job.labelId = labels.add(spot.box);
    markLabel(job, spot.box, 1);
  }

  return jobs.map((job) => {
    const wire: Wire = { ...job.cable, points: job.points ?? [] };
    if (job.labelBox) wire.labelBox = job.labelBox;
    return wire;
  });
}
