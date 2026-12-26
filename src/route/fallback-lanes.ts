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

export function parallelLanes(paths: readonly { id: string; points: RoutePoint[] }[], {
  clearance = LANE_CLEARANCE, protectTurns = false, clip = false,
} = {}) {
  const lanes = paths.flatMap(p => runs(p.points).map(r => ({ ...r, link: p.id })));
  // A retry inserts the same shapes regardless of link declaration order.
  lanes.sort((a, b) => a.axis - b.axis || a.at - b.at || a.lo - b.lo || a.hi - b.hi ||
    (a.link < b.link ? -1 : a.link > b.link ? 1 : 0));
  return (points: RoutePoint[]): { link: string; box: Box }[] => {
    const pieces = runs(points), d = clearance;
    return lanes.flatMap(lane => {
      const hits = pieces.filter(piece => piece.axis === lane.axis &&
        Math.abs(piece.at - lane.at) < d - COLLISION_EPSILON &&
        Math.min(piece.hi, lane.hi) - Math.max(piece.lo, lane.lo) > (clip ? 0.5 : COLLISION_EPSILON));
      const { axis, at, link } = lane;
      if (!hits.length) return [];
      const extents = clip ? hits.map(piece => ({
        lo: Math.max(lane.lo, piece.lo), hi: Math.min(lane.hi, piece.hi),
      })) : [lane];
      return extents.map(({ lo, hi }) => {
        // At the turn of an earlier auto route, two almost coincident bends read as a junction.
        const endRoom = protectTurns ? d : 0;
        return { link, box: axis === 0
          ? { x: lo - endRoom, y: at - d, w: hi - lo + 2 * endRoom, h: 2 * d }
          : { x: at - d, y: lo - endRoom, w: 2 * d, h: hi - lo + 2 * endRoom } };
      });
    });
  };
}

export const NUDGE_GAP = 10;

/** Bounded alternatives for one internal run or two runs around a common turn.
 * The surrounding pieces keep their axes and neither pin moves. The caller
 * checks obstacles and requires a strict reduction in shared lines. */
export function parallelNudges(points: RoutePoint[]): RoutePoint[][] {
  const distance = LANE_CLEARANCE, steps = [-distance, distance, -2 * distance, 2 * distance];
  const movable = points.slice(1, -2).map((a, i) => {
    const b = points[i + 2]!, before = points[i]!, after = points[i + 3]!;
    const axis: 0 | 1 | undefined = a[0] === b[0] ? 0 : a[1] === b[1] ? 1 : undefined;
    if (axis === undefined || a[axis] === before[axis] || b[axis] === after[axis]
      || a[1 - axis] !== before[1 - axis] || b[1 - axis] !== after[1 - axis]) return undefined;
    return { axis, at: i + 1 };
  });
  const result: RoutePoint[][] = [];
  const copy = () => points.map(([x, y]): RoutePoint => [x, y]);
  const move = (path: RoutePoint[], run: NonNullable<typeof movable[number]>, offset: number) => {
    path[run.at]![run.axis] += offset;
    path[run.at + 1]![run.axis] += offset;
  };
  for (const [i, run] of movable.entries()) {
    if (!run) continue;
    for (const offset of [...steps, -NUDGE_GAP, NUDGE_GAP]) {
      const path = copy();
      move(path, run, offset);
      result.push(path);
    }
    const turn = movable[i + 1];
    if (!turn || turn.axis === run.axis) continue;
    for (const a of steps) for (const b of steps) {
      const path = copy();
      move(path, run, a);
      move(path, turn, b);
      result.push(path);
    }
  }
  return result.filter(path => path.slice(1).every((b, i) => {
    const a = path[i]!, u = points[i]!, v = points[i + 1]!;
    return (b[0] - a[0]) * (v[0] - u[0]) + (b[1] - a[1]) * (v[1] - u[1]) > 0;
  }));
}
