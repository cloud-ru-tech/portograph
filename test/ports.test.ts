import { DOMParser } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';
import { checkLayoutText, checkPicture, checkSheet, parsePortsValue, parseInput, routeLayout, stringifyLayout } from '../src/index.js';
import { makeScene } from '../src/render/scene.js';
import { renderDrawio, renderPng, renderSvg } from '../src/render/index.js';
import { bareCells } from './drawio-cells.js';

// Port lists (see "Ports" in docs/schema-layout.md).
const sw12 = `portograf: 1
groups: {g: {}}
nodes:
  sw: {group: g, ports: [up1, up2, {name: p1, class: downlink}, {name: p2, class: downlink}, {name: p3, class: downlink}, {name: p4, class: downlink},
    {name: p5, class: downlink}, {name: p6, class: downlink}, {name: p7, class: downlink}, {name: p8, class: downlink}, mgmt, {name: spare, class: downlink admin-down}]}
  core: {group: g, ports: [a, b]}
  a: {group: g, ports: [eth]}
  b: {group: g}
  oob: {group: g}
links:
  - [sw.up1, core.a]
  - [sw.up2, core.b]
  - [sw.p1, a.eth]
  - [sw.p2, b]
  - [sw.mgmt, oob]
  - [sw, oob, {id: console}]
`;
const layout12 = `layout: 1
nodes: {core: 1 2, sw: 3 1-3 fill, a: 5 1, b: 5 2, oob: 3 5}
ports:
  sw: N up1 up2 S p1..p8 - mgmt E spare
  core: S a b
  a: N eth
links:
  sw.up1~core.a: P P
  sw.up2~core.b: P P
  sw.p1~a.eth: P P direct
  sw.p2~b: P N direct
  sw.mgmt~oob: P S
  console: E W
`;
const input12 = parseInput(sw12);
const codes = (text: string, input = input12) => checkLayoutText(input, text).errors.map(e => e.code);

describe('port list syntax', () => {
  it('reads names, ordinals, name ranges with zero padding, ordinal ranges and gaps', () => {
    expect(parsePortsValue('N up1 up2 S p1..p3 - mgmt E 100G#2..4 W eth01..eth03')).toEqual([
      { side: 'N', slots: [{ name: 'up1', ordinal: 1 }, { name: 'up2', ordinal: 1 }] },
      { side: 'S', slots: [{ name: 'p1', ordinal: 1 }, { name: 'p2', ordinal: 1 }, { name: 'p3', ordinal: 1 }, { gap: true }, { name: 'mgmt', ordinal: 1 }] },
      { side: 'E', slots: [2, 3, 4].map(ordinal => ({ name: '100G', ordinal })) },
      { side: 'W', slots: ['eth01', 'eth02', 'eth03'].map(name => ({ name, ordinal: 1 })) },
    ]);
  });
  it.each([
    ['p1 N', 'before a side'], ['N p1 N p2', 'two times'], ['N - p1', 'gap'], ['N p1 -', 'gap'], ['N', 'no ports'],
    ['N p3..p1', 'not a range'], ['N a..l', 'not a range'], ['N x1..y3', 'not a range'], ['N 100G#4..2', 'not a range'], ['N p.1', 'not a port name'],
  ])('rejects %s', (text, message) => {
    const r = parsePortsValue(text);
    expect(r).toHaveProperty('error');
    expect((r as { error: string }).error).toContain(message);
  });
});

describe('port list check', () => {
  it('the 12-port example is valid and writes back the same', () => {
    const c = checkLayoutText(input12, layout12);
    expect(c.errors).toEqual([]);
    const text = stringifyLayout(c.resolved!);
    // The writer puts the sides in the order N E S W.
    expect(text).toContain('ports:\n  sw: N up1 up2 E spare S p1..p8 - mgmt\n  core: S a b\n  a: N eth\nlinks:');
    expect(text).toContain('sw.p2~b: P N direct');
    expect(stringifyLayout(checkLayoutText(input12, text).resolved!)).toBe(text);
  });
  it('a declared port without a place, an unknown port, a port two times and a node without ports are errors', () => {
    expect(codes(layout12.replace('S p1..p8 - mgmt', 'S p1..p8'))).toContain('port-unplaced');
    expect(codes(layout12.replace('  a: N eth\n', ''))).toEqual(['port-unplaced']);
    expect(codes(layout12.replace('E spare', 'E spare p9'))).toEqual(['port-unknown']);
    expect(codes(layout12.replace('E spare', 'E spare#2'))).toEqual(['port-unknown', 'port-unplaced']);
    expect(codes(layout12.replace('E spare', 'E spare p1'))).toEqual(['port-repeat']);
    expect(codes(layout12.replace('  a: N eth\n', '  a: N eth\n  b: N x\n'))).toEqual(['port-unknown']);
    expect(codes(layout12.replace('ports:\n', 'ports:\n  sw: N up1\n'))).toEqual(['port-syntax']);
  });
  it('an end on a placed port is P, and only such an end', () => {
    const side = checkLayoutText(input12, layout12.replace('sw.p1~a.eth: P P direct', 'sw.p1~a.eth: S P direct'));
    expect(side.errors.map(e => e.code)).toEqual(['port-side']);
    expect(side.errors[0]!.message).toContain('write P');
    expect(codes(layout12.replace('console: E W', 'console: P W'))).toEqual(['port-side']);
  });
  it('a bare end on a side with slots comes after the slots', () => {
    const c = checkLayoutText(input12, layout12);
    const e = c.resolved!.links.find(l => l.id === 'console')!.route!.from;
    expect(e).toMatchObject({ side: 'E', order: 2 });
    expect(codes(layout12.replace('console: E W', 'console: E1 W'))).toEqual(['port-position']);
  });
});

describe('port geometry, route and picture', () => {
  const routed = async (text = layout12) => {
    const c = checkLayoutText(input12, text);
    expect(c.errors).toEqual([]);
    return routeLayout(input12, c.resolved!);
  };
  it('each declared port has a point, idle ports and gaps take their place, and the side is evenly spaced', async () => {
    const r = await routed();
    expect(r.errors).toEqual([]);
    const ports = r.routes.ports!;
    expect(ports.map(p => p.id).filter(id => id.startsWith('sw.'))).toHaveLength(12);
    const south = ports.filter(p => p.node === 'sw' && p.side === 'S').map(p => p.at[0]);
    expect(south).toHaveLength(9);
    // All slots keep their even places (also p1 and p2, which have links on a fill node); the gap holds one.
    const step = south[1]! - south[0]!;
    for (let i = 0; i < 7; i++) expect(south[i + 1]! - south[i]!).toBeCloseTo(step, 6);
    expect(south[8]! - south[7]!).toBeCloseTo(2 * step, 6);
    const sw = r.geometry.nodes.find(n => n.id === 'sw')!;
    expect(ports.filter(p => p.node === 'sw' && p.side === 'S').every(p => p.at[1] === sw.box.y + sw.box.h)).toBe(true);
  });
  it('pills straddle the box side, turned on N and S, and the node label is clear of them', async () => {
    const r = await routed();
    const scene = makeScene(input12, r.geometry, r.routes);
    const sw = r.geometry.nodes.find(n => n.id === 'sw')!;
    const p3 = scene.ports.find(p => p.id === 'sw.p3#1')!, spare = scene.ports.find(p => p.id === 'sw.spare#1')!;
    expect(p3.turned).toBe(true);
    expect(p3.box.h).toBeGreaterThan(p3.box.w);
    expect(p3.box.y + p3.box.h / 2).toBeCloseTo(sw.box.y + sw.box.h, 6);
    expect(spare.turned).toBe(false);
    expect(spare.box.x + spare.box.w / 2).toBeCloseTo(sw.box.x + sw.box.w, 6);
    for (const p of scene.ports.filter(p => p.owner === 'sw')) {
      const l = sw.label.box;
      expect(p.box.x + p.box.w <= l.x || p.box.x >= l.x + l.w || p.box.y + p.box.h <= l.y || p.box.y >= l.y + l.h).toBe(true);
    }
    // The outer half of a pill stays in the track of its node, not in a channel.
    const track = r.geometry.rows.find(t => t.index === 3)!;
    expect(p3.box.y + p3.box.h).toBeLessThanOrEqual(track.start + track.size + 1e-6);
  });
  it('no dot on a pill; a bare end keeps its dot; all ports, also idle ones, are in SVG and drawio with stable ids', async () => {
    const r = await routed();
    const scene = makeScene(input12, r.geometry, r.routes);
    expect(scene.dots.map(d => d.id).sort()).toEqual(['console:from', 'console:to', 'sw.mgmt~oob:to', 'sw.p2~b:to']);
    const svg = new DOMParser().parseFromString(renderSvg(input12, r.geometry, r.routes), 'text/xml');
    const ids = Array.from(svg.getElementsByTagName('g')).map(g => g.getAttribute('id')).filter(id => id?.startsWith('pg:port:'));
    expect(ids).toHaveLength(15);
    expect(ids).toContain('pg:port:sw.p8#1');
    const cells = Array.from(bareCells(new DOMParser().parseFromString(renderDrawio(input12, r.geometry, r.routes), 'text/xml')).getElementsByTagName('mxCell'));
    const p8 = cells.find(c => c.getAttribute('id') === 'pg:port:sw.p8#1')!;
    expect(p8.getAttribute('parent')).toBe('sw');
    expect(p8.getAttribute('value')).toBe('p8');
    expect(p8.getAttribute('style')).toContain('horizontal=0;');
    expect(cells.find(c => c.getAttribute('id') === 'pg:port:sw.spare#1')!.getAttribute('style')).not.toContain('horizontal=0');
    expect(renderPng(input12, r.geometry, r.routes, { scale: 1 }).length).toBeGreaterThan(0);
  });
  it('the legend shows each port role as in the older tool, not the status', async () => {
    const r = await routed();
    const scene = makeScene(input12, r.geometry, r.routes);
    expect(scene.legend!.entries.filter(e => e.kind === 'port').map(e => e.label)).toEqual(['Downlink']);
  });
  it('the check has no defects; a link across a foreign pill is a label-collision, a link on its own pill is not', async () => {
    expect((await checkSheet(input12, layout12)).defects).toEqual([]);
    const c = checkLayoutText(input12, layout12), r = await routeLayout(input12, c.resolved!);
    const scene = makeScene(input12, r.geometry, r.routes), p3 = scene.ports.find(p => p.id === 'sw.p3#1')!;
    const console_ = r.routes.links.find(l => l.id === 'console')!;
    console_.points = [[p3.box.x + 1, p3.box.y + p3.box.h - 2], [p3.box.x + p3.box.w - 1, p3.box.y + p3.box.h - 2]];
    const hits = checkPicture(input12, c.resolved!, r).defects.filter(d => d.code === 'label-collision');
    expect(hits.map(d => d.ids)).toEqual([['sw.p3#1', 'console']]);
    expect(hits[0]!.hint).toContain('ports.sw (order or side)');
  });
  it('a node side grows with its ports: 48 ports on a side in a short spelling', async () => {
    const input = parseInput(`portograf: 1\ngroups: {g: {}}\nnodes:\n  sw: {group: g, ports: [${Array.from({ length: 48 }, (_, i) => `eth${String(i + 1).padStart(2, '0')}`).join(', ')}]}\n  x: {group: g}\nlinks: [[sw.eth01, x]]\n`);
    const c = checkLayoutText(input, 'layout: 1\nnodes: {sw: 1 1, x: 3 1}\nports: {sw: S eth01..eth48}\nlinks: {sw.eth01~x: P N}\n');
    expect(c.errors).toEqual([]);
    const r = await routeLayout(input, c.resolved!);
    const sw = r.geometry.nodes.find(n => n.id === 'sw')!;
    const xs = r.routes.ports!.map(p => p.at[0]);
    expect(xs).toHaveLength(48);
    const scene = makeScene(input, r.geometry, r.routes);
    for (let i = 1; i < 48; i++) expect(scene.ports[i]!.box.x).toBeGreaterThanOrEqual(scene.ports[i - 1]!.box.x + scene.ports[i - 1]!.box.w);
    expect(sw.box.w).toBeGreaterThan(48 * scene.ports[0]!.box.w);
  });
});

it('declared slots never move: on the filled access switch the slots keep their even places, and fill sets only the box', async () => {
  const { readFileSync } = await import('node:fs');
  const input = parseInput(readFileSync('testset/ports-access-switch/input.yaml', 'utf8'));
  const text = readFileSync('test/fixtures/ports/access-switch.layout.yaml', 'utf8');
  const sheet = await checkSheet(input, text);
  expect(sheet.defects).toEqual([]);
  expect(sheet.info).toMatchObject({ bends: 0, crossings: 0 });
  const r = await routeLayout(input, checkLayoutText(input, text).resolved!);
  const sw = r.geometry.nodes.find(n => n.id === 'sw')!;
  const south = r.routes.ports!.filter(p => p.node === 'sw' && p.side === 'S');
  south.forEach((p, i) => expect(p.at[0]).toBeCloseTo(sw.box.x + (i + 1) * sw.box.w / 9, 6));
  // The link ends are the slot places, and the geometry gives the same places as the router.
  for (const l of r.routes.links) expect(south.some(p => p.at[0] === l.points[0]![0])).toBe(true);
  expect(r.geometry.ports!.filter(p => p.node === 'sw' && p.side === 'S').map(p => p.at)).toEqual(south.map(p => p.at));
  expect(r.routes.ports!.find(p => p.id === 'sw.spare#1')).toMatchObject({ side: 'E' });
});
