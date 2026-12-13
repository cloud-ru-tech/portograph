import type { Geometry } from '../geometry/types.js';
import type { InputDocument } from '../schema.js';
import { placeLabels } from '../geometry/place-labels.js';
import type { PlacedLabels } from '../geometry/place-labels.js';
import { makeLegend } from './legend.js';
import type { RenderRoutes, RenderOptions } from './types.js';
export { ownerId, longestSegment, linkLabelBox } from '../geometry/place-labels.js';
export type { DrawnPort } from '../geometry/place-labels.js';
/** Rendering adds only the canvas legend to the finished post-route geometry. */
export function makeScene(input: InputDocument, geometry: Geometry, routes: RenderRoutes = {links:[]}, options: RenderOptions = {}) {
  const placed = options.placed ?? placeLabels(input, geometry, routes);
  const legend = options.legend === false ? undefined : makeLegend(input, placed.width, placed.height, placed.buses);
  return {...placed, legend, width: Math.max(placed.width, legend?.width ?? 0), height: legend?.height ?? placed.height};
}
export type Scene = ReturnType<typeof makeScene>;
/** Compatibility API: both commands consume this post-route geometry collision list. */
export function checkRenderLabelCollisions(scene: PlacedLabels): PlacedLabels['collisions'];
export function checkRenderLabelCollisions(input: InputDocument, geometry: Geometry, routes: RenderRoutes): PlacedLabels['collisions'];
export function checkRenderLabelCollisions(input: InputDocument | PlacedLabels, geometry?: Geometry, routes?: RenderRoutes) {
  return 'collisions' in input ? input.collisions : placeLabels(input,geometry!,routes).collisions;
}
