import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkLayoutText, checkSheet, parseBusValue, parseInput, routeLayout, stringifyLayout } from '../src/index.js';
import { renderDrawio, renderPng, renderSvg } from '../src/render/index.js';

// "Bus" in docs/schema-layout.md: a set of links drawn as one trunk with one tap to each node at their ends.

const mesh = (extra = '') => `portograf: 1
groups: {g: {}}
nodes: {a: {group: g}, b: {group: g}, c: {group: g}, d: {group: g}, x: {group: g}}
links:
  - [a, b, {label: sync, class: sync}]
  - [a, c, {label: sync, class: sync}]
  - [a, d, {label: sync, class: sync}]
  - [b, c, {label: sync, class: sync}]
  - [b, d, {label: sync, class: sync}]
  - [c, d, {label: sync, class: sync}]
  - [x, a]
  - [x, d]
${extra}`;
const NODES = 'nodes: {x: 1 2-3, a: 3 1, b: 3 2, c: 3 3, d: 3 4}';
const layout = (bus: string, links = 'x~a: S N\n  x~d: S N', nodes = NODES) => `layout: 1\n${nodes}\nbuses:\n  mesh: ${bus}\nlinks:\n  ${links}\n`;
const check = (bus: string, links?: string, nodes?: string, input = mesh()) => checkLayoutText(parseInput(input), layout(bus, links, nodes));
const codes = (c: ReturnType<typeof check>) => c.errors.map(e => e.code);

describe('bus value syntax', () => {
  it('reads trunk, tap side, overrides, members and a label fraction', () => {
    expect(parseBusValue('h2 N class sync')).toEqual({ trunk: [{ axis: 'h', index: 2 }], side: 'N', taps: new Map(), members: { class: 'sync' } });
    expect(parseBusValue('h4 v6 S r3=N2 links a~b a~c @0.3')).toEqual({ trunk: [{ axis: 'h', index: 4 }, { axis: 'v', index: 6 }], side: 'S',
      taps: new Map([['r3', { side: 'N', position: 2 }]]), members: { links: ['a~b', 'a~c'] }, labelPosition: 0.3 });
    for (const bad of ['N class sync', 'h2 class sync', 'h2 N', 'h2 N class', 'h2 N class a b', 'h2 N links a~b', 'h2 N r3=X class sync', 'h2 N members sync', 'h2 N class sync @2', 7])
      expect(parseBusValue(bad), String(bad)).toHaveProperty('error');
  });
});

describe('bus check in cell space', () => {
  it('names no class that sets only text, in the trunk label and in the legend line', () => {
    const input = (text: string) => `portograf: 1
classes: {big: {title: {fontSize: 14}}}
groups: {g: {}}
nodes: {a: {group: g, class: ${text}lb}, b: {group: g, class: ${text}lb}, c: {group: g}}
links:
  - [a, c, {class: ${text}fab}]
  - [b, c, {class: ${text}fab}]
`;
    const labels = (text: string, selector: string) => {
      const c = checkLayoutText(parseInput(input(text)), `layout: 1\nnodes: {a: 3 1, b: 3 3, c: 1 2}\nbuses:\n  m: h2 N c=S ${selector}\nlinks: {}\n`);
      expect(c.errors).toEqual([]);
      return [c.resolved!.buses![0]!.short, c.resolved!.buses![0]!.legend];
    };
    const plain = labels('', 'class fab');
    expect(plain[0]).toBe('fab 2 × 1');
    expect(labels('big ', 'class fab')).toEqual(plain);
    // A text class as the selector names the members, not the bus.
    expect(labels('big ', 'class big')).toEqual(plain);
  });

  it('resolves members by class; member links are not under links and are not missing', () => {
    const c = check('h2 N class sync');
    expect(c.errors).toEqual([]);
    const bus = c.resolved!.buses![0]!;
    expect(bus.links).toEqual(['a~b', 'a~c', 'a~d', 'b~c', 'b~d', 'c~d']);
    expect(bus.taps.map(t => [t.owner.id, t.side])).toEqual([['a', 'N'], ['b', 'N'], ['c', 'N'], ['d', 'N']]);
    expect(bus.segments).toEqual([{ channel: { axis: 'h', index: 2 }, range: [1, 7] }]);
    expect(bus.label).toBe('sync mesh (4 nodes)');
    expect(bus.fullMesh).toBe(true);
    expect(c.resolved!.links.filter(l => l.bus).map(l => l.id)).toEqual(bus.links);
    expect(c.resolved!.links.find(l => l.id === 'a~b')!.route).toBeUndefined();
  });

  it('a bus over a set that is neither a full mesh nor complete bipartite is an error that names missing pairs', () => {
    // a~b b~c c~d: a path; its two sides {a, c} and {b, d} miss the pair a-d.
    const c = check('h2 N links a~b b~c c~d', 'x~a: S N\n  x~d: S N\n  a~c: S S\n  a~d: S S\n  b~d: S S');
    expect(c.errors.map(e => e.code)).toEqual(['bus-shape']);
    expect(c.errors[0]!.message).toContain('a-d');
    // A triangle with a pendant node is not bipartite: the missing pairs are those of the full mesh.
    const t = check('h2 N links a~b a~c b~c c~d', 'x~a: S N\n  x~d: S N\n  a~d: S S\n  b~d: S S');
    expect(t.errors.map(e => e.code)).toEqual(['bus-shape']);
    expect(t.errors[0]!.message).toMatch(/2 pairs .*a-d, b-d/);
  });

  it('measures a complete bipartite set and a star, and says so in the label', () => {
    const input = `portograf: 1
groups: {sp: {label: Spines}, lf: {}, hb: {}}
nodes:
  s1: {group: sp, class: router}
  s2: {group: sp, class: router}
  l1: {group: lf, class: router}
  l2: {group: lf, class: router}
  l3: {group: lf, class: router}
  h: {group: hb, class: hub}
links:
  - [s1, l1, {class: fab}]
  - [s1, l2, {class: fab}]
  - [s1, l3, {class: fab}]
  - [s2, l1, {class: fab}]
  - [s2, l2, {class: fab}]
  - [s2, l3, {class: fab}]
  - [h, s1, {label: wan}]
  - [h, s2, {label: wan}]
`;
    const c = checkLayoutText(parseInput(input), 'layout: 1\nnodes: {s1: 1 1, s2: 1 2, l1: 3 1, l2: 3 2, l3: 3 3, h: 1 4}\nbuses:\n  fabric: h2 S l1=N l2=N l3=N class fab\n  wan: h0 N links h~s1 h~s2\nlinks: {}\n');
    expect(c.errors.map(e => e.message)).toEqual([]);
    const [fabric, wan] = c.resolved!.buses!;
    expect(fabric!.shape).toEqual({ kind: 'bipartite', a: ['s1', 's2'], b: ['l1', 'l2', 'l3'] });
    // Both sides have class router, so each side is named by the group that holds it.
    expect(fabric!.label).toBe('fab: each of 2 (Spines) to each of 3 (lf)');
    expect(fabric!.fullMesh).toBe(false);
    expect(wan!.label).toBe('wan: each of 2 router to h');
    // The short labels on the trunks: counts only; the side names are in the legend line.
    expect([fabric!.short, wan!.short]).toEqual(['fab 2 × 3', 'wan 2 × 1']);
    expect([fabric!.legend, wan!.legend]).toEqual(['fab 2 × 3: each of 2 (Spines) to each of 3 (lf)', 'wan 2 × 1: each of 2 router to h']);
  });

  it('short label: one fixed form for each shape; no base, parallel links, and two buses with the same text', async () => {
    const { busShortLabel } = await import('../src/layout-file/bus.js');
    const input = parseInput('portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}, c: {group: g}}\nlinks:\n  - [a, b]\n  - [a, c]\n  - [b, c]\n  - [a, b]\n');
    const tri = input.links.slice(0, 3), mesh3 = { kind: 'mesh' as const, nodes: ['a', 'b', 'c'] };
    expect(busShortLabel(tri, mesh3, { links: [] })).toBe('mesh ×3');
    expect(busShortLabel(input.links, mesh3, { links: [] })).toBe('mesh ×3, 4 links');
    expect(busShortLabel(input.links.slice(0, 2), { kind: 'bipartite', a: ['a'], b: ['b', 'c'] }, { links: [] })).toBe('1 × 2');
    expect(busShortLabel(input.links.slice(0, 2), { kind: 'bipartite', a: ['a'], b: ['b', 'c'] }, { class: 'flow' })).toBe('flow 1 × 2');
    const two = checkLayoutText(parseInput('portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}, c: {group: g}, d: {group: g}, e: {group: g}, f: {group: g}}\nlinks:\n  - [a, b, {class: up}]\n  - [a, c, {class: up}]\n  - [d, e, {class: up}]\n  - [d, f, {class: up}]\n'),
      'layout: 1\nnodes: {a: 3 1, b: 3 2, c: 3 3, d: 6 1, e: 6 2, f: 6 3}\nbuses:\n  u1: h2 N links a~b a~c\n  u2: h5 N links d~e d~f\nlinks: {}\n');
    expect(two.errors.map(e => e.message)).toEqual([]);
    expect(two.resolved!.buses!.map(b => b.short)).toEqual(['up 1 × 2 (u1)', 'up 1 × 2 (u2)']);
  });

  it('a side is named by a class that only it has', async () => {
    const { busLabel } = await import('../src/layout-file/bus.js');
    const input = parseInput('portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g, class: lb}, b: {group: g, class: lb}, c: {group: g, class: client}}\nlinks:\n  - [a, c, {label: Anycast IP}]\n  - [b, c, {label: Anycast IP}]\n');
    expect(busLabel(input, input.links, { kind: 'bipartite', a: ['a', 'b'], b: ['c'] }, { links: [] })).toBe('Anycast IP: each of 2 lb to c');
  });

  it('writes the canonical form back, and reads it again to the same text', () => {
    const c = check('h2 N b=S class sync @0.3', 'x~a: S N\n  x~d: S N', 'nodes: {x: 1 2-3, a: 3 1, b: 1 1, c: 3 3, d: 3 4}');
    expect(c.errors).toEqual([]);
    const text = stringifyLayout(c.resolved!);
    expect(text).toContain('buses:\n  mesh: h2 N b=S class sync @0.3\nlinks:\n  x~a: S N\n  x~d: S N\n');
    expect(stringifyLayout(checkLayoutText(parseInput(mesh()), text).resolved!)).toBe(text);
    expect(stringifyLayout(check('h2 N links a~b a~c a~d b~c b~d c~d').resolved!)).toContain('mesh: h2 N links a~b a~c a~d b~c b~d c~d');
  });

  it('errors that name what to change', () => {
    const cases: [string, string, string?, string?][] = [
      ['h2 N class nosuch', 'bus-member'],
      ['h2 N links a~b zz~yy', 'bus-member'],
      ['h2 N links a~b', 'bus-syntax'],
      ['h2 N links a~b a~b', 'bus-member'],
      ['h9 N class sync', 'bus-trunk'],
      ['h2 h3 N class sync', 'bus-trunk'],
      ['h2 v1 N class sync', 'bus-trunk'],
      ['h2 W class sync', 'bus-tap'],
      ['h2 N z=S class sync', 'bus-tap'],
      ['h1 N class sync', 'bus-blocked', undefined, 'nodes: {x: 2 2-3, a: 3 1, b: 3 2, c: 3 3, d: 3 4}'],
      ['h2 N class sync', 'bus-blocked', 'x~a: auto\n  x~d: auto', 'nodes: {x: 2-3 5, a: 3 1, b: 3 2, c: 3 3, d: 3 6}'],
    ];
    for (const [bus, code, links, nodes] of cases) {
      const c = check(bus, links, nodes);
      expect(codes(c), bus).toContain(code);
      expect(c.errors.find(e => e.code === code)!.message.length, bus).toBeGreaterThan(30);
    }
    // A member link that is also under links.
    expect(codes(check('h2 N class sync', 'x~a: S N\n  x~d: S N\n  a~b: S N h2'))).toEqual(['bus-member']);
    // A bus id that is a node id.
    expect(codes(checkLayoutText(parseInput(mesh()), layout('h2 N class sync').replace('  mesh:', '  x:')))).toEqual(['bus-id']);
    // A member link that ends at a group.
    const grouped = mesh().replace('  - [x, d]', '  - [x, d]\n  - [x, g, {class: sync}]');
    expect(codes(check('h2 N class sync', 'x~a: S N\n  x~d: S N', undefined, grouped))).toContain('bus-member');
  });

  it('a bus taps the declared port that its member links name; another link may end on that port too', () => {
    const input = parseInput(`portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g, ports: [p]}, b: {group: g}, c: {group: g}}\nlinks:\n  - [a.p, b, {class: s}]\n  - [a.p, c, {class: s}]\n  - [a.p, c]\n`);
    const c = checkLayoutText(input, 'layout: 1\nnodes: {a: 1 1, b: 1 2, c: 1 3}\nports: {a: S p}\nbuses:\n  m: h1 S links a.p~b a.p~c\nlinks:\n  a.p~c@2: P S\n');
    expect(c.errors).toEqual([]);
    const tap = c.resolved!.buses![0]!.taps.find(t => t.owner.id === 'a')!;
    expect(tap).toMatchObject({ point: 'a.p#1', side: 'S', placed: true });
    expect(stringifyLayout(c.resolved!)).toContain('  m: h1 S links a.p~b a.p~c\n');
    // The side of a port tap comes from the port list, so an override is an error.
    const override = checkLayoutText(input, 'layout: 1\nnodes: {a: 1 1, b: 1 2, c: 1 3}\nports: {a: S p}\nbuses:\n  m: h1 S a=N links a.p~b a.p~c\nlinks:\n  a.p~c@2: P S\n');
    expect(codes(override)).toEqual(['bus-tap']);
    expect(override.errors[0]!.message).toContain('ports.a');
  });
  it('member links that meet a node at two ports, or at a port and without one, are an error', () => {
    const input = parseInput(`portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g, ports: [p, q]}, b: {group: g}, c: {group: g}}\nlinks:\n  - [a.p, b, {class: s}]\n  - [a.q, c, {class: s}]\n  - [b, c, {class: s}]\n`);
    const c = checkLayoutText(input, 'layout: 1\nnodes: {a: 1 1, b: 1 2, c: 1 3}\nports: {a: S p q}\nbuses:\n  m: h1 S class s\nlinks: {}\n');
    expect(codes(c)).toEqual(['bus-tap']);
    expect(c.errors[0]!.message).toContain('2 ports (a.p, a.q)');
  });
});

describe('bus route and picture', () => {
  it('one trunk in one lane, one tap point on each node side, taps meet the trunk', async () => {
    const input = parseInput(mesh());
    const r = await routeLayout(input, check('h2 N class sync').resolved!);
    expect(r.errors).toEqual([]);
    expect(r.routes.links.map(l => l.id)).toEqual(['x~a', 'x~d']);
    const bus = r.routes.buses![0]!;
    expect(bus.trunk).toHaveLength(1);
    const [[x0, y], [x1, y1]] = bus.trunk[0]!;
    expect(y1).toBe(y);
    expect(bus.taps.map(t => t.node)).toEqual(['a', 'b', 'c', 'd']);
    for (const t of bus.taps) {
      const box = r.geometry.nodes.find(n => n.id === t.node)!.box;
      expect(t.from[1]).toBeCloseTo(box.y);
      expect(t.to).toEqual([t.from[0], y]);
      expect(t.from[0] >= x0 && t.from[0] <= x1).toBe(true);
    }
    // A node with a tap is as narrow as a node with one link: six member links give one point on b.
    const plain = await routeLayout(input, checkLayoutText(input, 'layout: 1\n' + NODES + '\nlinks:\n  x~a: S N\n  x~d: S N\n  a~b: N N\n  a~c: N N\n  a~d: N N\n  b~c: N N\n  b~d: N N\n  c~d: N N\n').resolved!);
    const width = (rr: typeof r, id: string) => rr.geometry.nodes.find(n => n.id === id)!.box.w;
    expect(width(r, 'b')).toBeLessThanOrEqual(width(plain, 'b'));
    expect(r.channelLanes.h2!.middle).toBeLessThan(plain.channelLanes.h2!.middle);
  });

  it('a trunk with a turn: two pieces that meet at the corner', async () => {
    const input = parseInput(mesh());
    const c = check('h2 v4 N d=W class sync', 'x~a: S N\n  x~d: E W', 'nodes: {x: 1 2-3, a: 3 1, b: 3 2, c: 3 3, d: 1 5}');
    expect(c.errors).toEqual([]);
    const r = await routeLayout(input, c.resolved!);
    expect(r.errors).toEqual([]);
    const [h, v] = r.routes.buses![0]!.trunk;
    expect(h![1][0]).toBeCloseTo(v![0][0]);
    expect(v![1][1]).toBeCloseTo(h![0][1]);
  });

  it('check: info counts buses, member links are drawn, a link across the bus label is a collision on the bus', async () => {
    const input = parseInput(mesh());
    // The short label (sync mesh ×4) is clear at @0.5; at @0.15 it sits on the line of x~a.
    expect((await checkSheet(input, layout('h2 N class sync @0.5'))).defects).toEqual([]);
    const r = await checkSheet(input, layout('h2 N class sync @0.15'));
    expect(r.info).toMatchObject({ bus: 1, busLinks: 6, channel: 2, auto: 0, undrawn: 0 });
    const hit = r.defects.find(d => d.code === 'label-collision' && d.ids.join() === 'mesh,x~a');
    expect(hit?.hint).toContain('buses.mesh');
  });

  it('renders the bus in SVG, PNG and drawio, and drawio keeps the member link ids', async () => {
    const input = parseInput(mesh());
    const r = await routeLayout(input, check('h2 N class sync').resolved!);
    const svg = renderSvg(input, r.geometry, r.routes);
    expect(svg).toMatch(/<g id="mesh" class="bus sync" data-kind="bus" data-links="a~b a~c a~d b~c b~d c~d">/);
    expect(svg).toContain('<title>sync mesh (4 nodes)</title>');
    expect(svg).toContain('>sync mesh ×4</tspan>');
    expect(svg).toContain('sync mesh ×4: a link between each two of the 4 nodes');
    expect(svg).not.toContain('id="a~b"');
    const drawio = renderDrawio(input, r.geometry, r.routes);
    expect(drawio).toMatch(/<UserObject id="mesh" label="" links="a~b a~c a~d b~c b~d c~d"/);
    expect(drawio).toContain('<object id="pg:bus:mesh:caption" label="sync mesh ×4" tooltip="sync mesh (4 nodes)">');
    expect(drawio).toContain('id="pg:legend:bus:mesh:label" value="sync mesh ×4: a link between each two of the 4 nodes"');
    for (const n of ['a', 'b', 'c', 'd']) expect(drawio).toContain(`id="pg:bus:mesh:tap:${n}"`);
    expect(renderPng(input, r.geometry, r.routes).length).toBeGreaterThan(100);
  });
});

const dir = mkdtempSync(join(tmpdir(), 'portograf-bus-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
it('the check CLI info line counts buses and their links', () => {
  const i = join(dir, 'input.yaml'), l = join(dir, 'layout.yaml');
  writeFileSync(i, mesh());
  writeFileSync(l, layout('h2 N class sync @0.1'));
  const r = spawnSync(process.execPath, ['bin/portograph.mjs', 'check', i, '--layout', l], { encoding: 'utf8' });
  expect(r.stdout).toMatch(/\| channel 2 \| auto 0 \| corner 0 \| bus 1 \(6 links\)$/m);
});
