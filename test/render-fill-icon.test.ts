import { readFileSync } from 'node:fs';
import { DOMParser } from '@xmldom/xmldom';
import { expect, it } from 'vitest';
import { parseInput, checkLayoutText, routeLayout, renderSvg, renderPng, renderDrawio } from '../src/index.js';
import { bareCells } from './drawio-cells.js';

const inputText = readFileSync('testset/cloud-nested-vpc/input.yaml', 'utf8');
const layoutText = readFileSync('layouts/cloud-nested-vpc/sonnet-1.layout.yaml', 'utf8');

for (const fill of [false, true]) it(`keeps an explicit icon and centres the content with fill=${fill}`, async () => {
  const input = parseInput(inputText);
  input.nodes.database!.icon = 'server';
  const layout = checkLayoutText(input, fill ? layoutText : layoutText.replace(' fill', '')).resolved!;
  const { geometry, routes, errors } = await routeLayout(input, layout);
  expect(errors).toEqual([]);
  const node = geometry.nodes.find(n => n.id === 'database')!;
  expect(node.icon).toBeDefined();
  const icon = node.icon!, label = node.label.box;
  expect(icon.x + icon.w / 2).toBeCloseTo(node.box.x + node.box.w / 2);
  expect(label.x + label.w / 2).toBeCloseTo(node.box.x + node.box.w / 2);
  expect((icon.y + label.y + label.h) / 2).toBeCloseTo(node.box.y + node.box.h / 2);
  if (fill) expect(node.box.h).toBeGreaterThan(geometry.style!.minNodeHeight * 2);

  const svg = new DOMParser().parseFromString(renderSvg(input, geometry, routes), 'image/svg+xml');
  const group = Array.from(svg.getElementsByTagName('g')).find(n => n.getAttribute('id') === 'database')!;
  expect(Array.from(group.getElementsByTagName('path')).some(n => n.getAttribute('class') === 'node-icon')).toBe(true);
  expect(group.textContent).toContain('Database');
  const xml = bareCells(new DOMParser().parseFromString(renderDrawio(input, geometry, routes), 'text/xml'));
  const cells = Array.from(xml.getElementsByTagName('mxCell'));
  const iconCell = cells.find(n => n.getAttribute('id') === 'pg:icon:database')!;
  expect(iconCell.getAttribute('parent')).toBe('database');
  const bounds = iconCell.getElementsByTagName('mxGeometry')[0]!;
  // The icon hangs from a fraction of the node, and the offset is in px.
  const offset = bounds.getElementsByTagName('mxPoint')[0]!, n = (e: { getAttribute(key: string): string | null }, key: string) => Number(e.getAttribute(key));
  expect(bounds.getAttribute('relative')).toBe('1');
  expect(n(bounds, 'x') * node.box.w + n(offset, 'x')).toBeCloseTo(icon.x - node.box.x);
  expect(n(bounds, 'y') * node.box.h + n(offset, 'y')).toBeCloseTo(icon.y - node.box.y);
  expect(cells.find(n => n.getAttribute('id') === 'database')!.getAttribute('value')).toBe('Database');

  const withoutIcon = structuredClone(geometry);
  delete withoutIcon.nodes.find(n => n.id === 'database')!.icon;
  expect(renderPng(input, geometry, routes).equals(renderPng(input, withoutIcon, routes))).toBe(false);
});
