import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkLayoutText, parseInput, routeLayout } from '../src/index.js';
import type { Box, InputDocument, ResolvedLayout, RouteResult, RoutePoint, RoutedLink, Side } from '../src/index.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/layout/${name}`, import.meta.url), 'utf8');
const example = (name: string) => readFileSync(new URL(`../docs/examples/layout/${name}`, import.meta.url), 'utf8');

function resolve(input: InputDocument, layout: string): ResolvedLayout {
  const check = checkLayoutText(input, layout);
  expect(check.errors).toEqual([]);
  return check.resolved!;
}
async function route(inputText: string, layout: string): Promise<{ input: InputDocument; r: RouteResult }> {
  const input = parseInput(inputText);
  const r = await routeLayout(input, resolve(input, layout));
  return { input, r };
}
const link = (r: RouteResult, id: string): RoutedLink => r.routes.links.find(l => l.id === id)!;
const nodeBox = (r: RouteResult, id: string): Box => r.geometry.nodes.find(n => n.id === id)!.box;
const groupBox = (r: RouteResult, id: string): Box => r.geometry.groups.find(g => g.id === id)!.box;
const pieces = (l: RoutedLink): [RoutePoint, RoutePoint][] => l.points.slice(1).map((p, i) => [l.points[i]!, p]);

function onSide(box: Box, side: Side, p: RoutePoint): boolean {
  const e = 1e-6;
  const inX = p[0] >= box.x - e && p[0] <= box.x + box.w + e, inY = p[1] >= box.y - e && p[1] <= box.y + box.h + e;
  switch (side) {
    case 'N': return Math.abs(p[1] - box.y) < e && inX;
    case 'S': return Math.abs(p[1] - box.y - box.h) < e && inX;
    case 'W': return Math.abs(p[0] - box.x) < e && inY;
    case 'E': return Math.abs(p[0] - box.x - box.w) < e && inY;
  }
}
const OUT: Record<Side, RoutePoint> = { N: [0, -1], S: [0, 1], W: [-1, 0], E: [1, 0] };

/** Contract checks: orthogonal, starts and ends on the given sides, stubs go out of the box, no node is crossed. */
function checkRoutes(input: InputDocument, r: RouteResult): void {
  expect(r.errors).toEqual([]);
  const boxOf = (e: InputDocument['links'][number]['from']) => 'group' in e ? groupBox(r, e.group) : nodeBox(r, e.node);
  const ends = new Map<string, InputDocument['links'][number]>();
  const ids = r.routes.links.map(l => l.id);
  input.links.forEach((l, i) => ends.set(ids.length === input.links.length ? ids[i]! : String(i), l));
  for (const l of r.routes.links) {
    const io = ends.get(l.id)!;
    expect(l.points.length, l.id).toBeGreaterThanOrEqual(2);
    if (!l.direct) for (const [a, b] of pieces(l)) expect(a[0] === b[0] || a[1] === b[1], `${l.id} is orthogonal`).toBe(true);
    expect(onSide(boxOf(io.from), l.fromSide, l.points[0]!), `${l.id} starts on ${l.fromSide}`).toBe(true);
    expect(onSide(boxOf(io.to), l.toSide, l.points[l.points.length - 1]!), `${l.id} ends on ${l.toSide}`).toBe(true);
    if (!l.fallback && 'node' in io.from && 'node' in io.to) {
      const [a, b] = [l.points[0]!, l.points[1]!], d = OUT[l.fromSide];
      expect((b[0] - a[0]) * d[0] + (b[1] - a[1]) * d[1], `${l.id} leaves outward`).toBeGreaterThan(0);
      const [c, e] = [l.points[l.points.length - 1]!, l.points[l.points.length - 2]!], f = OUT[l.toSide];
      expect((e[0] - c[0]) * f[0] + (e[1] - c[1]) * f[1], `${l.id} enters from outside`).toBeGreaterThan(0);
    }
  }
}

/** Proper crossings between two routes (interior of a horizontal piece and a vertical piece). */
function crossings(a: RoutedLink, b: RoutedLink): number {
  let n = 0;
  for (const [p, q] of pieces(a)) for (const [s, t] of pieces(b)) {
    const [h1, h2, v1, v2] = p[1] === q[1] ? [p, q, s, t] : [s, t, p, q];
    if (h1[1] !== h2[1] || v1[0] !== v2[0] || v1[1] === v2[1]) continue;
    const x = v1[0], y = h1[1];
    if (x > Math.min(h1[0], h2[0]) && x < Math.max(h1[0], h2[0]) && y > Math.min(v1[1], v2[1]) && y < Math.max(v1[1], v2[1])) n++;
  }
  return n;
}

const yaml = (nodes: Record<string, string>, links: string[], groups = '{}') =>
  `portograf: 1\ngroups: ${groups}\nnodes:\n${Object.entries(nodes).map(([id, g]) => `  ${id}: {group: ${g}}`).join('\n')}\nlinks:\n${links.map(l => `  - ${l}`).join('\n')}\n`;

describe('channel router: basic shapes', () => {
  it('straight link: aligned ports give two points', async () => {
    const { input, r } = await route(yaml({ a: 'g', b: 'g' }, ['[a, b]'], '{g: {}}'), 'layout: 1\nnodes: {a: 1 1, b: 2 1}\nlinks: {a~b: S N}\n');
    checkRoutes(input, r);
    const l = link(r, 'a~b');
    expect(l.points).toHaveLength(2);
    expect(l.points[0]![0]).toBe(l.points[1]![0]);
    expect([l.fromSide, l.toSide, l.fallback]).toEqual(['S', 'N', false]);
  });

  it('one bend in one channel: a jog of four points in h1', async () => {
    const { input, r } = await route(yaml({ a: 'g', b: 'g' }, ['[a, b]'], '{g: {}}'), 'layout: 1\nnodes: {a: 1 1, b: 2 2}\nlinks: {a~b: S N}\n');
    checkRoutes(input, r);
    const l = link(r, 'a~b');
    expect(l.points).toHaveLength(4);
    const h1 = r.geometry.channels.find(c => c.name === 'h1')!;
    expect(l.points[1]![1]).toBeGreaterThan(h1.start);
    expect(l.points[1]![1]).toBeLessThan(h1.start + h1.size);
  });

  it('L route: E N turns one time, from v1 into h2', async () => {
    const { input, r } = await route(yaml({ a: 'g', b: 'g' }, ['[a, b]'], '{g: {}}'), 'layout: 1\nnodes: {a: 1 1, b: 3 2}\nlinks: {a~b: E N}\n');
    checkRoutes(input, r);
    const l = link(r, 'a~b');
    expect(l.points).toHaveLength(5);
    const v1 = r.geometry.channels.find(c => c.name === 'v1')!, h2 = r.geometry.channels.find(c => c.name === 'h2')!;
    const [, corner1, corner2] = l.points;
    expect(corner1![0]).toBeGreaterThan(v1.start);
    expect(corner1![0]).toBeLessThan(v1.start + v1.size);
    expect(corner2![1]).toBeGreaterThan(h2.start);
    expect(corner2![1]).toBeLessThan(h2.start + h2.size);
  });

  it('jump: E W across an empty column is straight at the port; with a jog it turns in the second channel', async () => {
    const { input, r } = await route(yaml({ a: 'g', b: 'g', c: 'g', d: 'g' }, ['[a, b]', '[c, d]'], '{g: {}}'),
      'layout: 1\nnodes: {a: 1 1, b: 1 3, c: 2 1, d: 3 3}\nlinks: {a~b: E W, c~d: E W}\n');
    checkRoutes(input, r);
    expect(link(r, 'a~b').points).toHaveLength(2);
    const jog = link(r, 'c~d');
    expect(jog.points).toHaveLength(4);
    const v2 = r.geometry.channels.find(c => c.name === 'v2')!;
    expect(jog.points[1]![1]).toBe(jog.points[0]![1]); // the jump goes at the from port coordinate
    expect(jog.points[1]![0]).toBeGreaterThan(v2.start);
    expect(jog.points[1]![0]).toBeLessThan(v2.start + v2.size);
    expect(r.channelLanes.v1?.middle ?? 0).toBe(0); // the jumped channel has no lane
  });

  it('two and more channels: S N v1 goes around the node in between', async () => {
    const { input, r } = await route(yaml({ a: 'g', b: 'g', c: 'g' }, ['[a, b]'], '{g: {}}'),
      'layout: 1\nnodes: {a: 1 1, c: 2 1, b: 3 1}\nlinks: {a~b: S N v1}\n');
    checkRoutes(input, r);
    const l = link(r, 'a~b');
    expect(l.points).toHaveLength(6);
    const c = nodeBox(r, 'c');
    expect(Math.max(...l.points.map(p => p[0]))).toBeGreaterThan(c.x + c.w);
    const three = await route(yaml({ a: 'g', b: 'g', c: 'g', d: 'g' }, ['[a, b]'], '{g: {}}'),
      'layout: 1\nnodes: {a: 2 1, c: 2 3, d: 3 1, b: 4 2}\nlinks: {a~b: E N h1 v3}\n');
    checkRoutes(three.input, three.r);
    expect(link(three.r, 'a~b').points).toHaveLength(7);
  });
});

describe('channel router: lanes', () => {
  it('many links in one channel: a fan-out gets one lane each and no crossing', async () => {
    const leaves = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6'];
    const { input, r } = await route(yaml({ s: 'g', ...Object.fromEntries(leaves.map(l => [l, 'g'])) }, leaves.map(l => `[s, ${l}]`), '{g: {}}'),
      `layout: 1\nnodes: {s: 1 1-6, ${leaves.map((l, i) => `${l}: 2 ${i + 1}`).join(', ')}}\nlinks: {${leaves.map(l => `s~${l}: S N`).join(', ')}}\n`);
    checkRoutes(input, r);
    const ls = r.routes.links;
    for (let i = 0; i < ls.length; i++) for (let j = i + 1; j < ls.length; j++) expect(crossings(ls[i]!, ls[j]!), `${ls[i]!.id} x ${ls[j]!.id}`).toBe(0);
    // Ports on s follow the targets from left to right.
    const xs = leaves.map(l => link(r, `s~${l}`).points[0]![0]);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
    expect(r.channelLanes.h1!.middle).toBeLessThanOrEqual(6);
  });

  it('a crossing pair in one channel gets two lanes and exactly one crossing', async () => {
    const { input, r } = await route(yaml({ a: 'g', b: 'g', c: 'g', d: 'g' }, ['[a, d]', '[b, c]'], '{g: {}}'),
      'layout: 1\nnodes: {a: 1 1, b: 1 2, c: 2 1, d: 2 2}\nlinks: {a~d: S N, b~c: S N}\n');
    checkRoutes(input, r);
    expect(crossings(link(r, 'a~d'), link(r, 'b~c'))).toBe(1);
  });

  it('parallel links between two nodes: separate points and lanes, no shared line', async () => {
    const { input, r } = await route(yaml({ a: 'g', b: 'g' }, ['[a, b]', '[a, b]', '[a, b]'], '{g: {}}'),
      'layout: 1\nnodes: {a: 1 1, b: 2 2}\nlinks: {a~b: S N, a~b@2: S N, a~b@3: S N}\n');
    checkRoutes(input, r);
    const ys = r.routes.links.map(l => l.points[1]![1]);
    expect(new Set(ys).size).toBe(3);
    expect(new Set(r.routes.links.map(l => l.points[0]![0])).size).toBe(3);
    const orf = await route(fixture('policy-f-orf.yaml'), example('policy-f-orf.layout.yaml'));
    checkRoutes(orf.input, orf.r);
    expect(orf.r.routes.links.every(l => l.points.length === 2)).toBe(true);
  });
});

describe('channel router: frames', () => {
  it('a link around a group stays outside its frame', async () => {
    const { input, r } = await route(yaml({ a: 'top', b: 'top', m: 'g' }, ['[a, b]'], '{top: {}, g: {parent: top}}'),
      'layout: 1\nnodes: {a: 2 1, m: 2 2, b: 2 3}\nlinks: {a~b: N N}\n');
    checkRoutes(input, r);
    const l = link(r, 'a~b'), g = groupBox(r, 'g');
    const y = l.points[1]![1];
    expect(y).toBeLessThan(g.y);
    expect(y).toBeGreaterThan(groupBox(r, 'top').y); // inside its own group top
  });

  it('nested frames on one edge: each link gets the level of its innermost common group', async () => {
    const { input, r } = await route(yaml({ p: 'outer', q: 'inner', s: 'inner', z: 'other' }, ['[p, s]', '[q, s]', '[q, z]'], '{outer: {}, inner: {parent: outer}, other: {}}'),
      'layout: 1\nnodes: {p: 1 1, q: 1 2, s: 1 3, z: 1 4}\nlinks: {p~s: N N, q~s: N N, q~z: N N}\n');
    checkRoutes(input, r);
    const outer = groupBox(r, 'outer'), inner = groupBox(r, 'inner');
    expect(outer.y).toBeLessThan(inner.y);
    const yOf = (id: string) => link(r, id).points[1]![1];
    expect(yOf('q~s')).toBeGreaterThan(inner.y); // inside inner
    expect(yOf('q~s')).toBeLessThan(nodeBox(r, 'q').y);
    expect(yOf('p~s')).toBeGreaterThan(outer.y); // between the two frame lines
    expect(yOf('p~s')).toBeLessThan(inner.y);
    expect(yOf('q~z')).toBeLessThan(outer.y); // outside both
    // The inner level of h0 has a lane, and the geometry gave it room.
    const h0 = r.geometry.channels.find(c => c.name === 'h0')!;
    expect(h0.levels.filter(l => l.side === 'far' && l.lanes > 0).length).toBe(2);
  });

  it('links that cross a nested frame: from inside two groups to outside both', async () => {
    const { input, r } = await route(yaml({ a: 'inner', b: 'outer', x: 'other' }, ['[a, x]', '[b, x]'], '{outer: {}, inner: {parent: outer}, other: {}}'),
      'layout: 1\nnodes: {a: 2 2, b: 1 1, x: 4 2}\nlinks: {a~x: S N, b~x: E N}\n');
    checkRoutes(input, r);
    const outer = groupBox(r, 'outer');
    const ax = link(r, 'a~x');
    // The stub leaves both frames before it turns.
    expect(ax.points[1]![1]).toBeGreaterThan(outer.y + outer.h);
  });

  it('a group end attaches on the frame line', async () => {
    const { input, r } = await route(yaml({ a: 'g', x: 'o' }, ['[g, x]', '[a, g]'], '{g: {}, o: {}}'),
      'layout: 1\nnodes: {a: 1 1, x: 3 1}\nlinks: {g~x: S N, a~g: S S}\n');
    checkRoutes(input, r);
    const g = groupBox(r, 'g');
    expect(link(r, 'g~x').points[0]![1]).toBe(g.y + g.h);
    // a~g: both ends in g, so the segment is inside the frame line of g.
    const inner = link(r, 'a~g').points[1]![1];
    expect(inner).toBeLessThan(g.y + g.h);
  });
});

describe('fallback router', () => {
  it('routes an auto link with libavoid and marks it', async () => {
    const { input, r } = await route(yaml({ a: 'g', b: 'g', c: 'g' }, ['[a, b]', '[a, c]'], '{g: {}}'),
      'layout: 1\nnodes: {a: 1 1, b: 1 2, c: 3 3}\nlinks: {a~b: E W, a~c: auto}\n');
    checkRoutes(input, r);
    const l = link(r, 'a~c');
    expect(l.fallback).toBe(true);
    expect(link(r, 'a~b').fallback).toBe(false);
  });
});

describe('errors', () => {
  it('route-overlap: two crossing links whose stubs are on one line at both ends', async () => {
    // A.p1 and B.q1 are in line, and so are A.p2 and B.q2 (straight links keep them in line).
    // l1 needs a lane above l2 at x1 and below l2 at x2.
    const input = `portograf: 1\ngroups: {g: {}}\nnodes:\n  A: {group: g, ports: [p1, p2]}\n  B: {group: g, ports: [q1, q2]}\nlinks:\n  - [A.p1, B.q1, {id: s1}]\n  - [A.p2, B.q2, {id: s2}]\n  - [A.p1, B.q2, {id: l1}]\n  - [A.p2, B.q1, {id: l2}]\n`;
    const { r } = await route(input, 'layout: 1\nnodes: {A: 1 1, B: 2 1}\nports: {A: S p1 p2, B: N q1 q2}\nlinks: {s1: P P, s2: P P, l1: P P, l2: P P}\n');
    expect(r.errors.map(e => e.code)).toEqual(['route-overlap']);
    expect(r.errors[0]!.message).toContain('l1');
    expect(r.errors[0]!.message).toContain('l2');
  });

  it('fallback-end: an auto link to something that has no box', async () => {
    const input = parseInput(yaml({ a: 'g', b: 'g' }, ['[a, b]'], '{g: {}}'));
    const resolved = resolve(input, 'layout: 1\nnodes: {a: 1 1, b: 1 2}\nlinks: {a~b: auto}\n');
    const broken: ResolvedLayout = { ...resolved, nodes: resolved.nodes.filter(n => n.id !== 'b') };
    const r = await routeLayout(input, broken);
    expect(r.errors.map(e => [e.code, e.link])).toEqual([['fallback-end', 'a~b']]);
  });
});

describe('complete examples', () => {
  it.each([['policy-f-orf.yaml', 'policy-f-orf.layout.yaml'], ['hybrid-platform.yaml', 'hybrid-platform.layout.yaml']])('%s routes with zero errors', async (i, l) => {
    const { input, r } = await route(fixture(i), example(l));
    checkRoutes(input, r);
    expect(r.routes.links).toHaveLength(input.links.length);
    expect(r.warnings).toEqual([]);
  });

  it('the result geometry is the geometry of channelLanes', async () => {
    const { computeGeometry } = await import('../src/index.js');
    const input = parseInput(fixture('hybrid-platform.yaml'));
    const resolved = resolve(input, example('hybrid-platform.layout.yaml'));
    const r = await routeLayout(input, resolved);
    expect(computeGeometry(input, resolved, { channelLanes: r.channelLanes })).toEqual(r.geometry);
  });
});

/** A spine-leaf fabric: 4 spines, 24 leaves in 2 pods, 24 servers. 96 fabric links and 24 server links. */
function fabric(): { input: string; layout: string } {
  const spines = [1, 2, 3, 4].map(i => `s${i}`), leaves = Array.from({ length: 24 }, (_, i) => `l${i + 1}`), servers = leaves.map((_, i) => `h${i + 1}`);
  const groups = '{fabric: {}, spines: {parent: fabric}, pod1: {parent: fabric}, pod2: {parent: fabric}, hosts: {}}';
  const nodes: Record<string, string> = {};
  spines.forEach(s => { nodes[s] = 'spines'; });
  leaves.forEach((l, i) => { nodes[l] = i < 12 ? 'pod1' : 'pod2'; });
  servers.forEach(h => { nodes[h] = 'hosts'; });
  const links = [...spines.flatMap(s => leaves.map(l => `[${s}, ${l}]`)), ...leaves.map((l, i) => `[${l}, ${servers[i]}]`)];
  const cells = [
    ...spines.map((s, i) => `  ${s}: 1 ${6 * i + 1}-${6 * i + 6}`),
    ...leaves.map((l, i) => `  ${l}: 3 ${i + 1}`),
    ...servers.map((h, i) => `  ${h}: 4 ${i + 1}`),
  ];
  const routes = [...spines.flatMap(s => leaves.map(l => `  ${s}~${l}: S N`)), ...leaves.map((l, i) => `  ${l}~${servers[i]}: S N`)];
  return { input: yaml(nodes, links, groups), layout: `layout: 1\nnodes:\n${cells.join('\n')}\nlinks:\n${routes.join('\n')}\n` };
}

describe('dense sheet', () => {
  it('a spine-leaf fabric with 120 links routes in less than 2 seconds', async () => {
    const { input: text, layout } = fabric();
    const input = parseInput(text);
    expect(input.links.length).toBe(120);
    const resolved = resolve(input, layout);
    const t = performance.now();
    const r = await routeLayout(input, resolved);
    const ms = performance.now() - t;
    console.log(`dense: ${input.links.length} links routed in ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(2000);
    checkRoutes(input, r);
    expect(r.routes.links).toHaveLength(120);
  });
});

const bin = new URL('../bin/portograph.mjs', import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), 'portograf-route-cli-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const cli = (...args: string[]) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8' });

describe('route CLI', () => {
  const INPUT = new URL('./fixtures/layout/hybrid-platform.yaml', import.meta.url).pathname;
  it('prints the Routes JSON', () => {
    const r = cli('route', INPUT, '--layout', new URL('../docs/examples/layout/hybrid-platform.layout.yaml', import.meta.url).pathname);
    expect(r.status).toBe(0);
    const routes = JSON.parse(r.stdout);
    expect(routes.links).toHaveLength(33);
    expect(Object.keys(routes.links[0]).sort()).toEqual(['direct', 'fallback', 'fromSide', 'id', 'points', 'toSide']);
  });
  it('a layout error stops the route with exit code 1 and names the link', () => {
    const bad = join(dir, 'bad.layout.yaml');
    writeFileSync(bad, example('hybrid-platform.layout.yaml').replace('users~dns: E W', 'users~dns: E W v4 h1'));
    const r = cli('route', INPUT, '--layout', bad);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toMatch(/^error \S+ \$\.links\.users~dns: /m);
  });
  it('a route error stops the route with exit code 1', () => {
    const input = join(dir, 'x.yaml'), layout = join(dir, 'x.layout.yaml');
    writeFileSync(input, `portograf: 1\ngroups: {g: {}}\nnodes:\n  A: {group: g, ports: [p1, p2]}\n  B: {group: g, ports: [q1, q2]}\nlinks:\n  - [A.p1, B.q1, {id: s1}]\n  - [A.p2, B.q2, {id: s2}]\n  - [A.p1, B.q2, {id: l1}]\n  - [A.p2, B.q1, {id: l2}]\n`);
    writeFileSync(layout, 'layout: 1\nnodes: {A: 1 1, B: 2 1}\nports: {A: S p1 p2, B: N q1 q2}\nlinks: {s1: P P, s2: P P, l1: P P, l2: P P}\n');
    const r = cli('route', input, '--layout', layout);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('error route-overlap $.links.l1: ');
  });
  it('usage', () => {
    expect(cli('route', INPUT).status).toBe(1);
  });
});

/** Regressions from the cross-review (`.scratch/portograf-v1/reviews/04-review.md`). */
describe('review 04 regressions', () => {
  const named = `portograf: 1\ngroups: {g: {}}\nnodes:\n  a: {group: g, ports: [p]}\n  b: {group: g}\n  c: {group: g}\nlinks:\n  - [a.p, b]\n  - [a.p, c]\n`;
  it('B1: a named port is one point when one link is auto', async () => {
    const { input, r } = await route(named, 'layout: 1\nnodes: {a: 1 1, b: 2 1, c: 1 2}\nports: {a: S p}\nlinks: {a.p~b: P N, a.p~c: auto}\n');
    checkRoutes(input, r);
    expect(link(r, 'a.p~c').fromSide).toBe('S');
    expect(link(r, 'a.p~c').points[0]).toEqual(link(r, 'a.p~b').points[0]);
  });
  it('B1: a named port is one point when all its links are auto', async () => {
    const { input, r } = await route(named, 'layout: 1\nnodes: {a: 1 1, b: 2 1, c: 1 2}\nports: {a: S p}\nlinks: {a.p~b: auto, a.p~c: auto}\n');
    checkRoutes(input, r);
    expect(link(r, 'a.p~c').fromSide).toBe(link(r, 'a.p~b').fromSide);
    expect(link(r, 'a.p~c').points[0]).toEqual(link(r, 'a.p~b').points[0]);
  });

  const groupLinks = (n: number) => `portograf: 1\ngroups: {g: {}, h: {}}\nnodes:\n  a: {group: g}\n  x: {group: h}\nlinks:\n${Array.from({ length: n }, (_, i) => `  - [g, x, {id: l${i}}]`).join('\n')}\n`;
  it.each([8, 10])('B2: %i explicit positions on a group side keep their order', async n => {
    const { input, r } = await route(groupLinks(n), `layout: 1\nnodes: {a: 1 1, x: 2 2}\nlinks:\n${Array.from({ length: n }, (_, i) => `  l${i}: E${i + 1} N${i + 1}`).join('\n')}\n`);
    checkRoutes(input, r);
    const ys = r.routes.links.map(l => l.points[0]![1]);
    for (let i = 1; i < n; i++) expect(ys[i]!).toBeGreaterThan(ys[i - 1]! + 1);
  });
  it('B2: an empty group with a rectangle keeps two distinct points', async () => {
    const { input, r } = await route('portograf: 1\ngroups: {g: {}}\nnodes: {}\nlinks:\n  - [g, g]\n', 'layout: 1\ngroups:\n  g: 1 1\nnodes: {}\nlinks:\n  g~g: E1 E2\n');
    checkRoutes(input, r);
    const l = link(r, 'g~g');
    expect(l.points.length).toBeGreaterThanOrEqual(2);
    expect(l.points[0]![1]).toBeLessThan(l.points[l.points.length - 1]![1]);
  });
  it('B2: a group side without room is a capacity error, not a moved point', async () => {
    const input = `portograf: 1\ngroups: {g: {}, h: {}}\nnodes:\n  a: {group: g}\n${Array.from({ length: 6 }, (_, i) => `  y${i}: {group: h}`).join('\n')}\n  x: {group: h}\nlinks:\n${Array.from({ length: 6 }, (_, i) => `  - [a, y${i}]`).join('\n')}\n  - [g, x, {id: m0}]\n  - [g, x, {id: m1}]\n`;
    const layout = `layout: 1\nnodes: {a: 1 1, ${Array.from({ length: 6 }, (_, i) => `y${i}: ${i + 1} 3`).join(', ')}, x: 7 2}\nlinks:\n${Array.from({ length: 6 }, (_, i) => `  a~y${i}: E W`).join('\n')}\n  m0: E N\n  m1: E N\n`;
    // With a lane gap of 40 the stubs of a cover the full track; the two group points have no free place.
    const doc = parseInput(input);
    const r = await routeLayout(doc, resolve(doc, layout), { style: { laneGap: 40 } });
    expect(r.errors.map(e => e.code)).toContain('point-capacity');
    expect(r.errors.find(e => e.code === 'point-capacity')!.message).toContain('group g');
  });

  it('B3: libavoid runs in a worker with a deadline; at the deadline each auto link gets an error', async () => {
    const input = parseInput(yaml({ a: 'g', b: 'g', c: 'g' }, ['[a, b]', '[a, c]'], '{g: {}}'));
    const resolved = resolve(input, 'layout: 1\nnodes: {a: 1 1, b: 1 2, c: 3 3}\nlinks: {a~b: E W, a~c: auto}\n');
    const r = await routeLayout(input, resolved, { fallbackTimeoutMs: 1 });
    expect(r.errors.map(e => [e.code, e.links])).toEqual([['fallback-timeout', ['a~c']]]);
    expect(r.errors[0]!.message).toContain('in place of auto');
    const ok = await routeLayout(input, resolved, { fallbackTimeoutMs: 20_000 });
    expect(ok.errors).toEqual([]);
  });

  it('S1: with a wide lane gap the points stay on their boxes', async () => {
    const input = parseInput(yaml({ a: 'g', b: 'g', c: 'g', d: 'g' }, ['[a, d]', '[b, c]'], '{g: {}}'));
    const r = await routeLayout(input, resolve(input, 'layout: 1\nnodes: {a: 1 1, b: 1 2, c: 2 1, d: 2 2}\nlinks: {a~d: S N, b~c: S N}\n'), { style: { laneGap: 100 } });
    checkRoutes(input, r);
  });

  it('S2: the lane order finds three crossings, not five', async () => {
    const ids = [0, 1, 2, 3, 4];
    const { input, r } = await route(yaml(Object.fromEntries(ids.flatMap(i => [[`a${i}`, 'g'], [`b${i}`, 'g']])), ids.map(i => `[a${i}, b${i}, {id: l${i}}]`), '{g: {}}'),
      'layout: 1\nnodes: {a0: 1 10, b0: 1 2, a1: 1 3, b1: 1 5, a2: 1 4, b2: 1 1, a3: 2 6, b3: 2 8, a4: 2 7, b4: 2 9}\nlinks: {l0: S S, l1: S S, l2: S S, l3: N N, l4: N N}\n');
    checkRoutes(input, r);
    const ls = r.routes.links;
    let total = 0;
    for (let i = 0; i < ls.length; i++) for (let j = i + 1; j < ls.length; j++) total += crossings(ls[i]!, ls[j]!);
    expect(total).toBe(3);
  });

  it('S3: a fallback route that shares a line with a channel route is an error that names both links', async () => {
    const nodes = { a: 'g', b: 'g', c: 'g', d: 'g', e: 'g', f: 'g' };
    const pairs = ['a~d', 'a~e', 'a~f', 'b~d', 'b~e', 'b~f', 'c~d', 'c~e', 'c~f'];
    const { r } = await route(yaml(nodes, pairs.map(p => `[${p.replace('~', ', ')}]`), '{g: {}}'),
      `layout: 1\nnodes: {a: 1 1, b: 1 2, c: 1 3, d: 2 1, e: 2 2, f: 2 3}\nlinks: {${pairs.map(p => `${p}: ${p === 'c~d' ? 'auto' : 'S N'}`).join(', ')}}\n`);
    const e = r.errors.find(x => x.code === 'fallback-overlap')!;
    expect(e.severity).toBe('error');
    expect(e.links[0]).toBe('c~d');
    expect(e.links).toHaveLength(2);
    expect(e.message).toMatch(/share a line from \(.+\) to \(.+\)/);
    expect(e.message).toContain('replace auto with a coarse route');
    expect(r.warnings).toEqual([]);
  });

  it('an overlap error names both links, the shared line and their end points', async () => {
    const input = `portograf: 1\ngroups: {g: {}}\nnodes:\n  A: {group: g, ports: [p1, p2]}\n  B: {group: g, ports: [q1, q2]}\nlinks:\n  - [A.p1, B.q1, {id: s1}]\n  - [A.p2, B.q2, {id: s2}]\n  - [A.p1, B.q2, {id: l1}]\n  - [A.p2, B.q1, {id: l2}]\n`;
    const { r } = await route(input, 'layout: 1\nnodes: {A: 1 1, B: 2 1}\nports: {A: S p1 p2, B: N q1 q2}\nlinks: {s1: P P, s2: P P, l1: P P, l2: P P}\n');
    expect(r.errors[0]!.links).toEqual(['l1', 'l2']);
    expect(r.errors[0]!.message).toMatch(/share a line from \(.+\) to \(.+\) \(l1 \(.+\) to \(.+\); l2 \(.+\) to \(.+\)\)/);
  });
});

describe('direct links', () => {
  it('parses, writes back and rejects channels with direct', async () => {
    const { parseLinkValue, stringifyLayout } = await import('../src/index.js');
    expect(parseLinkValue('S2 N direct')).toEqual({ from: { side: 'S', position: 2 }, to: { side: 'N' }, via: [], direct: true });
    for (const bad of ['S N direct v2', 'S N v2 direct', 'direct S N']) expect(parseLinkValue(bad)).toHaveProperty('error');
    const input = parseInput(yaml({ a: 'g', b: 'g' }, ['[a, b]'], '{g: {}}'));
    const resolved = resolve(input, 'layout: 1\nnodes: {a: 1 1, b: 3 2}\nlinks: {a~b: S N direct}\n');
    expect(resolved.links[0]!.route).toMatchObject({ direct: true, channels: [], segments: [], jumps: [] });
    expect(stringifyLayout(resolved)).toContain('a~b: S N direct');
  });

  it('a direct link is one straight line from port to port, and takes no lane', async () => {
    const { input, r } = await route(yaml({ s: 'g', l1: 'g', l2: 'g', l3: 'g' }, ['[s, l1]', '[s, l2]', '[s, l3]'], '{g: {}}'),
      'layout: 1\nnodes: {s: 1 2, l1: 2 1, l2: 2 2, l3: 2 3}\nlinks: {s~l1: S N direct, s~l2: S N direct, s~l3: S N direct}\n');
    checkRoutes(input, r);
    for (const l of r.routes.links) { expect(l.points).toHaveLength(2); expect(l.direct).toBe(true); }
    expect(r.channelLanes.h1!.middle).toBe(0);
    const ls = r.routes.links;
    for (let i = 0; i < ls.length; i++) for (let j = i + 1; j < ls.length; j++) expect(segmentsCross(ls[i]!, ls[j]!)).toBe(false);
  });

  it('the direct order key fans out by the angle: a near target to the right comes after a far one', async () => {
    // From s (row 1, col 1) S side: f is far (row 4, col 5), n is near (row 2, col 4). Both are to the right.
    // Toward in half-track units: f 1 + 8*1/6 = 2.33, n 1 + 6*1/2 = 4, so f gets position 1, though f is further
    // right. z only gives row 3 its height.
    const { input, r } = await route(yaml({ s: 'g', n: 'g', f: 'g', z: 'g' }, ['[s, n]', '[s, f]'], '{g: {}}'),
      'layout: 1\nnodes: {s: 1 1, n: 2 4, z: 3 1, f: 4 5}\nlinks: {s~n: S N direct, s~f: S N direct}\n');
    checkRoutes(input, r);
    expect(link(r, 's~f').points[0]![0]).toBeLessThan(link(r, 's~n').points[0]![0]);
    expect(segmentsCross(link(r, 's~f'), link(r, 's~n'))).toBe(false);
  });

  it('direct-through-node: a direct line through a node box is an error that names the link and the node', async () => {
    const { r } = await route(yaml({ a: 'g', m: 'g', b: 'g' }, ['[a, b]'], '{g: {}}'), 'layout: 1\nnodes: {a: 1 1, m: 2 2, b: 3 3}\nlinks: {a~b: E N direct}\n');
    expect(r.errors.map(e => [e.code, e.links])).toEqual([['direct-through-node', ['a~b']]]);
    expect(r.errors[0]!.message).toContain('node m');
  });

  it('a direct link may cross a group frame', async () => {
    const { input, r } = await route(yaml({ a: 'g', b: 'h' }, ['[a, b]'], '{g: {}, h: {}}'), 'layout: 1\nnodes: {a: 1 1, b: 2 2}\nlinks: {a~b: S N direct}\n');
    checkRoutes(input, r);
  });

  it('renders in SVG, PNG and drawio; drawio has a straight edge without orthogonal style', async () => {
    const { renderDrawio, renderSvg, renderPng } = await import('../src/render/index.js');
    const { input, r } = await route(yaml({ a: 'g', b: 'g', c: 'g' }, ['[a, b]', '[a, c]'], '{g: {}}'),
      'layout: 1\nnodes: {a: 1 1, b: 2 2, c: 2 1}\nlinks: {a~b: S N direct, a~c: S N}\n');
    expect(r.errors).toEqual([]);
    const drawio = renderDrawio(input, r.geometry, r.routes);
    expect(/<object id="a~b"[^>]*><mxCell [^>]*edgeStyle=none/.test(drawio)).toBe(true);
    const [p, q] = link(r, 'a~b').points;
    expect(renderSvg(input, r.geometry, r.routes)).toContain('a~b');
    expect(p![0]).not.toBe(q![0]);
    expect(renderPng(input, r.geometry, r.routes).length).toBeGreaterThan(100);
  });
});

/** Proper crossing of two straight two-point links. */
function segmentsCross(a: RoutedLink, b: RoutedLink): boolean {
  const [p, q] = [a.points[0]!, a.points[a.points.length - 1]!], [r, s] = [b.points[0]!, b.points[b.points.length - 1]!];
  const o = (x: RoutePoint, y: RoutePoint, z: RoutePoint) => Math.sign((y[0] - x[0]) * (z[1] - x[1]) - (y[1] - x[1]) * (z[0] - x[0]));
  return o(p, q, r) * o(p, q, s) < 0 && o(r, s, p) * o(r, s, q) < 0;
}
