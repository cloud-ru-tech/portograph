import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkLayoutText, checkPicture, computeGeometry, parseInput, routeLayout, stringifyLayout } from '../src/index.js';
import type { InputDocument } from '../src/index.js';

const fixture = (name: string) => readFileSync(`test/fixtures/group-ports/frame-${name}.yaml`, 'utf8');
const passage = fixture('passage');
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
  await checkOrder(doc, text, result);
  return result;
}

// The drawing by ID must survive a reversal of all three input sections.
async function checkOrder(doc: InputDocument, text: string, first: Awaited<ReturnType<typeof routeLayout>>) {
  const reverse = <T>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).reverse());
  const reversed = { ...doc, groups: reverse(doc.groups), nodes: reverse(doc.nodes), links: [...doc.links].reverse() };
  const again = await routeLayout(reversed, checkLayoutText(reversed, text).resolved!);
  const byId = <T extends { id: string }>(list: T[] = []) => Object.fromEntries(list.map(x => [x.id, x]));
  const drawing = ({ geometry: g, routes: r }: typeof first) => ({
    width: g.width, height: g.height, rows: g.rows, cols: g.cols, fixed: g.fixedPoints,
    nodes: byId(g.nodes), groups: byId(g.groups), ports: byId(g.ports),
    links: byId(r.links), routePorts: byId(r.ports),
    channels: g.channels.map(c => ({ ...c, frames: [...c.frames].sort((a, b) => a.group.localeCompare(b.group)) })),
  });
  expect(drawing(again)).toEqual(drawing(first));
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
    const name = `fan-${outside}-${inside}`;
    const doc = parseInput(fixture(name)), text = fixture(name + '.layout');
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
  });

  it('adds facing half-depths between nested lines at a shared cell edge', async () => {
    const { geometry, routes } = await draw(parseInput(fixture('nested-jog')), fixture('nested-jog.layout'));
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

  it('orders two bare points on nested frame lines independently of link order', async () => {
    const doc = parseInput('portograph: 3\ngroups: {outer: {}, inner: {parent: outer, ports: [idle]}, field: {}}\nnodes: {a: {group: field}, b: {group: field}, m: {group: inner}}\nlinks: [[a, outer], [b, inner]]');
    await draw(doc, 'layout: 1\nnodes: {a: 1 1, b: 3 1, m: 2 2}\nports: {inner: E idle}\nlinks: {a~outer: E W, b~inner: E W}');
  });

  it('breaks a lane tie independently of link order beside a frame port', async () => {
    const doc = parseInput('portograph: 3\ngroups: {world: {}, g1: {parent: world, ports: [idle]}}\nnodes: {a: {group: world}, b: {group: g1}}\nlinks: [[a, b], [b, a]]');
    await draw(doc, 'layout: 1\nnodes: {a: 2 1, b: 2 2}\ngroups: {g1: 2 2 bottom right}\nports: {g1: E idle}\nlinks: {a~b: W S, b~a: S S}');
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
    expect(bad.errors[0]!.message).toMatch(/no room for 1 place on/);
    expect(bad.errors[0]!.links).toEqual([]);
  });

  it('ignores a bare group target when aligning the next node port', async () => {
    const doc = parseInput('portograph: 3\ngroups: {l: {}, r: {}}\nnodes: {a: {group: l, ports: [p, q]}, b: {group: r}, c: {group: r}, d: {group: r}}\nlinks: [[a.p, r], [a.q, b]]');
    const { geometry } = await draw(doc, 'layout: 1\nnodes: {a: 1 1, b: 1 2, c: 2 2, d: 3 2}\nports: {a: E align p q}\nlinks: {a.p~r: P W, a.q~b: P W}');
    expect(geometry.ports!.map(p => p.at[1])).toEqual([59.5, 78.5]);
  });

  it('does not pin a bare group end to the inner channel of a two-row group', async () => {
    const doc = parseInput('portograph: 3\ngroups: {l: {}, r: {}}\nnodes: {a: {group: l, ports: [p, q]}, b: {group: r}, c: {group: r}}\nlinks: [[a.p, r]]');
    const { geometry } = await draw(doc, 'layout: 1\nnodes: {a: 1-2 1, b: 1 2, c: 2 2}\nports: {a: E align p q}\nlinks: {a.p~r: P W}');
    expect(geometry.fixedPoints).toEqual({ 'node:a:E:a.p#1': 92.5, 'node:a:E:a.q#1': 111.5 });
  });

  it('keeps an aligned frame port at its even place opposite a bare group end', async () => {
    const doc = parseInput('portograph: 3\ngroups: {l: {ports: [e]}, r: {}}\nnodes: {a: {group: l}, b: {group: r}, c: {group: r}}\nlinks: [[r, l.e]]');
    const text = 'layout: 1\nnodes: {a: 1 1, b: 1 2, c: 2 2}\nports: {l: E align e}\nlinks: {r~l.e: W P}';
    const aligned = await draw(doc, text);
    const even = await draw(doc, text.replace('align ', ''));
    expect(aligned.routes).toEqual(even.routes);
    expect(aligned.geometry.fixedPoints).toEqual(even.geometry.fixedPoints);
  });

  it('allows the gap between two aligned frame ports to fall on an inner channel', async () => {
    const doc = parseInput('portograph: 3\ngroups: {out: {}, core: {label: Core, ports: [p1, p2]}}\nnodes: {a: {group: out}, b: {group: out}, m: {group: core}, n: {group: core}}\nlinks: [[a, core.p1], [b, core.p2]]');
    const { routes } = await draw(doc, 'layout: 1\nnodes: {a: 1 1, b: 2 1, m: 1 2, n: 2 2}\nports: {core: W align p1 - p2}\nlinks: {a~core.p1: E P, b~core.p2: E P}');
    expect(routes.links.map(l => l.points.length)).toEqual([2, 2]);
  });

  it('fits the guide example on one row and names an idle port placed off its track', async () => {
    const doc = parseInput('portograph: 3\ngroups: {out: {}, site: {label: Site, ports: [uplink, spare]}}\nnodes: {gw: {group: out}, m: {group: site}}\nlinks: [[site.uplink, gw], [site.uplink, m]]');
    const example = /\*\*Group ports\.\*\* Write `([^`]+)`/.exec(readFileSync('docs/hand-layout.md', 'utf8'))![1]!;
    const text = (ports: string) => `layout: 1\nnodes: {gw: 1 1, m: 1 2}\nports: {${ports}}\nlinks: {site.uplink~gw: P E, site.uplink~m: P W}`;
    await draw(doc, text(example));
    const bad = await draw(doc, text('site: W align uplink - spare'), 'port-align');
    expect(bad.errors[0]!.message).toContain('slot site.spare on side W');
  });

  it('splits a two-link fan in peer order even when link IDs run backwards', async () => {
    const doc = parseInput('portograph: 3\ngroups: {out: {}, core: {ports: [gate]}}\nnodes: {a: {group: out}, b: {group: out}, m: {group: core}}\nlinks: [[a, core.gate, {id: z1}], [b, core.gate, {id: a9}], [core.gate, m]]');
    const { geometry, routes } = await draw(doc, 'layout: 1\nnodes: {a: 1 1, b: 2 1, m: 1 2}\ngroups: {core: 1-2 2}\nports: {core: W gate}\nlinks: {z1: E P, a9: E P, core.gate~m: P W}');
    const [x, y] = geometry.ports![0]!.at;
    const pill = geometry.groups[1]!.portPills!['core.gate#1']!;
    expect(pill.height).toBe(20);
    expect(routes.links.slice(0, 2).map(l => l.points.at(-2))).toEqual([[x - pill.width / 2, y - 5], [x - pill.width / 2, y + 5]]);
  });

  it.each(['E', 'S'])('keeps an inner lane clear of a long name box on %s', async side => {
    const doc = parseInput('portograph: 3\ngroups: {out: {}, c: {label: C, ports: [x1, a-long-east-gate, x2]}}\nnodes: {m: {group: c}, q: {group: c}, n: {group: c}, z: {group: out}}\nlinks: [[m, n], [q, c.a-long-east-gate], [c.a-long-east-gate, z]]');
    const east = side === 'E', cells = east ? 'q: 2 1, n: 3 1, z: 2 2' : 'q: 1 2, n: 1 3, z: 2 2';
    const { geometry, routes } = await draw(doc, `layout: 1\nnodes: {m: 1 1, ${cells}}\nports: {c: ${side} x1 a-long-east-gate x2}\nlinks: {m~n: ${side} ${side}, q~c.a-long-east-gate: ${side} P, c.a-long-east-gate~z: P ${east ? 'W' : 'N'}}`);
    const axis = east ? 0 : 1, half = geometry.groups[1]!.portPills!['c.a-long-east-gate#1']!.width / 2;
    expect(routes.links[0]!.points[1]![axis]).toBeLessThan(geometry.ports![1]!.at[axis] - half);
  });

  it('cuts the bottom title out of the south side', async () => {
    const doc = parseInput('portograph: 3\ngroups: {field: {}, core: {label: South garden, ports: [uplink]}}\nnodes: {source: {group: field}, sink: {group: core}}\nlinks: [[source, core.uplink], [core.uplink, sink]]');
    const { geometry } = await draw(doc, 'layout: 1\nnodes: {source: 2 1, sink: 1 1}\ngroups: {core: bottom left}\nports: {core: S uplink}\nlinks: {source~core.uplink: N P, core.uplink~sink: P S}');
    const title = geometry.groups[1]!.label.box;
    expect(geometry.ports![0]!.at[0] - 6.5).toBeGreaterThan(title.x + title.w);
  });

  it('rejects a resolved layout after a member moves out of the group', async () => {
    const doc = parseInput(passage);
    const resolved = checkLayoutText(doc, layout).resolved!;
    doc.nodes.sink!.group = 'field';
    await expect(routeLayout(doc, resolved)).rejects.toMatchObject({ code: 'layout-topology', path: '$.nodes.sink' });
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
    const turn = points.filter(([, y]) => y === Math.max(...points.map(p => p[1])));
    expect(Math.abs(turn[1]![0] - turn[0]![0])).toBeGreaterThanOrEqual(20);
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

  it('treats a rounding error along the frame as zero departure', async () => {
    const doc = parseInput(passage);
    const resolved = checkLayoutText(doc, layout).resolved!;
    const result = await routeLayout(doc, resolved);
    const wire = result.routes.links[1]!, [x, y] = wire.points[0]!;
    wire.points.splice(1, 0, [x + 1e-10, y + 20]);
    expect(checkPicture(doc, resolved, result).defects).toContainEqual(expect.objectContaining({ code: 'route-attachment' }));
  });

  it('routes auto to both edges of one port and checks an edited visible run', async () => {
    const doc = parseInput(passage);
    const text = layout.replaceAll('P P', 'auto');
    const result = await draw(doc, text);
    const [x, y] = result.routes.ports!.find(p => p.group === 'core')!.at;
    const [outside, inside] = result.routes.links;
    expect(outside!.points.at(-1)).toEqual([x, y]);
    expect(inside!.points[0]).toEqual([x, y]);
    expect(outside!.points.at(-2)![0]).toBeLessThan(x);
    expect(inside!.points[1]![0]).toBeGreaterThan(x);

    // Reach the correct edge under the name, then leave parallel to the frame.
    inside!.points.splice(1, 0, [x + 18.5, y], [x + 18.5, y + 20]);
    const resolved = checkLayoutText(doc, text).resolved!;
    expect(checkPicture(doc, resolved, result).defects).toContainEqual(expect.objectContaining({
      code: 'route-attachment', ids: [inside!.id, 'core', 'core.uplink#1'],
    }));
  });

  it.each([
    { frame: 'g2', edge: 'top',
      input: 'groups: {world: {}, g1: {parent: world, ports: [backbone-east, uplink]}, g2: {parent: world, ports: [gate, wan]}}\nnodes: {n31: {group: world}}\nlinks: [[n31, g1.uplink, {id: L2}]]',
      layout: 'nodes: {n31: 3 1}\ngroups: {g1: 2 3 top left, g2: 3 2-3}\nports: {g1: E backbone-east uplink, g2: W gate S wan}' },
    { frame: 'c0', edge: 'bottom',
      input: 'groups: {world: {}, c0: {parent: world}, g1: {parent: world, ports: [a, gate, very-long-port-name-here]}}\nnodes: {n41: {group: world}}\nlinks: [[g1.gate, n41, {id: L2}]]',
      layout: 'nodes: {n41: 4 1}\ngroups: {c0: 3 1, g1: 4 2 top right}\nports: {g1: S a very-long-port-name-here E gate}' },
  ])('clears the $edge line of $frame on an automatic detour', async ({ frame, edge, input, layout }) => {
    const { geometry, routes } = await draw(parseInput('portograph: 3\n' + input), 'layout: 1\n' + layout + '\nlinks: {L2: auto}');
    const box = geometry.groups.find(g => g.id === frame)!.box;
    const line = edge === 'top' ? box.y : box.y + box.h;
    const path = routes.links[0]!.points;
    for (const [i, [x, y]] of path.entries()) {
      const next = path[i + 1];
      if (!next || y !== next[1] || Math.max(x, next[0]) <= box.x || Math.min(x, next[0]) >= box.x + box.w) continue;
      expect(Math.abs(y - line)).toBeGreaterThanOrEqual(1.5);
    }
  });

  it('shifts a bare frame point clear of a parallel frame on the way to a named port', async () => {
    const doc = parseInput('portograph: 3\ngroups: {a: {ports: [garden-router]}, b: {}, c: {}}\nnodes: {}\nlinks: [[a.garden-router, b, {id: wire}]]');
    const { geometry, routes } = await draw(doc,
      'layout: 1\ngroups: {a: 2 1, b: 1 1-3, c: 2 2-3}\nnodes: {}\nports: {a: E garden-router}\nlinks: {wire: auto}');
    const line = geometry.groups.find(g => g.id === 'c')!.box.x;
    expect(Math.abs(routes.links[0]!.points.at(-1)![0] - line)).toBeGreaterThanOrEqual(1.5);
  });

  it('routes around the group title backdrop', async () => {
    const { routes } = await draw(parseInput(fixture('auto-title')), fixture('auto-title.layout'));
    expect(routes.links[0]!.points.length).toBeGreaterThan(2);
  });

  it('keeps auto between two ports of the same frame and routes a self-link', async () => {
    const text = 'layout: 1\nnodes: {}\ngroups: {core: 1 1}\nports: {core: W input output}\nlinks: {traverse: auto}';
    for (const to of ['output', 'input']) {
      const doc = parseInput(`portograph: 3\ngroups: {core: {ports: [input, output]}}\nnodes: {}\nlinks: [[core.input, core.${to}, {id: traverse}]]`);
      const result = await draw(doc, text);
      const points = result.routes.links[0]!.points;
      expect(points.length).toBeGreaterThanOrEqual(4);
      expect(points.slice(1, -1).every(([x]) => x > points[0]![0])).toBe(true);
      if (to === 'input') {
        const pill = result.geometry.groups[0]!.portPills!['core.input#1']!;
        expect(Math.max(...points.map(([x]) => x)) - points[0]![0] - pill.width / 2).toBeGreaterThanOrEqual(20);
      }
    }
  });

  it('names the blocked pin when there is no clear auto path', async () => {
    const doc = parseInput('portograph: 3\ngroups: {core: {ports: [input, output]}}\nnodes: {unit: {group: core}}\nlinks: [[core.input, core.output, {id: blocked}]]');
    const text = 'layout: 1\nnodes: {unit: 1 1 fill}\nports: {core: W input output}\nlinks: {blocked: auto}';
    const resolved = checkLayoutText(doc, text).resolved!;
    const result = await routeLayout(doc, resolved, { style: { framePad: 0, laneGap: 0 } });
    expect(result.routes.links).toEqual([]);
    expect(result.errors).toEqual([expect.objectContaining({ code: 'fallback-failed', ids: ['blocked', 'core', 'core.input#1'] })]);
    expect(checkPicture(doc, resolved, result).defects).toEqual([expect.objectContaining({ code: 'fallback-failed' })]);
  });

  it('routes around the named ports of an intervening node', async () => {
    const doc = parseInput('portograph: 3\ngroups: {west: {ports: [send]}, east: {ports: [receive]}, middle: {}}\nnodes: {one: {group: west}, two: {group: east}, shield: {group: middle, ports: [north-indicator, south-indicator]}}\nlinks: [[west.send, east.receive, {id: passage}]]');
    const text = 'layout: 1\nnodes: {one: 1 1, two: 1 3, shield: 1 2}\nports: {west: E send, east: W receive, shield: N north-indicator S south-indicator}\nlinks: {passage: auto}';
    const result = await draw(doc, text);
    expect(result.routes.links[0]!.points.length).toBeGreaterThan(2);
  });

  it.each([
    ['N', '2 1', '1 1'], ['E', '1 1', '1 2'], ['S', '1 1', '2 1'], ['W', '1 2', '1 1'],
  ])('draws a straight auto line to the bare node beside side %s', async (side, inner, outer) => {
    const doc = parseInput('portograph: 3\ngroups: {world: {}, core: {parent: world, ports: [up]}}\nnodes: {inner: {group: core}, outer: {group: world}}\nlinks: [[outer, core.up, {id: up}]]');
    const result = await draw(doc, `layout: 1\nnodes: {inner: ${inner}, outer: ${outer}}\nports: {core: ${side} up}\nlinks: {up: auto}`);
    expect(result.routes.links[0]!.points).toHaveLength(2);
  });

  it('routes when a third node is close to a long south-facing port', async () => {
    const [input, text] = [`portograph: 3
groups:
  world:
    label: world
  g0:
    label: g0
    parent: world
    ports:
      - backbone-east
nodes:
  n21:
    group: world
  n33:
    group: world
links:
  - id: L0
    from: g0.backbone-east
    to: n33`, `layout: 1
nodes:
  n21: 2 1
  n33: 3 3
groups:
  g0: 1 1
ports:
  g0: S backbone-east
links:
  L0: auto`];
    await draw(parseInput(input!), text!);
  });

  it('routes when a third node is close to a short south-facing port', async () => {
    const [input, text] = [`portograph: 3
groups:
  world:
    label: world
  g1:
    label: g1
    parent: world
    ports:
      - p2
nodes:
  n11:
    group: world
  n22:
    group: world
links:
  - id: L5
    from: g1.p2
    to: n11`, `layout: 1
nodes:
  n11: 1 1
  n22: 2 2
groups:
  g1: 1 2
ports:
  g1: S p2
links:
  L5: auto`];
    await draw(parseInput(input!), text!);
  });

  it('routes around a second name on the destination node', async () => {
    const [input, text] = [`portograph: 3
groups:
  c0:
    label: c0
    ports:
      - x1
nodes:
  n12:
    group: c0
    ports:
      - x1
      - a
links:
  - id: L2
    from: c0.x1
    to: n12.x1`, `layout: 1
nodes:
  n12: 1 2
groups:
  c0: 1 2
ports:
  n12: N x1 a
  c0: E x1
links:
  L2: auto`];
    await draw(parseInput(input!), text!);
  });

  it('separates auto links from a common node to different frames in either input order', async () => {
    const [input, text] = [`portograph: 3
groups:
  world:
    label: World
  g1:
    parent: world
    ports:
      - up
  g2:
    parent: world
    ports:
      - up
nodes:
  hub:
    group: world
  n1:
    group: g1
  n2:
    group: g2
links:
  - id: x
    from: hub
    to: g1.up
  - id: y
    from: hub
    to: g2.up`, `layout: 1
nodes:
  hub: 1 1
  n1: 2 2
  n2: 2 3
ports:
  g1: S up
  g2: S up
links:
  x: auto
  y: auto`];
    await draw(parseInput(input!), text!);
  });

  it('separates an inward auto link from an auto link without a frame end', async () => {
    const [input, text] = [`portograph: 3
groups:
  world:
    label: world
  g1:
    label: g1
    parent: world
    ports:
      - uplink
      - x1
nodes:
  n11:
    group: world
  n22:
    group: g1
  n32:
    group: g1
links:
  - id: L6
    from: g1.x1
    to: g1.uplink
  - id: L9
    from: n11
    to: n32`, `layout: 1
nodes:
  n11: 1 1
  n22: 2 2
  n32: 3 2
groups:
  g1: 1-4 2
ports:
  g1: W uplink  E x1
links:
  L6: auto
  L9: auto`];
    const result = await draw(parseInput(input!), text!);
    const inner = result.routes.links.find(l => l.id === 'L6')!;
    const outer = result.routes.links.find(l => l.id === 'L9')!;
    expect(Math.abs(inner.points.at(-2)![0] - outer.points.at(-2)![0])).toBeGreaterThanOrEqual(3);
  });

  it('keeps the visible run away from an idle group port on a nested frame', async () => {
    const doc = parseInput('portograph: 3\ngroups: {a: {ports: [p]}, c: {parent: a, ports: [r]}}\nnodes: {n: {group: c}}\nlinks: [[a.p, n, {id: x}]]');
    const result = await draw(doc, 'layout: 1\nnodes: {n: 1 1}\nports: {a: E p, c: E r}\nlinks: {x: auto}');
    const port = result.geometry.ports!.find(p => p.id === 'c.r#1')!;
    const pill = result.geometry.groups.find(g => g.id === 'c')!.portPills![port.id]!;
    const [x, y] = port.at;
    const points = result.routes.links[0]!.points;
    for (const [i, b] of points.slice(1).entries()) {
      const a = points[i]!;
      if (a[1] !== b[1] || Math.min(a[0], b[0]) >= x + pill.width / 2 || Math.max(a[0], b[0]) <= x - pill.width / 2) continue;
      expect(Math.abs(a[1] - y) - pill.height / 2).toBeGreaterThan(1);
    }
  });

  it('routes outward from both ports of neighbouring groups', async () => {
    const doc = parseInput('portograph: 3\ngroups: {west: {ports: [send]}, east: {ports: [receive]}}\nnodes: {one: {group: west}, two: {group: east}}\nlinks: [[west.send, east.receive, {id: passage}]]');
    const { routes } = await draw(doc, 'layout: 1\nnodes: {one: 1 1, two: 1 2}\nports: {west: E send, east: W receive}\nlinks: {passage: auto}');
    const { points } = routes.links[0]!;
    expect(points[1]![0]).toBeGreaterThan(points[0]![0]);
    expect(points.at(-2)![0]).toBeLessThan(points.at(-1)![0]);
  });

  it('routes auto between nested group ports', async () => {
    const text = fixture('nested-jog.layout').replace(/^ {2}(.*?): .*$/gm, (line, id: string) =>
      id.includes('~') ? `  ${id}: auto` : line);
    await draw(parseInput(fixture('nested-jog')), text);
  });

  it('routes a mixed fan in peer order and keeps the channel leads apart', async () => {
    const doc = parseInput('portograph: 3\ngroups: {out: {}, core: {ports: [gate]}}\nnodes: {a: {group: out}, b: {group: out}, m: {group: core}}\nlinks: [[a, core.gate, {id: z1}], [b, core.gate, {id: a9}], [core.gate, m]]');
    const { geometry, routes } = await draw(doc, 'layout: 1\nnodes: {a: 1 1, b: 2 1, m: 1 2}\ngroups: {core: 1-2 2}\nports: {core: W gate}\nlinks: {z1: E P, a9: auto, core.gate~m: P W}');
    const [x, y] = geometry.ports![0]!.at;
    const pill = geometry.groups.find(g => g.id === 'core')!.portPills!['core.gate#1']!;
    expect(routes.links.slice(0, 2).map(l => l.points.at(-2))).toEqual([[x - pill.width / 2, y - 5], [x - pill.width / 2, y + 5]]);
  });

  it('clears parallel authored lanes beside a mixed fan', async () => {
    const doc = parseInput(fixture('fan-1-4'));
    const text = fixture('fan-1-4.layout').replace(/^( {2}(?:feed1~[^:]+|[^:]+~leaf[24])): .*$/gm, '$1: auto');
    const { routes } = await draw(doc, text);
    const authored = routes.links.find(l => l.id.endsWith('~leaf3'))!.points;
    const fallback = routes.links.find(l => l.id.endsWith('~leaf4'))!.points;
    const vertical = (p: typeof fallback) => p.slice(1).filter((q, i) => q[0] === p[i]![0] && Math.abs(q[1] - p[i]![1]) > 50);
    expect(vertical(authored)).toHaveLength(1);
    expect(vertical(fallback)).toHaveLength(1);
    expect(Math.abs(vertical(authored)[0]![0] - vertical(fallback)[0]![0])).toBeGreaterThanOrEqual(3);
  });

  it('clears both authored lanes beside a named group port', async () => {
    const doc = parseInput(`portograph: 3
groups:
  g1:
    label: g1
    ports:
      - p1
      - wan
      - x1
nodes:
  n21:
    group: g1
    ports:
      - a
      - wan
      - gate
  n22:
    group: g1
links:
  - id: L1
    from: n21
    to: g1.x1
  - id: L3
    from: n22
    to: n21
  - id: L5
    from: n21.a
    to: g1
  - id: L7
    from: g1.p1
    to: g1.wan
  - id: L8
    from: n21
    to: g1.x1`);
    const text = `layout: 1
nodes:
  n21: 2 1
  n22: 2 2
groups:
  g1: 2 1-2
ports:
  n21: N a wan S align gate
  g1: E align p1 N align wan x1
links:
  L1: E P
  L3: N W
  L5: P N
  L7: P P
  L8: auto`;
    const resolved = checkLayoutText(doc, text).resolved!;
    const result = await routeLayout(doc, resolved);
    expect(result.errors).toEqual([]);
    expect(result.routes.links.some(l => l.id === 'L8')).toBe(true);
  });

  it('uses the same reference link in port identity errors after reversing declarations', async () => {
    const doc = parseInput(fixture('fallback-diagnostics'));
    const text = fixture('fallback-diagnostics.layout');
    for (const links of [doc.links, [...doc.links].reverse()]) {
      const input = { ...doc, links };
      const resolved = checkLayoutText(input, text).resolved!;
      const result = await routeLayout(input, resolved);
      expect(result.errors.filter(e => e.code === 'port-identity').map(e => e.ids)).toEqual([
        ['L6', 'L4', 'n21.gate#1'],
      ]);
    }
  });

  const recheck = JSON.parse(readFileSync('test/fixtures/group-ports/frame-fallback-recheck.json', 'utf8')) as
    { name: string; input: unknown; layout: unknown }[];
  it.each(recheck.filter(c => !c.name.startsWith('retry-')))('routes $name without a refusal', async ({ name, input, layout }) => {
    const doc = parseInput(JSON.stringify(input));
    const text = JSON.stringify(layout);
    if (name === 'share2-N') {
      // The old layout already had a shared line. Both connectors must still reach the shared node port.
      const resolved = checkLayoutText(doc, text).resolved!;
      const routed = await routeLayout(doc, resolved);
      expect(routed.routes.links).toHaveLength(2);
      expect(routed.errors.every(e => e.code === 'fallback-overlap')).toBe(true);
      await checkOrder(doc, text, routed);
      return;
    }
    const result = await draw(doc, text);
    expect(result.routes.links).toHaveLength(doc.links.length);
    if (name === 'foreign-frame-400319') {
      const points = result.routes.links.find(l => l.id === 'L3')!.points;
      const frame = result.geometry.groups.find(g => g.id === 'c0')!.box;
      for (const [i, b] of points.slice(1).entries()) {
        const a = points[i]!;
        if (a[1] !== b[1] || Math.min(a[0], b[0]) >= frame.x + frame.w || Math.max(a[0], b[0]) <= frame.x) continue;
        expect(Math.min(Math.abs(a[1] - frame.y), Math.abs(a[1] - frame.y - frame.h))).toBeGreaterThan(0.5);
      }
    }
  });

  it('reduces shared lines in the review retry fixture', async () => {
    const repro = recheck.find(c => c.name === 'retry-500042')!;
    const doc = parseInput(JSON.stringify(repro.input));
    const text = JSON.stringify(repro.layout);
    const resolved = checkLayoutText(doc, text).resolved!;
    const result = await routeLayout(doc, resolved);
    expect(result.routes.links).toHaveLength(doc.links.length);
    expect(result.errors.filter(e => e.code === 'fallback-overlap').length).toBeLessThan(2);
    await checkOrder(doc, text, result);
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
