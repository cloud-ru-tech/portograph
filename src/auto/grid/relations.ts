/**
 * The packer of the `relations` strategy. It keeps the slots of one layered start and takes all heights from one solve
 * of the whole sheet, so a row across frames and an order against the links hold in world y. Only a suggestion of the
 * start can give way (R4: each one is tried once a pack); a statement never does.
 */
import { Bounds, half, type Bound } from '../../placement/bounds.js';
import type { CompiledPlacement, CompiledStatement } from '../../placement/compile.js';
import { isRequired } from '../../placement/statements.js';
import type { Depths } from '../place.js';
import type { Network, Placement } from '../types.js';
import { arrange, GAP, labelRoom, layout, newGeometry, PAD, type Geometry, type Overhang } from './layout.js';
import { buildModel, type Model } from './model.js';
import { seedSlots, type Seed } from './relation-seeds.js';

/** Which preferences join the requirements, and in which order they are tried. */
export type Preferences = 'canonical' | 'reverse' | 'none';

/** The vertices of an item: the centre of a node or a bar, or the two edges of a frame. `up` and `down` are the terminals outside it. */
type Vertices = { up: number; down: number; mid: number; h: number } | { up: number; down: number; top: number; bottom: number };
interface Edge { v: number; off: number }

/** The heights of one pack: the tree, the statements and the kept suggestions. */
class Sheet {
  readonly bounds = new Bounds();
  private readonly items: Vertices[];

  constructor(private readonly m: Model, depths: Depths) {
    this.items = m.ids.map((id, i) => {
      const d = depths.get(id)!, ends = { up: half(d.N), down: half(d.S) };
      return m.isGroup[i] ? { ...ends, top: this.bounds.vertex(), bottom: this.bounds.vertex() }
        : { ...ends, mid: this.bounds.vertex(), h: half(m.h[i]! / 2) };
    });
    // Parents first, so that a frame passes its height down once.
    for (const ci of [...m.postOrder].reverse()) {
      const { group, members } = m.containers[ci]!;
      if (group < 0) continue;
      const g = this.items[group]!;
      if (!('top' in g)) continue;
      const ledge = m.titleH[group]! + 16, low = m.titleLow[group]!;
      this.require(() => [{ from: g.top, to: g.bottom, gap: half(m.h[group]!) }]);
      for (const i of members) {
        const { up, down } = this.items[i]!, a = this.head(i), b = this.foot(i);
        const above = PAD + (low ? 0 : ledge) + g.up + up, below = PAD + (low ? ledge : 0) + g.down + down;
        this.require(() => [{ from: g.top, to: a.v, gap: half(above + a.off) }, { from: b.v, to: g.bottom, gap: half(below + b.off) }]);
      }
    }
  }

  /** The body edge of an item: a vertex and its distance from it. */
  private head(i: number): Edge { const x = this.items[i]!; return 'top' in x ? { v: x.top, off: 0 } : { v: x.mid, off: x.h }; }
  private foot(i: number): Edge { const x = this.items[i]!; return 'top' in x ? { v: x.bottom, off: 0 } : { v: x.mid, off: x.h }; }

  /** The tree and the proven statements always hold, whatever the lengths are. */
  require(unit: () => readonly Bound[]) { if (!this.bounds.add(unit)) throw new Error('The heights of the placement relations have no solution'); }

  /** All of `upper` over all of `lower`, terminals included, with `room` between them. */
  over(upper: number, lower: number, room: number): Bound {
    const a = this.foot(upper), b = this.head(lower);
    return { from: a.v, to: b.v, gap: half(a.off + this.items[upper]!.down + room + this.items[lower]!.up + b.off) };
  }

  /** Every member of one row over every member of the next: one vertex between them. */
  cut(upper: readonly number[], lower: readonly number[], room: number): Bound[] {
    const v = this.bounds.vertex();
    return [
      ...upper.map(i => { const a = this.foot(i); return { from: a.v, to: v, gap: half(a.off + this.items[i]!.down) }; }),
      ...lower.map(i => { const b = this.head(i); return { from: v, to: b.v, gap: half(room + this.items[i]!.up + b.off) }; }),
    ];
  }

  /**
   * One centre for all of `members`. The centre of a frame is no vertex, so a frame in a row keeps the height that its
   * members need now. A later suggestion that would lengthen it at one edge, and so move its centre, is infeasible.
   */
  row(members: readonly number[]): Bound[] {
    const v = this.bounds.vertex();
    return members.flatMap((i): Bound[] => {
      const x = this.items[i]!;
      if (!('top' in x)) return [{ from: x.mid, to: v, gap: 0 }, { from: v, to: x.mid, gap: 0 }];
      const h = (this.bounds.at[x.bottom]! - this.bounds.latest(x.top)) / 2;
      return [{ from: x.bottom, to: x.top, gap: -2 * h }, { from: x.top, to: v, gap: h }, { from: v, to: x.top, gap: -h }, { from: v, to: x.bottom, gap: h }];
    });
  }

  centre(i: number) { const x = this.items[i]!, { at } = this.bounds; return 'top' in x ? (at[x.top]! + at[x.bottom]!) / 2 : at[x.mid]!; }
  /** The body, and the same with its terminals. */
  span(i: number) {
    const a = this.head(i), b = this.foot(i), { at } = this.bounds, { up, down } = this.items[i]!;
    const top = at[a.v]! - a.off, bottom = at[b.v]! + b.off;
    return { top, bottom, from: top - up, to: bottom + down };
  }
  /** The least solution hangs each frame from the highest place that it can have. Pull the top down to its members. */
  tighten() {
    for (const ci of this.m.postOrder) {
      const x = this.items[this.m.containers[ci]!.group];
      if (x && 'top' in x) this.bounds.at[x.top] = this.bounds.latest(x.top);
    }
  }
}

function statementBounds(sheet: Sheet, index: ReadonlyMap<string, number>, s: CompiledStatement): Bound[] {
  return s.operator === 'sameRow' ? sheet.row(s.ids.map(id => index.get(id)!))
    : s.pairs.map(p => sheet.over(index.get(p.upper)!, index.get(p.lower)!, GAP));
}

/** The members of a container with a lost cut, along x: apart where their heights meet, each block on the middle. */
function spread(m: Model, ci: number, rows: number[][], sheet: Sheet, g: Geometry, overhang: Overhang) {
  const c = m.containers[ci]!, label = labelRoom(c, true);
  const reach = (l: number, side: keyof Overhang) => g.w[c.members[l]!]! / 2 + overhang[side][c.members[l]!]!;
  const span = c.members.map(i => sheet.span(i)), cx = c.members.map(() => 0);
  const block = rows.map((_, ri) => ri);
  const join = (a: number, b: number) => { const [to, from] = [Math.min(block[a]!, block[b]!), Math.max(block[a]!, block[b]!)]; block.forEach((x, ri) => { if (x === from) block[ri] = to; }); };
  const placed: { l: number; ri: number }[] = [];
  rows.forEach((row, ri) => row.forEach(l => {
    cx[l] = reach(l, 'left');
    for (const p of placed) {
      if (span[p.l]!.to + GAP <= span[l]!.from || span[l]!.to + GAP <= span[p.l]!.from) continue;
      cx[l] = Math.max(cx[l]!, cx[p.l]! + reach(p.l, 'right') + GAP + label(p.l, l) + reach(l, 'left'));
      join(p.ri, ri);
    }
    placed.push({ l, ri });
  }));
  const cw = Math.max(0, ...placed.map(({ l }) => cx[l]! + reach(l, 'right')));
  for (const id of new Set(block)) {
    const own = placed.filter(p => block[p.ri] === id);
    const lo = Math.min(...own.map(({ l }) => cx[l]! - reach(l, 'left'))), hi = Math.max(...own.map(({ l }) => cx[l]! + reach(l, 'right')));
    for (const { l } of own) cx[l]! += (cw - lo - hi) / 2;
  }
  return { cx, cw };
}

/** The preferences that hold together with the requirements, each tried once. */
function chosen(relations: CompiledPlacement, preferences: Preferences, feasible: (statements: CompiledStatement[]) => boolean) {
  const kept = relations.statements.filter(isRequired);
  const wishes = preferences === 'none' ? [] : relations.statements.filter(s => !isRequired(s));
  for (const wish of preferences === 'reverse' ? wishes.reverse() : wishes) if (feasible([...kept, wish])) kept.push(wish);
  return kept;
}

/**
 * The suggestions of the seed that gave way: in the last pack the cuts between rows (or neighbours in a column) and the common
 * row centres; and `layers`, the authored rows that the seed could not keep on one layer beside the order of `above`.
 */
export interface Dropped { cuts: number; rows: number; layers: number }

/**
 * A packer for `placeSolved`. The slots and the statements stay the same from pack to pack; the sizes and depths change.
 * `dropped` is told after each pack.
 */
export function relationPacker(network: Network, relations: CompiledPlacement, seed: Seed, preferences: Preferences, dropped?: (counts: Dropped) => void) {
  let seeded: ReturnType<typeof seedSlots> | undefined, statements: CompiledStatement[] | undefined;
  return (net: Network, depths: Depths): Placement => {
    const m = buildModel(net), index = new Map(m.ids.map((id, i) => [id, i]));
    const start = () => new Sheet(m, depths);
    statements ??= chosen(relations, preferences, all => {
      const sheet = start();
      return all.every(s => sheet.bounds.add(() => statementBounds(sheet, index, s)));
    });
    const { slots, axes, left } = seeded ??= seedSlots(m, statements, seed);
    const g = newGeometry(m);
    // The ordinary layout of the same slots gives the room between the rows, and the sizes of the frames for it.
    layout(m, slots, axes, g);
    const gutters = m.containers.map((_, ci) => arrange(m, ci, slots[ci]!, axes[ci]!, g).gutters);
    const sheet = start();
    for (const s of statements) sheet.require(() => statementBounds(sheet, index, s));

    const lost = new Set<number>(), gone: Dropped = { cuts: 0, rows: 0, layers: left };
    const cut = (ci: number, unit: () => Bound[]) => { if (!sheet.bounds.add(unit)) { lost.add(ci); gone.cuts++; } };
    for (const ci of m.postOrder) {
      const { members } = m.containers[ci]!, rows = slots[ci]!.map(row => row.map(l => members[l]!));
      if (axes[ci]) for (let ri = 1; ri < rows.length; ri++) {
        cut(ci, () => sheet.cut(rows[ri - 1]!, rows[ri]!, GAP + gutters[ci]![ri - 1]!));
      } else {
        const label = labelRoom(m.containers[ci]!, false);
        slots[ci]!.forEach((row, ri) => row.slice(1).forEach((l, i) => {
          cut(ci, () => [sheet.over(rows[ri]![i]!, rows[ri]![i + 1]!, GAP + label(row[i]!, l))]);
        }));
      }
    }
    for (const ci of m.postOrder) if (axes[ci]) {
      const { members } = m.containers[ci]!;
      for (const row of slots[ci]!) if (row.length > 1 && !sheet.bounds.add(() => sheet.row(row.map(l => members[l]!)))) gone.rows++;
    }
    dropped?.(gone);
    sheet.tighten();

    const side = (face: 'E' | 'W') => m.ids.map(id => depths.get(id)![face]);
    const overhang: Overhang = { left: side('W'), right: side('E') };
    const pads = m.containers.map(({ group }) => { const d = depths.get(m.ids[group]!); return { left: PAD + (d?.W ?? 0), right: PAD + (d?.E ?? 0) }; });
    g.w = [...m.w];
    g.h = m.ids.map((_, i) => { const { top, bottom } = sheet.span(i); return m.isGroup[i] ? bottom - top : m.h[i]!; });
    const along = m.containers.map((): { cx: number[]; cw: number } => ({ cx: [], cw: 0 }));
    for (const ci of m.postOrder) {
      along[ci] = lost.has(ci) ? spread(m, ci, slots[ci]!, sheet, g, overhang) : arrange(m, ci, slots[ci]!, axes[ci]!, g, overhang);
      const { group } = m.containers[ci]!, { left, right } = pads[ci]!;
      if (group >= 0) g.w[group] = Math.ceil(Math.max(m.w[group]!, along[ci]!.cw + left + right, m.titleW[group]! + 2 * PAD));
    }
    for (const ci of [...m.postOrder].reverse()) {
      const { group, members } = m.containers[ci]!, { left, right } = pads[ci]!, { cx, cw } = along[ci]!;
      const from = group < 0 ? 0 : g.x[group]! + left + (g.w[group]! - left - right - cw) / 2;
      members.forEach((i, l) => { g.x[i] = Math.round(from + cx[l]! - g.w[i]! / 2); });
    }
    // World y is the solution itself. Rounding each box alone would split a row of bodies with odd and even heights.
    return Object.fromEntries(m.ids.map((id, i) => [id, { x: g.x[i]!, y: sheet.centre(i) - g.h[i]! / 2, w: g.w[i]!, h: g.h[i]! }]));
  };
}
