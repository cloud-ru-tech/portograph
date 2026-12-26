/** Adapted from portograph/scripts/png.mjs. Rasterize at 2x by default. */
import { checkRasterSize } from './raster.js';
import { makeScene } from './scene.js';
import { Resvg } from '@resvg/resvg-js';
import type { Geometry } from '../geometry/types.js';
import type { InputDocument } from '../schema.js';
import { HAND_GROUP_PORTS_UNSUPPORTED, requireSupportedGroupPorts } from '../group-port-guard.js';
import { svgBackground } from './svg-background.js';
import { renderSvgScene } from './svg.js';
import type { RenderOptions, RenderRoutes } from './types.js';
export function renderPng(input: InputDocument, geometry: Geometry, routes?: RenderRoutes, options: RenderOptions = {}): Buffer {
  requireSupportedGroupPorts(input, HAND_GROUP_PORTS_UNSUPPORTED);
  const scale = options.scale ?? 2;
  const scene=makeScene(input,geometry,routes,options);
  checkRasterSize(scene.width,scene.height,scale);
  const svg = renderSvgScene(input, geometry, scene);
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'zoom', value: scale },
    background: svgBackground(svg), font: { loadSystemFonts: true, defaultFontFamily: 'Verdana' },
  });
  return resvg.render().asPng();
}
