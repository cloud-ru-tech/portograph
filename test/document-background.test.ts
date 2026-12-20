/**
 * The document background (owner, 2026-12-20): every export paints the theme background on the document itself, and no
 * element is drawn only to be a background. SVG: the root `<svg>` carries `style="background:…"`, which a browser
 * paints over the whole window. draw.io: `mxGraphModel/@background` with no page, and every colour of a fixed theme
 * as a `light-dark(c,c)` pair, so draw.io in a dark UI does not invert it. PNG: an opaque raster of the background.
 */
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { autoLayout, parseTopology, renderAutoDrawio, renderAutoPng, renderAutoSvg } from '../src/index.js';
import { parseInput } from '../src/parse.js';
import { checkLayoutText } from '../src/layout-file/check.js';
import { routeLayout } from '../src/route/index.js';
import { renderDrawio, renderPng, renderSvg } from '../src/render/index.js';
import { PAINT } from '../src/render/paint.js';
import { drawioColour } from '../src/render/drawio-colour.js';
import type { AutoTheme } from '../src/auto/snack.js';

const doc = parseTopology(`nodes:
  edge: {class: router, ports: [wan, {name: service, class: mgmt}]}
  net: {class: provider, ports: [a]}
  rr: {class: rr, ports: [b]}
links: [[edge.wan, net.a], [edge.service, rr.b, {class: dashed}]]`);
const drawing = autoLayout(doc).recommended.drawing;
const BACKGROUND: Record<Exclude<AutoTheme, 'auto'>, string> = { light: '#eeeff3', dark: '#1c1c24', print: '#ffffff', classic: '#ffffff' };
const FIXED = Object.keys(BACKGROUND) as Exclude<AutoTheme, 'auto'>[];

const xml = (text: string) => new DOMParser().parseFromString(text, 'text/xml');
const root = (svg: string) => xml(svg).documentElement!;

/** A `rect` that covers the whole viewBox: an element drawn only to be a background. */
function canvasRects(svg: string): number {
  const el = root(svg), [x, y, w, h] = (el.getAttribute('viewBox') ?? `0 0 ${el.getAttribute('width')} ${el.getAttribute('height')}`).split(' ').map(Number);
  return Array.from(el.getElementsByTagName('rect')).filter(r =>
    Number(r.getAttribute('x') ?? 0) <= x! && Number(r.getAttribute('y') ?? 0) <= y!
    && Number(r.getAttribute('width')) >= w! && Number(r.getAttribute('height')) >= h!).length;
}

/** Every colour value of the cell styles and the model background of a draw.io file. */
function drawioColours(file: string): string[] {
  const values = [...file.matchAll(/style="([^"]*)"/g)].flatMap(m => m[1]!.split(';'))
    .filter(kv => /^[a-zA-Z]+Color=/.test(kv)).map(kv => kv.slice(kv.indexOf('=') + 1));
  return [...values, /<mxGraphModel[^>]* background="([^"]*)"/.exec(file)![1]!].filter(v => v !== 'none');
}

/** The first pixel of a PNG as #rrggbbaa. A first row has no previous row, so its first pixel is stored as it is. */
function cornerPixel(png: Buffer): string {
  const chunks: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const size = png.readUInt32BE(at), type = png.toString('latin1', at + 4, at + 8);
    if (type === 'IDAT') chunks.push(png.subarray(at + 8, at + 8 + size));
    at += 12 + size;
  }
  expect(png[25]).toBe(6); // RGBA
  return '#' + inflateSync(Buffer.concat(chunks)).subarray(1, 5).toString('hex');
}

describe('the document background of the automatic exports', () => {
  it.each(FIXED)('SVG %s: the root carries the background and no rect covers the canvas', theme => {
    const svg = renderAutoSvg(drawing, theme);
    expect(root(svg).getAttribute('style')).toBe('background:' + BACKGROUND[theme]);
    expect(canvasRects(svg)).toBe(0);
    expect(svg).not.toContain('@media');
  });

  it('SVG auto: the light background on the root, and the media rules switch it for a dark scheme and print', () => {
    const svg = renderAutoSvg(drawing);
    expect(root(svg).getAttribute('style')).toBe('background:#eeeff3');
    expect(canvasRects(svg)).toBe(0);
    // A rule beats the style attribute only with !important.
    expect(svg).toMatch(/@media screen and \(prefers-color-scheme:dark\)\{svg\.pg-snack\{background:#1c1c24!important\}/);
    expect(svg).toMatch(/@media print\{svg\.pg-snack\{background:#ffffff!important\}/);
  });

  it('SVG with no legend: still no canvas rect', () => {
    expect(canvasRects(renderAutoSvg(drawing, 'dark', { legend: false }))).toBe(0);
  });

  it.each(FIXED)('draw.io %s: no page, the model background, and every colour a pair with one value on both sides', theme => {
    const file = renderAutoDrawio(drawing, theme);
    expect(file).toContain(' page="0" ');
    expect(file).toContain(`background="light-dark(${BACKGROUND[theme]},${BACKGROUND[theme]})"`);
    const colours = drawioColours(file);
    expect(colours.length).toBeGreaterThan(10);
    for (const colour of colours) expect(colour).toMatch(/^light-dark\((#[0-9a-f]{6}),\1\)$/);
  });

  it('draw.io auto: every colour a light and dark pair, as before', () => {
    const file = renderAutoDrawio(drawing);
    expect(file).toContain('background="light-dark(#eeeff3,#1c1c24)"');
    for (const colour of drawioColours(file)) expect(colour).toMatch(/^light-dark\(#[0-9a-f]{6},#[0-9a-f]{6}\)$/);
  });

  it('draw.io: an author colour of a fixed theme is a pair too', () => {
    const styled = parseTopology(`css: |
  .router { fill: #123456; stroke: tomato }
nodes:
  edge: {class: router, ports: [wan]}
  net: {class: provider, ports: [a]}
links: [[edge.wan, net.a]]`);
    const file = renderAutoDrawio(autoLayout(styled).recommended.drawing, 'dark');
    expect(file).toContain('fillColor=light-dark(#123456,#123456)');
    expect(file).toContain('strokeColor=light-dark(#ff6347,#ff6347)');
  });

  it.each([['auto', '#eeeff3'], ['light', '#eeeff3'], ['dark', '#1c1c24'], ['print', '#ffffff']] as const)(
    'PNG %s: an opaque raster of the background', (theme, background) => {
      expect(cornerPixel(renderAutoPng(drawing, 1, theme))).toBe(background + 'ff');
    });
});

describe('the document background of the hand layout exports', async () => {
  const input = parseInput(`portograf: 1
groups:
  outer: {label: Outer}
nodes:
  a: {group: outer, class: router, ports: [p]}
  b: {group: outer, ports: [q]}
links:
  - [a.p, b.q]
`);
  const { geometry, routes } = await routeLayout(input, checkLayoutText(input, `layout: 1
nodes: {a: '1 1', b: '2 1'}
ports: {a: S p, b: N q}
links: {a.p~b.q: P P}
`).resolved!);

  it('SVG: the root carries the background and no rect covers the canvas', () => {
    const svg = renderSvg(input, geometry, routes);
    expect(root(svg).getAttribute('style')).toBe('font-variant-ligatures:none;background:' + PAINT.background);
    expect(canvasRects(svg)).toBe(0);
  });

  it('draw.io: no page, and every colour a pair with one value on both sides', () => {
    const file = renderDrawio(input, geometry, routes);
    expect(file).toContain('page="0"');
    for (const colour of drawioColours(file)) expect(colour).toMatch(/^light-dark\((#[0-9a-f]{6}),\1\)$/);
  });

  it('PNG: an opaque raster of the sheet background', () => {
    expect(cornerPixel(renderPng(input, geometry, routes, { scale: 1 }))).toBe(PAINT.background + 'ff');
  });
});

describe('drawioColour', () => {
  it('pairs a hex colour and keeps any other value', () => {
    expect(drawioColour('#1c1c24')).toBe('light-dark(#1c1c24,#1c1c24)');
    expect(drawioColour('#eeeff3', '#1c1c24')).toBe('light-dark(#eeeff3,#1c1c24)');
    expect(drawioColour('none')).toBe('none');
    expect(drawioColour('light-dark(#000000,#ffffff)')).toBe('light-dark(#000000,#ffffff)');
  });
});
