import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layout, render, restoreFinalLayout, score } from '../src/api.js';
import { angularCables } from '../src/auto/angular.js';
import { compose, evaluateSnapshot, scoreRoutes } from '../src/auto/evaluate.js';
import { fabricTrials } from '../src/auto/fabric.js';
import { routeCables } from '../src/auto/route.js';
import { searchFamily } from '../src/auto/search.js';
import { sharedHubTrials } from '../src/auto/shared-hubs.js';
import type { Drawing, Face, Network, Pin, Point, Rect, Scene, Wire } from '../src/auto/types.js';
import { autoLayout, evaluate, makeNetwork, parse, restoreAutoLayout, saveAutoLayout } from '../src/index.js';

/** The input still refuses group ports in a layout, so the test turns the unnamed group ends of a
 * network into one named port of each group (`<group>.door`), with the fan of all its links. */
function nameEnds(net: Network): Network {
  const ends = new Map(net.pins.filter(p => p.kind === 'frame').map(p => [p.id, p.owner + '.door']));
  const label = { text: 'door', font: 9, weight: 400 as const, lineHeight: 11, w: 26, h: 13 };
  const links = net.links.map(l => ({ ...l, from: ends.get(l.from) ?? l.from, to: ends.get(l.to) ?? l.to }));
  const uses = (id: string) => links.reduce((n, l) => n + Number(l.from === id) + Number(l.to === id), 0);
  const doors = [...new Set(ends.values())].map((id): Pin => ({ id, owner: id.split('.')[0]!, kind: 'named', label,
    labelStyle: 'compact', active: true, w: 34, h: 17, ...(uses(id) > 1 ? { fan: 4 + 5 * (uses(id) - 1) } : {}) }));
  return { ...net, links, pins: [...net.pins.filter(p => p.kind !== 'frame'), ...doors] };
}

type Seat = [side: Face, at: number];
/** A scene with fixed boxes. A seat is a side and the distance from the top or left corner. */
function place(net: Network, boxes: Record<string, [number, number, number, number]>, seats: Record<string, Seat>): Scene {
  const items = net.items.map(item => {
    const [x, y, w, h] = boxes[item.id]!, t = item.title;
    return { ...item, x, y, w, h, titleBox: { x: x + (item.kind === 'group' ? 6 : (w - t.w) / 2), y: y + (item.kind === 'group' ? 6 : (h - t.h) / 2), w: t.w, h: t.h } };
  });
  return { items, pins: net.pins.map(pin => {
    const [side, at] = seats[pin.id]!, [x, y, w, h] = boxes[pin.owner]!, row = side === 'N' || side === 'S';
    const cx = row ? x + at : side === 'E' ? x + w : x, cy = row ? side === 'S' ? y + h : y : y + at;
    // A shared port reserves room for its fan along the face.
    const size = { w: row ? Math.max(pin.w, pin.fan ?? 0) : pin.w, h: row ? pin.h : Math.max(pin.h, pin.fan ?? 0) };
    return { ...pin, ...size, side, x: cx - size.w / 2, y: cy - size.h / 2 };
  }) };
}
const centre = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
const pinAt = (scene: Scene, id: string) => centre(scene.pins.find(p => p.id === id)!);

/** `boat` is outside; `lamp` is in `hall`, and `shelf` in `room`, which is in `hall`. */
const doc = parse(`portograph: 3
groups: {hall: {}, room: {parent: hall}}
nodes: {boat: {ports: [q]}, lamp: {group: hall, ports: [p]}, shelf: {group: room, ports: [s]}}
links:
  - [boat.q, hall, {id: outward}]
  - [hall, lamp.p, {id: inward}]
  - [room, hall, {id: nested}]
  - [shelf.s, room, {id: deep}]
`);
const boxes = { boat: [0, 100, 90, 60], hall: [240, 0, 560, 320], lamp: [340, 60, 90, 60], room: [580, 100, 180, 180], shelf: [630, 170, 90, 60] } satisfies Record<string, [number, number, number, number]>;

/** One link of the sheet, in the same scene, with named or unnamed group ends. */
function single(id: string, named: boolean, seats: Record<string, Seat>, sheet = doc) {
  const all = makeNetwork(sheet), link = all.links.find(l => l.id === id)!;
  const kept: Network = { ...all, links: [link], pins: all.pins.filter(p => p.kind === 'named' || p.id === link.from || p.id === link.to) };
  const net = named ? nameEnds(kept) : kept;
  const wire = net.links[0]!;
  const place1: Record<string, Seat> = { 'boat.q': ['E', 30], 'lamp.p': ['W', 30], 'shelf.s': ['W', 30] };
  if (seats.from) place1[wire.from] = seats.from;
  if (seats.to) place1[wire.to] = seats.to;
  const scene = place(net, boxes, place1);
  return { net, scene, wire };
}
/** The errors about the side of an end, for a link drawn through `via`. */
function check(id: string, named: boolean, seats: Record<string, Seat>, via: [number, number][], sheet = doc) {
  const { net, scene, wire } = single(id, named, seats, sheet);
  const points = [pinAt(scene, wire.from), ...via.map(([x, y]) => ({ x, y })), pinAt(scene, wire.to)];
  const drawing = compose(net, scene, [{ ...wire, points }]);
  return { net, drawing, errors: evaluate(net, drawing).errors };
}

describe.each([['an unnamed end', false], ['a named port', true]])('the check of the side of a frame, %s', (_name, named) => {
  it('accepts an outward link that arrives from outside', () => {
    expect(check('outward', named, { to: ['W', 130] }, []).errors).toEqual([]);
  });

  it('refuses an outward link that arrives through the frame', () => {
    // Round the top of the hall and in through its east side, then west to the port from inside.
    const { errors } = check('outward', named, { to: ['W', 130] }, [[130, 130], [130, -30], [830, -30], [830, 40], [500, 40], [500, 130]]);
    expect(errors.join()).toContain('Link outward leaves');
    expect(errors.join()).toContain('to the wrong side of the frame of hall');
  });

  it('refuses a second crossing also when the end itself leaves to its side', () => {
    const { errors } = check('outward', named, { to: ['W', 160] }, [[130, 130], [130, -30], [300, -30], [300, 40], [200, 40], [200, 160]]);
    expect(errors).toEqual(['Link outward crosses the frame of its own end on hall']);
  });

  it('accepts an inward link in the frame, and refuses one that starts outside or leaves it', () => {
    expect(check('inward', named, { from: ['W', 90] }, []).errors).toEqual([]);
    expect(check('inward', named, { from: ['W', 200] }, [[200, 200], [200, 40], [300, 40], [300, 90]]).errors.join()).toContain('leaves');
    expect(check('inward', named, { from: ['W', 200] }, [[300, 200], [300, 350], [200, 350], [200, 40], [310, 40], [310, 90]]).errors)
      .toEqual(['Link inward crosses the frame of its own end on hall']);
  });

  it('refuses a first run along the frame line: it leaves to no side', () => {
    expect(check('inward', named, { from: ['W', 200] }, [[240, 240], [300, 240], [300, 90]]).errors.join()).toContain('leaves');
  });

  it('keeps a link from a nested frame to its parent between the two frames', () => {
    // `room` is in `hall`: outward at the room, inward at the hall.
    expect(check('nested', named, { from: ['W', 90], to: ['W', 190] }, []).errors).toEqual([]);
    expect(check('nested', named, { from: ['W', 90], to: ['W', 190] }, [[560, 190], [560, 290], [200, 290], [200, 190]]).errors.join())
      .toContain('to the wrong side of the frame of hall');
    expect(check('nested', named, { from: ['N', 20], to: ['W', 40] }, [[600, 150], [560, 150], [560, 40]]).errors.join())
      .toContain('to the wrong side of the frame of room');
  });

  it('keeps a link between two ends on one frame inside', () => {
    const own = parse('portograph: 3\ngroups: {hall: {}, room: {parent: hall}}\n' +
      'nodes: {boat: {ports: [q]}, lamp: {group: hall, ports: [p]}, shelf: {group: room, ports: [s]}}\nlinks: [[hall, hall, {id: own}]]\n');
    if (named) return; // A link from a port to itself is a later ticket; two dots are two ends.
    expect(check('own', named, { from: ['W', 200], to: ['S', 60] }, [[300, 200]], own).errors).toEqual([]);
    expect(check('own', named, { from: ['W', 200], to: ['S', 60] }, [[200, 200], [200, 350], [300, 350]], own).errors.join()).toContain('leaves');
  });
});

it('keeps a link between two named ports of one group inside', () => {
  const own = parse('portograph: 3\ngroups: {hall: {}}\nnodes: {}\nlinks: [[hall, hall, {id: own}]]\n');
  const raw = makeNetwork(own);
  const pins = nameEnds(raw).pins, link = raw.links[0]!;
  const net: Network = { ...raw, links: [{ ...link, from: 'hall.door', to: 'hall.back' }],
    pins: [{ ...pins[0]!, fan: undefined }, { ...pins[0]!, fan: undefined, id: 'hall.back' }].map(({ fan: _, ...p }) => p) };
  const scene = place(net, { hall: [0, 0, 300, 200] }, { 'hall.door': ['W', 120], 'hall.back': ['S', 200] });
  const errors = (points: Point[]) => evaluate(net, compose(net, scene, [{ ...net.links[0]!, points }])).errors;
  expect(errors([{ x: 0, y: 120 }, { x: 200, y: 120 }, { x: 200, y: 200 }])).toEqual([]);
  expect(errors([{ x: 0, y: 120 }, { x: -40, y: 120 }, { x: -40, y: 260 }, { x: 200, y: 260 }, { x: 200, y: 200 }]).join())
    .toContain('to the wrong side of the frame of hall');
  for (const router of [routeCables, angularCables]) expect(errors(router(net, scene)[0]!.points), router.name).toEqual([]);
});

describe.each([['routeCables', routeCables], ['angularCables', angularCables]] as const)('%s', (_name, router) => {
  it.each([false, true])('draws each kind of end to its side (named: %s)', named => {
    const cases: [string, Record<string, Seat>][] = [
      ['outward', { to: ['W', 130] }], ['outward', { to: ['E', 130] }], ['outward', { to: ['N', 300] }],
      ['inward', { from: ['W', 90] }], ['inward', { from: ['E', 60] }], ['inward', { from: ['S', 100] }],
      ['nested', { from: ['W', 90], to: ['W', 190] }], ['nested', { from: ['E', 90], to: ['N', 200] }],
      ['deep', { to: ['W', 100] }], ['deep', { to: ['E', 100] }],
    ];
    for (const [id, seats] of cases) {
      const { net, scene } = single(id, named, seats);
      expect(scoreRoutes(net, compose(net, scene, router(net, scene))).errors, `${id} ${JSON.stringify(seats)}`).toEqual([]);
    }
  });

  it('spreads the lanes of each direction of a shared port apart', () => {
    const names = ['a', 'b', 'c'];
    const sheet = parse(`portograph: 3\ngroups: {hall: {}}\nnodes:\n${names.map(n => `  ${n}: {group: hall, ports: [p]}\n  ${n}2: {ports: [p]}\n`).join('')}` +
      `links:\n${names.map(n => `  - [${n}2.p, hall]\n  - [hall, ${n}.p]\n`).join('')}`);
    const net = nameEnds(makeNetwork(sheet));
    const at: Record<string, [number, number, number, number]> = { hall: [300, 0, 400, 400] }, seats: Record<string, Seat> = { 'hall.door': ['W', 200] };
    names.forEach((n, i) => {
      at[n] = [560, 40 + 120 * i, 80, 60]; at[n + '2'] = [0, 40 + 120 * i, 80, 60];
      seats[n + '.p'] = ['W', 30]; seats[n + '2.p'] = ['E', 30];
    });
    const scene = place(net, at, seats), door = scene.pins.find(p => p.id === 'hall.door')!;
    const wires = router(net, scene);
    expect(evaluate(net, compose(net, scene, wires)).errors).toEqual([]);
    // Where each link crosses the face of the box: three lanes on each side, with the middle one at the centre.
    const lane = (w: Wire) => (w.to === door.id ? w.points.at(-2)! : w.points[1]!).y - 200;
    for (const group of [wires.filter(w => w.to === door.id), wires.filter(w => w.from === door.id)]) {
      const lanes = group.map(lane).sort((x, y) => x - y);
      expect(new Set(lanes).size).toBe(3);
      expect(lanes[1]).toBeCloseTo(0, 6);
      expect(lanes[0]).toBeCloseTo(-lanes[2]!, 6);
    }
  });
});

describe('an old saved layout with unnamed group ends', () => {
  // Main 10a57e60 saved it: the link between two ends of one group ran outside the frame.
  const text = readFileSync('test/fixtures/group-ports/dots-on-one-group.yaml', 'utf8');
  const saved = readFileSync('test/fixtures/group-ports/dots-on-one-group.saved-0.8.json', 'utf8');
  const old = JSON.parse(saved).drawing as Drawing;

  it('fails the check of a new drawing', () => {
    const net = makeNetwork(parse(text));
    expect(evaluate(net, old).errors.join()).toContain('to the wrong side of the frame of g');
    expect(scoreRoutes(net, old).errors.join()).toContain('to the wrong side of the frame of g');
    expect(score({ document: parse(text), drawing: old }).errors.join()).toContain('to the wrong side of the frame of g');
  });

  it('replays byte for byte, renders and works as the previous drawing', () => {
    const document = parse(text), drawing = restoreAutoLayout(document, saved);
    expect(saveAutoLayout(document, drawing)).toBe(saved);
    const model = restoreFinalLayout(saved);
    expect(score(model).errors).toEqual([]);
    expect(model.drawing).toEqual(drawing);
    expect(render(model)).toContain('<svg');
    const next = layout(document, { previous: saved });
    expect(score(next).errors).toEqual([]);
  });

  it('is an exemption of the unnamed end alone', () => {
    // The same wrong side on a named port, which no old drawing can have, is refused in a saved drawing too.
    const named = check('outward', true, { to: ['W', 130] }, [[130, 130], [130, -30], [830, -30], [830, 40], [500, 40], [500, 130]]);
    expect(evaluateSnapshot(named.net, named.drawing, 'replayed').errors.join()).toContain('to the wrong side of the frame of hall');
    const dot = check('outward', false, { to: ['W', 130] }, [[130, 130], [130, -30], [830, -30], [830, 40], [500, 40], [500, 130]]);
    expect(evaluateSnapshot(dot.net, dot.drawing, 'replayed').errors).toEqual([]);
    // A record that calls the port unnamed does not match the topology.
    const forged = structuredClone(named.drawing);
    forged.pins.find(p => p.id === 'hall.door')!.kind = 'frame';
    expect(evaluateSnapshot(named.net, forged, 'replayed').errors.join()).toContain('Missing or invalid port hall.door');
  });
});

describe('the search with named ports on a frame', () => {
  it('does not take a sheet with a group port for a fabric or shared hubs', () => {
    // One link for each port, so only the owner tells that the port is not on a node.
    const nodes = [...'abc', ...'xyz'], rows = [...'abc'].flatMap(a => [...'xyz'].map(x => `  - [${a}.${x}, ${x}.${a}]\n`)).join('');
    const sheet = parse(`portograph: 3\ngroups: {hall: {}}\nnodes:\n${nodes.map(n => `  ${n}: {group: hall, ports: [${(('abc').includes(n) ? [...'xyz'] : [...'abc', 'up']).join(', ')}]}\n`).join('')}` +
      `links:\n${rows}  - [x.up, hall]\n`);
    const net = nameEnds(makeNetwork(sheet));
    expect(net.pins.some(p => p.fan)).toBe(false);
    expect([...fabricTrials(net)]).toEqual([]);
    expect([...sharedHubTrials(net)]).toEqual([]);
  });

  it('gives only drawings whose ends keep their side, in all families', () => {
    const sheet = parse(`portograph: 3
groups: {site: {}, hall: {parent: site}, yard: {}}
nodes:
  isp: {ports: [a, b]}
  r1: {group: hall, ports: [up, down]}
  r2: {group: hall, ports: [up, down]}
  sw: {group: site, ports: [u, v, w]}
  far: {group: yard, ports: [p]}
links:
  - [isp.a, site]
  - [site, hall]
  - [hall, r1.up]
  - [hall, r2.up]
  - [r1.down, sw.u]
  - [r2.down, sw.v]
  - [isp.b, yard]
  - [yard, far.p]
  - [sw.w, site]
`);
    const net = nameEnds(makeNetwork(sheet));
    let drawn = 0;
    for (const family of ['established', 'general'] as const) {
      const { candidates } = searchFamily({ net, only: undefined, fast: true, family });
      expect(candidates.length, family).toBeGreaterThan(0);
      for (const { drawing } of candidates) {
        drawn++;
        expect(evaluate(net, drawing).errors).toEqual([]);
      }
    }
    expect(drawn).toBeGreaterThan(1);
  });

  it('draws a link between two ends of one group inside', () => {
    const document = parse(readFileSync('test/fixtures/group-ports/dots-on-one-group.yaml', 'utf8'));
    const { recommended, alternatives } = autoLayout(document);
    for (const { drawing } of [recommended, ...alternatives]) {
      const frame = drawing.items.find(b => b.id === 'g')!;
      for (const p of drawing.links.find(w => w.id === 'g~g')!.points) {
        expect(p.x >= frame.x - 1e-5 && p.x <= frame.x + frame.w + 1e-5 && p.y >= frame.y - 1e-5 && p.y <= frame.y + frame.h + 1e-5).toBe(true);
      }
    }
  });
});
