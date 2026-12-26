import type { RoutePoint as Point } from '../route/types.js';
import type { PortGeometry, Box } from './types.js';

/** The router measures width across the side, height along it. Hand ports
 * always turn on N and S, including when a class explicitly asks for it. */
export function portBox([x, y]: Point, side: PortGeometry['side'], size: { width: number; height: number }) {
  const turned = side === 'N' || side === 'S';
  const w = turned ? size.height : size.width, h = turned ? size.width : size.height;
  return { box: { x: x - w / 2, y: y - h / 2, w, h }, turned };
}

/** The first boundary point along the checked polyline, and the length hidden
 * under the name. A fan lead can itself be a waypoint on the boundary. */
export function pillExit(points: Point[], box: Box, from: boolean) {
  const step = from ? 1 : -1;
  let i = from ? 0 : points.length - 1, cut = 0;
  for (; points[i + step]; i += step) {
    const point = points[i]!, toward = points[i + step]!;
    const d = [toward[0] - point[0], toward[1] - point[1]], low = [box.x, box.y], high = [box.x + box.w, box.y + box.h];
    let t = Infinity;
    for (const k of [0, 1]) if (d[k]) t = Math.min(t, ((d[k]! > 0 ? high[k]! : low[k]!) - point[k]!) / d[k]!);
    if (t <= 1) {
      const edge: Point = [point[0] + t * d[0]!, point[1] + t * d[1]!];
      cut += Math.hypot(edge[0] - point[0], edge[1] - point[1]);
      return { edge, cut, segment: Math.max(i, i + step), next: t === 1 ? i + 2 * step : i + step };
    }
    cut += Math.hypot(d[0]!, d[1]!);
  }
  return undefined;
}
