import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkLayoutText, checkPicture, computeGeometry, parseInput, routeLayout, stringifyLayout } from '../src/index.js';
import type { InputDocument } from '../src/index.js';

const passage = readFileSync('test/fixtures/group-ports/frame-passage.yaml', 'utf8');
const layout = `layout: 1
nodes: {source: 1 1, sink: 1 2}
ports: {source: E out, core: W uplink, sink: W in}
links: {source.out~core.uplink: P P, core.uplink~sink.in: P P}
`;

async function draw(doc: InputDocument, text: string, refusal?: string) {
  const { errors, resolved } = checkLayoutText(doc, text);
  expect(errors).toEqual([]);
  const result = await routeLayout(doc, resolved!);
  expect(result.errors.map(e => e.code)).toEqual(refusal ? [refusal] : []);
  expect(checkPicture(doc, resolved!, result).defects.map(d => d.code)).toEqual(refusal ? [refusal] : []);
  expect(result.routes.ports).toEqual(result.geometry.ports);
  expect(computeGeometry(doc, resolved!, { channelLanes: result.channelLanes })).toEqual(result.geometry);
  return result;
}

describe('hand routes on a group frame', () => {
  it.each(['', ' direct'])('joins both faces at one compact centre%s', async mode => {
    const { geometry, routes } = await draw(parseInput(passage), layout.replaceAll('P P', 'P P' + mode));
    const core = geometry.groups.find(g => g.id === 'core')!;
    expect(core.portPills?.['core.uplink#1']).toEqual({ width: 37, height: 13 });
    const [a, b] = routes.links;
    expect(a!.points).toHaveLength(2);
    expect(b!.points).toHaveLength(2);
    expect(a!.points[1]).toEqual(b!.points[0]);
    expect(a!.points[0]![0]).toBeLessThan(core.box.x);
    expect(b!.points[1]![0]).toBeGreaterThan(core.box.x);
    expect(routes.ports).toContainEqual({ id: 'core.uplink#1', group: 'core', side: 'W', at: [core.box.x, a!.points[1]![1]] });
    expect(routes.ports![0]).toHaveProperty('node', 'source');
  });

  it.each([[1, 4], [3, 3]])('orders a %i + %i fan independently on each face', async (outside, inside) => {
    const nodes: Record<string, { group: string }> = {}, cells: Record<string, string> = {}, routes: Record<string, string> = {};
    const links: string[][] = [];
    for (const [prefix, count] of [['feed', outside], ['leaf', inside]] as const) {
      for (let i = 1; i <= count; i++) {
        const name = prefix + i, outer = prefix === 'feed';
        nodes[name] = { group: outer ? 'field' : 'core' };
        cells[name] = outer ? (outside === 1 ? '2 1' : i + ' 1') : i + ' 2';
        const ends = outer ? [name, 'core.uplink'] : ['core.uplink', name];
        links.push(ends);
        routes[ends.join('~')] = outer ? 'E P' : 'P W';
      }
    }
    const doc = parseInput(JSON.stringify({ portograph: 3, groups: { field: {}, core: { ports: ['uplink'] } }, nodes, links }));
    const text = JSON.stringify({ layout: 1, nodes: cells, ports: { core: 'W uplink' }, links: routes });
    const first = await draw(doc, text);
    const { geometry, routes: { links: wires } } = first;
    const [x, y] = geometry.ports![0]!.at;
    expect(geometry.groups[1]!.portPills?.['core.uplink#1']?.height).toBe(inside * 10);
    for (const [face, sign] of [[wires.slice(0, outside), -1], [wires.slice(outside), 1]] as const) {
      for (const [i, wire] of face.entries()) {
        const [start, lead] = sign < 0 ? [...wire.points].reverse() : wire.points;
        expect(start).toEqual([x, y]);
        expect(sign * (lead![0] - x)).toBeGreaterThanOrEqual(18.5);
        expect(lead![1]).toBe(y + (i - (face.length - 1) / 2) * 10);
      }
    }
    const reverse = <T>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).reverse());
    const again = await draw({ ...doc, groups: reverse(doc.groups), nodes: reverse(doc.nodes), links: [...doc.links].reverse() }, text);
    expect(again.routes.links.reverse()).toEqual(wires);
    expect(again.geometry.ports).toEqual(geometry.ports);
  });

  it('adds facing half-depths between nested lines at a shared cell edge', async () => {
    const doc = parseInput('portograph: 3\ngroups: {campus: {ports: [backbone]}, zone: {parent: campus, ports: [ingress, idle]}}\nnodes: {unit: {group: zone}}\nlinks: [[campus.backbone, zone.ingress], [zone.ingress, unit]]');
    const { geometry, routes } = await draw(doc, 'layout: 1\nnodes: {unit: 1 1}\nports: {campus: W backbone, zone: W ingress idle}\nlinks: {campus.backbone~zone.ingress: P P, zone.ingress~unit: P W}');
    const [a, b] = geometry.groups;
    expect(b!.box.x - a!.box.x).toBe(27 + 20 + 21);
    expect(routes.links[0]!.points[1]![0]).toBe(a!.box.x + 27 + 10);
    expect(routes.links[1]!.points[1]![0]).toBeGreaterThan(b!.box.x + 21);
  });

  it('keeps the middle lane clear of both neighbours', async () => {
    const doc = parseInput('portograph: 3\ngroups: {west: {ports: [send]}, east: {ports: [receive, idle]}}\nnodes: {one: {group: west}, two: {group: east}}\nlinks: [[one, west.send], [west.send, east.receive], [east.receive, two]]');
    const { geometry, routes } = await draw(doc, 'layout: 1\nnodes: {one: 1 1, two: 1 2}\nports: {west: E send, east: W receive idle}\nlinks: {one~west.send: E P, west.send~east.receive: P P, east.receive~two: P W}');
    const middle = geometry.channels.find(c => c.name === 'v1')!;
    const [a, b] = middle.frames;
    expect(middle.laneRegion).toEqual({ start: a!.at + 15, end: b!.at - 21.5 });
    expect(routes.links[1]!.points[1]![0]).toBe(a!.at + 25);
  });

  it('takes the largest half-depth once on coincident lines', async () => {
    const doc = parseInput('portograph: 3\ngroups: {first: {ports: [short]}, second: {ports: [longer-name]}}\nnodes: {a: {group: first}, b: {group: second}}\nlinks: [[first.short, a], [second.longer-name, b]]');
    const { geometry } = await draw(doc, 'layout: 1\nnodes: {a: 1 1, b: 2 1}\ngroups: {second: W=first}\nports: {first: W short, second: W longer-name}\nlinks: {first.short~a: P W, second.longer-name~b: P W}');
    expect(geometry.groups.map(g => g.box.x)).toEqual([45.5, 45.5]);
  });

  it('keeps the title clear of both the turned box and the inner lane', async () => {
    const doc = parseInput('portograph: 3\ngroups: {field: {}, core: {label: North garden, ports: [uplink]}}\nnodes: {source: {group: field}, sink: {group: core}}\nlinks: [[source, core.uplink], [core.uplink, sink]]');
    const { geometry, routes } = await draw(doc, 'layout: 1\nnodes: {source: 1 1, sink: 2 1}\nports: {core: N uplink}\nlinks: {source~core.uplink: S P, core.uplink~sink: P N}');
    const title = geometry.groups[1]!.label.box, [x, y] = geometry.ports![0]!.at;
    expect(x - 6.5).toBeGreaterThan(title.x + title.w);
    expect(title.y).toBeGreaterThan(y + 18.5);
    expect(routes.links[1]!.points[1]![1]).toBeGreaterThan(title.y + title.h);
  });

  it('keeps bare ends after a fixed slot and idle slots apart across gaps', async () => {
    const doc = parseInput('portograph: 3\ngroups: {field: {}, core: {ports: [uplink]}}\nnodes: {src: {group: field, ports: [alpha, beta]}, unit: {group: core}}\nlinks: [[src.alpha, core.uplink], [src.beta, core], [core.uplink, unit]]');
    const { routes } = await draw(doc, 'layout: 1\nnodes: {src: 1 1, unit: 1 2}\nports: {src: E alpha beta, core: W uplink}\nlinks: {src.alpha~core.uplink: P P, src.beta~core: P W, core.uplink~unit: P W}');
    expect(routes.links[1]!.points.at(-1)![1] - routes.ports!.at(-1)!.at[1]).toBeGreaterThanOrEqual(19);
    const idle = parseInput('portograph: 3\ngroups: {core: {ports: [copper, fiber, reserved]}}\nnodes: {unit: {group: core}}\nlinks: []');
    const result = await draw(idle, 'layout: 1\nnodes: {unit: 1 1}\nports: {core: W copper - fiber E reserved}\nlinks: {}');
    const [a, b] = result.routes.ports!;
    expect(b!.at[1] - a!.at[1]).toBeGreaterThanOrEqual(38);
    expect(result.routes.ports).toHaveLength(3);
  });

  it('grows one whole track for an idle slot and names the side when a centred title takes it', async () => {
    const doc = parseInput('portograph: 3\ngroups: {core: {label: Core, ports: [reserve]}}\nnodes: {unit: {group: core}}\nlinks: []');
    const text = 'layout: 1\nnodes: {unit: 1 1-8 fill}\nports: {core: N reserve}\nlinks: {}';
    const ok = await draw(doc, text);
    expect(ok.geometry.cols.some(t => t.size >= 19)).toBe(true);
    const bad = await draw(doc, text + '\ngroups: {core: top centre}', 'point-capacity');
    expect(bad.errors[0]!.message).toMatch(/core.*N|N.*core/);
    expect(bad.errors[0]!.links).toEqual([]);
  });

  it('aligns inward W to W, including two targets', async () => {
    const doc = parseInput('portograph: 3\ngroups: {core: {ports: [one, two]}}\nnodes: {a: {group: core, ports: [in]}, b: {group: core, ports: [in]}}\nlinks: [[core.one, a.in], [core.two, b.in]]');
    const text = 'layout: 1\nnodes: {a: 1 1, b: 3 1}\nports: {core: W align one two, a: W in, b: W in}\nlinks: {core.one~a.in: P P, core.two~b.in: P P}';
    expect((await draw(doc, text)).routes.links.map(r => r.points.length)).toEqual([2, 2]);
    expect(checkLayoutText(doc, text.replace('a: W in', 'a: W align in')).errors[0]!.code).toBe('port-align');
  });

  it.each([['W', 'one two three four'], ['N', 'one']])('rejects align off track or under the title on %s', async (side, names) => {
    const doc = parseInput(`portograph: 3\ngroups: {core: {label: North garden, ports: [${names.split(' ').join(', ')}]}}\nnodes: {unit: {group: core, ports: [in]}}\nlinks: [[core.one, unit.in]]`);
    const result = await draw(doc, `layout: 1\nnodes: {unit: 1 1}\ngroups: {core: top centre}\nports: {core: ${side} align ${names}, unit: ${side} in}\nlinks: {core.one~unit.in: P P}`, 'port-align');
    expect(result.errors[0]!.message).toContain('side ' + side + ' of core');
  });

  it('routes a self-link via a named channel and refuses a missing loop', async () => {
    const doc = parseInput('portograph: 3\ngroups: {core: {ports: [loop]}}\nnodes: {}\nlinks: [[core.loop, core.loop]]');
    const text = 'layout: 1\nnodes: {}\ngroups: {core: 1 1}\nports: {core: W loop}\nlinks: {core.loop~core.loop: P P h1}';
    const result = await draw(doc, text);
    const points = result.routes.links[0]!.points;
    expect(points[0]).toEqual(points.at(-1));
    expect(points.length).toBeGreaterThanOrEqual(6);
    expect(points.slice(1, -1).every(([x]) => x > points[0]![0])).toBe(true);
    expect(stringifyLayout(checkLayoutText(doc, text).resolved!)).toContain('P P h1');
    for (const form of ['', ' direct']) expect(checkLayoutText(doc, text.replace(' h1', form)).errors[0]?.message).toMatch(/self-link.*channel/);
  });

  it('takes the inner and outer corner at a frame', async () => {
    const doc = parseInput('portograph: 3\ngroups: {field: {}, core: {ports: [uplink]}}\nnodes: {source: {group: field}, sink: {group: core}}\nlinks: [[source, core.uplink], [core.uplink, sink]]');
    const text = 'layout: 1\nnodes: {source: 1 1, sink: 4 2}\ngroups: {core: 2-4 2}\nports: {core: W uplink}\nlinks: {source~core.uplink: S P corner, core.uplink~sink: P N corner}';
    const result = await draw(doc, text);
    expect(result.routes.links.map(r => r.points.length)).toEqual([3, 3]);
  });

  it('keeps links between ports of the same frame inside', async () => {
    const doc = parseInput('portograph: 3\ngroups: {core: {ports: [input, output]}}\nnodes: {}\nlinks: [[core.input, core.output]]');
    const text = 'layout: 1\nnodes: {}\ngroups: {core: 1 1}\nports: {core: W input output}\nlinks: {core.input~core.output: P P}';
    const result = await draw(doc, text);
    const points = result.routes.links[0]!.points;
    expect(points).toHaveLength(4);
    expect(points[1]![0]).toBeGreaterThan(points[0]![0]);
    expect(points[2]![0]).toBeGreaterThan(points[3]![0]);
  });

  it('checks a wrong outward exit in a direct route and a forged inward exit independently', async () => {
    const doc = parseInput(passage);
    const text = layout.replaceAll('P P', 'P P direct');
    const wrong = checkLayoutText(doc, text.replace('core: W', 'core: E')).resolved!;
    const routed = await routeLayout(doc, wrong);
    expect(routed.errors).toContainEqual(expect.objectContaining({ code: 'route-attachment', end: 'to', message: expect.stringContaining('outward') }));
    const good = checkLayoutText(doc, text).resolved!;
    const result = await routeLayout(doc, good);
    const wire = result.routes.links[1]!, [x, y] = wire.points[0]!;
    wire.points.splice(1, 0, [x - 30, y]);
    expect(checkPicture(doc, good, result).defects).toContainEqual(expect.objectContaining({ code: 'route-attachment', ids: [wire.id, 'core', 'core.uplink#1'] }));
  });

  it('refuses an edited explicit-id auto link even if it still names a declared port', async () => {
    const doc = parseInput(passage);
    doc.links[0]!.id = 'supply';
    const text = layout.replace('source.out~core.uplink: P P', 'supply: auto');
    const resolved = checkLayoutText(doc, text).resolved!;
    doc.links[0]!.to = { node: 'sink', port: 'in' };
    await expect(routeLayout(doc, resolved)).rejects.toMatchObject({ code: 'layout-topology', path: '$.links.supply' });
  });

  it('refuses another topology with the same IDs and slots but a different end', async () => {
    const doc = parseInput(passage);
    doc.links[0]!.id = 'supply';
    doc.groups.core!.ports!.push({ name: 'idle' });
    const text = layout.replace('source.out~core.uplink', 'supply').replace('W uplink', 'W uplink idle');
    const resolved = checkLayoutText(doc, text).resolved!;
    const good = await routeLayout(doc, resolved);
    doc.links[0]!.to = { group: 'core', port: 'idle' };
    expect(() => computeGeometry(doc, resolved)).toThrow(/topology/);
    await expect(routeLayout(doc, resolved)).rejects.toThrow(/topology/);
    expect(() => checkPicture(doc, resolved, good)).toThrow(/topology/);
  });

  it('reports malformed and valid unknown owners in file order', () => {
    const { errors } = checkLayoutText(parseInput(passage), layout.replace('ports: {', 'ports: {bad: [], missing: E out, '));
    expect(errors.filter(e => e.code === 'port-unknown').map(e => e.path)).toEqual(['$.ports.bad', '$.ports.missing']);
  });
});
