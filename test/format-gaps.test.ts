import { describe, expect, it } from 'vitest';
import { checkLayoutText, checkSheet, parseInput, parseLinkValue, routeLayout, stringifyLayout } from '../src/index.js';
import { renderDrawio, renderPng, renderSvg } from '../src/render/index.js';
import type { Box, RouteResult, RoutedLink } from '../src/index.js';

// Issue 07 format gaps: the `corner` link value and the node `fill` word.

const yaml = (nodes: string[], links: string[]) =>
  `portograf: 1\ngroups: {g: {}}\nnodes:\n${nodes.map(id => `  ${id}: {group: g}`).join('\n')}\nlinks:\n${links.map(l => `  - ${l}`).join('\n')}\n`;
const check = (nodes: string[], links: string[], layout: string) => {
  const input = parseInput(yaml(nodes, links));
  return { input, check: checkLayoutText(input, layout) };
};
async function route(nodes: string[], links: string[], layout: string) {
  const { input, check: c } = check(nodes, links, layout);
  expect(c.errors).toEqual([]);
  return { input, r: await routeLayout(input, c.resolved!) };
}
const link = (r: RouteResult, id: string): RoutedLink => r.routes.links.find(l => l.id === id)!;
const box = (r: RouteResult, id: string): Box => r.geometry.nodes.find(n => n.id === id)!.box;

describe('corner link', () => {
  it('parses, writes back and rejects other words with corner', () => {
    expect(parseLinkValue('W2 N corner')).toEqual({ from: { side: 'W', position: 2 }, to: { side: 'N' }, via: [], corner: true });
    expect(parseLinkValue('W N corner @0.3')).toMatchObject({ corner: true, labelPosition: 0.3 });
    for (const bad of ['W N corner v2', 'W N v2 corner', 'corner W N', 'W N corner direct']) expect(parseLinkValue(bad)).toHaveProperty('error');
    const { check: c } = check(['a', 'b'], ['[a, b]'], 'layout: 1\nnodes: {a: 1 2, b: 3 1}\nlinks: {a~b: W N corner}\n');
    expect(c.errors).toEqual([]);
    expect(c.resolved!.links[0]!.route).toMatchObject({ corner: true, channels: [], segments: [], jumps: [] });
    const text = stringifyLayout(c.resolved!);
    expect(text).toContain('a~b: W N corner');
    expect(stringifyLayout(checkLayoutText(parseInput(yaml(['a', 'b'], ['[a, b]'])), text).resolved!)).toBe(text);
  });

  it('corner-sides: parallel sides, or a side that does not face the other end', () => {
    for (const [layout, part] of [
      ['nodes: {a: 1 2, b: 3 1}\nlinks: {a~b: S N corner}', 'parallel'],
      ['nodes: {a: 1 1, b: 3 2}\nlinks: {a~b: W N corner}', 'side W of the from end'],
      ['nodes: {a: 3 2, b: 1 1}\nlinks: {a~b: W N corner}', 'side N of the to end'],
    ] as const) {
      const { check: c } = check(['a', 'b'], ['[a, b]'], `layout: 1\n${layout}\n`);
      expect(c.errors.map(e => e.code)).toEqual(['corner-sides']);
      expect(c.errors[0]!.message).toContain(part);
    }
  });

  it('corner-blocked: a foreign node on a leg is an error that names it', () => {
    const { check: c } = check(['a', 'b', 'm'], ['[a, b]'], 'layout: 1\nnodes: {a: 1 3, b: 3 1, m: 1 1}\nlinks: {a~b: W N corner}\n');
    expect(c.errors.map(e => e.code)).toEqual(['corner-blocked']);
    expect(c.errors[0]!.message).toContain('node m');
  });

  it('draws one corner at the crossing of the two port lines, with no lane', async () => {
    const { input, r } = await route(['a', 'b'], ['[a, b]'], 'layout: 1\nnodes: {a: 1 2, b: 3 1}\nlinks: {a~b: W N corner}\n');
    expect(r.errors).toEqual([]);
    const [p, c, q] = link(r, 'a~b').points;
    expect(link(r, 'a~b').points).toHaveLength(3);
    const a = box(r, 'a'), b = box(r, 'b');
    expect(p![0]).toBeCloseTo(a.x);
    expect(q![1]).toBeCloseTo(b.y);
    expect(q![0]).toBeCloseTo(b.x + b.w / 2);
    expect(c).toEqual([q![0], p![1]]);
    expect(Object.values(r.channelLanes).every(l => l.middle === 0)).toBe(true);
    expect(renderSvg(input, r.geometry, r.routes)).toContain('a~b');
    expect(renderDrawio(input, r.geometry, r.routes)).toContain('a~b');
    expect(renderPng(input, r.geometry, r.routes).length).toBeGreaterThan(100);
  });

  it('a vertical first leg turns into an E or W side', async () => {
    const { r } = await route(['a', 'b'], ['[a, b]'], 'layout: 1\nnodes: {a: 1 1, b: 3 3}\nlinks: {a~b: S W corner}\n');
    expect(r.errors).toEqual([]);
    const [p, c, q] = link(r, 'a~b').points;
    expect(c).toEqual([p![0], q![1]]);
  });
});

it('the check info counts corner links on their own', async () => {
  const input = parseInput(yaml(['a', 'b', 'c'], ['[a, b]', '[a, c]']));
  const r = await checkSheet(input, 'layout: 1\nnodes: {a: 1 2, b: 3 1, c: 3 2}\nlinks: {a~b: W N corner, a~c: S N}\n');
  expect(r.defects).toEqual([]);
  expect(r.info).toMatchObject({ corner: 1, channel: 1, direct: 0, auto: 0, bends: 1 });
});

describe('node fill', () => {
  const nodes = ['l1', 'l2', 'c'], links = ['[l1, c]', '[l2, c]'];
  const layout = (fill: string) => `layout: 1\nnodes: {l1: 1 1, l2: 1 2, c: 3 1-2${fill}}\nlinks: {l1~c: S N direct, l2~c: S N}\n`;

  it('parses and writes back; fill without a span is valid', () => {
    const { check: c } = check(nodes, links, layout(' fill'));
    expect(c.errors).toEqual([]);
    expect(c.resolved!.nodes.find(n => n.id === 'c')).toMatchObject({ fill: true });
    expect(stringifyLayout(c.resolved!)).toContain('c: 3 1-2 fill');
    expect(check(nodes, links, 'layout: 1\nnodes: {l1: 1 1 fill, l2: 1 2, c: 3 1-2}\nlinks: {l1~c: S N direct, l2~c: S N}\n').check.errors).toEqual([]);
    expect(check(nodes, links, 'layout: 1\nnodes: {l1: 1 1 fil, l2: 1 2, c: 3 1-2}\nlinks: {l1~c: S N, l2~c: S N}\n').check.errors.length).toBeGreaterThan(0);
  });

  it('the box fills its span, and its links become straight', async () => {
    const plain = (await route(nodes, links, layout(''))).r;
    const { r } = await route(nodes, links, layout(' fill'));
    expect(r.errors).toEqual([]);
    const c = box(r, 'c'), l1 = box(r, 'l1'), l2 = box(r, 'l2');
    expect(c.w).toBeGreaterThan(box(plain, 'c').w);
    expect(c.x).toBeLessThanOrEqual(l1.x);
    expect(c.x + c.w).toBeGreaterThanOrEqual(l2.x + l2.w);
    expect(c.h).toBe(box(plain, 'c').h);
    for (const id of ['l1~c', 'l2~c']) {
      const pts = link(r, id).points;
      expect(pts, id).toHaveLength(2);
      expect(pts[0]![0], id).toBeCloseTo(pts[1]![0]);
    }
  });
});
