import type { RoutePoint as Point } from '../route/types.js';
import { exitBox } from '../auto/terminal.js';
import type { Side } from '../layout-file/types.js';
import type { Geometry, GroupGeometry, Box } from './types.js';

/** The router measures width across the side, height along it. Hand ports
 * always turn on N and S, including when a class explicitly asks for it. */
export function portBox([x, y]: Point, side: Side, size: { width: number; height: number }) {
  const turned = side === 'N' || side === 'S';
  const w = turned ? size.height : size.width, h = turned ? size.width : size.height;
  return { box: { x: x - w / 2, y: y - h / 2, w, h }, turned };
}

/** The first boundary point along the checked polyline, and the length hidden
 * under the name. A fan lead can itself be a waypoint on the boundary. */
export function pillExit(points: Point[], box: Box, from: boolean) {
  const path = points.map(([x, y]) => ({ x, y }));
  if (!from) path.reverse();
  const { point, segment, next, left } = exitBox(path, box, 'interpolated');
  if (!left) return;
  let cut = 0;
  for (let i = 1; i <= segment; i++) {
    const a = path[i - 1]!, b = i === segment ? point : path[i]!;
    cut += Math.hypot(b.x - a.x, b.y - a.y);
  }
  const edge: Point = [point.x, point.y];
  return { edge, cut, segment: from ? segment : points.length - segment, next: from ? next : points.length - 1 - next };
}

/** The portion between the two painted edges. Legacy node sheets keep
 * every waypoint, even a first turn inside a pill. */
export function clipWire(points: Point[], source?: Box, target?: Box, firstSegmentOnly = false) {
  const end = (from: boolean, box?: Box) => {
    const at = points.at(from ? 0 : -1)!, next = from ? 1 : points.length - 2;
    if (!box) return { edge: at, cut: 0, next };
    if (!firstSegmentOnly) return pillExit(points, box, from);
    const edge = pillExit([at, points[next]!], box, true)?.edge ?? points[next]!;
    return { edge, next, cut: Math.hypot(edge[0] - at[0], edge[1] - at[1]) };
  };
  const first = end(true, source), last = end(false, target);
  if (!first || !last) return;
  const visible = [first.edge, ...points.slice(first.next, last.next + 1), last.edge];
  return { visible, startCut: first.cut, endCut: last.cut };
}

export function framePortBoxes(geo: Geometry) {
  const groups = new Map(geo.groups.map(g => [g.id, g]));
  const ports = new Map<string, { box: Box; frame: GroupGeometry; side: Side }>();
  for (const p of geo.ports ?? []) {
    if (p.group === undefined) continue;
    const frame = groups.get(p.group), size = frame?.portPills?.[p.id];
    if (frame && size) ports.set(p.id, { box: portBox(p.at, p.side, size).box, frame, side: p.side });
  }
  return ports;
}
