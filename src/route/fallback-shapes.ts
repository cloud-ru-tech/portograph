import type { Box } from '../geometry/types.js';
import type { Side } from '../layout-file/types.js';
import type { Line } from '../geometry/segments.js';
import type { RoutePoint } from './types.js';

/** Centreline clearance in px. A 1.5 px wire and a 1 px frame touch at 1.25 px. */
export const FRAME_LINE_CLEARANCE = 1.5;

/** Bound the requested pad by the room in the edge's projection. Facing boxes share
 * the gap in thirds. If a parallel frame line would touch the resulting run, use
 * the middle of the free space. A transverse frame line can still be crossed. */
export function edgeRoom(box: Box, side: Side, wish: number, obstacles: readonly Box[], lines: readonly Line[]): number {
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
  const boxRoom = Math.min(wish, gap / 3);
  const normal = horizontal ? 0 : 1, along = horizontal ? 1 : 0;
  let frameGap = Infinity;
  for (const { a, b } of lines) {
    if (a[normal] !== b[normal] || Math.max(a[along], b[along]) <= low || Math.min(a[along], b[along]) >= high) continue;
    const distance = (a[normal] - edge) * (forward ? 1 : -1);
    if (distance > 0) frameGap = Math.min(frameGap, distance);
  }
  return frameGap <= boxRoom + FRAME_LINE_CLEARANCE ? Math.min(boxRoom, frameGap / 2) : boxRoom;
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
