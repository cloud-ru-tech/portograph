import { describe, expect, it } from 'vitest';
import { checkLayoutText, checkPicture, checkSheet, parseInput, routeLayout } from '../src/index.js';
import { formatDefect } from '../src/check/diagnostics.js';

const inputText = `portograf: 1
groups: {parent: {}, g: {parent: parent}, h: {parent: parent}}
nodes: {a: {group: g, ports: [p]}, b: {group: g}, c: {group: h}, d: {group: h}}
links: [[a.p, b, {id: ab}], [c, d, {id: cd}]]
`;
const layoutText = `layout: 1
nodes: {a: 1 1, b: 1 2, c: 3 1, d: 3 2}
ports: {a: E p}
links: {ab: P W direct, cd: E W}
`;
async function picture(source = inputText, text = layoutText) {
  const input = parseInput(source), checked = checkLayoutText(input, text);
  expect(checked.errors).toEqual([]);
  const layout = checked.resolved!;
  const routed = await routeLayout(input, layout);
  const check = () => checkPicture(input, layout, routed);
  expect(check().defects).toEqual([]);
  return { input, layout, routed, check };
}

describe('checks on the final picture', () => {
  // Cell validation rejects overlapping cells and uncontained members before routing.
  // Perturb a passing picture to exercise the independent pixel-space checks.
  it.each([0, -5, 3.99, 4])('compares the shortest node box gap with 4 px (gap %s)', async gap => {
    const { routed, check } = await picture();
    const [a, b] = routed.geometry.nodes;
    b!.box.x = a!.box.x + a!.box.w + gap;
    const hit = check().defects.find(d => d.code === 'node-overlap');
    if (gap < 4) expect(hit).toMatchObject({ ids: ['a', 'b'], location: 'cell 1 2' });
    else expect(hit).toBeUndefined();
  });
  it('checks nodes, child groups and non-nested frames in the same picture', async () => {
    const { routed, check } = await picture();
    const [, g, h] = routed.geometry.groups;
    h!.box = { ...g!.box, x: -1 };
    const ds = check().defects;
    for (const [code, ids] of [['node-containment', ['c', 'h']], ['group-containment', ['h', 'parent']], ['group-overlap', ['g', 'h']]] as const) {
      expect(ds).toContainEqual(expect.objectContaining({ code, ids }));
    }
    expect(ds.filter(d => d.code === 'group-overlap')).toHaveLength(1);
  });
  it('checks the allocated point on the correct node and side even for a single named port', async () => {
    const { routed, check } = await picture();
    const [ab, cd] = routed.routes.links;
    ab!.points[0]![1] += 2; // still on the right side, at the wrong port point
    cd!.toSide = 'S';
    const ds = check().defects.filter(d => d.code === 'route-attachment');
    expect(ds).toHaveLength(2);
    expect(ds[0]).toMatchObject({ ids: ['ab', 'a', 'a.p#1'], location: 'cell 1 1' });
    expect(ds[1]!.message).toMatch(/to end.*side W/);
  });
  it('checks the allocated point on a group frame', async () => {
    const { routed, check } = await picture(inputText.replace('[a.p, b', '[g, c'), layoutText.replace('ab: P W direct', 'ab: S W'));
    routed.routes.links[0]!.points[0]![0] += 1;
    expect(check().defects).toContainEqual(expect.objectContaining({ code: 'route-attachment', ids: ['ab', 'g', 'ab:from'] }));
  });
  it('checks an auto pin independently of its returned route', async () => {
    const { routed, check } = await picture(inputText, layoutText.replace('ab: P W direct', 'ab: auto'));
    routed.routes.links[0]!.points[0]![1] += 1;
    expect(check().defects.some(d => d.code === 'route-attachment')).toBe(true);
  });
  it('keeps derived IDs and the remaining collisions after a missing route', async () => {
    const source = inputText.replace('[c, d, {id: cd}]', '[c, d], [c, d]');
    const { routed, check } = await picture(source, layoutText.replace('cd: E W', 'c~d: E W direct, c~d@2: E W direct'));
    routed.routes.links.splice(1, 1);
    const group = routed.geometry.groups[2]!, [p, q] = routed.routes.links[1]!.points;
    group.label.box = { x: (p![0] + q![0]) / 2 - 3, y: (p![1] + q![1]) / 2 - 3, w: 6, h: 6 };
    const ds = check().defects;
    expect(ds).toContainEqual(expect.objectContaining({ code: 'link-missing', ids: ['c~d', 'c', 'd'] }));
    expect(ds).toContainEqual(expect.objectContaining({ code: 'label-collision', ids: ['h', 'c~d@2'] }));
  });
  it.each(['direct', 'channel', 'auto'])('checks a %s segment that touches a foreign node boundary', async mode => {
    const { routed, check } = await picture(inputText, layoutText.replace('ab: P W direct', 'ab: ' + ({ direct: 'P W direct', channel: 'P W', auto: 'auto' }[mode])));
    const point = routed.routes.links[0]!.points[0]!, foreign = routed.geometry.nodes[2]!;
    foreign.box = { x: point[0] + 3, y: point[1], w: 5, h: 5 };
    const code = mode === 'direct' ? 'direct-through-node' : 'route-through-node';
    expect(check().defects).toContainEqual(expect.objectContaining({ code, ids: ['ab', 'c'] }));
  });
  it('includes the router interior hit once, with both the link and the node ID', async () => {
    const input = parseInput('portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}, c: {group: g}}\nlinks: [[a,c]]');
    const r = await checkSheet(input, 'layout: 1\nnodes: {a: 1 1, b: 2 2, c: 3 3}\nlinks: {a~c: S N direct}');
    const hits = r.defects.filter(d => d.code === 'direct-through-node');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ ids: ['a~c', 'b'], location: 'cell 2 2' });
  });
  it('reports a segment along a frame and permits a perpendicular crossing', async () => {
    const { routed, check } = await picture();
    const g = routed.geometry.groups[1]!, r = routed.routes.links[0]!;
    const { x, y } = g.box;
    r.points = [[x + 4, y - 5], [x + 4, y + 5]];
    expect(check().defects.some(d => d.code === 'frame-line-overlap')).toBe(false);
    r.points = [[x + 4, y], [x + 10, y]];
    expect(check().defects).toContainEqual(expect.objectContaining({ code: 'frame-line-overlap', ids: ['ab', 'g'] }));
  });
  it.each([false, true])('detects collinear diagonal overlap with fallback=%s', async fallback => {
    const { routed, check } = await picture();
    const [ab, cd] = routed.routes.links;
    ab!.points = [[10, 10], [60, 60]];
    cd!.fallback = fallback;
    cd!.points = [[50, 50], [20, 20]];
    expect(check().defects).toContainEqual(expect.objectContaining({ code: fallback ? 'fallback-overlap' : 'route-overlap', ids: ['ab', 'cd'] }));
  });
  it('counts a crossing of two direct links without a defect', async () => {
    const input = parseInput(inputText.replace('group: h','group: g').replace('group: h','group: g').replace('[a.p, b','[a, d').replace('[c, d','[c, b'));
    const r = await checkSheet(input, layoutText.replace('cd: E W', 'cd: N S direct').replace('ab: P W direct', 'ab: S N direct'));
    expect(r.defects).toEqual([]);
    expect(r.info).toMatchObject({ crossings: 1, bends: 0, direct: 2, channel: 0, auto: 0 });
  });
  it('checks node, port, link and group labels against each other and links', async () => {
    const { routed, check } = await picture(inputText.replace('id: ab','id: ab, label: Sync'));
    const ab = routed.routes.links[0]!, cd = routed.routes.links[1]!;
    const a = routed.geometry.nodes[0]!, h = routed.geometry.groups[2]!;
    const p = ab.points[0]!, q = ab.points.at(-1)!;
    // Put the title and node text inside the port pill; put a foreign link through the pill and the link label.
    a.label.box = { x: p[0] - 6, y: p[1] - 2, w: 4, h: 4 };
    h.label.box = { ...a.label.box };
    cd.points = [[p[0] - 5, p[1]], [q[0], q[1]]];
    const hits = check().defects.filter(d => d.code === 'label-collision');
    for (const ids of [['a.p#1','a'], ['h','a'], ['a.p#1','h'], ['ab','cd'], ['h','cd']]) {
      expect(hits.some(h => ids.every(id => h.ids.includes(id))), ids.join(' ')).toBe(true);
    }
    expect(hits.some(h => h.ids[0] === 'ab' && h.ids[1] === 'ab')).toBe(false);
  });
  it('keeps the router diagnostic for two links that split a shared named port', async () => {
    const { routed, check } = await picture(inputText.replace('[c, d', '[a.p, d'), layoutText.replace('cd: E W', 'cd: P W direct'));
    const cd = routed.routes.links[1]!, point = cd.points[0]!;
    cd.points[0] = [point[0], point[1] + 1];
    // Inject the router diagnostic at its output boundary, alongside the defective final polyline.
    routed.errors.push({ code: 'port-identity', severity: 'error', link: 'cd', links: ['cd', 'ab'], ids: ['cd', 'ab', 'a.p#1'],
      message: 'A shared port split.' });
    expect(check().defects.some(d => d.code === 'route-attachment')).toBe(false);
    const d = check().defects.find(d => d.code === 'port-identity')!;
    expect(d.ids).toEqual(['cd', 'ab', 'a.p#1']);
    expect(formatDefect(d)).toContain('links.cd or links.ab');
  });
  it('continues after a real fallback timeout', async () => {
    const input = parseInput(inputText), text = layoutText.replace('cd: E W', 'cd: auto');
    expect((await checkSheet(input, text)).defects).toEqual([]);
    const r = await checkSheet(input, text, { fallbackTimeoutMs: 1 });
    expect(r.defects.map(d => d.code)).toEqual(['fallback-timeout']);
    expect(r.info).toMatchObject({ direct: 1, auto: 1 });
  });
});

it('includes fallback failures and checks the remaining picture', async () => {
  const { input, layout } = await picture(inputText, layoutText.replace('cd: E W', 'cd: auto'));
  const noPin = await routeLayout(input, { ...layout, nodes: layout.nodes.filter(n => n.id !== 'd') });
  expect(checkPicture(input, layout, noPin).defects).toContainEqual(expect.objectContaining({ code: 'fallback-end', ids: ['cd', 'd'] }));
  const failed = await routeLayout(input, layout, { fallbackTimeoutMs: 0 });
  const report = checkPicture(input, layout, failed);
  expect(report.defects.map(d => d.code)).toEqual(['fallback-failed']);
});

it('preserves a point-capacity error from the channel router', async () => {
  const targets = Array.from({ length: 6 }, (_, i) => 'y' + i);
  const input = parseInput(`portograf: 1
groups: {g: {}, h: {}}
nodes: {a: {group: g}, x: {group: h}, ${targets.map(y => y + ': {group: h}').join(', ')}}
links: [${targets.map(y => '[a, ' + y + ']').join(', ')}, [g, x, {id: m0}], [g, x, {id: m1}]]
`);
  const text = `layout: 1
nodes: {a: 1 1, x: 7 2, ${targets.map((y, i) => y + ': ' + (i + 1) + ' 3').join(', ')}}
links: {${targets.map(y => 'a~' + y + ': E W').join(', ')}, m0: E N, m1: E N}
`;
  expect((await checkSheet(input, text)).defects.some(d => d.code === 'point-capacity')).toBe(false);
  expect((await checkSheet(input, text, { style: { laneGap: 40 } })).defects).toContainEqual(expect.objectContaining({
    code: 'point-capacity', message: expect.stringMatching(/group g has 2 attachment points/),
  }));
});

it('counts a transverse intersection at a bend once and excludes a touch at that bend', async () => {
  const { routed, check } = await picture();
  const [ab, cd] = routed.routes.links;
  ab!.points = [[10, 20], [20, 20], [20, 10]];
  cd!.points = [[10, 10], [30, 30]];
  expect(check().info).toMatchObject({ bends: 1, crossings: 1 });
  cd!.points = [[10, 30], [30, 10]];
  expect(check().info).toMatchObject({ bends: 1, crossings: 0 });
});

it('permits the shared stub at a named port', async () => {
  const source = inputText.replace('[c, d', '[a.p, d');
  const { routed, check } = await picture(source, layoutText.replace('cd: E W', 'cd: P W direct'));
  const [ab, cd] = routed.routes.links, p = ab!.points[0]!;
  ab!.points = [p, [p[0] + 8, p[1]], [p[0] + 8, p[1] + 20]];
  cd!.points = [p, [p[0] + 8, p[1]], [p[0] + 8, p[1] - 20]];
  expect(check().info?.crossings).toBe(0);
  expect(check().defects.some(d => d.code === 'route-overlap')).toBe(false);
});

it('merges the router and picture findings for a real fallback overlap', async () => {
  const pairs = ['a~d', 'a~e', 'a~f', 'b~d', 'b~e', 'b~f', 'c~d', 'c~e', 'c~f'];
  const input = parseInput(`portograf: 1
groups: {g: {}}
nodes: {${[...'abcdef'].map(id => id + ': {group: g}').join(', ')}}
links: [${pairs.map(pair => '[' + pair.replace('~', ', ') + ']').join(', ')}]
`);
  const text = `layout: 1
nodes: {a: 1 1, b: 1 2, c: 1 3, d: 2 1, e: 2 2, f: 2 3}
links: {${pairs.map(id => id + ': S N').join(', ')}}
`;
  expect((await checkSheet(input, text)).defects.some(d => d.code === 'fallback-overlap')).toBe(false);
  const { defects } = await checkSheet(input, text.replace('c~d: S N', 'c~d: auto'));
  const hits = defects.filter(d => d.code === 'fallback-overlap' && d.ids.includes('a~f') && d.ids.includes('c~d'));
  expect(hits).toHaveLength(1);
  expect(hits[0]!.location).toContain('h1');
});

it('accepts a fractional-pixel named auto pin offset and detects movement past half a pixel', async () => {
  const { routed, check } = await picture(inputText, layoutText.replace('ab: P W direct', 'ab: auto'));
  const ab = routed.routes.links[0]!, p = ab.points[0]!;
  const axis = ab.fromSide === 'E' || ab.fromSide === 'W' ? 1 : 0;
  const original = p[axis];
  p[axis] = original + 0.49;
  expect(check().defects.some(d => d.code === 'route-attachment')).toBe(false);
  p[axis] = original + 0.51;
  expect(check().defects).toContainEqual(expect.objectContaining({ code: 'route-attachment', ids: ['ab', 'a', 'a.p#1'] }));
});

it('names auto in the repair hint when a missing fallback has no router diagnostic', async () => {
  const { routed, check } = await picture(inputText, layoutText.replace('cd: E W', 'cd: auto'));
  routed.routes.links.pop();
  const r = check();
  expect(r.defects).toContainEqual(expect.objectContaining({ code: 'link-missing', hint: expect.stringContaining('Replace auto in links.cd') }));
  expect(r.info?.undrawn).toBe(1);
});
