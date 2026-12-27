import { describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { parseInput } from '../src/parse.js';
import { checkLayoutText } from '../src/layout-file/check.js';
import { computeGeometry } from '../src/geometry/geometry.js';
import { routeLayout } from '../src/route/index.js';
import { renderSvg, renderDrawio, renderPng } from '../src/render/index.js';
import { bareCells } from './drawio-cells.js';
import { Edit } from './drawio-editor.js';

const input = parseInput(`portograf: 1
title: 'A & B'
groups:
  outer: {label: 'Outer <frame>'}
  inner: {parent: outer}
nodes:
  a: {group: inner, label: 'A & <x>', class: router, ports: [p]}
  b: {group: outer, ports: [q]}
links:
  - [a.p, b.q, {label: 'Link & label', class: dashed}]
`);
const layout = checkLayoutText(input, `layout: 1
nodes: {a: '1 1', b: '2 1'}
ports: {a: S p, b: N q}
links: {a.p~b.q: P P}
`).resolved!;
const { geometry, routes } = await routeLayout(input, layout);
function xml(text: string) {
  const errors: string[] = [];
  const document = new DOMParser({ onError: (level, message) => { if (level !== 'warning' || !message.startsWith('Unicode replacement character detected')) errors.push(message); } }).parseFromString(text, 'text/xml');
  expect(errors).toEqual([]);
  return document;
}
describe('sheet exports', () => {
  it('keeps all content ids and escapes free text in SVG', () => {
    const document = xml(renderSvg(input, geometry, routes));
    const elements = Array.from(document.getElementsByTagName('*'));
    for (const id of ['outer', 'inner', 'a', 'b', 'a.p~b.q']) expect(elements.some(e => e.getAttribute('id') === id)).toBe(true);
    expect(document.documentElement!.textContent).toContain('A & <x>');
  });
  it('writes editable drawio cells with group parents and attached links', () => {
    const document = bareCells(xml(renderDrawio(input, geometry, routes)));
    const cells = new Map(Array.from(document.getElementsByTagName('mxCell')).map(cell => [cell.getAttribute('id'), cell]));
    for (const id of ['outer', 'inner', 'a', 'b', 'a.p~b.q']) expect(cells.has(id)).toBe(true);
    expect(cells.get('inner')!.getAttribute('parent')).toBe('outer');
    expect(cells.get('a')!.getAttribute('parent')).toBe('inner');
    expect(cells.get('b')!.getAttribute('parent')).toBe('outer');
    expect(cells.get('a.p~b.q')!.getAttribute('edge')).toBe('1');
    expect(cells.get('a.p~b.q')!.getAttribute('source')).toBe('pg:port:a.p#1');
    expect(cells.get('a.p~b.q')!.getAttribute('target')).toBe('pg:port:b.q#1');
  });
  it('makes a real PNG at twice the SVG canvas size', () => {
    const png = renderPng(input, geometry, routes);
    expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const svg = xml(renderSvg(input, geometry, routes)).documentElement!;
    expect(png.readUInt32BE(16)).toBe(2 * Number(svg.getAttribute('width')));
    expect(png.readUInt32BE(20)).toBe(2 * Number(svg.getAttribute('height')));
  });
});

it('keeps every route waypoint and puts the label on the longest segment', () => {
  const [x1, y1] = geometry.ports!.find(p => p.id === 'a.p#1')!.at, [x2, y2] = geometry.ports!.find(p => p.id === 'b.q#1')!.at;
  const path: Array<[number, number]> = [[x1, y1], [x1, y1 + 30], [x1 + 200, y1 + 30], [x1 + 200, y2 - 30], [x2, y2 - 30], [x2, y2]];
  const routes = { links: [{ id: 'a.p~b.q', points: path, fromSide: 'S' as const, toSide: 'N' as const, fallback: false }] };
  const svg = xml(renderSvg(input, geometry, routes));
  expect(svg.getElementsByTagName('path')[0]!.getAttribute('d')).toBe(`M${path.map(p => p.join(' ')).join(' L')}`);
  const label = Array.from(svg.getElementsByTagName('g')).find(e => e.getAttribute('data-owner') === 'a.p~b.q')!;
  expect(Number(label.getElementsByTagName('tspan')[0]!.getAttribute('x'))).toBe(x1 + 100);
  const edit = new Edit(renderDrawio(input, geometry, routes)), points = edit.points('a.p~b.q'), start = edit.end('a.p~b.q', 'exit'), end = edit.end('a.p~b.q', 'entry');
  expect(points).toHaveLength(4);
  expect(points[1]![0] - points[0]![0]).toBe(200);
  expect(points[0]![1]).toBe(points[1]![1]);
  // The place of the label is a fraction of the connector from pill to pill: the middle of the first run of 200 px.
  const line = [start, ...points, end], length = line.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - line[i]![0], p[1] - line[i]![1]), 0);
  expect(Number(edit.geometry('a.p~b.q').getAttribute('x'))).toBeCloseTo(2 * (points[0]![1] - start[1] + 100) / length - 1);
  expect(edit.cell('a.p~b.q').getAttribute('style')).toContain('exitPerimeter=0');
  expect(edit.cell('a.p~b.q').getAttribute('style')).toContain('entryPerimeter=0');
});

it('refuses to render a link without a route', () => {
  expect(() => renderSvg(input, geometry)).toThrow('Link a.p~b.q has no route');
});

it('uses parent-relative drawio coordinates without moving nested nodes', () => {
  const drawio = bareCells(xml(renderDrawio(input, geometry, routes)));
  const cells = new Map(Array.from(drawio.getElementsByTagName('mxCell')).map(c => [c.getAttribute('id'), c]));
  const a = cells.get('a')!.getElementsByTagName('mxGeometry')[0]!;
  const inner = geometry.groups.find(g => g.id === 'inner')!.box;
  expect(Number(a.getAttribute('x')) + inner.x).toBe(geometry.nodes[0]!.box.x);
  expect(Number(a.getAttribute('y')) + inner.y).toBe(geometry.nodes[0]!.box.y);
  expect(Array.from(cells.keys()).filter(k => k !== null)).toHaveLength(new Set(cells.keys()).size);
});

it('exports content ids 0 and 1 without colliding with drawio root cells', () => {
  const numeric = parseInput('portograf: 1\ngroups: {"0": {}}\nnodes: {"1": {group: "0"}}\n');
  const resolved = checkLayoutText(numeric, 'layout: 1\nnodes: {"1": "1 1"}\nlinks: {}').resolved!;
  const document = bareCells(xml(renderDrawio(numeric, computeGeometry(numeric, resolved))));
  const cells = Array.from(document.getElementsByTagName('mxCell'));
  expect(cells.filter(c => c.getAttribute('id') === '0')).toHaveLength(1);
  expect(cells.filter(c => c.getAttribute('id') === '1')).toHaveLength(1);
  expect(cells.find(c => c.getAttribute('id') === '1')!.getAttribute('parent')).toBe('0');
});

it('rejects cross-kind id collisions instead of corrupting editable ids', () => {
  const colliding = { ...input, links: [{ ...input.links[0]!, id: 'a' }] };
  expect(() => renderDrawio(colliding, geometry)).toThrow('distinct node, group and link ids');
});

it('substitutes forbidden XML characters and preserves multiline attribute text', () => {
  const text = 'A\nB & <C>\u0001';
  const special = { ...input, title: text };
  const document = bareCells(xml(renderDrawio(special, geometry, routes)));
  expect(Array.from(document.getElementsByTagName('mxCell')).find(c => c.getAttribute('id') === 'pg:title')!.getAttribute('value')).toBe('A\nB & <C>\ufffd');
});

it('does not mutate Geometry or Routes', () => {
  const routes = { links: [{ id: 'a.p~b.q', points: [[10, -100], [100, -100]] as Array<[number, number]>, fromSide: 'E' as const, toSide: 'W' as const, fallback: false }] };
  const before = JSON.stringify({ geometry, routes });
  renderSvg(input, geometry, routes); renderDrawio(input, geometry, routes);
  expect(JSON.stringify({ geometry, routes })).toBe(before);
});

it('uses the Geometry size plus the sheet margin for an untitled empty canvas', () => {
  const empty = parseInput('portograf: 1\ngroups: {}\nnodes: {}');
  const canvas = { version: 1 as const, width: 100, height: 50, rows: [], cols: [], channels: [], nodes: [], groups: [] };
  const png = renderPng(empty, canvas);
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([248, 148]);
});

it('preserves derived parallel-link ids and attaches group ends to group cells', async () => {
  const content = parseInput('portograf: 1\ngroups: {g: {}}\nnodes: {n: {group: g}}\nlinks: [[n, g], [n, g]]');
  const resolved = checkLayoutText(content, 'layout: 1\nnodes: {n: "1 1"}\nlinks: {n~g: "E E", n~g@2: "E E"}').resolved!;
  const routed = await routeLayout(content, resolved);
  const doc = bareCells(xml(renderDrawio(content, routed.geometry, routed.routes)));
  const links = Array.from(doc.getElementsByTagName('mxCell')).filter(c => c.getAttribute('edge') === '1');
  expect(links.map(c => c.getAttribute('id'))).toEqual(['n~g', 'n~g@2']);
  expect(links.map(c => [c.getAttribute('source'), c.getAttribute('target')])).toEqual([['n', 'g'], ['n', 'g']]);
});

it('keeps a shared named port as one label for several links', async () => {
  const content = parseInput('portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g, ports: [p]}, b: {group: g}, c: {group: g}}\nlinks: [[a.p, b], [a.p, c]]');
  const resolved = checkLayoutText(content, 'layout: 1\nnodes: {a: "1 1", b: "2 1", c: "2 2"}\nports: {a: S p}\nlinks: {a.p~b: "P N", a.p~c: "P N"}').resolved!;
  const routed = await routeLayout(content, resolved);
  const document = xml(renderSvg(content, routed.geometry, routed.routes));
  expect(Array.from(document.getElementsByTagName('g')).filter(e => e.getAttribute('id') === 'pg:port:a.p#1')).toHaveLength(1);
});

it('keeps SVG group titles readable above links and drawio titles attached to their groups', () => {
  const svg = xml(renderSvg(input, geometry, routes));
  const elements = Array.from(svg.getElementsByTagName('*'));
  const lastLink = elements.findIndex(e => e.getAttribute('id') === 'a.p~b.q');
  const titles = elements.filter(e => e.getAttribute('class') === 'group-label');
  expect(titles.length).toBe(2);
  for (const title of titles) expect(elements.indexOf(title)).toBeGreaterThan(lastLink);
  const doc = bareCells(xml(renderDrawio(input, geometry, routes)));
  const cells = Array.from(doc.getElementsByTagName('mxCell'));
  for (const id of ['outer', 'inner']) expect(cells.find(c => c.getAttribute('id') === id)!.getAttribute('value')).toBe(input.groups[id]!.label ?? id);
  const labels=cells.filter(c=>c.getAttribute('id')?.startsWith('pg:label:'));
  expect(labels).toHaveLength(1);
  expect(labels[0]!.getAttribute('parent')).toBe('a.p~b.q');
  expect(labels[0]!.getAttribute('value')).toBe('Link & label');
  expect(labels[0]!.getAttribute('style')).toContain('rotation=-90;');
});
