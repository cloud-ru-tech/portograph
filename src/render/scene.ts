import { checkFramePorts } from '../geometry/frame-port-check.js';
import { pillExit } from '../geometry/port-box.js';
import { endpointPort } from '../layout-file/ends.js';
import type { Point } from './types.js';
import type { Geometry } from '../geometry/types.js';
import type { InputDocument } from '../schema.js';
import { placeLabels } from '../geometry/place-labels.js';
import type { PlacedLabels } from '../geometry/place-labels.js';
import { makeLegend } from './legend.js';
import type { RenderRoutes, RenderOptions } from './types.js';
export { ownerId, longestSegment, linkLabelBox } from '../geometry/place-labels.js';
export type { DrawnPort } from '../geometry/place-labels.js';
/** Clip at the measured name boxes and add the legend without changing the route records. */
export function makeScene(input: InputDocument, geometry: Geometry, routes?: RenderRoutes, options: RenderOptions = {}) {
  // A cached scene has no topology identity. A group port may have been
  // added, removed or rebound since placement. Validate and paint fresh data.
  const cached = options.placed;
  const current = cached && !cached.ports.some(p => !input.nodes[p.owner]) && !Object.values(input.groups).some(g => g.ports?.length);
  if (current) checkFramePorts(input, geometry, routes);
  const placed = current ? cached : placeLabels(input, geometry, routes);
  const legend = options.legend === false ? undefined : makeLegend(input, placed.width, placed.height, placed.buses);
  const ports = new Map(placed.ports.map(p => [p.id, p]));
  const groupPorts = placed.ports.filter(p => input.groups[p.owner]);
  const links = placed.links.map(link => {
    const { points } = link;
    const end = (from: boolean) => {
      const pid = endpointPort(from ? link.link.from : link.link.to);
      const port = pid ? ports.get(pid) : undefined;
      if (!port) return { edge: points.at(from ? 0 : -1)!, cut: 0, next: from ? 1 : points.length - 2 };
      // A node-only sheet keeps all authored waypoints, even a first
      // turn inside a pill. Draw.io clips just that first segment.
      if (!groupPorts.length) {
        const at = points.at(from ? 0 : -1)!, next = from ? 1 : points.length - 2;
        const edge = pillExit([at, points[next]!], port.box, true)?.edge ?? points[next]!;
        return { edge, next, cut: Math.hypot(edge[0] - at[0], edge[1] - at[1]) };
      }
      const clip = pillExit(points, port.box, from);
      if (!clip) throw new Error(`Link ${link.id} never leaves port ${pid}`);
      return clip;
    };
    const first = end(true), last = end(false);
    const visible: Point[] = [first.edge, ...points.slice(first.next, last.next + 1), last.edge];
    return { ...link, visible, startCut: first.cut, endCut: last.cut };
  });
  return {...placed, links, groupPorts, legend, width: Math.max(placed.width, legend?.width ?? 0), height: legend?.height ?? placed.height};
}
export type Scene = ReturnType<typeof makeScene>;
/** Compatibility API: both commands consume this post-route geometry collision list. */
export function checkRenderLabelCollisions(scene: PlacedLabels): PlacedLabels['collisions'];
export function checkRenderLabelCollisions(input: InputDocument, geometry: Geometry, routes: RenderRoutes): PlacedLabels['collisions'];
export function checkRenderLabelCollisions(input: InputDocument | PlacedLabels, geometry?: Geometry, routes?: RenderRoutes) {
  return 'collisions' in input ? input.collisions : placeLabels(input,geometry!,routes).collisions;
}
