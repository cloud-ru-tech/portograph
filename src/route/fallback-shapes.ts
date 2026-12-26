import type { Box } from '../geometry/types.js';
import type { Side } from '../layout-file/types.js';
import type { RoutePoint } from './types.js';

/** Pixel gap from the given edge of a box to the nearest obstacle in its projection. */
export function edgeRoom(box: Box, side: Side, obstacles: readonly Box[]): number {
  const horizontal = side === 'E' || side === 'W', forward = side === 'E' || side === 'S';
  const low = horizontal ? box.y : box.x, high = low + (horizontal ? box.h : box.w);
  const position = horizontal ? box.x : box.y, size = horizontal ? box.w : box.h;
  const edge = forward ? position + size : position;
  let gap = Infinity;
  for (const other of obstacles) {
    const start = horizontal ? other.y : other.x, end = start + (horizontal ? other.h : other.w);
    if (other === box || start >= high || end <= low) continue;
    const before = horizontal ? other.x : other.y, after = before + (horizontal ? other.w : other.h);
    if (forward ? after > edge : before < edge) gap = Math.min(gap, Math.max(0, forward ? before - edge : edge - after));
  }
  return gap;
}

export function padBox(box: Box, west: number, north = west, east = west, south = north): Box {
  return { x: box.x - west, y: box.y - north, w: box.w + west + east, h: box.h + north + south };
}

export function edgePoint(box: Box, side: Side, [x, y]: RoutePoint): RoutePoint {
  switch (side) {
    case 'N': return [x, box.y];
    case 'E': return [box.x + box.w, y];
    case 'S': return [x, box.y + box.h];
    case 'W': return [box.x, y];
  }
}
