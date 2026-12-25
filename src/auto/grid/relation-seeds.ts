/** The slots of a solved start. The seed reads the relations, so that fewer of its suggestions give way to them. */
import type { CompiledStatement } from '../../placement/compile.js';
import { initContainer, lengths, orderRows, shortenRows, wrap, type Anchor, type Order, type Strategy } from './init.js';
import { layout, newGeometry, type Geometry, type Slots } from './layout.js';
import { pull, type Container, type Model } from './model.js';

/**
 * How a start puts the members of each container into slots. Without a flow no axis is authored, so `axis` gives it: rows
 * everywhere, columns everywhere, or `relations`: columns where a row crosses the members of the container, else rows.
 */
export interface Seed { layers: Strategy; axis: 'rows' | 'columns' | 'relations' }

/** What the statements say about the direct members of one container: the order, and for each `sameRow` the members that hold its nodes. */
interface Said { over: Order['over']; rows: number[][] }

function memberOrders(m: Model, statements: readonly CompiledStatement[]): Said[] {
  const index = new Map(m.ids.map((id, i) => [id, i]));
  return m.containers.map((c, ci) => {
    const own = (i: number) => m.memberOf[i] === ci;
    const over = statements.flatMap(s => s.pairs).map(p => [index.get(p.upper)!, index.get(p.lower)!] as const)
      .filter(pair => pair.every(own)).map(([a, b]) => [c.local.get(a)!, c.local.get(b)!] as const);
    const rows = statements.filter(s => s.operator === 'sameRow')
      .map(s => [...new Set(s.ids.flatMap(id => m.chain[index.get(id)!]!.filter(own)).map(i => c.local.get(i)!))]).filter(row => row.length > 1);
    return { over, rows };
  });
}

/** Add a row. Rows that share a member become one. */
function join(level: Order['level'], row: readonly number[]): number[][] {
  const met = level.filter(r => r.some(l => row.includes(l)));
  return [...level.filter(r => !met.includes(r)).map(r => [...r]), [...new Set([...met.flat(), ...row])].sort((a, b) => a - b)];
}

/** Can each row be one layer, with every member of `over` in a lower layer than the member above it? */
function layered({ over, level }: Order): boolean {
  const row = new Map(level.flatMap((r, i) => r.map(l => [l, -1 - i] as const))), at = (l: number) => row.get(l) ?? l;
  // Take away each pair whose upper member has nothing above it. Only a cycle stays.
  let pairs = over.map(([a, b]) => [at(a), at(b)] as const);
  for (let size = -1; size !== pairs.length;) {
    size = pairs.length;
    pairs = pairs.filter(([a]) => pairs.some(([, b]) => b === a));
  }
  return !pairs.length;
}

/**
 * The rows as layers. Two rows can cross one frame at different heights, and `above` can order the nodes that they hold
 * beside it. As one layer they would contradict that order, so the later row is left out and counted.
 */
function layerRows({ over, rows }: Said): { level: number[][]; left: number } {
  let level: number[][] = [], left = 0;
  for (const row of rows) {
    const next = join(level, row);
    if (layered({ over, level: next })) level = next; else left++;
  }
  return { level, left };
}

/**
 * The columns of a container that a row crosses. The branches of the row stand side by side, one free column between two
 * of them. A member with links to one column goes into it. A member with links to more than one goes to the free column
 * nearest to its links; on a tie to the one with fewer members, then to the left one.
 */
function branchColumns(c: Container, level: Order['level']): number[][] {
  const rows = level.map(r => [...r]).sort((a, b) => b.length - a.length || a[0]! - b[0]!), branches = new Set(rows.flat());
  let rest = c.members.map((_, l) => l).filter(l => !branches.has(l));
  const ordered = [...rows, [...rest]].filter(r => r.length);
  orderRows(c, ordered);
  shortenRows(c, ordered);
  const widest = rows[0]!.length, last = 2 * widest - 2, at = new Map<number, number>();
  const load = new Array<number>(last + 1).fill(0), put = (l: number, x: number) => { at.set(l, x); load[x]!++; };
  // A shorter row stands on the middle, so its members can stand in free columns.
  for (const row of rows) row.forEach((l, i) => put(l, 2 * i + widest - row.length));
  const free = Array.from({ length: widest - 1 }, (_, i) => 2 * i + 1);
  while (rest.length) {
    // One wave: the members with a link to a member that has its column. First those with one column, because they have no choice.
    const wave = rest.map(l => ({ l, near: c.adj[l]!.filter(e => at.has(e.o)).map(e => ({ x: at.get(e.o)!, w: e.w })) })).filter(({ near }) => near.length);
    const single = ({ near }: typeof wave[number]) => near.every(e => e.x === near[0]!.x);
    for (const { l, near } of wave.filter(single)) put(l, near[0]!.x);
    for (const { l, near } of wave.filter(e => !single(e))) {
      const mean = near.reduce((s, e) => s + e.w * e.x, 0) / near.reduce((s, e) => s + e.w, 0);
      put(l, free.reduce((a, b) => (Math.abs(b - mean) - Math.abs(a - mean) || load[b]! - load[a]!) < 0 ? b : a));
    }
    if (!wave.length) for (const l of rest) put(l, 1);
    rest = rest.filter(l => !at.has(l));
  }
  const columns = Array.from({ length: last + 1 }, (_, x) => c.members.map((_, l) => l).filter(l => at.get(l) === x)).filter(column => column.length);
  orderRows(c, columns);
  shortenRows(c, columns);
  return columns;
}

/** The members of a column from top to bottom: as they are, but each one below all that stand above it. */
function sorted(column: readonly number[], over: Order['over']): number[] {
  const left = [...column], out: number[] = [];
  while (left.length) out.push(...left.splice(Math.max(0, left.findIndex(l => !over.some(([a, b]) => b === l && left.includes(a)))), 1));
  return out;
}

/**
 * For each member of a frame the centres of the bodies outside that it has links to, in the layout of the seed. A link that ends on
 * the frame itself, or that joins a member to a frame around it, moves no member.
 */
function outside(m: Model, ci: number, alongX: boolean, g: Geometry): Anchor[][] {
  const { group, members, local } = m.containers[ci]!, [from, size] = alongX ? [g.x, g.w] : [g.y, g.h];
  const anchors = members.map((): Anchor[] => []);
  for (const e of m.edges) {
    const within = [e.u, e.v].filter(i => m.chain[i]!.includes(group)), near = within[0]!;
    if (within.length !== 1 || near === group || e.anc) continue;
    const far = near === e.u ? e.v : e.u, member = m.chain[near]!.find(i => m.memberOf[i] === ci)!;
    anchors[local.get(member)!]!.push({ at: (from[far]! + size[far]! / 2 - from[group]!) / size[group]!, w: pull(e) });
  }
  return anchors;
}

/**
 * Order the members of each frame again, now also by the links that leave it: the seed of a container knows only the links
 * inside it. One pass, where each frame sees the new order of those before it. The order of the frames changes the result, so
 * it must be fixed. Outer first has no measured gain over inner first. The places are those of the seed layout: the relations
 * have not moved a body yet. In a column `sorted` comes last, so the order of `above` can put a member between two peers.
 */
function orderByOutside(m: Model, slots: Slots, axes: readonly boolean[], orders: readonly Said[], g: Geometry): void {
  layout(m, slots, axes, g);
  for (const ci of [...m.postOrder].reverse()) {
    const c = m.containers[ci]!;
    if (c.group < 0) continue;
    const anchors = outside(m, ci, axes[ci]!, g);
    if (!anchors.some(a => a.length)) continue;
    orderRows(c, slots[ci]!, anchors);
    shortenRows(c, slots[ci]!, anchors);
    if (!axes[ci]) slots[ci] = slots[ci]!.map(column => sorted(column, orders[ci]!.over));
    layout(m, slots, axes, g);
  }
}

/**
 * Children first, so that a container knows the sizes of its frames. An authored flow gives one axis to the whole sheet.
 * `left` counts the rows that no layer keeps, see `layerRows`.
 */
export function seedSlots(m: Model, statements: readonly CompiledStatement[], { layers, axis }: Seed): { slots: Slots; axes: boolean[]; left: number } {
  const { flow } = m.net, orders = memberOrders(m, statements), reverse = flow === 'BT' || flow === 'RL';
  const axes = orders.map(({ rows }) => flow ? flow === 'TB' || flow === 'BT' : axis === 'rows' || (axis === 'relations' && !rows.length));
  const slots: Slots = m.containers.map(() => []), g = newGeometry(m);
  let left = 0;
  for (const ci of m.postOrder) {
    const { over, rows } = orders[ci]!;
    if (axes[ci]) {
      const kept = layerRows(orders[ci]!);
      left += kept.left;
      // A reversed flow turns the layers over at the end.
      slots[ci] = initContainer(m, ci, layers, true, reverse, g, { over: reverse ? over.map(([a, b]) => [b, a] as const) : over, level: kept.level });
    } else {
      const { len, target } = lengths(m, ci, false, g);
      slots[ci] = (rows.length && !flow ? wrap(branchColumns(m.containers[ci]!, rows.reduce<number[][]>(join, [])), len, target) : initContainer(m, ci, layers, false, reverse, g, { over: [], level: [] }))
        .map(column => sorted(column, over));
    }
    if (m.containers[ci]!.group >= 0) layout(m, slots, axes, g);
  }
  orderByOutside(m, slots, axes, orders, g);
  return { slots, axes, left };
}
