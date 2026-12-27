import { readFileSync } from 'node:fs';
import { DOMParser } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';
import { checkSheet, checkLayoutText, convertV2, parseInput, routeLayout } from '../src/index.js';
import { renderDrawio, renderSvg } from '../src/render/index.js';
import { makeLegend } from '../src/render/legend.js';
import { sheetPaint } from '../src/render/paint.js';
import { bareCells } from './drawio-cells.js';

const read = (name: string) => readFileSync(new URL(`./fixtures/review-10/${name}`, import.meta.url), 'utf8');
const codes = async (input: string, layout: string) => (await checkSheet(parseInput(read(input)), read(layout))).defects.map(d => d.code);
async function routed(input: string, layout: string) {
  const doc = parseInput(read(input));
  const r = await routeLayout(doc, checkLayoutText(doc, read(layout)).resolved!);
  return { doc, r };
}
const cells = (xml: string) => Array.from(bareCells(new DOMParser().parseFromString(xml, 'text/xml')).getElementsByTagName('mxCell'));

describe('review 10 blockers: two inputs must not give one clean picture', () => {
  it('B1: labels that differ only in white space are the same name', async () => {
    for (const name of ['trailing-ab', 'trailing-ac']) {
      const found = await codes(`${name}.input.yaml`, 'trailing-ab.layout.yaml');
      expect(found).toContain('bus-name');
    }
  });
  it('B2: a class names a bus side only when the reader can see it on the nodes', async () => {
    const svgs: string[] = [];
    for (const name of ['class-side-ab', 'class-side-ac']) {
      const result = await checkSheet(parseInput(read(`${name}.input.yaml`)), read('class-side-ab.layout.yaml'));
      expect(result.defects).toEqual([]);
      const { doc, r } = await routed(`${name}.input.yaml`, 'class-side-ab.layout.yaml');
      expect(r.routes.buses![0]!.label).not.toMatch(/alpha|beta/);
      svgs.push(renderSvg(doc, r.geometry, r.routes));
    }
    expect(svgs[0]).not.toBe(svgs[1]);
  });
  it('B2: a class with its own symbol still names its side', async () => {
    const doc = parseInput(read('class-side-ab.input.yaml'));
    for (const id of ['c', 'd']) doc.nodes[id]!.class = 'rr beta';
    const r = await routeLayout(doc, checkLayoutText(doc, read('class-side-ab.layout.yaml')).resolved!);
    expect(r.routes.buses![0]!.label).toContain('2 rr');
  });
  it('B3: a bus whose members have different line styles is a bus-style defect', async () => {
    for (const name of ['mixed-bus-link-1', 'mixed-bus-link-2']) {
      const result = await checkSheet(parseInput(read(`${name}.input.yaml`)), read('mixed-bus-link-1.layout.yaml'));
      expect(result.defects.map(d => d.code)).toEqual(['bus-style']);
    }
    const same = parseInput(read('mixed-bus-link-1.input.yaml'));
    same.links[1]!.class = 'sync physical';
    expect((await checkSheet(same, read('mixed-bus-link-1.layout.yaml'))).defects).toEqual([]);
  });
});

describe('review 10 should-fix findings', () => {
  it('S1: two nodes that look the same are a node-identity defect', async () => {
    expect(await codes('plain-ab.input.yaml', 'plain-ab.layout.yaml')).toEqual(['node-identity']);
    expect(await codes('plain-ac.input.yaml', 'plain-ac.layout.yaml')).toEqual(['node-identity']);
    const distinct = parseInput(read('plain-ab.input.yaml'));
    distinct.nodes.c!.description = 'rack 2';
    expect((await checkSheet(distinct, read('plain-ab.layout.yaml'))).defects).toEqual([]);
    // Frames with different labels also tell nodes apart.
    const framed = parseInput(read('plain-ab.input.yaml'));
    framed.groups.h = { label: 'Site 2' };
    framed.nodes.c!.group = 'h';
    const layout = read('plain-ab.layout.yaml') + 'groups:\n  h: 2 4\n';
    expect((await checkSheet(framed, layout)).defects.map(d => d.code)).not.toContain('node-identity');
  });

  it('S2: in draw.io a wire stops at the outer edge of its pill, on E/W and on turned N/S pills', async () => {
    const doc = parseInput('portograf: 1\ngroups: {g: {}}\nnodes:\n  a: {group: g, ports: [east, south]}\n  b: {group: g, ports: [west]}\n  c: {group: g, ports: [north]}\nlinks:\n  - [a.east, b.west, {id: ew}]\n  - [a.south, c.north, {id: ns}]\n');
    const layout = 'layout: 1\nnodes:\n  a: 1 1\n  b: 1 3\n  c: 3 1\nports:\n  a: E east S south\n  b: W west\n  c: N north\nlinks:\n  ew: P P\n  ns: P P\n';
    const r = await routeLayout(doc, checkLayoutText(doc, layout).resolved!);
    expect(r.errors).toEqual([]);
    const svg = renderSvg(doc, r.geometry, r.routes);
    const pills = new Map([...svg.matchAll(/<g id="pg:port:([^"]+)"[^>]*><rect[^>]*x="([\d.-]+)" y="([\d.-]+)" width="([\d.-]+)" height="([\d.-]+)"/g)]
      .map(m => [m[1]!, { x: +m[2]!, y: +m[3]!, w: +m[4]!, h: +m[5]! }]));
    const all = cells(renderDrawio(doc, r.geometry, r.routes));
    const end = (link: string, which: 'exit' | 'entry') => {
      const cell = all.find(c => c.getAttribute('id') === link)!, style = cell.getAttribute('style')!;
      const box = pill(cell.getAttribute(which === 'exit' ? 'source' : 'target')!.replace('pg:port:', ''));
      return [box.x + Number(new RegExp(`${which}X=([\\d.e-]+)`).exec(style)![1]) * box.w, box.y + Number(new RegExp(`${which}Y=([\\d.e-]+)`).exec(style)![1]) * box.h];
    };
    // The pill boxes in the SVG are in geometry coordinates (the canvas offset is on the parent group).
    const pill = (id: string) => pills.get(id)!;
    expect(pills.size).toBe(4);
    expect(end('ew', 'exit')[0]).toBeCloseTo(pill('a.east#1').x + pill('a.east#1').w, 6);
    expect(end('ew', 'entry')[0]).toBeCloseTo(pill('b.west#1').x, 6);
    expect(end('ns', 'exit')[1]).toBeCloseTo(pill('a.south#1').y + pill('a.south#1').h, 6);
    expect(end('ns', 'entry')[1]).toBeCloseTo(pill('c.north#1').y, 6);
  });

  it('S3: draw.io edge captions do not wrap', async () => {
    const { doc, r } = await routed('class-side-ab.input.yaml', 'class-side-ab.layout.yaml');
    const xml = renderDrawio(doc, r.geometry, r.routes);
    const edges = Array.from(bareCells(new DOMParser().parseFromString(xml, 'text/xml')).getElementsByTagName('mxCell')).filter(c => c.getAttribute('edge') === '1');
    expect(edges.length).toBeGreaterThan(0);
    for (const e of edges) expect(e.getAttribute('style')).not.toContain('whiteSpace=wrap');
  });

  it('S4: a class with a line style starts with a letter, so declaration order holds', () => {
    expect(() => parseInput(read('numeric.input.yaml'))).toThrow('$.classes.2');
    const doc = parseInput('portograf: 1\nclasses:\n  slow: {line: dotted}\n  b2: {line: long-dashed}\n  a1: {line: dashed}\ngroups: {}\nnodes: {}\n');
    expect(Object.keys(doc.classes!)).toEqual(['slow', 'b2', 'a1']);
    expect(sheetPaint(doc).link('a1 slow b2').dash).toBe('4 4');
    expect(sheetPaint(doc).link('b2 slow').dash).toBe('6 4');
  });

  it('S5: CR, CRLF and LF fold to one line in the legend', async () => {
    const { doc, r } = await routed('cr.input.yaml', 'cr.layout.yaml');
    const legend = makeLegend(doc, 400, 0, [{ id: 'bar', link: {}, legend: r.routes.buses![0]!.legend ?? r.routes.buses![0]!.label }])!;
    for (const e of legend.entries) expect(e.label).not.toMatch(/[\r\n]/);
    const svg = renderSvg(doc, r.geometry, r.routes);
    const height = Number(/<svg[^>]* height="([\d.]+)"/.exec(svg)![1]);
    for (const m of svg.matchAll(/<tspan[^>]* y="([\d.]+)"/g)) expect(Number(m[1])).toBeLessThan(height);
  });

  it('S6: a quoted brace in a non-dash rule keeps the next supported rule and preserves css', () => {
    const { document, dropped } = convertV2(read('css-brace.v2.yaml'));
    expect(document.classes).toEqual({ stub: { line: 'short-dashed' } });
    expect(document.css).toContain('content: "{"');
    expect(dropped).toEqual([]);
  });

  it('S7: the legend has one swatch for each icon that a class really shows, in both orders', () => {
    const doc = parseInput(read('mixed-icons.input.yaml'));
    const node = (d: typeof doc) => makeLegend(d, 600, 0)!.entries.filter(e => e.kind === 'node').map(e => [e.label, e.icon ?? null]);
    const expected = [['Router', null], ['Router', 'cloud'], ['Router', 'router']];
    expect(node(doc)).toEqual(expected);
    const reversed = { ...doc, nodes: Object.fromEntries(Object.entries(doc.nodes).reverse()) };
    expect(node(reversed)).toEqual(expected);
  });

  it('S8: every draw.io cell id is unique, also for a class named default', async () => {
    const { doc, r } = await routed('default-legend.input.yaml', 'default-legend.layout.yaml');
    const ids = cells(renderDrawio(doc, r.geometry, r.routes)).map(c => c.getAttribute('id')).filter(Boolean);
    expect(new Set(ids).size).toBe(ids.length);
    const legend = makeLegend(doc, 600, 0)!.entries.filter(e => e.kind === 'link').map(e => e.label);
    expect(legend).toEqual(['Default', 'Default link']);
  });
});
