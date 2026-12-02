import type { Rect } from '../model/geometry.js';

type Coordinates = [number, number, number, number];
export interface RectangleExtent { left: number; top: number; right: number; bottom: number }
export type RectangleBounds = Rect | RectangleExtent;
interface Entry<T> { point: Coordinates; value: T }
interface Tree<T> { minimum: Coordinates; maximum: Coordinates; entries?: Entry<T>[]; left?: Tree<T>; right?: Tree<T> }
interface Block<T> { entries: Entry<T>[]; tree: Tree<T> }

/** Optional counters for scale probes; counts tree visits separately from exact candidate tests. */
export interface RectangleQueryWork { nodes: number; items: number }

const bits = new DataView(new ArrayBuffer(8));
/** Adjacent representable value toward +Infinity, including zeros and overflow. */
function up(value: number): number {
  if (value === Infinity) return value;
  if (value === 0) return Number.MIN_VALUE;
  bits.setFloat64(0, value);
  bits.setBigUint64(0, bits.getBigUint64(0) + (value > 0 ? 1n : -1n));
  return bits.getFloat64(0);
}
const down = (value: number): number => -up(-value);

// Keep padded edges directly: rebuilding right as (left - pad) + (width + 2*pad)
// can erase clearance through cancellation at large coordinates.
function coordinates(bounds: RectangleBounds, padding: number): Coordinates {
  const left = 'left' in bounds ? bounds.left : bounds.x;
  const top = 'top' in bounds ? bounds.top : bounds.y;
  const right = 'right' in bounds ? bounds.right : bounds.x + bounds.width;
  const bottom = 'bottom' in bounds ? bounds.bottom : bounds.y + bounds.height;
  return padding === 0 ? [left, top, -right, -bottom]
    : [down(left - padding), down(top - padding), -up(right + padding), -up(bottom + padding)];
}

// Rectangles intersect iff (left, top, -right, -bottom) lies below the query's four thresholds.
function entry<T>(bounds: RectangleBounds, value: T, padding = 0): Entry<T> {
  return { point: coordinates(bounds, padding), value };
}

function build<T>(entries: Entry<T>[], depth = 0): Tree<T> {
  const minimum: Coordinates = [Infinity, Infinity, Infinity, Infinity];
  const maximum: Coordinates = [-Infinity, -Infinity, -Infinity, -Infinity];
  if (entries.length <= 8) {
    for (const item of entries) for (let axis = 0; axis < 4; axis++) {
      minimum[axis] = Math.min(minimum[axis]!, item.point[axis]!);
      maximum[axis] = Math.max(maximum[axis]!, item.point[axis]!);
    }
    return { minimum, maximum, entries };
  }
  const axis = depth % 4;
  entries.sort((a, b) => a.point[axis]! < b.point[axis]! ? -1 : a.point[axis]! > b.point[axis]! ? 1 : 0);
  const middle = Math.floor(entries.length / 2);
  const left = build(entries.slice(0, middle), depth + 1), right = build(entries.slice(middle), depth + 1);
  for (let axis = 0; axis < 4; axis++) {
    minimum[axis] = Math.min(left.minimum[axis]!, right.minimum[axis]!);
    maximum[axis] = Math.max(left.maximum[axis]!, right.maximum[axis]!);
  }
  return { minimum, maximum, left, right };
}

/** Require each opposing edge of a blocker to reach into the query by a given amount. */
export function extentMeets(window: RectangleExtent, left: number, top: number, right: number, bottom: number, reach: number): boolean {
  // Apply the reach to the blocker edges. Moving it to the window changes some floating-point contacts.
  return window.left <= right - reach && window.right >= left + reach
    && window.top <= bottom - reach && window.bottom >= top + reach;
}

/**
 * Inclusive rectangle queries in a balanced four-dimensional tree. Each rectangle is one point,
 * so long runs, coincident stems and large queries never enumerate coordinate cells. Subtree
 * minima reject disjoint rectangles before visiting members. Queries stop at the first accepted
 * predicate, without collecting or sorting a candidate list.
 *
 * Initial obstacles build one tree. Accepted labels form a forest of power-of-two blocks; an
 * insertion merges equal-sized blocks, keeping every tree balanced without rebuilding the static
 * obstacles. Query work depends on visited bounds and actual rectangle hits, not pixel extent.
 */
export class RectangleIndex<T> {
  private readonly base: Tree<T> | undefined;
  private readonly additions: (Block<T> | undefined)[] = [];

  constructor(initial: readonly { bounds: RectangleBounds; value: T; padding?: number }[] = []) {
    this.base = initial.length ? build(initial.map(item => entry(item.bounds, item.value, item.padding))) : undefined;
  }

  add(bounds: RectangleBounds, value: T, padding = 0): void {
    let entries = [entry(bounds, value, padding)], level = 0;
    while (this.additions[level]) {
      entries = this.additions[level]!.entries.concat(entries);
      this.additions[level] = undefined;
      level++;
    }
    this.additions[level] = { entries, tree: build(entries) };
  }

  some(bounds: RectangleBounds, predicate: (value: T) => boolean, work?: RectangleQueryWork, padding = 0): boolean {
    const point = coordinates(bounds, padding);
    const limit: Coordinates = [-point[2], -point[3], -point[0], -point[1]];
    const visit = (tree: Tree<T>): boolean => {
      if (work) work.nodes++;
      // Four ordered compares, the order `.some` takes, without a closure per tree node and entry.
      const minimum = tree.minimum;
      if (minimum[0] > limit[0] || minimum[1] > limit[1] || minimum[2] > limit[2] || minimum[3] > limit[3]) return false;
      if (tree.entries) {
        for (const item of tree.entries) {
          const p = item.point;
          if (p[0] > limit[0] || p[1] > limit[1] || p[2] > limit[2] || p[3] > limit[3]) continue;
          if (work) work.items++;
          if (predicate(item.value)) return true;
        }
        return false;
      }
      return visit(tree.left!) || visit(tree.right!);
    };
    // New labels often reject a later candidate immediately, before touching static segments.
    for (const block of this.additions) if (block && visit(block.tree)) return true;
    return this.base ? visit(this.base) : false;
  }

  /** Extend the given extent by the indexed bounds that meet the window at the required reach. */
  extendExtent(window: RectangleExtent, extent: RectangleExtent, work?: RectangleQueryWork, reach = 0): void {
    const meets = (point: Coordinates): boolean => extentMeets(window, point[0], point[1], -point[2], -point[3], reach);
    const extend = (point: Coordinates): void => {
      extent.left = Math.min(extent.left, point[0]); extent.top = Math.min(extent.top, point[1]);
      extent.right = Math.max(extent.right, -point[2]); extent.bottom = Math.max(extent.bottom, -point[3]);
    };
    const visit = (tree: Tree<T>): void => {
      if (work) work.nodes++;
      const { minimum, maximum } = tree;
      // Strict containment leaves equal edges for the union, which preserves the sign of zero.
      if (minimum[0] > extent.left && minimum[1] > extent.top
        && -minimum[2] < extent.right && -minimum[3] < extent.bottom) return;
      if (!meets(minimum)) return;
      // The least favorable edges also meet the query, so the subtree's whole extent applies.
      if (meets(maximum)) { extend(minimum); return; }
      if (tree.entries) {
        for (const { point } of tree.entries) {
          if (work) work.items++;
          if (meets(point)) extend(point);
        }
      } else {
        visit(tree.left!);
        visit(tree.right!);
      }
    };
    for (const block of this.additions) if (block) visit(block.tree);
    if (this.base) visit(this.base);
  }
}
