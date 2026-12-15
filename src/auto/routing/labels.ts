/** Link label placement beside routed wires. */
import type { Point, Rect } from '../types.js';
import type { Grid } from './grid.js';

export function expand(r: Rect, m: number): Rect {
  return { x: r.x - m, y: r.y - m, w: r.w + 2 * m, h: r.h + 2 * m };
}

/** Open rectangles overlap: touching borders do not count. */
export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** Bucketed rectangle set for overlap queries. */
export class RectIndex {
  private readonly cells = new Map<number, number[]>();
  private readonly rects: (Rect | undefined)[] = [];

  constructor(private readonly size: number) {}

  private keys(r: Rect): number[] {
    const s = this.size;
    const out: number[] = [];
    const x0 = Math.floor(r.x / s);
    const x1 = Math.floor((r.x + r.w) / s);
    const y0 = Math.floor(r.y / s);
    const y1 = Math.floor((r.y + r.h) / s);
    for (let i = x0; i <= x1; i++) for (let j = y0; j <= y1; j++) out.push((i + 32768) * 65536 + (j + 32768));
    return out;
  }

  add(r: Rect): number {
    const id = this.rects.length;
    this.rects.push(r);
    for (const k of this.keys(r)) {
      const list = this.cells.get(k);
      if (list) list.push(id);
      else this.cells.set(k, [id]);
    }
    return id;
  }

  remove(id: number): void {
    const r = this.rects[id];
    if (!r) return;
    this.rects[id] = undefined;
    for (const k of this.keys(r)) {
      const list = this.cells.get(k);
      if (!list) continue;
      const at = list.indexOf(id);
      if (at >= 0) list.splice(at, 1);
    }
  }

  hits(r: Rect): boolean {
    for (const k of this.keys(r)) {
      const list = this.cells.get(k);
      if (!list) continue;
      for (const id of list) {
        const o = this.rects[id];
        if (o && overlaps(o, r)) return true;
      }
    }
    return false;
  }
}

export interface LabelContext {
  grid: Grid;
  /** Bodies of devices, ports and titles. Labels never overlap them. */
  solids: RectIndex;
  labels: RectIndex;
  frames: Rect[];
  bounds: Rect;
  pitch: number;
  /** Distance between a label and its own wire. */
  gap: number;
  /** Minimum distance between a label and any unrelated wire. */
  clearance: number;
}

export interface LabelSpot {
  box: Rect;
  /** Wires that must move for this spot; empty for a free spot. */
  blockers: number[];
}

interface Candidate { box: Rect; cost: number; online: boolean }

/** The joints where a polyline changes direction. Repeated waypoints do not split a turn,
 * and a straight joint is no bend. */
export function bends(points: readonly Point[]): Point[] {
  const found: Point[] = [];
  let a: Point | undefined;
  let b = points[0]!;
  for (let i = 1; i < points.length; i++) {
    const c = points[i]!;
    if (b.x === c.x && b.y === c.y) continue;
    if (a && Math.abs((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)) > 1e-5) found.push(b);
    a = b;
    b = c;
  }
  return found;
}

/** Inline labels may hide a straight run, but never a change of direction.
 * Touching the border is allowed. */
export function coversBend(box: Rect, points: readonly Point[]): boolean {
  return bends(points).some(b => b.x > box.x && b.x < box.x + box.w && b.y > box.y && b.y < box.y + box.h);
}

function crossesFrame(r: Rect, f: Rect): boolean {
  if (!overlaps(r, expand(f, 0.001))) return false;
  const inside = r.x > f.x && r.y > f.y && r.x + r.w < f.x + f.w && r.y + r.h < f.y + f.h;
  const encloses = r.x < f.x && r.y < f.y && r.x + r.w > f.x + f.w && r.y + r.h > f.y + f.h;
  return !inside && !encloses;
}

function candidates(points: Point[], w: number, h: number, ctx: LabelContext): Candidate[] {
  const lengths: number[] = [];
  let total = 0;
  for (let k = 0; k + 1 < points.length; k++) {
    const a = points[k] as Point;
    const b = points[k + 1] as Point;
    const len = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    lengths.push(len);
    total += len;
  }
  const mid = total / 2;
  const out: Candidate[] = [];
  const { gap, pitch } = ctx;
  let arc = 0;
  for (let k = 0; k + 1 < points.length; k++) {
    const a = points[k] as Point;
    const b = points[k + 1] as Point;
    const len = lengths[k] as number;
    if (len <= 0) continue;
    const horizontal = a.y === b.y;
    const ux = Math.sign(b.x - a.x);
    const uy = Math.sign(b.y - a.y);
    const steps = new Set<number>([len / 2]);
    for (let t = 0; t <= len; t += pitch / 2) steps.add(t);
    steps.add(len);
    for (const t of steps) {
      const px = a.x + ux * t;
      const py = a.y + uy * t;
      const base = Math.abs(arc + t - mid) + (horizontal ? 0 : pitch);
      if (horizontal) {
        out.push({ box: { x: px - w / 2, y: py - gap - h, w, h }, cost: base, online: false });
        out.push({ box: { x: px - w / 2, y: py + gap, w, h }, cost: base + 0.5, online: false });
      } else {
        out.push({ box: { x: px + gap, y: py - h / 2, w, h }, cost: base, online: false });
        out.push({ box: { x: px - gap - w, y: py - h / 2, w, h }, cost: base + 0.5, online: false });
      }
      out.push({ box: { x: px - w / 2, y: py - h / 2, w, h }, cost: base, online: true });
    }
    arc += len;
  }
  out.sort((p, q) => p.cost - q.cost);
  return out;
}

interface Verdict { ok: boolean; own: number; foreign: number[] }

function judge(box: Rect, wire: number, pinA: number, pinB: number, ctx: LabelContext, relaxed: boolean): Verdict {
  const fail: Verdict = { ok: false, own: 0, foreign: [] };
  const { bounds, grid } = ctx;
  if (box.x < bounds.x || box.y < bounds.y || box.x + box.w > bounds.x + bounds.w || box.y + box.h > bounds.y + bounds.h) return fail;
  const padded = expand(box, ctx.gap);
  if (ctx.solids.hits(padded) || ctx.labels.hits(padded)) return fail;
  for (const f of ctx.frames) if (crossesFrame(padded, f)) return fail;
  const foreign = new Set<number>();
  let hard = false;
  grid.forEdgesIn(expand(box, ctx.clearance), true, (e) => {
    if (hard) return;
    if (grid.isTrunk(e)) {
      if (!grid.isTrunkOf(e, pinA, pinB)) hard = true;
      return;
    }
    const u = grid.use[e] as number;
    if (u >= 0 && u !== wire) {
      if (grid.pinned[u] === 1) hard = true;
      else foreign.add(u);
    }
  });
  if (hard || (!relaxed && foreign.size > 0)) return fail;
  let own = 0;
  grid.forEdgesIn(box, true, (e) => {
    if (grid.use[e] === wire || (grid.isTrunk(e) && grid.isTrunkOf(e, pinA, pinB))) own++;
  });
  return { ok: true, own, foreign: [...foreign] };
}

/** Best label spot. Strict mode returns only free spots. Relaxed mode may name blocking wires. */
export function placeLabel(
  points: Point[], size: { w: number; h: number }, wire: number, pinA: number, pinB: number,
  ctx: LabelContext, relaxed: boolean,
): LabelSpot | null {
  const list = candidates(points, size.w, size.h, ctx);
  let best: { box: Rect; score: number; blockers: number[] } | null = null;
  for (const c of list) {
    if (coversBend(c.box, points)) continue;
    const v = judge(c.box, wire, pinA, pinB, ctx, relaxed);
    if (!v.ok) continue;
    // Prefer a spot beside the wire, then one where the own line does not run through the text.
    const score = c.cost + (c.online ? 1e6 : 0) + (v.own > 0 && !c.online ? 1e5 : 0) + v.foreign.length * 1e7;
    if (!best || score < best.score) best = { box: c.box, score, blockers: v.foreign };
    if (!relaxed && !c.online && v.own === 0) break;
  }
  return best ? { box: best.box, blockers: best.blockers } : null;
}
