import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { DOMParser } from '@xmldom/xmldom';
import { parseInput } from '../src/parse.js';
import { checkLayoutText } from '../src/layout-file/check.js';
import { routeLayout } from '../src/route/index.js';
import { renderSvg, renderDrawio, renderPng, checkRenderLabelCollisions } from '../src/render/index.js';
import { makeScene } from '../src/render/scene.js';
import { measureText } from '../src/text/index.js';
import { bareCells } from './drawio-cells.js';

for (const id of ['a', 'g']) it(`rejects link id ${id} in the parser when it names content`, () => {
  expect(() => parseInput(`portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}}\nlinks: [[a, b, {id: ${id}}]]`)).toThrow('An ID cannot name both a link and a node or group');
});
async function pair() {
  const input = parseInput('portograf: 1\ngroups: {g: {label: Group}}\nnodes: {a: {group: g, label: Router-A, ports: [{name: p, label: "1"}]}, b: {group: g, label: Switch-B, ports: [{name: p, label: "2"}]}}\nlinks: [[a.p,b.p]]');
  const layout = checkLayoutText(input, 'layout: 1\nnodes: {a: "1 1", b: "1 2"}\nports: {a: E p, b: W p}\nlinks: {a.p~b.p: "P P"}').resolved!;
  return { input, ...await routeLayout(input, layout) };
}
it('requires a route instead of selecting port sides in the renderer', async () => {
  const { input, geometry } = await pair();
  expect(() => renderSvg(input, geometry)).toThrow('Link a.p~b.p has no route');
});
it('reserves the short port pill and node label with the node padding between them', async () => {
  const { input, geometry, routes } = await pair();
  const scene = makeScene(input, geometry, routes);
  for (const node of geometry.nodes) {
    const port = scene.ports.find(p => p.owner === node.id)!;
    expect(node.label.box.w).toBeGreaterThanOrEqual(measureText(node.label.text).width);
    const gap = port.side === 'E' ? port.box.x - node.label.box.x - node.label.box.w : node.label.box.x - port.box.x - port.box.w;
    expect(gap).toBeGreaterThanOrEqual(12);
  }
});
it('reserves enough space for the short-link label before export', async () => {
  const input = parseInput(readFileSync('test/fixtures/render/short-label.input.yaml', 'utf8'));
  const layout = checkLayoutText(input, readFileSync('test/fixtures/render/short-label.layout.yaml', 'utf8')).resolved!;
  const { geometry, routes } = await routeLayout(input, layout);
  expect(checkRenderLabelCollisions(input, geometry, routes)).toEqual([]);
  expect(() => renderSvg(input, geometry, routes)).not.toThrow();
});
it('stores the editable group title in the group cell value', async () => {
  const { input, geometry, routes } = await pair();
  const doc = bareCells(new DOMParser().parseFromString(renderDrawio(input, geometry, routes), 'text/xml'));
  const cells = Array.from(doc.getElementsByTagName('mxCell'));
  expect(cells.find(c => c.getAttribute('id') === 'g')!.getAttribute('value')).toBe('Group');
  expect(cells.some(c => c.getAttribute('id') === 'pg:label:g')).toBe(false);
});
it('defaults to a 2x PNG without changing the SVG size', async () => {
  const { input, geometry, routes } = await pair();
  const svg = new DOMParser().parseFromString(renderSvg(input, geometry, routes), 'text/xml').documentElement!;
  const png = renderPng(input, geometry, routes);
  expect(png.readUInt32BE(16)).toBe(2 * Number(svg.getAttribute('width')));
  expect(png.readUInt32BE(20)).toBe(2 * Number(svg.getAttribute('height')));
});

it('allows explicit PNG scale and rejects invalid values', async () => {
  const { input, geometry, routes } = await pair();
  const svg = new DOMParser().parseFromString(renderSvg(input, geometry, routes), 'text/xml').documentElement!;
  const png = renderPng(input, geometry, routes, { scale: 1 });
  expect(png.readUInt32BE(16)).toBe(Number(svg.getAttribute('width')));
  for (const scale of [0, -1, Infinity, NaN]) expect(() => renderPng(input, geometry, routes, { scale })).toThrow('positive finite');
});

it('carries custom geometry font sizes into both exporters and the port pills', async () => {
  const input = parseInput('portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g, ports: [p]}, b: {group: g, ports: [p]}}\nlinks: [[a.p,b.p]]');
  const layout = checkLayoutText(input, 'layout: 1\nnodes: {a: "1 1", b: "1 2"}\nports: {a: E p, b: W p}\nlinks: {a.p~b.p: "P P"}').resolved!;
  const { geometry, routes } = await routeLayout(input, layout, { style: { nodeFont: { fontSize: 22, lineHeight: 28 }, portFont: { fontSize: 18, lineHeight: 24 }, groupFont: { fontSize: 20, lineHeight: 26 } } });
  const svg = new DOMParser().parseFromString(renderSvg(input, geometry, routes), 'text/xml');
  const texts = Array.from(svg.getElementsByTagName('text'));
  expect(texts.find(t => t.getAttribute('class') === 'node-label')!.getAttribute('font-size')).toBe('22');
  expect(texts.find(t => t.getAttribute('class') === 'port-label')!.getAttribute('font-size')).toBe('18');
  expect(texts.find(t => t.getAttribute('class') === 'group-label')!.getAttribute('font-size')).toBe('20');
  const scene = makeScene(input, geometry, routes);
  expect(scene.ports[0]!.box.h).toBe(24);
  const cells = Array.from(bareCells(new DOMParser().parseFromString(renderDrawio(input, geometry, routes), 'text/xml')).getElementsByTagName('mxCell'));
  expect(cells.find(c => c.getAttribute('id') === 'a')!.getAttribute('style')).toContain('fontSize=22;');
  expect(cells.find(c => c.getAttribute('id') === 'g')!.getAttribute('style')).toContain('fontSize=20;');
});

it('reports link-label collisions with group titles and other link labels', async () => {
  const { checkLabelCollisions } = await import('../src/geometry/label-check.js');
  const { geometry } = await pair();
  const title = geometry.groups[0]!.label.box;
  expect(checkLabelCollisions(geometry, [{ id: 'caption', box: title }]).some(d => d.obstacle === 'group title g')).toBe(true);
  const outside = { x: -200, y: -200, w: 30, h: 20 };
  expect(checkLabelCollisions(geometry, [{ id: 'one', box: outside }, { id: 'two', box: outside }])).toEqual([
    { code: 'label-collision', label: 'two', obstacle: 'link label one', message: 'label-collision: link two label overlaps link label one; edit its @fraction label position or give the labelled link more space in the layout' },
  ]);
});

it('returns reusable label collisions without blocking any exporter', async () => {
  const { input, geometry, routes } = await pair();
  input.links[0]!.label = 'Caption';
  const box = geometry.nodes[0]!.label.box;
  const middle: [number, number] = [box.x + box.w / 2, box.y + box.h / 2];
  routes.links[0]!.points = [[middle[0] - 5, middle[1]], [middle[0] + 5, middle[1]]];
  expect(checkRenderLabelCollisions(input, geometry, routes)).toContainEqual(expect.objectContaining({ label: 'a.p~b.p', obstacle: 'node a' }));
  for (const render of [renderSvg, renderDrawio, renderPng]) expect(() => render(input, geometry, routes)).not.toThrow();
});
