import { checkFramePorts } from '../geometry/frame-port-check.js';
import { clipWire } from '../geometry/port-box.js';
import { endpointPort } from '../layout-file/ends.js';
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
  const placed = current ? cached : placeLabels(input, geometry, routes, { preview: options.preview });
  const legend = options.legend === false ? undefined : makeLegend(input, placed.width, placed.height, placed.buses);
  const ports = new Map(placed.ports.map(p => [p.id, p]));
  const groupPorts = placed.ports.filter(p => input.groups[p.owner]);
  const links = placed.links.map(link => {
    const box = (end: typeof link.link.from) => ports.get(endpointPort(end) ?? '')?.box;
    const clipped = link.labelPath ?? clipWire(link.points, box(link.link.from), box(link.link.to), !groupPorts.length);
    if (!clipped) throw new Error(`Link ${link.id} has no visible route outside its ports`);
    return { ...link, ...clipped };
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
