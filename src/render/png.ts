/** Adapted from portograph/scripts/png.mjs. Rasterize at 2x by default. */
import { checkRasterSize } from './raster.js';
import { makeScene } from './scene.js';
import { Resvg } from '@resvg/resvg-js';
import type { Geometry } from '../geometry/types.js';
import type { InputDocument } from '../schema.js';
import { PAINT } from './paint.js';
import { renderSvgScene } from './svg.js';
import type { RenderOptions, RenderRoutes } from './types.js';
export function renderPng(input: InputDocument, geometry: Geometry, routes?: RenderRoutes, options: RenderOptions = {}): Buffer {
  const scale = options.scale ?? 2;
  const scene=makeScene(input,geometry,routes,options);
  checkRasterSize(scene.width,scene.height,scale);
  const resvg = new Resvg(renderSvgScene(input, geometry, scene), {
    fitTo: { mode: 'zoom', value: scale },
    // resvg does not read the root CSS background of the SVG: the raster takes the same colour here.
    background: PAINT.background, font: { loadSystemFonts: true, defaultFontFamily: 'Verdana' },
  });
  return resvg.render().asPng();
}
