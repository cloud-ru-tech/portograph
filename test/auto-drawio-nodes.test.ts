/**
 * The nodes and the ports of the draw.io export under the edits of a person: drop, resize, connect and restyle.
 * The styles are the ones that draw.io 33.0.9 reads. Its text model: `spacing*` is cut to a whole number, and the
 * baseline of a text of `n` lines with `verticalAlign=middle` has its mean at `h/2 + size/2 - 1 + (top - bottom)/2`.
 */
import { readFileSync } from 'node:fs';
import { DOMParser } from '@xmldom/xmldom';
import type { Element as XmlElement } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';
import { compose } from '../src/auto/evaluate.js';
import { placeGrid } from '../src/auto/grid.js';
import { autoLayout, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout } from '../src/auto/index.js';
import { snapshotNetwork } from '../src/auto/network.js';
import { placeScene } from '../src/auto/place.js';
import { routeCables } from '../src/auto/route.js';
import { parse } from '../src/input.js';

/** px. The test builds the depth of a pill again from the fraction and the offset in the file, so a whole depth can come
 * back this much above itself, and rounding up would add 1 px. */
const DEPTH_ROUNDING = 1e-6;

const elements = (e: XmlElement, name: string) => Array.from(e.getElementsByTagName(name)) as XmlElement[];
const read = (text: string) => new DOMParser().parseFromString(text, 'text/xml').documentElement as XmlElement;

interface Cell {
  id: string; label: string; parent: string; attributes: Record<string, string>; style: Record<string, string>;
  geometry: { x: number; y: number; w: number; h: number; relative: boolean; offset: { x: number; y: number } };
}

/** Every vertex cell of a file, bound or bare. */
function vertices(xml: string): Cell[] {
  const root = read(xml);
  const bare = elements(root, 'mxCell').filter(c => c.getAttribute('vertex') === '1');
  return bare.map(cell => {
    const wrapper = (cell.parentNode as unknown as XmlElement).nodeName === 'object' ? cell.parentNode as unknown as XmlElement : undefined;
    const geometry = elements(cell, 'mxGeometry')[0]!, offset = elements(geometry, 'mxPoint')[0];
    const n = (e: XmlElement | undefined, key: string) => Number(e?.getAttribute(key) ?? 0);
    return {
      id: (wrapper ?? cell).getAttribute('id')!,
      label: (wrapper ? wrapper.getAttribute('label') : cell.getAttribute('value')) ?? '',
      parent: cell.getAttribute('parent')!,
      attributes: wrapper ? Object.fromEntries(Array.from({ length: wrapper.attributes.length }, (_, i) => [wrapper.attributes.item(i)!.name, wrapper.attributes.item(i)!.value])) : {},
      style: Object.fromEntries(cell.getAttribute('style')!.split(';').filter(Boolean).map(part => {
        const at = part.indexOf('=');
        return [part.slice(0, at), part.slice(at + 1)];
      })),
      geometry: { x: n(geometry, 'x'), y: n(geometry, 'y'), w: n(geometry, 'width'), h: n(geometry, 'height'),
        relative: geometry.getAttribute('relative') === '1', offset: { x: n(offset, 'x'), y: n(offset, 'y') } },
    };
  });
}
const ofKind = (cells: Cell[], kind: string) => cells.filter(c => c.attributes['pg-kind'] === kind);
const named = (cells: Cell[], prefix: string) => cells.filter(c => c.id.startsWith(prefix));

function sheet(file: string) {
  const doc = parse(readFileSync(file, 'utf8'));
  const drawing = autoLayout(doc, { fast: true }).recommended.drawing;
  const xml = renderAutoDrawio(drawing, 'light', doc);
  return { doc, drawing, xml, cells: vertices(xml), cisco: vertices(renderAutoDrawio(drawing, 'light', doc, { icons: 'cisco19' })) };
}
const card = sheet('goldens/synthetic/a-card-node-holds-its-ports-on-every-face.yaml');
const stacked = sheet('goldens/synthetic/a-name-fits-the-box-that-it-is-painted-in.yaml');
const text = sheet('goldens/synthetic/drawio-node-text.yaml');
const sized = sheet('goldens/synthetic/a-class-sets-the-size-of-names.yaml');
const framed = sheet('goldens/synthetic/group-port-binding.yaml');
const sheets = [card, stacked, text, sized, framed];
const all = sheets.flatMap(s => [...s.cells, ...s.cisco]);

describe('draw.io nodes and pills under an edit', () => {
  it('takes no drop into a node, and lets a pill move only into a rectangle', () => {
    const nodes = ofKind(all, 'node'), ports = ofKind(all, 'port');
    expect(nodes.length).toBeGreaterThan(0);
    for (const node of nodes) expect(node.style).toMatchObject({ dropTarget: '0', shape: 'rectangle' });
    // No container: draw.io would take a port that a person draws on the node as a free child of it.
    for (const node of nodes) expect(node.style.container).toBeUndefined();
    expect(ports.length).toBeGreaterThan(0);
    for (const port of ports) {
      expect(port.style.targetShapes).toBe('rectangle');
      expect(port.style.resizable).toBeUndefined();
      expect(port.geometry.relative).toBe(true);
    }
    // A frame still takes a node that a person drops on it.
    for (const group of ofKind(all, 'group')) {
      expect(group.style.dropTarget).toBeUndefined();
      expect(group.style.shape).toBeUndefined();
    }
  });

  it('gives a node pill one connection point at its outer tip and a group port both tips', () => {
    const outer: Record<string, string> = { top: '[[0.5,0,0]]', bottom: '[[0.5,1,0]]', left: '[[0,0.5,0]]', right: '[[1,0.5,0]]' };
    const onNodes = ofKind(all, 'port').filter(p => p.attributes['pg-node'] !== undefined);
    const onGroups = ofKind(all, 'port').filter(p => p.attributes['pg-group'] !== undefined);
    expect(new Set(onNodes.map(p => p.attributes['pg-side']))).toEqual(new Set(['top', 'bottom', 'left', 'right']));
    for (const port of onNodes) expect(port.style.points).toBe(outer[port.attributes['pg-side']!]);
    expect(onGroups.length).toBeGreaterThan(0);
    for (const port of onGroups) {
      const upright = ['top', 'bottom'].includes(port.attributes['pg-side']!);
      expect(port.style.points).toBe(upright ? '[[0.5,0,0],[0.5,1,0]]' : '[[0,0.5,0],[1,0.5,0]]');
    }
  });

  it('makes an icon and a description a part of their node that a person can still edit and recolour', () => {
    const parts = [...named(all, 'pg-icon~'), ...named(all, 'pg-iconTile~'), ...named(all, 'pg-nodeDescription~')];
    expect(named(all, 'pg-iconTile~').length).toBeGreaterThan(0);
    expect(named(all, 'pg-nodeDescription~').length).toBeGreaterThan(0);
    for (const part of parts) {
      expect(part.style).toMatchObject({ part: '1', movable: '0', resizable: '0', rotatable: '0', connectable: '0' });
      expect(part.style.editable).toBeUndefined();
    }
  });

  it('makes a dot with no link a locked part of its owner', () => {
    const doc = parse('nodes: {a: [], b: []}\nlinks: [[a, b]]\n');
    const drawing = structuredClone(autoLayout(doc, { fast: true }).recommended.drawing);
    drawing.links = [];
    const marks = named(vertices(renderAutoDrawio(drawing)), 'pg-mark~');
    expect(marks).toHaveLength(2);
    for (const mark of marks) expect(mark.style).toMatchObject({ part: '1', movable: '0', resizable: '0', rotatable: '0', editable: '0', connectable: '0' });
  });

  it('keeps the icon and the description with the name when a node is resized', () => {
    for (const s of sheets) for (const node of ofKind(s.cells, 'node')) {
      expect(node.style.verticalAlign).toBe('middle');
      // A card anchors at the left edge, a stacked node at the centre line. Both anchor at the middle of the height.
      const x = node.style.align === 'left' ? 0 : 0.5;
      const id = node.attributes['pg-id']!;
      for (const part of s.cells.filter(c => c.parent === node.id && c.attributes['pg-kind'] !== 'port'))
        expect([id, part.geometry.relative, part.geometry.x, part.geometry.y]).toEqual([id, true, x, 0.5]);
    }
    expect(ofKind(card.cells, 'node').some(n => n.style.align === 'left')).toBe(true);
    expect(ofKind(stacked.cells, 'node').some(n => n.style.align === 'center')).toBe(true);
  });

  it('paints a node name where the SVG has it', () => {
    let checked = 0;
    for (const s of sheets) {
      const svg = read(renderAutoSvg(s.drawing, 'light', {}, s.doc));
      const nodes = new Map(ofKind(s.cells, 'node').map(n => [n.attributes['pg-id']!, n]));
      for (const g of elements(svg, 'g').filter(g => g.getAttribute('data-pg-kind') === 'node')) {
        const node = nodes.get(g.getAttribute('data-id')!)!, rect = elements(g, 'rect')[0]!;
        const name = elements(g, 'text')[0];
        if (!node.label || !name) continue;
        const spans = elements(name, 'tspan').slice(0, node.label.split('\n').length);
        const y = spans.reduce((sum, t) => sum + Number(t.getAttribute('y')), 0) / spans.length - Number(rect.getAttribute('y'));
        const x = Number(spans[0]!.getAttribute('x')) - Number(rect.getAttribute('x'));
        const cut = (key: string) => Math.trunc(Number(node.style[key] ?? 0));
        const size = Number(node.style.fontSize), { w, h, offset } = node.geometry;
        const paintedY = h / 2 + size / 2 - 1 + (cut('spacingTop') - cut('spacingBottom')) / 2 + offset.y;
        const paintedX = (node.style.align === 'left' ? cut('spacingLeft') : (w + cut('spacingLeft') - cut('spacingRight')) / 2) + offset.x;
        expect(Math.abs(paintedY - y), `${node.id} height`).toBeLessThanOrEqual(0.5);
        expect(Math.abs(paintedX - x), `${node.id} side`).toBeLessThanOrEqual(0.5);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(10);
  });

  it('keeps the description of an older drawing at its distance from the name', () => {
    // A drawing saved before `contentStyle` has the name and the description in one caption of the node.
    const doc = parse('nodes: {a: {label: Alder, description: "One\\nTwo"}, b: []}\nlinks: [[a, b]]\n');
    const fresh = autoLayout(doc, { fast: true }).recommended.drawing;
    const network = snapshotNetwork(doc, { ...fresh, items: [] }), scene = placeScene(network, placeGrid, 0);
    const older = compose(network, scene, routeCables(network, scene));
    const drawing = restoreAutoLayout(doc, saveAutoLayout(doc, older));
    expect(drawing.items.every(b => b.contentStyle === undefined)).toBe(true);

    const cells = vertices(renderAutoDrawio(drawing, 'light', doc));
    const node = cells.find(c => c.id === 'pg-node~a')!, rest = cells.find(c => c.id === 'pg-nodeDescription~a')!;
    expect([node.label, rest.label.replaceAll('&#10;', '\n')]).toEqual(['Alder', 'One\nTwo']);
    const svg = read(renderAutoSvg(drawing, 'light', {}, doc));
    const g = elements(svg, 'g').find(g => g.getAttribute('data-pg-kind') === 'node' && g.getAttribute('data-id') === 'a')!;
    const top = Number(elements(g, 'rect')[0]!.getAttribute('y'));
    const [name, ...further] = elements(g, 'tspan').map(t => Number(t.getAttribute('y')) - top);
    expect(further).toHaveLength(2);

    expect([rest.style.verticalAlign, rest.geometry.relative, rest.geometry.x, rest.geometry.y]).toEqual(['middle', true, 0.5, 0.5]);
    const centred = (size: string, h: number) => h / 2 + Number(size) / 2 - 1;
    const cut = (key: string) => Math.trunc(Number(node.style[key] ?? 0));
    const paintedName = centred(node.style.fontSize!, node.geometry.h) + (cut('spacingTop') - cut('spacingBottom')) / 2;
    const paintedRest = node.geometry.h * rest.geometry.y + rest.geometry.offset.y + centred(rest.style.fontSize!, rest.geometry.h);
    const middle = (further[0]! + further[1]!) / 2;
    expect(Math.abs(paintedRest - middle)).toBeLessThanOrEqual(0.5);
    expect(Math.abs((paintedRest - paintedName) - (middle - name!))).toBeLessThanOrEqual(0.5);
  });

  it('gives a node name no side spacing that its ports do not need', () => {
    let withPorts = 0;
    for (const s of sheets) for (const node of ofKind(s.cells, 'node')) {
      const pills = ofKind(s.cells, 'port').filter(p => p.parent === node.id);
      const left = (p: Cell) => p.geometry.x * node.geometry.w + p.geometry.offset.x;
      // The room of a side: the depth of its pills and 2 px, and 4 px where it has none.
      const room = (side: string) => Math.max(4, ...pills.filter(p => p.attributes['pg-side'] === side)
        .map(p => Math.ceil((side === 'left' ? left(p) + p.geometry.w : node.geometry.w - left(p)) + 2 - DEPTH_ROUNDING)));
      withPorts += Number(room('left') > 4 || room('right') > 4);
      const over = [Number(node.style.spacingLeft) - room('left'), Number(node.style.spacingRight) - room('right')];
      // A card starts its name after the icon. A centred name needs the larger side to stay at its place.
      if (node.style.align === 'left') expect(over[1], node.id).toBeLessThanOrEqual(0);
      else expect(Math.min(...over), node.id).toBeLessThanOrEqual(0);
    }
    expect(withPorts).toBeGreaterThan(0);
  });

  it('uses one plain font family, and no spacing that draw.io cuts to nothing', () => {
    for (const cell of all) {
      if (cell.style.fontFamily !== undefined) expect([cell.id, cell.style.fontFamily]).toEqual([cell.id, 'Verdana']);
      for (const [key, value] of Object.entries(cell.style)) if (key.startsWith('spacing')) {
        const v = Number(value);
        expect([cell.id, key, v !== 0 && Math.abs(v) < 1]).toEqual([cell.id, key, false]);
      }
    }
  });
});
