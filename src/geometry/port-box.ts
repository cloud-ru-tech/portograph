import type { Side } from '../layout-file/types.js';
import type { RoutePoint } from '../route/types.js';
import type { Box, Geometry, GroupGeometry } from './types.js';

/** The painted extent of a measured hand port, centred on its attachment. N and S turn the box. */
export function portBox({ width, height }: { width: number; height: number }, side: Side, [x, y]: RoutePoint): Box {
  const [w, h] = side === 'N' || side === 'S' ? [height, width] : [width, height];
  return { x: x - w / 2, y: y - h / 2, w, h };
}

export function framePortBoxes(geo: Geometry) {
  const groups = new Map(geo.groups.map(g => [g.id, g]));
  const ports = new Map<string, { box: Box; frame: GroupGeometry; side: Side }>();
  for (const p of geo.ports ?? []) {
    if (p.group === undefined) continue;
    const frame = groups.get(p.group), size = frame?.portPills?.[p.id];
    if (frame && size) ports.set(p.id, { box: portBox(size, p.side, p.at), frame, side: p.side });
  }
  return ports;
}
