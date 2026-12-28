import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DOMParser } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';
import { checkSheet, checkLayoutText, convertV2, parseInput, routeLayout } from '../src/index.js';
import { renderDrawio, renderPng } from '../src/render/index.js';
import { makeScene } from '../src/render/scene.js';
import { labelPosition } from '../src/geometry/link-label.js';
import type { InputDocument } from '../src/schema.js';
import { bareCells } from './drawio-cells.js';

const read = (name: string) => readFileSync(new URL(`./fixtures/review-11/${name}`, import.meta.url), 'utf8');
const codes = async (input: string, layout: string) => (await checkSheet(parseInput(read(input)), read(layout))).defects.map(d => d.code);
async function routed(input: string, layout: string) {
  const doc = parseInput(read(input));
  const r = await routeLayout(doc, checkLayoutText(doc, read(layout)).resolved!);
  return { doc, r };
}
const png = async (input: string, layout: string) => {
  const { doc, r } = await routed(input, layout);
  return createHash('sha256').update(renderPng(doc, r.geometry, r.routes)).digest('hex');
};

describe('review 11 high: two inputs must not give one clean picture', () => {
  it('1: two unknown icon names draw one star, so they are one symbol (bus sides and node identity)', async () => {
    for (const name of ['icon-class-ab', 'icon-class-ac']) expect(await codes(`${name}.input.yaml`, 'class-side-ab.layout.yaml')).toEqual([]);
    const { r } = await routed('icon-class-ab.input.yaml', 'class-side-ab.layout.yaml');
    expect(r.routes.buses![0]!.label).not.toMatch(/alpha|beta/);
    expect(await png('icon-class-ab.input.yaml', 'class-side-ab.layout.yaml')).not.toBe(await png('icon-class-ac.input.yaml', 'class-side-ab.layout.yaml'));
    expect(await codes('icon-plain-ab.input.yaml', 'plain-ab.layout.yaml')).toEqual(['node-identity']);
    expect(await codes('icon-plain-ac.input.yaml', 'plain-ac.layout.yaml')).toEqual(['node-identity']);
    // Known icons with different glyphs still tell the nodes apart.
    const known = parseInput(read('icon-plain-ab.input.yaml'));
    known.nodes.b!.icon = 'router'; known.nodes.c!.icon = 'server';
    expect((await checkSheet(known, read('plain-ab.layout.yaml'))).defects).toEqual([]);
  });
  it('1: the legend shows one swatch for two icon names with one glyph', async () => {
    const { doc, r } = await routed('icon-class-ab.input.yaml', 'class-side-ab.layout.yaml');
    const nodes = makeScene(doc, r.geometry, r.routes).legend!.entries.filter(e => e.kind === 'node');
    expect(nodes).toHaveLength(1);
  });

  it('2: a label with a line break and the same label on one line are one name in the legend', async () => {
    for (const name of ['fold-ab', 'fold-ac']) expect(await codes(`${name}.input.yaml`, 'class-side-ab.layout.yaml')).toEqual(['bus-name']);
  });

  it('3: a comma in a label cannot hide the boundary of a listed name', async () => {
    for (const name of ['comma-1', 'comma-2']) {
      const result = await checkSheet(parseInput(read(`${name}.input.yaml`)), read('comma.layout.yaml'));
      expect(result.defects.map(d => d.code)).toEqual(['bus-name']);
      expect(result.defects[0]!.message).toContain('", "');
    }
    // The same partitions with labels without the separator are clean, and the two legends differ.
    const plain = (name: string) => { const doc = parseInput(read(`${name}.input.yaml`)); doc.nodes.b!.label = 'BC'; doc.nodes.e!.label = 'CD'; return doc; };
    const legends: string[] = [];
    for (const name of ['comma-1', 'comma-2']) {
      const doc = plain(name);
      expect((await checkSheet(doc, read('comma.layout.yaml'))).defects).toEqual([]);
      legends.push((await routeLayout(doc, checkLayoutText(doc, read('comma.layout.yaml')).resolved!)).routes.buses![0]!.label);
    }
    expect(legends[0]).not.toBe(legends[1]);
  });

  it('4: in draw.io a diagonal link stops on its checked segment at the pill edge, and does not enter a foreign node', async () => {
    const { doc, r } = await routed('diagonal.input.yaml', 'diagonal.layout.yaml');
    expect((await checkSheet(doc, read('diagonal.layout.yaml'))).defects).toEqual([]);
    const scene = makeScene(doc, r.geometry, r.routes), link = scene.links.find(l => l.id === 'ab')!;
    const [p0, p1] = [link.points[0]!, link.points.at(-1)!];
    const cell = Array.from(bareCells(new DOMParser().parseFromString(renderDrawio(doc, r.geometry, r.routes), 'text/xml')).getElementsByTagName('mxCell'))
      .find(c => c.getAttribute('id') === 'ab')!;
    const style = cell.getAttribute('style')!;
    const end = (which: string): [number, number] => {
      const box = scene.ports.find(p => `pg:port:${p.id}` === cell.getAttribute(which === 'exit' ? 'source' : 'target'))!.box;
      return [box.x + Number(new RegExp(`${which}X=([\\d.e-]+)`).exec(style)![1]) * box.w, box.y + Number(new RegExp(`${which}Y=([\\d.e-]+)`).exec(style)![1]) * box.h];
    };
    const a = end('exit'), b = end('entry');
    // Both ends are on the checked segment.
    const cross = (q: [number, number]) => (p1[0] - p0[0]) * (q[1] - p0[1]) - (p1[1] - p0[1]) * (q[0] - p0[0]);
    expect(Math.abs(cross(a)) / Math.hypot(p1[0] - p0[0], p1[1] - p0[1])).toBeLessThan(1e-6);
    expect(Math.abs(cross(b)) / Math.hypot(p1[0] - p0[0], p1[1] - p0[1])).toBeLessThan(1e-6);
    // The exported line does not go into node c.
    const c = r.geometry.nodes.find(n => n.id === 'c')!.box;
    for (let i = 0; i <= 200; i++) {
      const x = a[0] + (b[0] - a[0]) * i / 200, y = a[1] + (b[1] - a[1]) * i / 200;
      expect(x > c.x && x < c.x + c.w && y > c.y && y < c.y + c.h).toBe(false);
    }
    // The label stays at its checked place: draw.io places it at `relative` along the exported line.
    const rel = Number(cell.getElementsByTagName('mxGeometry')[0]!.getAttribute('x'));
    const checked = labelPosition([p0, p1], 0.5).middle;
    expect(a[0] + (b[0] - a[0]) * (rel + 1) / 2).toBeCloseTo(checked[0], 6);
    expect(a[1] + (b[1] - a[1]) * (rel + 1) / 2).toBeCloseTo(checked[1], 6);
  });

  it('5: canonically equal text and an invisible separator are the same label', async () => {
    for (const kind of ['nfc', 'zwsp']) {
      expect(await codes(`${kind}-ab.input.yaml`, 'plain-ab.layout.yaml')).toEqual(['node-identity']);
      expect(await codes(`${kind}-ac.input.yaml`, 'plain-ac.layout.yaml')).toEqual(['node-identity']);
    }
  });
});

describe('review 11 medium and low', () => {
  it('6: pills with different paint tell two nodes apart; pills with the same paint do not', async () => {
    expect(await codes('port-paint-ab.input.yaml', 'port-paint-ab.layout.yaml')).toEqual([]);
    expect(await codes('port-paint-ac.input.yaml', 'port-paint-ac.layout.yaml')).toEqual([]);
    const same = parseInput(read('port-paint-ab.input.yaml'));
    same.nodes.c!.ports[0]!.class = 'uplink';
    expect((await checkSheet(same, read('port-paint-ab.layout.yaml'))).defects.map(d => d.code)).toEqual(['node-identity']);
  });

  it('7: an unsupported CSS statement that ends at a semicolon keeps the next rule and preserves css', () => {
    const { document, dropped } = convertV2(read('css-statement.v2.yaml'));
    expect(document.classes).toEqual({ stub: { line: 'short-dashed' } });
    expect(document.css).toContain('@layer base;');
    expect(dropped).toEqual([]);
  });

  it('8: the bus style check reads the node map a fixed number of times, not two times for each member', () => {
    const n = 40, ids = Array.from({ length: n }, (_, i) => `n${i}`);
    const links = ids.flatMap((x, i) => ids.slice(i + 1).map(y => `  - [${x}, ${y}, {class: sync}]`));
    const doc = parseInput(`portograf: 1\ngroups: {g: {}}\nnodes:\n${ids.map(id => `  ${id}: {group: g}`).join('\n')}\nlinks:\n${links.join('\n')}\n`);
    const layout = `layout: 1\nnodes:\n${ids.map((id, i) => `  ${id}: 1 ${i + 1}`).join('\n')}\nlinks: {}\nbuses:\n  mesh: h1 S class sync\n`;
    let reads = 0;
    const counted: InputDocument = { ...doc, nodes: new Proxy(doc.nodes, { ownKeys(t) { reads++; return Reflect.ownKeys(t); } }) };
    const result = checkLayoutText(counted, layout);
    expect(result.errors).toEqual([]);
    expect(reads).toBeLessThan(100);
  });

  it('9 and 10: the layout guide qualifies the legend claim and points to bus-style', () => {
    const schema = readFileSync(new URL('../docs/schema-layout.md', import.meta.url), 'utf8');
    const hand = readFileSync(new URL('../docs/hand-layout.md', import.meta.url), 'utf8');
    expect(schema).toContain('--no-legend');
    expect(schema).not.toContain('The first member link gives the paint;');
    expect(hand).toMatch(/Errors: [^\n]*`bus-style`/);
  });
});
