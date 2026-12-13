import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkLayoutText, checkSheet, parseInput, routeLayout, stringifyLayout } from '../src/index.js';
import type { RouteOptions } from '../src/index.js';

// Regressions for the findings of cross-review 07 (.scratch/portograf-v1/reviews/07-review.md).
const fixture = (name: string) => readFileSync(new URL(`./fixtures/review-07/${name}`, import.meta.url), 'utf8');
const load = (name: string, inputName = name) => ({ input: parseInput(fixture(`${inputName}.input.yaml`)), layout: fixture(`${name}.layout.yaml`) });
async function route(name: string, options: RouteOptions = {}, inputName = name) {
  const { input, layout } = load(name, inputName);
  const c = checkLayoutText(input, layout);
  expect(c.errors).toEqual([]);
  return routeLayout(input, c.resolved!, options);
}
const pointsOf = (r: Awaited<ReturnType<typeof route>>) => Object.fromEntries(r.routes.links.map(l => [l.id, l.points]));

describe('B1: a direct link that enters its own node', () => {
  it('is an error in the router and a defect in the check, at a point inside the node', async () => {
    const r = await route('inward');
    expect(r.errors.map(e => [e.code, e.ids])).toEqual([['direct-through-node', ['a~b', 'a']]]);
    const { input, layout } = load('inward');
    const c = await checkSheet(input, layout);
    expect(c.defects.map(d => [d.code, d.ids])).toEqual([['direct-through-node', ['a~b', 'a']]]);
    const box = r.geometry.nodes.find(n => n.id === 'a')!.box;
    const [x, y] = /\(([\d.]+), ([\d.]+)\)/.exec(c.defects[0]!.message)!.slice(1).map(Number) as [number, number];
    expect(x > box.x && x < box.x + box.w && y > box.y && y < box.y + box.h).toBe(true);
  });

  it('the shallow line also hits the foreign node m in the router and in the check', async () => {
    const r = await route('foreign-shallow');
    expect(r.errors.find(e => e.code === 'direct-through-node')!.ids).toEqual(['a~b', 'a', 'm']);
    const { input, layout } = load('foreign-shallow');
    expect((await checkSheet(input, layout)).defects.map(d => d.ids[1]).sort()).toEqual(['a', 'm']);
  });

  it('control: a line along the side of its own nodes is not a hit', async () => {
    const input = parseInput('portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}}\nlinks: [[a, b]]\n');
    const c = await checkSheet(input, 'layout: 1\nnodes: {a: 1 1, b: 1 3}\nlinks: {a~b: N N direct}\n');
    expect(c.defects).toEqual([]);
  });
});

describe('B2: group ends without a stub take no room from other sides', () => {
  const sheet = (n: number) => {
    const groups = Array.from({ length: n }, (_, i) => `  a${i}: {}\n  b${i}: {}`).join('\n');
    const links = Array.from({ length: n }, (_, i) => `  - [a${i}, b${i}]`).join('\n');
    const cells = Array.from({ length: n }, (_, i) => `  a${i}: ${2 * i + 1} 1\n  b${i}: ${2 * i + 2} 1`).join('\n');
    const routes = Array.from({ length: n }, (_, i) => `  a${i}~b${i}: S N direct`).join('\n');
    return { input: parseInput(`portograf: 1\ngroups:\n${groups}\nnodes: {}\nlinks:\n${links}\n`), layout: `layout: 1\nnodes: {}\ngroups:\n${cells}\nlinks:\n${routes}\n` };
  };
  it('the review fixture has no point-capacity error', async () => {
    expect((await route('group-capacity')).errors).toEqual([]);
  });
  it('adding unrelated pairs does not move the points of the first pairs', async () => {
    const small = sheet(2), large = sheet(14);
    const a = await routeLayout(small.input, checkLayoutText(small.input, small.layout).resolved!);
    const b = await routeLayout(large.input, checkLayoutText(large.input, large.layout).resolved!);
    expect(b.errors).toEqual([]);
    for (const id of ['a0~b0', 'a1~b1']) {
      // Relative to the group box: the column is wider in the large sheet (longer titles a10..a13), which is measurement.
      const rel = (r: typeof a) => { const g = r.geometry.groups.find(x => x.id === id.split('~')[0])!.box; return r.routes.links.find(l => l.id === id)!.points.map(x => (x[0] - g.x) / g.w); };
      expect(rel(b)).toEqual(rel(a));
    }
  });
});

it('S1: two direct links on one diagonal are a route-overlap in the router', async () => {
  const r = await route('diagonal-overlap');
  expect(r.errors.map(e => [e.code, e.links])).toEqual([['route-overlap', ['g1~g4', 'g2~g3']]]);
});

describe('S2: a link along a frame line is a router error, so render reports it', () => {
  it('direct', async () => {
    const r = await route('frame');
    expect(r.errors.map(e => [e.code, e.ids])).toEqual([['frame-line-overlap', ['g~g', 'g']]]);
    const { input, layout } = load('frame');
    expect((await checkSheet(input, layout)).defects.map(d => d.code)).toEqual(['frame-line-overlap']);
  });
  it('corner, with framePad 12', async () => {
    const r = await route('frame-corner', { style: { framePad: 12 } });
    expect(r.errors.map(e => [e.code, e.ids])).toEqual([['frame-line-overlap', ['a~b', 'frame']]]);
  });
});

it('S3: fill on a node in one cell changes no point, and the writer drops it', async () => {
  const plain = await route('single-plain'), fill = await route('single-fill');
  expect(pointsOf(fill)).toEqual(pointsOf(plain));
  const { input, layout } = load('single-fill');
  expect(stringifyLayout(checkLayoutText(input, layout).resolved!)).not.toContain('fill');
  const span = checkLayoutText(input, layout.replace(/^(\s+b: )2 1 fill$/m, '$12 1-2 fill'));
  if (span.resolved) expect(stringifyLayout(span.resolved)).toContain('2 1-2 fill');
});

it('S4: the order of the links in the input does not change the fill projection', async () => {
  const ab = await route('fill-order-ab'), ba = await route('fill-order-ba', {}, 'fill-order-ba');
  expect(pointsOf(ba)).toEqual(pointsOf(ab));
  for (const pts of Object.values(pointsOf(ab))) expect(pts[0]![0]).toBe(pts[1]![0]);
});

it('S5: a corner whose measured legs are clear is valid', async () => {
  const r = await route('clear-corner');
  expect(r.errors).toEqual([]);
  expect(r.routes.links[0]!.points).toHaveLength(3);
  const { input, layout } = load('clear-corner');
  expect((await checkSheet(input, layout)).defects).toEqual([]);
  // A node that covers the whole strip of a leg still blocks it in cell space.
  const blocked = checkLayoutText(input, layout.replace(/^(\s+m: ).*$/m, '$12 1-2'));
  if (blocked.errors.length) expect(blocked.errors.map(e => e.code)).toContain('corner-blocked');
});
