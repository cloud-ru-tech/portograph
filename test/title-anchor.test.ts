import { expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { parseInput, checkLayoutText, stringifyLayout, computeGeometry, renderSvg, renderDrawio, renderPng, checkRenderLabelCollisions } from '../src/index.js';
import { bareCells } from './drawio-cells.js';

const input = parseInput('portograf: 1\ngroups: {g: {label: "A group"}}\nnodes: {a: {group: g}}');
for (const vertical of ['top', 'bottom'] as const) for (const horizontal of ['left', 'centre', 'right'] as const) {
  const anchor = `${vertical} ${horizontal}`;
  it(`parses and writes ${anchor} with or without a rectangle`, () => {
    for (const rect of ['', '1-2 1-3 ']) {
      const checked = checkLayoutText(input, `layout: 1\nnodes: {a: 1 1}\ngroups: {g: ${rect}${anchor}}\nlinks: {}`);
      expect(checked.errors).toEqual([]);
      expect(checked.resolved!.groups[0]!.titleAnchor).toEqual({ vertical, horizontal });
      const canonical = stringifyLayout(checked.resolved!);
      expect(canonical.includes(anchor)).toBe(anchor !== 'top left');
      expect(checkLayoutText(input, canonical).resolved).toEqual(checked.resolved);
    }
  });
  it(`places and renders ${anchor}`, () => {
    const layout = checkLayoutText(input, `layout: 1\nnodes: {a: 1 1}\ngroups: {g: 1-2 1-3 ${anchor}}\nlinks: {}`).resolved!;
    const geometry = computeGeometry(input, layout), g = geometry.groups[0]!, n = geometry.nodes[0]!;
    expect(g.label.box.y).toBe(vertical === 'top' ? g.box.y + geometry.style!.framePad / 2 : g.box.y + g.box.h - geometry.style!.framePad / 2 - g.label.box.h);
    expect(g.label.box.x).toBe(horizontal === 'left' ? g.box.x + geometry.style!.framePad : horizontal === 'right' ? g.box.x + g.box.w - geometry.style!.framePad - g.label.box.w : g.box.x + (g.box.w - g.label.box.w) / 2);
    expect(vertical === 'top' ? g.label.box.y + g.label.box.h <= n.box.y : g.label.box.y >= n.box.y + n.box.h).toBe(true);
    const svg = new DOMParser().parseFromString(renderSvg(input, geometry), 'text/xml');
    const title = Array.from(svg.getElementsByTagName('text')).find(e => e.getAttribute('class') === 'group-label')!;
    expect(title.getAttribute('text-anchor')).toBe(horizontal === 'left' ? 'start' : horizontal === 'right' ? 'end' : 'middle');
    const xml = bareCells(new DOMParser().parseFromString(renderDrawio(input, geometry), 'text/xml'));
    const cell = Array.from(xml.getElementsByTagName('mxCell')).find(e => e.getAttribute('id') === 'g')!;
    expect(cell.getAttribute('value')).toBe('A group');
    expect(cell.getAttribute('style')).toContain(`align=${horizontal === 'centre' ? 'center' : horizontal};`);
    expect(cell.getAttribute('style')).toContain(`verticalAlign=${vertical};`);
    const png = renderPng(input, geometry);
    expect(png.readUInt32BE(16)).toBe(Number(svg.documentElement!.getAttribute('width')) * 2);
    expect(png.readUInt32BE(20)).toBe(Number(svg.documentElement!.getAttribute('height')) * 2);
  });
}
for (const value of ['bottom center', 'middle left', 'top', '1 1 bottom', '1 1 bottom left extra', '{title: bottom}']) it(`rejects invalid group anchor ${value}`, () => {
  const checked = checkLayoutText(input, `layout: 1\nnodes: {a: 1 1}\ngroups: {g: ${value}}\nlinks: {}`);
  expect(checked.errors.some(e => e.path === '$.groups.g' && /top|bottom|centre/.test(e.message))).toBe(true);
});
it('rejects an anchor for an unknown group', () => {
  expect(checkLayoutText(input, 'layout: 1\nnodes: {a: 1 1}\ngroups: {unknown: bottom right}\nlinks: {}').errors.some(e => e.code === 'group-unknown')).toBe(true);
});
it('keeps a route through an anchored title in the public collision list', () => {
  const linked = parseInput('portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}}\nlinks: [[a,b]]');
  const layout = checkLayoutText(linked, 'layout: 1\nnodes: {a: 1 1, b: 1 2}\ngroups: {g: bottom right}\nlinks: {a~b: E W}').resolved!;
  const geometry = computeGeometry(linked, layout), box = geometry.groups[0]!.label.box;
  const routes = { links: [{ id: 'a~b', fromSide: 'E' as const, toSide: 'W' as const, fallback: false, points: [[box.x - 5, box.y + box.h / 2], [box.x + box.w + 5, box.y + box.h / 2]] as [number, number][] }] };
  expect(checkRenderLabelCollisions(linked, geometry, routes)).toContainEqual(expect.objectContaining({ code: 'label-collision', label: 'g', obstacle: 'link a~b' }));
});

it('reserves bottom-title bands for nested groups and keeps lanes outside the reserved band', () => {
  const nested = parseInput('portograf: 1\ngroups: {outer: {label: "Outer title"}, inner: {parent: outer, label: "Inner title"}}\nnodes: {a: {group: inner}}');
  const layout = checkLayoutText(nested, 'layout: 1\nnodes: {a: 1 1}\ngroups: {outer: bottom right, inner: bottom left}\nlinks: {}').resolved!;
  const geometry = computeGeometry(nested, layout, { channelLanes: { h1: { near: [2, 3], middle: 1, far: [] } } });
  const [outer, inner] = geometry.groups;
  expect(outer!.label.box.y).toBeGreaterThanOrEqual(inner!.box.y + inner!.box.h);
  expect(inner!.label.box.y).toBeGreaterThanOrEqual(geometry.nodes[0]!.box.y + geometry.nodes[0]!.box.h);
  const channel = geometry.channels.find(c => c.name === 'h1')!;
  for (const frame of channel.frames) {
    const level = channel.levels.find(l => l.side === frame.side && l.slot === frame.slot)!;
    expect(level.end).toBeLessThanOrEqual(frame.at - geometry.groups.find(g => g.id === frame.group)!.label.box.h);
  }
});
it('does not create a frame from an anchor for an empty group', () => {
  const empty = parseInput('portograf: 1\ngroups: {g: {}}\nnodes: {}');
  const result = checkLayoutText(empty, 'layout: 1\nnodes: {}\ngroups: {g: bottom right}\nlinks: {}');
  expect(result.errors).toEqual([]);
  expect(result.warnings.some(w => w.code === 'group-empty')).toBe(true);
  expect(result.resolved!.groups).toEqual([]);
});

it('checks diagonal title crossings and ignores a segment along the title border', () => {
  const layout = checkLayoutText(input, 'layout: 1\nnodes: {a: 1 1}\ngroups: {g: bottom right}\nlinks: {}').resolved!;
  const geometry = computeGeometry(input, layout), box = geometry.groups[0]!.label.box;
  // The collision check also serves routes that are not orthogonal.
  const linked = {...input, links: [{id:'diagonal',from:{node:'a'},to:{node:'a'}}]};
  const routes = { links: [{ id: 'diagonal', fromSide: 'E' as const, toSide: 'W' as const, fallback: false,
    points: [[box.x - 5, box.y - 5], [box.x + box.w + 5, box.y + box.h + 5]] as [number, number][] }] };
  expect(checkRenderLabelCollisions(linked, geometry, routes)).toContainEqual(expect.objectContaining({ label: 'g', obstacle: 'link diagonal' }));
  routes.links[0]!.points = [[box.x - 5, box.y], [box.x + box.w + 5, box.y]];
  expect(checkRenderLabelCollisions(linked, geometry, routes)).toEqual([]);
});
