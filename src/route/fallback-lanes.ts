import { COLLISION_EPSILON } from '../geometry/rotated-box.js';
import type { Box } from '../geometry/types.js';
import type { RoutePoint } from './types.js';

/** Minimum centreline separation in pixels over a shared length of two parallel runs. */
const LANE_CLEARANCE = 3;

interface Run { axis: 0 | 1; at: number; lo: number; hi: number }

function runs(points: RoutePoint[]): Run[] {
  return points.slice(1).flatMap((b, i) => {
    const a = points[i]!;
    const axis = Math.abs(b[1] - a[1]) <= COLLISION_EPSILON ? 0
      : Math.abs(b[0] - a[0]) <= COLLISION_EPSILON ? 1 : undefined;
    if (axis === undefined || Math.abs(b[axis] - a[axis]) <= COLLISION_EPSILON) return [];
    return [{ axis, at: a[1 - axis]!, lo: Math.min(a[axis], b[axis]), hi: Math.max(a[axis], b[axis]) }];
  });
}

export function authoredLanes(paths: readonly { id: string; points: RoutePoint[] }[], protectTurns = false) {
  const lanes = paths.flatMap(p => runs(p.points).map(r => ({ ...r, link: p.id })));
  // A retry inserts the same shapes regardless of link declaration order.
  lanes.sort((a, b) => a.axis - b.axis || a.at - b.at || a.lo - b.lo || a.hi - b.hi ||
    (a.link < b.link ? -1 : a.link > b.link ? 1 : 0));
  return (points: RoutePoint[]): { link: string; box: Box }[] => {
    const pieces = runs(points), d = LANE_CLEARANCE;
    return lanes.filter(lane => pieces.some(piece => piece.axis === lane.axis &&
      Math.abs(piece.at - lane.at) < d - COLLISION_EPSILON &&
      Math.min(piece.hi, lane.hi) - Math.max(piece.lo, lane.lo) > COLLISION_EPSILON))
      .map(({ axis, at, lo, hi, link }) => {
        // At the turn of an earlier auto route, two almost coincident bends read as a junction.
        const endRoom = protectTurns ? d : 0;
        return { link, box: axis === 0
          ? { x: lo - endRoom, y: at - d, w: hi - lo + 2 * endRoom, h: 2 * d }
          : { x: at - d, y: lo - endRoom, w: 2 * d, h: hi - lo + 2 * endRoom } };
      });
  };
}
