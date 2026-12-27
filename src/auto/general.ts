/**
 * General placement search. A bounded multi-start search over discrete container slots
 * (rows and order inside each row, see grid.ts): layered starts on both row axes, seeded
 * slot perturbations, hill climbing, a crossing-aware polish, and a few kicks of the best
 * results. The output is a ranked, structurally diverse list of placers. Each placer keeps
 * its slots and measures them again with the network it receives.
 *
 * All limits are work counts, so the result is deterministic and independent of the clock.
 */
import type { Network, Placement } from './types.js';
import { evaluate } from './grid/cost.js';
import { initialSlots, type Strategy } from './grid/init.js';
import { layout, newGeometry, type Geometry, type Slots } from './grid/layout.js';
import { buildModel, type Model } from './grid/model.js';
import { cloneSlots, rng, rowSignOf, search, signature } from './grid/search.js';

const FLOW_RANK = 4;
const W_CROSS = 450;
const W_THROUGH = 350;

const MAX_SEEDS = 24;
const ILS_PER_AXIS = 2;
const ILS_KICKS = 2;
const MAX_PLACEMENTS = 14;
const MIN_DISTANCE = 0.08;
const SEED_WORK = 5_000_000;
const POLISH_WORK = 2_500_000;
/** The work bound of one slot search, in the units that `scoreOf` and `search` count. It is a stop, not a ceiling: no
 * step starts at or after the bound, and the step that reaches it ends with its last evaluation and the record of its
 * result. So the counted work can pass the bound by that evaluation (5,003,370 for a bound of 5,000,000 on a dense
 * sheet). The ranking of the seeds is before the count. The work is a count, so the result is the same on each run. */
export const TOTAL_WORK = 160_000_000;
const POLISH_PASSES = 4;
const ROW_SWAP_MAX = 24;
const ROW_STACK_MAX = 12;
const PERTURB_MAX = 64;
/** Above these sizes the geometric crossing count and the polish are skipped. */
const POLISH_MAX_ITEMS = 160;
const RAW_MAX_EDGES = 600;

type Rows = number[][];
interface Seg { x1: number; y1: number; x2: number; y2: number; u: number; v: number; m: number; lo: number; hi: number; yl: number; yh: number }
interface Score { score: number; work: number }
interface Seed { slots: Slots; rowsAlongX: boolean }
interface Found extends Seed { key: string; score: number; coords: Coords }
interface Coords { row: Float64Array; pos: Float64Array; active: number[] }

const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);

function turn(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  const v = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  return v > 1e-9 ? 1 : v < -1e-9 ? -1 : 0;
}

function crosses(p: Seg, q: Seg): boolean {
  return turn(p.x1, p.y1, p.x2, p.y2, q.x1, q.y1) * turn(p.x1, p.y1, p.x2, p.y2, q.x2, q.y2) < 0
    && turn(q.x1, q.y1, q.x2, q.y2, p.x1, p.y1) * turn(q.x1, q.y1, q.x2, q.y2, p.x2, p.y2) < 0;
}

/** Liang-Barsky: true if the segment has a part inside the open box. */
function hitsBox(s: Seg, x: number, y: number, w: number, h: number): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = s.x2 - s.x1;
  const dy = s.y2 - s.y1;
  const p = [-dx, dx, -dy, dy];
  const q = [s.x1 - x, x + w - s.x1, s.y1 - y, y + h - s.y1];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) { if (q[i]! <= 0) return false; continue; }
    const r = q[i]! / p[i]!;
    if (p[i]! < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
    else { if (r < t0) return false; if (r < t1) t1 = r; }
  }
  return t1 - t0 > 1e-6;
}

const isAncestor = (m: Model, a: number, x: number): boolean => m.chain[x]!.indexOf(a) > 0;

/** Straight-line cable crossings and cables through unrelated boxes, by cable count. */
function rawPenalties(m: Model, g: Geometry): { cross: number; through: number; work: number } {
  const segs: Seg[] = [];
  for (const e of m.edges) {
    if (e.anc !== 0) continue;
    const { u, v } = e;
    const ux = g.x[u]!, uy = g.y[u]!, uw = g.w[u]!, uh = g.h[u]!;
    const vx = g.x[v]!, vy = g.y[v]!, vw = g.w[v]!, vh = g.h[v]!;
    const vcx = vx + vw / 2, vcy = vy + vh / 2;
    const x1 = m.isGroup[u] ? clamp(vcx, ux, ux + uw) : ux + uw / 2;
    const y1 = m.isGroup[u] ? clamp(vcy, uy, uy + uh) : uy + uh / 2;
    const x2 = m.isGroup[v] ? clamp(x1, vx, vx + vw) : vcx;
    const y2 = m.isGroup[v] ? clamp(y1, vy, vy + vh) : vcy;
    segs.push({ x1, y1, x2, y2, u, v, m: e.m, lo: Math.min(x1, x2), hi: Math.max(x1, x2), yl: Math.min(y1, y2), yh: Math.max(y1, y2) });
  }
  let cross = 0;
  let through = 0;
  let work = segs.length;
  segs.sort((a, b) => a.lo - b.lo);
  for (let i = 0; i < segs.length; i++) {
    const p = segs[i]!;
    for (let j = i + 1; j < segs.length; j++) {
      const q = segs[j]!;
      if (q.lo > p.hi) break;
      work++;
      if (q.yh < p.yl || q.yl > p.yh) continue;
      if (p.u === q.u || p.u === q.v || p.v === q.u || p.v === q.v) continue;
      if (crosses(p, q)) cross += p.m * q.m;
    }
  }
  const boxes = Array.from({ length: m.n }, (_, i) => i).sort((a, b) => g.x[a]! - g.x[b]!);
  for (const s of segs) {
    for (const b of boxes) {
      const bx = g.x[b]!;
      if (bx > s.hi) break;
      if (bx + g.w[b]! < s.lo) continue;
      work++;
      if (b === s.u || b === s.v) continue;
      const by = g.y[b]!, bh = g.h[b]!;
      if (by > s.yh || by + bh < s.yl) continue;
      if (m.isGroup[b] ? isAncestor(m, b, s.u) || isAncestor(m, b, s.v) : isAncestor(m, s.u, b) || isAncestor(m, s.v, b)) continue;
      if (hitsBox(s, bx + 2, by + 2, g.w[b]! - 4, bh - 4)) through += s.m;
    }
  }
  return { cross, through, work };
}

/** Ranking key: the grid cost with a stronger flow term, plus geometric crossings when affordable. */
function scoreOf(m: Model, g: Geometry, raw: boolean): Score {
  const parts: Record<string, number> = {};
  const c = evaluate(m, g, parts);
  const rank = c.total + FLOW_RANK * ((parts.flowBack ?? 0) + (parts.flowFlat ?? 0));
  if (!raw) return { score: rank, work: c.work };
  const r = rawPenalties(m, g);
  return { score: rank + W_CROSS * r.cross + W_THROUGH * r.through, work: c.work + r.work };
}

function placementOf(m: Model, g: Geometry): Placement {
  const out: Placement = {};
  for (let i = 0; i < m.n; i++) {
    const node = !m.isGroup[i];
    out[m.ids[i]!] = {
      x: Math.round(g.x[i]!),
      y: Math.round(g.y[i]!),
      w: node ? m.w[i]! : Math.ceil(g.w[i]!),
      h: node ? m.h[i]! : Math.ceil(g.h[i]!),
    };
  }
  return out;
}

/** Cables of one container that run against the row direction or stay in one row. */
function flowViolations(m: Model, ci: number, rows: Rows, rowSign: number): number {
  if (rowSign === 0) return 0;
  const c = m.containers[ci]!;
  const rowOf = new Int32Array(c.members.length);
  rows.forEach((r, ri) => { for (const l of r) rowOf[l] = ri; });
  let bad = 0;
  for (const t of c.intra) {
    if (t.dir === 0) continue;
    if ((rowOf[t.b]! - rowOf[t.a]!) * Math.sign(t.dir) * rowSign <= 0) bad += Math.abs(t.dir);
  }
  return bad;
}

const copyRows = (rows: Rows): Rows => rows.map((r) => [...r]);
const cleanRows = (rows: Rows): Rows => rows.filter((r) => r.length > 0).map((r) => [...r]);
const rowsKey = (rows: Rows): string => rows.map((r) => r.join(',')).join('|');
const keyOf = (s: Seed): string => `${s.rowsAlongX ? 'X' : 'Y'}:${signature(s.slots)}`;

/** Normalized row and order per item, used to compare the structure of two placements. */
function slotCoords(m: Model, slots: Slots): Coords {
  const row = new Float64Array(m.n);
  const pos = new Float64Array(m.n);
  const active: number[] = [];
  m.containers.forEach((c, ci) => {
    if (c.members.length < 2) return;
    const rows = slots[ci]!;
    rows.forEach((r, ri) => r.forEach((l, i) => {
      const item = c.members[l]!;
      row[item] = rows.length > 1 ? ri / (rows.length - 1) : 0.5;
      pos[item] = r.length > 1 ? i / (r.length - 1) : 0.5;
      active.push(item);
    }));
  });
  return { row, pos, active };
}

/** Mean slot distance, 0..1. Mirrored placements count as equal. */
function distance(a: Coords, b: Coords): number {
  if (!a.active.length) return 0;
  let direct = 0;
  let mirrorPos = 0;
  let mirrorBoth = 0;
  for (const i of a.active) {
    const dr = Math.abs(a.row[i]! - b.row[i]!);
    const drInv = Math.abs(a.row[i]! - (1 - b.row[i]!));
    const dp = Math.abs(a.pos[i]! - b.pos[i]!);
    const dpInv = Math.abs(a.pos[i]! - (1 - b.pos[i]!));
    direct += dr + dp;
    mirrorPos += dr + dpInv;
    mirrorBoth += drInv + dpInv;
  }
  return Math.min(direct, mirrorPos, mirrorBoth) / (2 * a.active.length);
}

/** Random slot moves: member swap, move to another or a new row, mirror, row split or merge. */
function perturbSlots(m: Model, base: Slots, rowsAlongX: boolean, rand: () => number, steps: number): Slots {
  const out = cloneSlots(base);
  const rowSign = rowSignOf(m, rowsAlongX);
  const pool = m.containers.map((_, ci) => ci).filter((ci) => m.containers[ci]!.members.length > 1);
  if (!pool.length) return out;
  const pick = (n: number): number => Math.min(n - 1, Math.floor(rand() * n));
  for (let s = 0; s < steps; s++) {
    const ci = pool[pick(pool.length)]!;
    const rows = out[ci]!;
    const op = rand();
    let next: Rows | undefined;
    if (op < 0.45) {
      const count = m.containers[ci]!.members.length;
      const at = (k: number): [number, number] => {
        let ri = 0;
        while (k >= rows[ri]!.length) k -= rows[ri++]!.length;
        return [ri, k];
      };
      const a = at(pick(count));
      const b = at(pick(count));
      if (a[0] !== b[0] || a[1] !== b[1]) {
        next = copyRows(rows);
        const t = next[a[0]]![a[1]]!;
        next[a[0]]![a[1]] = next[b[0]]![b[1]]!;
        next[b[0]]![b[1]] = t;
      }
    } else if (op < 0.72) {
      const from = rows[pick(rows.length)]!;
      const member = from[pick(from.length)]!;
      const rest = rows.map((r) => r.filter((x) => x !== member));
      if (rand() < 0.3) rest.splice(pick(rest.length + 1), 0, [member]);
      else {
        const full = rest.filter((r) => r.length > 0);
        if (full.length) { const to = full[pick(full.length)]!; to.splice(pick(to.length + 1), 0, member); }
        else rest[0] = [member];
      }
      next = cleanRows(rest);
    } else if (op < 0.88) {
      const kind = rand();
      if (kind < 0.45) next = rows.map((r) => [...r].reverse());
      else if (kind < 0.75) { next = copyRows(rows); next[pick(next.length)]!.reverse(); }
      else if (rowSign === 0 && rows.length > 1) next = copyRows(rows).reverse();
    } else if (rowSign === 0) {
      const wide = rows.map((_, ri) => ri).filter((ri) => rows[ri]!.length >= 2);
      if (wide.length && (rows.length < 2 || rand() < 0.5)) {
        const ri = wide[pick(wide.length)]!;
        const cut = 1 + pick(rows[ri]!.length - 1);
        next = copyRows(rows);
        next.splice(ri, 1, next[ri]!.slice(0, cut), next[ri]!.slice(cut));
      } else if (rows.length >= 2) {
        const ri = pick(rows.length - 1);
        next = copyRows(rows);
        next.splice(ri, 2, [...next[ri]!, ...next[ri + 1]!]);
      }
    }
    // Flow is a strong preference: a move must not add cables against it.
    if (next?.length && (rowSign === 0 || flowViolations(m, ci, next, rowSign) <= flowViolations(m, ci, rows, rowSign))) out[ci] = next;
  }
  return out;
}

/** Local member index per item for every container: the direct member that holds the item. */
function branches(m: Model): Map<number, number>[] {
  const out = m.containers.map(() => new Map<number, number>());
  for (let i = 0; i < m.n; i++) {
    for (const x of m.chain[i]!) {
      const ci = m.memberOf[x]!;
      out[ci]!.set(i, m.containers[ci]!.local.get(x)!);
    }
  }
  return out;
}

/**
 * Crossing-aware descent on whole containers and rows: mirror a container, reverse its row
 * stack, swap two rows, reverse one row, swap two members of a row, and sort rows by the
 * mean position of connected neighbours. A move stays only if the score falls.
 */
function polish(m: Model, start: Slots, rowsAlongX: boolean, budget: number): { slots: Slots; work: number; improved: boolean } {
  const slots = cloneSlots(start);
  const g = newGeometry(m);
  const rowSign = rowSignOf(m, rowsAlongX);
  const branch = branches(m);
  let work = 0;
  let improved = false;
  const measure = (): number => {
    layout(m, slots, rowsAlongX, g);
    const s = scoreOf(m, g, true);
    work += s.work + m.n;
    return s.score;
  };
  let cur = measure();
  const mid = (i: number): number => (rowsAlongX ? g.x[i]! + g.w[i]! / 2 : g.y[i]! + g.h[i]! / 2);

  for (let pass = 0; pass < POLISH_PASSES && work < budget; pass++) {
    let moved = false;
    for (let ci = 0; ci < m.containers.length && work < budget; ci++) {
      const c = m.containers[ci]!;
      if (c.members.length < 2) continue;
      const attempt = (rows: Rows): void => {
        if (work >= budget) return;
        const saved = slots[ci]!;
        const next = cleanRows(rows);
        if (rowsKey(next) === rowsKey(saved)) return;
        if (rowSign !== 0 && flowViolations(m, ci, next, rowSign) > flowViolations(m, ci, saved, rowSign)) return;
        slots[ci] = next;
        const s = measure();
        if (s < cur - 1e-6) { cur = s; moved = improved = true; } else slots[ci] = saved;
      };
      const swapped = <T>(xs: T[], i: number, j: number): T[] => {
        const out = [...xs];
        out[i] = xs[j]!;
        out[j] = xs[i]!;
        return out;
      };
      const rows = (): Rows => slots[ci]!;

      attempt(rows().map((r) => [...r].reverse()));
      if (rows().length > 1) attempt([...rows()].reverse());
      if (rows().length > 1 && rows().length <= ROW_STACK_MAX) {
        for (let a = 0; a < rows().length; a++) for (let b = a + 1; b < rows().length; b++) attempt(swapped(rows(), a, b));
      }
      for (let ri = 0; ri < rows().length; ri++) {
        if (rows()[ri]!.length > 1) attempt(rows().map((r, k) => (k === ri ? [...r].reverse() : r)));
      }
      for (let ri = 0; ri < rows().length; ri++) {
        const len = rows()[ri]!.length;
        if (len < 2 || len > ROW_SWAP_MAX) continue;
        for (let i = 0; i < len; i++) for (let j = i + 1; j < len; j++) attempt(rows().map((r, k) => (k === ri ? swapped(r, i, j) : r)));
      }
      if (work >= budget) break;

      // Sort each row by the mean position of neighbours in other rows and outside.
      layout(m, slots, rowsAlongX, g);
      const rowOf = new Int32Array(c.members.length);
      rows().forEach((r, ri) => { for (const l of r) rowOf[l] = ri; });
      const sumW = new Float64Array(c.members.length);
      const sumP = new Float64Array(c.members.length);
      for (const e of m.edges) {
        const bu = branch[ci]!.get(e.u);
        const bv = branch[ci]!.get(e.v);
        if (bu === undefined && bv === undefined) continue;
        if (bu !== undefined && bv !== undefined && rowOf[bu] === rowOf[bv]) continue;
        const w = e.m + 2 * e.prim;
        if (bu !== undefined) { sumW[bu]! += w; sumP[bu]! += w * mid(e.v); }
        if (bv !== undefined) { sumW[bv]! += w; sumP[bv]! += w * mid(e.u); }
      }
      const sorted = rows().map((r) => r
        .map((l, idx) => ({ l, idx, target: sumW[l]! > 0 ? sumP[l]! / sumW[l]! : mid(c.members[l]!) }))
        .sort((a, b) => a.target - b.target || a.idx - b.idx)
        .map((x) => x.l));
      attempt(sorted);
      for (let ri = 0; ri < sorted.length; ri++) {
        if (sorted[ri]!.length > 1) attempt(rows().map((r, k) => (k === ri ? sorted[ri]! : r)));
      }
    }
    if (!moved) break;
  }
  return { slots, work, improved };
}

/** Layered starts on both row axes, cheapest first and alternating, then seeded perturbations. */
function initialSeeds(m: Model, raw: boolean): Seed[] {
  const f = m.net.flow;
  const along = f === 'TB' || f === 'BT';
  const rev = f === 'BT' || f === 'RL';
  const spec = (strategy: Strategy, rowsAlongX: boolean, reverse: boolean) => ({ strategy, rowsAlongX, reverse });
  const specs = f
    ? [spec('flow', along, rev), spec('hub', along, rev), spec('flow', !along, false), spec('hub', !along, false), spec('hub', !along, true), spec('flow', !along, true)]
    : [spec('hub', true, false), spec('hub', false, false), spec('flow', true, false), spec('flow', false, false),
      spec('hub', true, true), spec('hub', false, true), spec('flow', true, true), spec('flow', false, true)];
  const g = newGeometry(m);
  const seen = new Set<string>();
  const axes: [(Seed & { cost: number })[], (Seed & { cost: number })[]] = [[], []];
  for (const s of specs) {
    const seed = { slots: initialSlots(m, s.strategy, s.rowsAlongX, s.reverse), rowsAlongX: s.rowsAlongX };
    if (seen.has(keyOf(seed))) continue;
    seen.add(keyOf(seed));
    layout(m, seed.slots, seed.rowsAlongX, g);
    axes[s.rowsAlongX ? 0 : 1].push({ ...seed, cost: scoreOf(m, g, raw).score });
  }
  for (const list of axes) list.sort((a, b) => a.cost - b.cost);
  const seeds: Seed[] = [];
  for (let i = 0; i < Math.max(axes[0].length, axes[1].length); i++) {
    for (const list of axes) if (list[i]) seeds.push(list[i]!);
  }
  for (let k = 1; seeds.length < MAX_SEEDS && k <= MAX_SEEDS * 6; k++) {
    const list = axes[k % 2 === 1 ? 0 : 1].length ? axes[k % 2 === 1 ? 0 : 1] : axes[k % 2 === 1 ? 1 : 0];
    const base = list[Math.floor((k - 1) / 2) % list.length]!;
    const steps = Math.min(PERTURB_MAX, Math.max(2, Math.ceil(m.n / 6))) + ((k - 1) % 4);
    const seed = { slots: perturbSlots(m, base.slots, base.rowsAlongX, rng((k * 2654435761) >>> 0), steps), rowsAlongX: base.rowsAlongX };
    if (seen.has(keyOf(seed))) continue;
    seen.add(keyOf(seed));
    seeds.push(seed);
  }
  return seeds;
}

/** Best first, skipping results too close to one already taken. */
function diverse(sorted: Found[], count: number): Found[] {
  const out: Found[] = [];
  for (const item of sorted) {
    if (out.length >= count) break;
    if (!out.some((o) => distance(o.coords, item.coords) < MIN_DISTANCE)) out.push(item);
  }
  return out;
}

function searchPlacements(m: Model, budget:number): Seed[] {
  const raw = m.edges.length <= RAW_MAX_EDGES;
  const fine = raw && m.n <= POLISH_MAX_ITEMS;
  const g = newGeometry(m);
  const found = new Map<string, Found>();
  let work = 0;

  const record = (seed: Seed): void => {
    layout(m, seed.slots, seed.rowsAlongX, g);
    const s = scoreOf(m, g, raw);
    work += s.work;
    const key = keyOf(seed);
    const old = found.get(key);
    if (!old || s.score < old.score - 1e-6) found.set(key, { ...seed, key, score: s.score, coords: slotCoords(m, seed.slots) });
  };
  const optimize = (seed: Seed): void => {
    if (work >= budget) return;
    const r = search(m, seed.slots, seed.rowsAlongX, Math.min(SEED_WORK, budget - work));
    work += r.work;
    record({ slots: r.slots, rowsAlongX: seed.rowsAlongX });
    if (!fine || work >= budget) return;
    const p = polish(m, r.slots, seed.rowsAlongX, Math.min(POLISH_WORK, budget - work));
    work += p.work;
    if (p.improved) record({ slots: p.slots, rowsAlongX: seed.rowsAlongX });
  };
  const ranked = (rowsAlongX: boolean): Found[] =>
    [...found.values()].filter((p) => p.rowsAlongX === rowsAlongX).sort((a, b) => a.score - b.score);

  for (const seed of initialSeeds(m, raw)) optimize(seed);

  // Iterated local search: kick the best distinct results of each axis and search again.
  let kick = 1000;
  for (const base of [...diverse(ranked(true), ILS_PER_AXIS), ...diverse(ranked(false), ILS_PER_AXIS)]) {
    for (let k = 0; k < ILS_KICKS; k++) {
      kick++;
      optimize({ slots: perturbSlots(m, base.slots, base.rowsAlongX, rng((kick * 2654435761) >>> 0), 3 + (k % 3)), rowsAlongX: base.rowsAlongX });
    }
  }

  // Alternate the two axes, best first, then fill with the remaining results by score.
  const lists = [diverse(ranked(true), MAX_PLACEMENTS), diverse(ranked(false), MAX_PLACEMENTS)];
  const selected: Found[] = [];
  const used = new Set<string>();
  const take = (item: Found | undefined): void => {
    if (!item || used.has(item.key) || selected.length >= MAX_PLACEMENTS) return;
    used.add(item.key);
    selected.push(item);
  };
  for (let i = 0; i < Math.max(lists[0]!.length, lists[1]!.length); i++) for (const list of lists) take(list[i]);
  for (const item of [...found.values()].sort((a, b) => a.score - b.score)) take(item);
  return selected;
}

/** True if the slots name every direct member of every container of the model exactly once. */
function fits(m: Model, slots: Slots): boolean {
  if (slots.length !== m.containers.length) return false;
  return m.containers.every((c, ci) => {
    const flat = slots[ci]!.flat();
    return flat.length === c.members.length && new Set(flat).size === flat.length && flat.every((l) => l >= 0 && l < c.members.length);
  });
}

/**
 * Ranked placers for the network, best first with the two row axes alternating. There is
 * always at least one. Each placer keeps its slots and lays them out with the sizes of
 * the network it receives, which must have the same items as the searched one.
 * `budget` is the work bound of the slot search: a stop after the last evaluation (`TOTAL_WORK`).
 */
export function generalPlacements(net: Network, budget=TOTAL_WORK): Array<(sizedNet: Network) => Placement> {
  const model = buildModel(net);
  if (model.n === 0) return [() => ({})];
  return searchPlacements(model,budget).map(({ slots, rowsAlongX }) => (sizedNet: Network): Placement => {
    const m = buildModel(sizedNet);
    if (m.n === 0) return {};
    const g = newGeometry(m);
    // A network with other items cannot reuse the slots: use a plain layered start.
    layout(m, fits(m, slots) ? slots : initialSlots(m, 'hub', rowsAlongX, false), rowsAlongX, g);
    return placementOf(m, g);
  });
}
