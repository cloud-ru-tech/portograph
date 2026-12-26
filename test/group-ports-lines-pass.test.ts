import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as pg from '../src/index.js';
import { seatLinks } from '../src/auto/block-chords.js';
import { compose, evaluate } from '../src/auto/evaluate.js';
import { laneStep } from '../src/auto/lanes.js';
import { makeNetwork } from '../src/auto/network.js';
import { center, placeScene, type Placer } from '../src/auto/place.js';
import { level, portLineBound, portLines, portLineWork, portLinks, portShortlist, straightenPorts, visibleBends } from '../src/auto/port-lines.js';
import type { Candidate } from '../src/auto/ranking.js';
import { routeCables } from '../src/auto/route.js';
import { visibleTerminal } from '../src/auto/terminal.js';
import type { Drawing, Network, Point } from '../src/auto/types.js';

/** The pass `port-lines` on drawings with a fixed placement and the routes of the orthogonal router. */

const network = (yaml: string) => makeNetwork(pg.parse('portograph: 3\n' + yaml));
const fixed = (boxes: Record<string, readonly [number, number, number?, number?]>): Placer => net =>
  Object.fromEntries(net.items.map(b => {
    const [x, y, w = 0, h = 0] = boxes[b.id]!;
    return [b.id, { x, y, w: Math.max(w, b.w), h: Math.max(h, b.h) }];
  }));
const candidate = (net: Network, drawing: Drawing): Candidate => {
  const { errors, metrics } = evaluate(net, drawing);
  expect(errors).toEqual([]);
  return { engine: 'grid', variant: 0, drawing, metrics };
};
function routed(net: Network, boxes: Parameters<typeof fixed>[0]) {
  const scene = placeScene(net, fixed(boxes), 0);
  return candidate(net, compose(net, scene, routeCables(net, scene)));
}
const bends = (d: Drawing) => new Map(d.links.map(w => [w.id, visibleBends(new Map(d.pins.map(p => [p.id, p])), w)]));
const pin = (d: Drawing, id: string) => d.pins.find(p => p.id === id)!;
const wire = (d: Drawing, id: string) => d.links.find(w => w.id === id)!;

const farm = `groups: {farm: {label: Farm, ports: [trunk]}}
nodes:
  gate: {ports: [out]}
  h1: {group: farm, ports: [in]}
  h2: {group: farm, ports: [in]}
  h3: {group: farm, ports: [in]}
links: [[gate.out, farm.trunk], [farm.trunk, h1.in], [farm.trunk, h2.in], [farm.trunk, h3.in]]
`;
const column = { farm: [200, 0, 260, 400], gate: [0, 176], h1: [360, 60], h2: [360, 176], h3: [360, 300] } as const;

describe('one pass on one drawing', () => {
  it('draws a fan as chords from lanes in the order of the partners, and leaves the input unchanged', () => {
    const net = network(farm), base = routed(net, column), before = structuredClone(base), work = portLineWork();
    expect([...bends(base.drawing).values()].some(Boolean)).toBe(true);
    const next = portLines(net, base, work, 'joint')!;
    expect(base).toEqual(before);
    expect([...bends(next.drawing).values()]).toEqual([0, 0, 0, 0]);
    expect(next.revisions).toEqual(['port-lines']);
    expect(next.metrics.cost).toBeLessThan(base.metrics.cost);
    expect(evaluate(net, next.drawing).errors).toEqual([]);
    const box = pin(next.drawing, 'farm.trunk'), lanes = ['h1', 'h2', 'h3'].map(h => wire(next.drawing, `farm.trunk~${h}.in`).points[1]!);
    expect(lanes.map(p => p.x)).toEqual([box.x + box.w, box.x + box.w, box.x + box.w].map(x => expect.closeTo(x, 6)));
    expect(lanes[1]!.y - lanes[0]!.y).toBeCloseTo(laneStep(box.h, 3), 6);
    expect(lanes[2]!.y - lanes[1]!.y).toBeCloseTo(laneStep(box.h, 3), 6);
    // The single link of the other side has no lane: it starts at the centre.
    expect(wire(next.drawing, 'gate.out~farm.trunk').points).toHaveLength(2);
  });

  it('gives the lanes the same order for each order of the links', () => {
    const reversed = farm.replace(/links: .*/, 'links: [[farm.trunk, h3.in], [farm.trunk, h1.in], [farm.trunk, h2.in], [gate.out, farm.trunk]]');
    const draw = (yaml: string) => {
      const net = network(yaml), d = portLines(net, routed(net, column), portLineWork(), 'bent')!.drawing;
      return new Map(d.links.map(w => [w.id, w.points.map(p => [p.x, p.y])]));
    };
    expect(draw(reversed)).toEqual(draw(farm));
  });

  it('does not draw a line through a node, and keeps the present route of that link', () => {
    // h2 stands behind h1 on the line from the port.
    const net = network(farm), base = routed(net, { ...column, h1: [300, 176], h2: [390, 176], farm: [200, 0, 300, 400] });
    const next = portLines(net, base, portLineWork(), 'ports')!;
    expect(evaluate(net, next.drawing).errors).toEqual([]);
    const { h1 } = Object.fromEntries(next.drawing.items.map(b => [b.id, b])), route = wire(next.drawing, 'farm.trunk~h2.in').points;
    expect(bends(next.drawing).get('farm.trunk~h2.in')).toBeGreaterThan(0);
    expect(route.some((p: Point) => p.x > h1!.x && p.x < h1!.x + h1!.w && p.y > h1!.y && p.y < h1!.y + h1!.h)).toBe(false);
  });

  it('counts its work and stays below its bound', () => {
    const net = network(farm), base = routed(net, { ...column, h1: [300, 176], h2: [390, 176], farm: [200, 0, 300, 400] });
    for (const mode of ['ports', 'bent'] as const) {
      const work = portLineWork();
      portLines(net, base, work, mode);
      expect(work.drawings).toBe(1);
      expect(work.checked).toBeGreaterThan(0);
      expect(work.checked).toBeLessThanOrEqual(portLineBound(4, 1, mode));
      expect(work.probes > 0).toBe(mode === 'bent');
      expect(work.searches > 0).toBe(mode === 'bent');
      expect([work.probeStops, work.scanStops]).toEqual([0, 0]);
    }
  });

  it('puts a label beside its new route, and does it only on the leader', () => {
    const net = network(farm.replace('[farm.trunk, h1.in]', '[farm.trunk, h1.in, {label: ten}]')), base = routed(net, column), id = 'farm.trunk~h1.in';
    expect(portLinks(net, base.drawing, false)).not.toContain(id);
    const next = portLines(net, base, portLineWork(), 'bent')!, w = wire(next.drawing, id);
    expect(bends(next.drawing).get(id)).toBe(0);
    expect(w.labelBox).toBeDefined();
    expect(evaluate(net, next.drawing).errors).toEqual([]);
    const [a, b] = [w.points[1]!, w.points[2]!], c = center(w.labelBox!);
    const off = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / Math.hypot(b.x - a.x, b.y - a.y);
    expect(off).toBeLessThan(20);
  });

  it('moves the name of a node away from a port that changes its side', () => {
    // The far port of h1 starts on the back of its node.
    const net = network(farm), base = routed(net, column), moved = structuredClone(base.drawing);
    const seated = seatLinks(moved, ['farm.trunk~h1.in'], new Set(['farm.trunk~h1.in']), '-x', { net, outward: false })!.drawing;
    expect(pin(seated, 'h1.in').side).toBe('E');
    const h1 = seated.items.find(b => b.id === 'h1')!;
    h1.titleBox = { ...h1.titleBox, x: h1.x + 4 };
    const back = candidate(net, compose(net, seated, routeCables(net, seated)));
    const next = portLines(net, back, portLineWork(), 'bent')!;
    expect(pin(next.drawing, 'h1.in').side).toBe('W');
    expect(bends(next.drawing).get('farm.trunk~h1.in')).toBe(0);
    expect(evaluate(net, next.drawing).errors).toEqual([]);
  });
});

describe('the one link of a side', () => {
  const door = (name: string) => network(`groups: {hall: {label: Hall, ports: [${name}]}}
nodes: {a: {ports: [p]}, n: {group: hall, ports: [q]}}
links: [[a.p, hall.${name}], [hall.${name}, n.q]]
`);
  /** `a` stands left of the hall at the height 18. The port of the hall is on its left side at the height `y`. */
  const drawn = (name: string, y: number) => {
    const net = door(name), placed = placeScene(net, fixed({ hall: [300, 0, 300, 300], a: [100, 0], n: [500, 200] }), 0);
    const scene = { ...placed, pins: placed.pins.map(p => p.owner === 'hall' ? { ...p, y: y - p.h / 2 } : p) };
    const next = portLines(net, candidate(net, compose(net, scene, routeCables(net, scene))), portLineWork(), 'bent')!;
    expect(evaluate(net, next.drawing).errors).toEqual([]);
    expect([...bends(next.drawing).values()]).toEqual([0, 0]);
    return { box: visibleTerminal(pin(next.drawing, `hall.${name}`)), points: wire(next.drawing, `a.p~hall.${name}`).points };
  };

  it('leaves a long box through its outer edge, not through the top', () => {
    const { box, points } = drawn('gate-of-the-long-road', 150);
    expect(box.side).toBe('W');
    expect(points).toHaveLength(3);
    expect(points[1]).toEqual({ x: expect.closeTo(box.x, 6), y: expect.closeTo(box.y + box.h / 2, 6) });
  });

  it('is a plain chord when the line leaves through that edge anyway', () => {
    expect(drawn('g', 120).points).toHaveLength(2);
  });
});

describe('a link between two ports of one group', () => {
  it('runs straight inside the group', () => {
    const net = network(`groups: {hall: {label: Hall, ports: [west, east]}}
nodes:
  a: {ports: [p]}
  b: {ports: [p]}
  n: {group: hall}
links: [[a.p, hall.west], [b.p, hall.east], [hall.west, hall.east]]
`);
    const base = routed(net, { hall: [200, 0, 240, 300], a: [0, 70], b: [600, 170], n: [290, 220] }), id = 'hall.west~hall.east';
    expect(portLinks(net, base.drawing)).toContain(id);
    const next = portLines(net, base, portLineWork(), 'bent')!;
    expect(evaluate(net, next.drawing).errors).toEqual([]);
    expect(bends(base.drawing).get(id)).toBeGreaterThan(0);
    expect(bends(next.drawing).get(id)).toBe(0);
  });

  it('is not a link of a port to itself, which keeps its loop', () => {
    const doc = pg.parse('portograph: 3\ngroups: {hall: {label: Hall, ports: [west]}}\nnodes: {n: {group: hall}, a: {}}\nlinks: [[a, hall.west], [hall.west, hall.west]]\n');
    const { recommended } = pg.autoLayout(doc);
    expect(portLinks(makeNetwork(doc), recommended.drawing)).toEqual(['a~hall.west']);
  });
});

describe('the links of one node to two ports of one group', () => {
  it('are a parallel set for each port: a label holds back only the links at its own port', () => {
    const net = network(`groups: {hall: {label: Hall, ports: [gate, door]}}
nodes:
  lamp: {ports: [a, b, c]}
  pine: {group: hall}
links: [[lamp.a, hall.gate, {label: ten}], [lamp.b, hall.gate], [lamp.c, hall.door]]
`);
    const base = routed(net, { hall: [300, 0, 240, 300], lamp: [0, 100], pine: [390, 120] });
    // The two links at the gate change as one, so the link without a label waits with the labelled one for the leader.
    // The link at the door is another kind of link and does not wait.
    expect(portLinks(net, base.drawing).sort()).toEqual(['lamp.a~hall.gate', 'lamp.b~hall.gate', 'lamp.c~hall.door']);
    expect(portLinks(net, base.drawing, false)).toEqual(['lamp.c~hall.door']);
  });
});

describe('two links between the same two ports of one group', () => {
  const sheet = `groups: {hall: {ports: [gate, roof]}}
nodes: {ash: {group: hall, ports: [a, b]}, elm: {group: hall}, fir: {group: hall, ports: [a, b]}, oak: {}}
links: [[hall.gate, hall.roof, {label: ten}], [hall.roof, hall.gate], [ash, hall.gate], [elm, ash.b], [fir, hall.gate], [oak, hall.gate]]
`;

  it('are one parallel set: the label of one holds back both', () => {
    const net = network(sheet), { drawing } = pg.autoLayout(pg.parse('portograph: 3\n' + sheet), { fast: true }).recommended;
    expect(portLinks(net, drawing)).toEqual(expect.arrayContaining(['hall.gate~hall.roof', 'hall.roof~hall.gate']));
    const early = portLinks(net, drawing, false);
    expect(early).not.toContain('hall.gate~hall.roof');
    expect(early).not.toContain('hall.roof~hall.gate');
    // The links of the members and of the node outside do not wait.
    expect(early).toEqual(expect.arrayContaining(['ash~hall.gate', 'fir~hall.gate', 'oak~hall.gate']));
  });

  it.each([true, false])('are straight together or bent together in the drawing (fast: %s)', fast => {
    const { drawing } = pg.autoLayout(pg.parse('portograph: 3\n' + sheet), { fast }).recommended, seen = bends(drawing);
    expect(seen.get('hall.roof~hall.gate')! > 0).toBe(seen.get('hall.gate~hall.roof')! > 0);
  });

  it('do not take in a link from a port to itself', () => {
    const own = `groups: {hall: {ports: [gate, roof]}}
nodes: {ash: {group: hall}}
links: [[hall.gate, hall.roof], [hall.gate, hall.gate, {label: ten}], [ash, hall.gate]]
`;
    const net = network(own), { drawing } = pg.autoLayout(pg.parse('portograph: 3\n' + own), { fast: true }).recommended;
    // The link of the port to itself is no link of this pass, so its label holds back no other link.
    expect(portLinks(net, drawing, false).sort()).toEqual(['ash~hall.gate', 'hall.gate~hall.roof']);
  });
});

describe('the small steps of a square route', () => {
  it('go when the run beside them can move', () => {
    const net = network(`groups: {hall: {label: Hall, ports: [door]}}
nodes:
  a: {ports: [p]}
  wall: {}
  b: {group: hall, ports: [q]}
links: [[a.p, hall.door], [hall.door, b.q]]
`);
    const base = routed(net, { hall: [400, 0, 200, 300], a: [0, 126], wall: [180, 60, 60, 200], b: [500, 126] });
    const id = 'a.p~hall.door', d = structuredClone(base.drawing), w = wire(d, id), from = w.points[0]!, to = w.points.at(-1)!;
    // Round the wall, with a step of 5 px on the way back.
    w.points = [from, { x: 120, y: from.y }, { x: 120, y: 30 }, { x: 260, y: 30 }, { x: 260, y: 35 }, { x: 330, y: 35 }, { x: 330, y: to.y }, to];
    const stepped = candidate(net, compose(net, d, d.links));
    const next = portLines(net, stepped, portLineWork(), 'ports')!;
    expect(bends(stepped.drawing).get(id)).toBe(6);
    expect(bends(next.drawing).get(id)).toBeLessThanOrEqual(4);
    expect(next.metrics.length).toBeLessThanOrEqual(stepped.metrics.length + 1e-6);
  });
});

describe('two links that cross in front of their port', () => {
  it('exchange their lanes when another link of the side keeps its lane', () => {
    // h3 has a label, so it waits for the leader, and the other two cannot take the order of their partners.
    const net = network(farm.replace('[farm.trunk, h3.in]', '[farm.trunk, h3.in, {label: ten}]')), base = routed(net, column);
    const straight = portLines(net, base, portLineWork(), 'bent')!, d = structuredClone(straight.drawing);
    const [a, b] = ['farm.trunk~h1.in', 'farm.trunk~h2.in'].map(id => wire(d, id).points);
    [a![1], b![1]] = [b![1]!, a![1]!];
    const crossed = candidate(net, compose(net, d, d.links)), work = portLineWork();
    expect(crossed.metrics.crossings).toBe(1);
    const next = portLines(net, crossed, work, 'ports')!;
    expect(next.metrics.crossings).toBe(0);
    expect(evaluate(net, next.drawing).errors).toEqual([]);
    expect(wire(next.drawing, 'farm.trunk~h3.in').points).toEqual(wire(d, 'farm.trunk~h3.in').points);
    expect(work.checked).toBe(1);
  });
});

describe('a step beside a short run', () => {
  const path = (...points: [number, number][]) => points.map(([x, y]) => ({ x, y }));
  // The link leaves its lane at (0,0) to the left. Its centre is the point before it.
  const from = [[40, 0], [0, 0]] as [number, number][];

  it('does not use up the first run from the lane: the run on its other side moves', () => {
    const route = path(...from, [-6, 0], [-6, -12], [0, -12], [0, -200], [-300, -200]);
    expect(level(route, 1, route.length - 1)).toEqual(path(...from, [-6, 0], [-6, -200], [-300, -200]));
  });

  it('stays when each run beside it would vanish, turn round or become shorter than a lane pitch', () => {
    for (const run of [6, 4, 9]) {
      const route = path(...from, [-run, 0], [-run, -12], [6 - run, -12], [6 - run, -200], [6 - run - run, -200], [6 - run - run, -300]);
      expect(level(route, 1, route.length - 1), `${run}`).toEqual(route);
    }
  });

  it('goes when the run beside it becomes longer', () => {
    const route = path(...from, [-3, 0], [-3, -100], [-8, -100], [-8, -200]);
    expect(level(route, 1, route.length - 1)).toEqual(path(...from, [-8, 0], [-8, -200]));
  });

  it('measures the run at a port without a lane from the edge of the painted name', () => {
    // The first run of 20 px starts at the centre of the port, and 9 px of it stand under the name.
    const route = path([0, 0], [-20, 0], [-20, -100], [-14, -100], [-14, -200]);
    expect(level(route, 0, route.length - 1)[1]).toEqual({ x: -14, y: 0 });
    expect(level(route, 0, route.length - 1, [9, 0])[1]).toEqual({ x: -20, y: 0 });
  });

  it('is the same step in each size of the drawing: its angle has no unit', () => {
    // 0.0002 px over a step of 5 px is no slant that a reader sees. 0.5 px over 5 px is one.
    const almost = path(...from, [-30, 0], [-30, -100], [-35, -100.0002], [-35, -200]);
    expect(level(almost, 1, almost.length - 1)).toHaveLength(almost.length - 2);
    const slanted = path(...from, [-30, 0], [-30, -100], [-35, -100.5], [-35, -200]);
    expect(level(slanted, 1, slanted.length - 1)).toEqual(slanted);
  });
});

describe('the exchange of two lanes', () => {
  const twin = (n: number) => network(`groups: {g: {ports: [p]}, h: {ports: [q]}}
nodes: {a: {group: g}, b: {group: h}}
links: [${Array.from({ length: n }, () => '[g.p, h.q]').join(', ')}]
`);
  /** `n` links from one port to another, with the lanes of the second port in reverse order: each pair crosses. */
  function twisted(n: number) {
    const net = twin(n), base = routed(net, { g: [0, 0, 100, 200], h: [300, 0, 100, 200], a: [10, 60], b: [320, 60] });
    const straight = portLines(net, base, portLineWork(), 'ports') ?? base, d = structuredClone(straight.drawing), lanes = d.links.map(w => w.points.at(-2)!);
    for (const w of d.links) w.points[w.points.length - 2] = lanes.pop()!;
    return { net, crossed: candidate(net, compose(net, d, d.links)) };
  }

  it('changes one port only, also when the two links share both ports', () => {
    const { net, crossed } = twisted(2), work = portLineWork();
    expect(crossed.metrics.crossings).toBe(1);
    const next = portLines(net, crossed, work, 'ports')!;
    expect(next.metrics.crossings).toBe(0);
    expect(evaluate(net, next.drawing).errors).toEqual([]);
    expect(work.exchangeStops).toBe(0);
  });

  it('reports a stop when a pair that crosses is left at the limit', () => {
    const { net, crossed } = twisted(5), work = portLineWork();
    expect(crossed.metrics.crossings).toBe(10);
    portLines(net, crossed, work, 'ports');
    expect(work.checked).toBeLessThanOrEqual(portLineBound(5, 2, 'ports'));
    expect(work.exchangeStops).toBe(1);
  });
});

describe('the links that the pass leaves alone', () => {
  it('are those at a shared port of a node and those between two nodes', () => {
    const doc = pg.parse(readFileSync('test/fixtures/group-ports/a-shared-node-port-keeps-its-comb.yaml', 'utf8')), net = makeNetwork(doc);
    const { recommended } = pg.autoLayout(doc);
    expect(portLinks(net, recommended.drawing).sort()).toEqual(['hall.door~desk.e', 'hall.door~seat.e']);
  });

  it('are all links of a sheet with no end on a frame: no work and no record', () => {
    const net = network('groups: {g: {label: G}}\nnodes: {a: {group: g, ports: [p]}, b: {ports: [p]}, c: {ports: [p]}}\nlinks: [[a.p, b.p], [a.p, c.p]]\n');
    const base = routed(net, { g: [0, 0, 120, 120], a: [40, 50], b: [260, 0], c: [260, 200] }), work = portLineWork();
    for (const mode of ['joint', 'ports', 'bent'] as const) expect(portLines(net, base, work, mode)).toBeUndefined();
    expect(work).toEqual(portLineWork());
    const { work: search } = pg.autoLayout(pg.parse('portograph: 3\nnodes: {a: {ports: [p]}, b: {ports: [p]}}\nlinks: [[a.p, b.p]]\n'));
    expect(search).not.toHaveProperty('portLines');
  });
});

describe('the pass on one search family', () => {
  it('starts on each candidate once and on a fixed number of the best ones again', () => {
    // h2 stands behind h1, so no candidate is free of turns after the joint attempt.
    const net = network(farm), boxes = { ...column, h1: [300, 176], h2: [390, 176], farm: [200, 0, 300, 400] } as const;
    const list = Array.from({ length: portShortlist + 3 }, () => routed(net, boxes)), work = portLineWork();
    straightenPorts(net, list, work);
    expect(work.drawings).toBe(list.length + portShortlist);
  });
});
