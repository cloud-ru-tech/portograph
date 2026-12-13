import { describe, expect, it } from 'vitest';
import { checkLayoutText, checkSheet, parsePortsValue, parseInput, routeLayout, stringifyLayout } from '../src/index.js';
import { makeScene } from '../src/render/scene.js';
import { renderDrawio } from '../src/render/index.js';

// `align` on a side of a port list (see "Ports" in docs/schema-layout.md).
const input = (extra = '') => parseInput(`portograf: 1
groups: {g: {}}
nodes:
  sw: {group: g, ports: [p1, p2, p3, p4, spare]}
  a: {group: g, ports: [eth]}
  b: {group: g, ports: [eth]}
  c: {group: g, ports: [eth]}
${extra}links:
  - [sw.p1, a.eth]
  - [sw.p2, b.eth]
  - [sw.p3, c.eth]
`);
const base = `layout: 1
nodes: {sw: 1-4 1 fill, a: 1 2, b: 2 2, c: 3 2}
ports:
  sw: E align p1 p2 p3 p4 W spare
  a: W eth
  b: W eth
  c: W eth
links:
  sw.p1~a.eth: P P direct
  sw.p2~b.eth: P P direct
  sw.p3~c.eth: P P direct
`;
async function route(text: string, doc = input()) {
  const c = checkLayoutText(doc, text);
  expect(c.errors).toEqual([]);
  return routeLayout(doc, c.resolved!);
}
const ys = (r: Awaited<ReturnType<typeof route>>, node: string) => r.routes.ports!.filter(p => p.node === node && p.side === 'E').map(p => p.at[1]);
const alignErrors = async (text: string, doc = input()) => (await route(text, doc)).errors.filter(e => e.code === 'port-align');

describe('align: spelling', () => {
  it('is the word right after the side letter; a port named align is written align#1', () => {
    expect(parsePortsValue('E align p1..p3 W x')).toEqual([{ side: 'E', align: true, slots: ['p1', 'p2', 'p3'].map(name => ({ name, ordinal: 1 })) }, { side: 'W', slots: [{ name: 'x', ordinal: 1 }] }]);
    expect(parsePortsValue('E p1 align')).toHaveProperty('error');
    expect(parsePortsValue('E align align p1')).toHaveProperty('error');
    expect(parsePortsValue('E align#1')).toEqual([{ side: 'E', slots: [{ name: 'align', ordinal: 1 }] }]);
  });
  it('writes back in its place', () => {
    const c = checkLayoutText(input(), base);
    const text = stringifyLayout(c.resolved!);
    expect(text).toContain('  sw: E align p1..p4 W spare\n');
    expect(stringifyLayout(checkLayoutText(input(), text).resolved!)).toBe(text);
  });
});

describe('align: places', () => {
  it('each linked slot is in line with its other end; the links are straight; the idle slot is one pitch after the last', async () => {
    const r = await route(base);
    expect(r.errors).toEqual([]);
    for (const l of r.routes.links) expect(l.points[0]![1]).toBeCloseTo(l.points.at(-1)![1], 9);
    const [p1, p2, p3, p4] = ys(r, 'sw');
    const a = r.geometry.nodes.find(n => n.id === 'a')!.box;
    expect(p1).toBeCloseTo(a.y + a.h / 2, 9);
    expect(p4! - p3!).toBeGreaterThan(0);
    expect(p4! - p3!).toBeLessThan(p2! - p1!);
    // The geometry alone gives the same places (render without routes).
    const geometry = (await route(base)).geometry;
    expect(geometry.ports!.filter(p => p.node === 'sw' && p.side === 'E').map(p => p.at[1])).toEqual(ys(r, 'sw'));
    expect(makeScene(input(), geometry, r.routes).ports.find(p => p.id === 'sw.p1#1')!.point[1]).toBeCloseTo(p1!, 9);
    expect(renderDrawio(input(), r.geometry, r.routes)).toContain('pg:port:sw.p4#1');
  });
  it('a slot without a target is evenly between its targeted neighbours; a gap keeps its place', async () => {
    const r = await route(base.replace('E align p1 p2 p3 p4', 'E align p1 p4 - p2 p3'));
    expect(r.errors).toEqual([]);
    const [p1, p4, p2] = ys(r, 'sw');
    // p1 (row 1) and p2 (row 2) are targets; p4 and the gap share the length between them evenly.
    expect(p4! - p1!).toBeCloseTo((p2! - p1!) / 3, 6);
  });
  it('without align the slots keep their even places and the links are diagonal', async () => {
    const r = await route(base.replace('E align', 'E'));
    const sw = r.geometry.nodes.find(n => n.id === 'sw')!.box;
    ys(r, 'sw').forEach((y, i) => expect(y).toBeCloseTo(sw.y + (i + 1) * sw.h / 5, 9));
  });
  it('the other end that a slot lines up with does not move', async () => {
    const doc = parseInput('portograf: 1\ngroups: {g: {}}\nnodes:\n  sw: {group: g, ports: [p1, p2]}\n  a: {group: g}\n  b: {group: g}\nlinks: [[sw.p1, a], [sw.p2, b]]\n');
    const r = await route('layout: 1\nnodes: {sw: 1-2 1 fill, a: 1 2, b: 2 2}\nports: {sw: E align p1 p2}\nlinks: {sw.p1~a: P W direct, sw.p2~b: P W direct}\n', doc);
    expect(r.errors).toEqual([]);
    for (const l of r.routes.links) expect(l.points[0]![1]).toBeCloseTo(l.points.at(-1)![1], 9);
  });
});

describe('align: errors (port-align)', () => {
  it('two align sides on one straight link', () => {
    const c = checkLayoutText(input(), base.replace('  a: W eth', '  a: W align eth'));
    expect(c.errors.map(e => e.code)).toEqual(['port-align']);
    expect(c.errors[0]!.message).toContain('remove align');
  });
  it('the written order against the places of the other ends', async () => {
    const e = await alignErrors(base.replace('E align p1 p2 p3 p4', 'E align p2 p1 p3 p4'));
    expect(e).toHaveLength(1);
    expect(e[0]!.ids).toEqual(expect.arrayContaining(['sw.p2#1', 'sw.p1#1', 'sw']));
    expect(e[0]!.message).toMatch(/other order.*change their order/);
  });
  it('the same place', async () => {
    const doc = parseInput('portograf: 1\ngroups: {g: {}}\nnodes:\n  sw: {group: g, ports: [p1, p2]}\n  a: {group: g, ports: [x, y]}\nlinks: [[sw.p1, a.x], [sw.p2, a.x]]\n');
    const e = await alignErrors('layout: 1\nnodes: {sw: 1-2 1 fill, a: 1 2}\nports: {sw: E align p1 p2, a: W x y}\nlinks: {sw.p1~a.x: P P direct, sw.p2~a.x: P P direct}\n', doc);
    expect(e[0]!.message).toContain('want the same place');
  });
  it('a gap that the places cannot keep (too near for the slots between)', async () => {
    const e = await alignErrors(base.replace('E align p1 p2 p3 p4', 'E align p1 - - - - - - - - - p2 p3 p4'));
    expect(e[0]!.message).toMatch(/px apart, but 10 slots need/);
  });
  it('a place off the box side', async () => {
    const e = await alignErrors(base.replace('nodes: {sw: 1-4 1 fill', 'nodes: {sw: 1-3 1 fill').replace('E align p1 p2 p3 p4', 'E align p4 p1 p2 p3'));
    expect(e[0]!.message).toMatch(/slot sw.p4 .*off the box side.*a longer side/);
  });
  it('a port with two straight links to different places', async () => {
    const doc = input().links.length ? parseInput(`portograf: 1
groups: {g: {}}
nodes:
  sw: {group: g, ports: [p1]}
  a: {group: g}
  b: {group: g}
links: [[sw.p1, a], [sw.p1, b]]
`) : input();
    const e = await alignErrors('layout: 1\nnodes: {sw: 1-2 1 fill, a: 1 2, b: 2 2}\nports: {sw: E align p1}\nlinks: {sw.p1~a: P W direct, sw.p1~b: P W direct}\n', doc);
    expect(e[0]!.message).toContain('want different places');
  });
  it('no room after the slots for the other points of the side', async () => {
    const doc = parseInput(`portograf: 1
groups: {g: {}}
nodes:
  sw: {group: g, ports: [p1, p2, p3]}
  a: {group: g, ports: [eth]}
  b: {group: g, ports: [eth]}
  c: {group: g, ports: [eth]}
  x: {group: g}
links:
  - [sw.p1, a.eth]
  - [sw.p2, b.eth]
  - [sw.p3, c.eth]
  - [sw, x]
  - [sw, x]
  - [sw, x]
`);
    const e = await alignErrors('layout: 1\nnodes: {sw: 1-3 1 fill, a: 1 2, b: 2 2, c: 3 2, x: 4 3}\nports: {sw: E align p1 p2 p3, a: W eth, b: W eth, c: W eth}\nlinks: {sw.p1~a.eth: P P direct, sw.p2~b.eth: P P direct, sw.p3~c.eth: P P direct, sw~x: E N, sw~x@2: E N, sw~x@3: E N}\n', doc);
    expect(e[0]!.message).toContain('after its slots');
  });
  it('check reports port-align with the port list in the hint', async () => {
    const r = await checkSheet(input(), base.replace('E align p1 p2 p3 p4', 'E align p2 p1 p3 p4'));
    const d = r.defects.find(x => x.code === 'port-align')!;
    expect(d.hint).toContain('ports.sw');
  });
});

it('align: a bus tap on an aligned side has no target and keeps a place between its neighbours', async () => {
  const doc = parseInput(`portograf: 1
groups: {g: {}}
nodes:
  sw: {group: g, ports: [p1, t, p2]}
  a: {group: g, ports: [eth]}
  b: {group: g, ports: [eth]}
  m: {group: g}
  n: {group: g}
links:
  - [sw.p1, a.eth]
  - [sw.p2, b.eth]
  - [sw.t, m, {class: s}]
  - [sw.t, n, {class: s}]
  - [m, n, {class: s}]
`);
  const r = await route('layout: 1\nnodes: {sw: 1-3 1 fill, a: 1 2, b: 3 2, m: 2 3, n: 4 3}\nports: {sw: E align p1 t p2, a: W eth, b: W eth}\nbuses: {bus: v1 W class s}\nlinks: {sw.p1~a.eth: P P direct, sw.p2~b.eth: P P direct}\n', doc).catch(e => { throw e; });
  const [p1, t, p2] = ys(r, 'sw');
  expect(t).toBeCloseTo((p1! + p2!) / 2, 6);
});
