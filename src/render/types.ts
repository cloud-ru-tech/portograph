import type { Routes } from '../route/types.js';

/** Shared router contract. Coordinates use the Geometry pixel space. */
export type RenderRoutes = Routes;
export interface RenderOptions {
  /** Draw the remaining routes after a routing error. Port records must still match. */
  preview?: boolean;
  /** Reuse the post-route geometry when a caller also prints collision warnings. */
  placed?: import('../geometry/place-labels.js').PlacedLabels;
  /** Used node and link classes at the bottom of the canvas. Default true. */
  legend?: boolean;
  /** drawio only: the layout file text to carry on the root cell for `import-drawio`. */
  layout?: string;
  /** PNG pixel scale. Default 2; SVG and drawio retain their Geometry size. */
  scale?: number;
}
export type Point = [number, number];
