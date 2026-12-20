/**
 * Convert a render (SVG) to a PNG, so an agent can read it.
 *
 * Usage: npm run png -- <in.svg> [out.png] [--width N]
 *
 * The output defaults to the input path with `.png`; the width defaults to 1600 px.
 * resvg ignores `:where()`, so the SVG text goes through `flattenWhere` first (the file is not changed).
 * System fonts load, so the render's `Verdana` resolves to a real face.
 * The background is the root background of the SVG (`svgBackground`); an SVG with none gives a transparent PNG.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { Resvg } from '@resvg/resvg-js';
import { flattenWhere } from './png-lib.mjs';
import { svgBackground } from '../src/render/svg-background.ts';

const DEFAULT_WIDTH = 1600;
const USAGE = 'Usage: npm run png -- <in.svg> [out.png] [--width N]';

const positional = [];
let width = DEFAULT_WIDTH;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--width') {
    width = Number(args[++i]);
  } else {
    positional.push(args[i]);
  }
}
if (positional.length < 1 || positional.length > 2 || !Number.isInteger(width) || width <= 0) {
  console.error(USAGE);
  process.exit(2);
}
const [input, given] = positional;
const output = given ?? input.replace(/\.svg$/i, '') + '.png';

const svg = readFileSync(input, 'utf8');
// resvg does not read the root CSS background: the raster takes the document background of the SVG itself.
const resvg = new Resvg(flattenWhere(svg), {
  background: svgBackground(svg),
  fitTo: { mode: 'width', value: width },
  font: { loadSystemFonts: true, defaultFontFamily: 'Verdana' },
});
writeFileSync(output, resvg.render().asPng());
console.log(`wrote ${output}`);
