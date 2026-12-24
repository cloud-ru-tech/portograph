/** The slots of a solved start. The seed reads the relations, so that fewer of its suggestions give way to them. */
import type { CompiledStatement } from '../../placement/compile.js';
import { initContainer, lengths, orderRows, shortenRows, wrap, type Order, type Strategy } from './init.js';
import { layout, newGeometry, type Slots } from './layout.js';
import type { Container, Model } from './model.js';

/**
 * How a start puts the members of each container into slots. Without a flow no axis is authored, so `axis` gives it: rows
 * everywhere, columns everywhere, or `relations`: columns where a row crosses the members of the container, else rows.
 */
export interface Seed { layers: Strategy; axis: 'rows' | 'columns' | 'relations' }

/** What the statements say about the direct members of each container. */
function memberOrders(m: Model, statements: readonly CompiledStatement[]): Order[] {
  const index = new Map(m.ids.map((id, i) => [id, i]));
  return m.containers.map((c, ci) => {
    const own = (i: number) => m.memberOf[i] === ci;
    const over = statements.flatMap(s => s.pairs).map(p => [index.get(p.upper)!, index.get(p.lower)!] as const)
      .filter(pair => pair.every(own)).map(([a, b]) => [c.local.get(a)!, c.local.get(b)!] as const);
    let level: number[][] = [];
    for (const s of statements) if (s.operator === 'sameRow') {
      // The members that hold the nodes of the row. Rows that share a member become one.
      const row = new Set(s.ids.flatMap(id => m.chain[index.get(id)!]!.filter(own)).map(i => c.local.get(i)!));
      if (row.size < 2) continue;
      const met = level.filter(r => r.some(l => row.has(l)));
      level = [...level.filter(r => !met.includes(r)), [...new Set([...met.flat(), ...row])].sort((a, b) => a - b)];
    }
    return { over, level };
  });
}

/**
 * The columns of a container that a row crosses. The branches of the row stand side by side, one free column between two
 * of them. A member with links to more than one column goes to the free column nearest to its links, a member with links
 * to one column goes into it.
 */
function branchColumns(c: Container, level: Order['level']): number[][] {
  const rows = level.map(r => [...r]).sort((a, b) => b.length - a.length || a[0]! - b[0]!), branches = new Set(rows.flat());
  let rest = c.members.map((_, l) => l).filter(l => !branches.has(l));
  const ordered = [...rows, [...rest]].filter(r => r.length);
  orderRows(c, ordered);
  shortenRows(c, ordered);
  const widest = rows[0]!.length, last = 2 * widest - 2, at = new Map<number, number>();
  for (const row of rows) row.forEach((l, i) => at.set(l, 2 * i + widest - row.length));
  const free = Array.from({ length: widest - 1 }, (_, i) => 2 * i + 1), load = new Map(free.map(x => [x, 0]));
  while (rest.length) {
    // One wave: the members with a link to a member that has its column.
    const wave = rest.flatMap((l): { l: number; x: number }[] => {
      const near = c.adj[l]!.filter(e => at.has(e.o)), spots = new Set(near.map(e => at.get(e.o)!));
      if (!spots.size) return [];
      if (spots.size === 1) return [{ l, x: [...spots][0]! }];
      const mean = near.reduce((s, e) => s + e.w * at.get(e.o)!, 0) / near.reduce((s, e) => s + e.w, 0);
      const x = free.reduce((a, b) => (Math.abs(b - mean) - Math.abs(a - mean) || load.get(b)! - load.get(a)!) < 0 ? b : a);
      load.set(x, load.get(x)! + 1);
      return [{ l, x }];
    });
    for (const { l, x } of wave.length ? wave : rest.map(l => ({ l, x: 1 }))) at.set(l, x);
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

/** Children first, so that a container knows the sizes of its frames. An authored flow gives one axis to the whole sheet. */
export function seedSlots(m: Model, statements: readonly CompiledStatement[], { layers, axis }: Seed): { slots: Slots; axes: boolean[] } {
  const { flow } = m.net, orders = memberOrders(m, statements), reverse = flow === 'BT' || flow === 'RL';
  const axes = orders.map(({ level }) => flow ? flow === 'TB' || flow === 'BT' : axis === 'rows' || (axis === 'relations' && !level.length));
  const slots: Slots = m.containers.map(() => []), g = newGeometry(m);
  for (const ci of m.postOrder) {
    const { over, level } = orders[ci]!;
    if (axes[ci]) {
      // A reversed flow turns the layers over at the end.
      slots[ci] = initContainer(m, ci, layers, true, reverse, g, { over: reverse ? over.map(([a, b]) => [b, a] as const) : over, level });
    } else {
      const { len, target } = lengths(m, ci, false, g);
      slots[ci] = (level.length && !flow ? wrap(branchColumns(m.containers[ci]!, level), len, target) : initContainer(m, ci, layers, false, reverse, g, { over: [], level: [] }))
        .map(column => sorted(column, over));
    }
    if (m.containers[ci]!.group >= 0) layout(m, slots, axes, g);
  }
  return { slots, axes };
}
