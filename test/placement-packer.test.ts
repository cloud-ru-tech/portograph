import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { placementProblems } from '../scripts/sheet-check.mjs';
import { clearExits } from '../src/auto/direct.js';
import { evaluate } from '../src/auto/evaluate.js';
import { GAP, layout, newGeometry, PAD } from '../src/auto/grid/layout.js';
import { buildModel } from '../src/auto/grid/model.js';
import { seedSlots, type Seed } from '../src/auto/grid/relation-seeds.js';
import { relationPacker, type Preferences } from '../src/auto/grid/relations.js';
import { orderForSearch } from '../src/auto/order.js';
import { onFace, placeSolved, type Depths } from '../src/auto/place.js';
import type { Network, Placement, Scene } from '../src/auto/types.js';
import { autoLayout, makeNetwork, parse, type InputDocument } from '../src/index.js';
import { Bounds, half, type Bound } from '../src/placement/bounds.js';
import { requirePossible } from '../src/placement/compile.js';
import { placementErrors } from '../src/placement/measure.js';

const network = (doc: InputDocument) => orderForSearch(makeNetwork(doc));
const body = (s: Scene, id: string) => s.items.find(b => b.id === id)!;
const middle = (s: Scene, id: string) => { const b = body(s, id); return { x: b.x + b.w / 2, y: b.y + b.h / 2 }; };

function solve(doc: InputDocument, { layers = 'hub', axis = 'rows', preferences = 'canonical', policy = 0, outward = false }: Partial<Seed> & { preferences?: Preferences; policy?: number; outward?: boolean } = {}) {
  const net = network(doc), result = placeSolved(net, relationPacker(net, net.relations!, { layers, axis }, preferences), policy, outward);
  return { net, ...result };
}
const extent = (scene: Scene, b: Scene['items'][number]) => {
  const all = [b, ...scene.pins.filter(p => p.owner === b.id)];
  return { left: Math.min(...all.map(r => r.x)), right: Math.max(...all.map(r => r.x + r.w)), top: Math.min(...all.map(r => r.y)), bottom: Math.max(...all.map(r => r.y + r.h)) };
};
/**
 * What is wrong in a solved scene: a relation, a terminal off its face, a member without the padding of its frame (with the
 * title ledge and the terminals of the frame), a frame narrower than its title, or two siblings without a gap. Terminals
 * count with their owner. Each x is rounded to a pixel. A mesh bar is drawn out to its siblings.
 */
function faults(doc: InputDocument, net: Network, scene: Scene): string[] {
  const found = [...placementErrors(net.relations!, scene), ...placementProblems(doc, scene)];
  const of = new Map(scene.items.map(b => [b.id, extent(scene, b)])), items = new Map(net.items.map(b => [b.id, b]));
  const pins = (id: string) => scene.pins.filter(p => p.owner === id);
  for (const b of scene.items) {
    const own = of.get(b.id)!, frame = scene.items.find(f => f.id === b.parent), title = items.get(b.id)!.title;
    for (const p of pins(b.id)) if (!onFace(p, b, 1e-6)) found.push(`${p.id} is off its face`);
    if (b.kind === 'group' && b.w < title.w + 2 * PAD) found.push(`${b.id} is narrower than its title`);
    if (frame) {
      const depth = (side: string) => Math.max(0, ...pins(frame.id).filter(p => p.side === side).map(p => (side === 'N' || side === 'S' ? p.h : p.w) / 2));
      const low = items.get(frame.id)!.titleSide === 'bottom', ledge = items.get(frame.id)!.title.h + 16, x = b.kind === 'mesh' ? Infinity : 1;
      const room = [own.left - frame.x - PAD - depth('W') + x, frame.x + frame.w - own.right - PAD - depth('E') + x,
        own.top - frame.y - PAD - depth('N') - (low ? 0 : ledge) + 1e-6, frame.y + frame.h - own.bottom - PAD - depth('S') - (low ? ledge : 0) + 1e-6];
      if (room.some(r => r < 0)) found.push(`${b.id} has no room in ${frame.id}: ${room.join(', ')}`);
    }
    for (const o of scene.items) if (o.id > b.id && o.parent === b.parent) {
      const q = of.get(o.id)!, bar = b.kind === 'mesh' || o.kind === 'mesh';
      const across = Math.max(own.left - q.right, q.left - own.right), down = Math.max(own.top - q.bottom, q.top - own.bottom);
      if (across < (bar ? 0 : GAP - 1) && down < (bar ? 0 : GAP - 1e-6)) found.push(`${b.id} and ${o.id} are too near: ${across}, ${down}`);
    }
  }
  return found;
}
const sound = (doc: InputDocument, net: Network, scene: Scene) => expect(faults(doc, net, scene)).toEqual([]);

describe('lower bounds', () => {
  /** Longest distances by repeated passes; undefined for a positive cycle. */
  function brute(n: number, bounds: Bound[]) {
    const at = Array<number>(n).fill(0);
    for (let pass = 0; pass <= n; pass++) {
      let moved = false;
      for (const b of bounds) if (at[b.from]! + b.gap > at[b.to]!) { at[b.to] = at[b.from]! + b.gap; moved = true; }
      if (!moved) return at;
    }
    return undefined;
  }
  it('has the least solution after each unit, and a unit with a positive cycle changes nothing', () => {
    let seed = 7;
    const random = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
    let refused = 0;
    for (let round = 0; round < 200; round++) {
      const bounds = new Bounds(), kept: Bound[] = [], n = 3 + random(6);
      for (let v = 0; v < n; v++) bounds.vertex();
      for (let k = 0; k < 8; k++) {
        const unit = Array.from({ length: 1 + random(3) }, (): Bound => ({ from: random(n), to: random(n), gap: random(9) / 2 - 1 }));
        const want = brute(n, [...kept, ...unit]);
        expect(bounds.add(() => unit)).toBe(want !== undefined);
        if (want) kept.push(...unit); else refused++;
        expect(bounds.at).toEqual(brute(n, kept));
      }
    }
    expect(refused).toBeGreaterThan(50);
  });
  it('drops the vertices of a refused unit', () => {
    const bounds = new Bounds(), a = bounds.vertex();
    expect(bounds.add(() => { const v = bounds.vertex(); return [{ from: a, to: v, gap: 1 }, { from: v, to: a, gap: 0 }]; })).toBe(false);
    expect(bounds.at).toEqual([0]);
    expect(bounds.latest(a)).toBe(Infinity);
  });
  it('rounds a length up to half a pixel, and keeps one that is already there', () => {
    expect([half(10), half(10.5), half(10.01), half(10.5 + 1e-12)]).toEqual([10, 10.5, 10.5, 10.5]);
  });
});

/** Bodies of odd and even height that grow with their ports, in unequal frames; `west` has a bottom title. */
const growing = parse(`groups: {west: {titleSide: bottom, label: West}, deep: {parent: west, label: Deep}, east: {label: East}}
nodes:
  a: {group: deep, ports: [p1, p2, p3, p4, p5, p6, p7, p8]}
  b: {group: east, label: "two\\nlines", ports: [q1, q2, q3]}
  c: {group: west}
  d: {group: east, label: "three\\nshort\\nlines"}
  e: {}
links: [[a.p1, c], [a.p2, c], [a.p3, c], [a.p4, c], [a.p5, b.q1], [a.p6, e], [a.p7, e], [b.q2, d], [b.q3, d]]
placement: [{sameRow: [a, b]}, {above: [a, west]}, {sameRow: [c, d]}, {above: [b, e]}]`);

describe('solved scene', () => {
  it('keeps the rows, the frames and the order after growth, and no later step moves a box', () => {
    for (const outward of [false, true]) for (const policy of [0, 1]) {
      const { net, scene, packs } = solve(growing, { policy, outward });
      expect(packs).toBeGreaterThan(2);
      expect(packs).toBeLessThanOrEqual(5);
      expect(net.items.some(item => body(scene, item.id).h > item.h && item.kind === 'node')).toBe(true);
      sound(growing, net, scene);
      expect(middle(scene, 'a').y).toBe(middle(scene, 'b').y);
      expect(middle(scene, 'c').y).toBe(middle(scene, 'd').y);
      const before = scene.items.map(b => [b.id, b.x, b.y, b.w, b.h]);
      clearExits(scene, net);
      expect(scene.items.map(b => [b.id, b.x, b.y, b.w, b.h])).toEqual(before);
    }
  });

  it('stops after five packs when the faces change on each repack, with the last order that fits', () => {
    const doc = parse('nodes: {a: {ports: [p1, p2, p3, p4, p5, p6]}, b: {}}\nlinks: [[a.p1, b], [a.p2, b], [a.p3, b], [a.p4, b], [a.p5, b], [a.p6, b]]\nplacement: [{above: [a, b]}]');
    const net = network(doc), seen: Depths[] = [];
    // `b` goes to another side of `a` on each repack, and `a` never gets the width that its names need.
    const long = { ...net, pins: net.pins.map(p => p.kind === 'named' ? { ...p, w: 60 } : p) };
    const around = [[0, 300], [300, 0], [900, 0], [0, 900], [0, 900]];
    const pack = (sized: Network, depths: Depths): Placement => {
      const [x, y] = around[seen.length]!, size = (id: string) => { const { w, h } = sized.items.find(b => b.id === id)!; return { w, h }; };
      seen.push(depths);
      return { a: { x: 0, y: 0, ...size('a'), ...(seen.length < 5 ? { w: 40 } : {}) }, b: { x: x!, y: y!, ...size('b') } };
    };
    const { scene, packs } = placeSolved(long, pack, 0, false);
    expect([packs, seen.length]).toEqual([5, 5]);
    // The fourth order (south) comes too late to fit, so the third one (east) stays.
    expect(new Set(scene.pins.filter(p => p.kind === 'named').map(p => p.side))).toEqual(new Set(['E']));
    for (const p of scene.pins) expect(onFace(p, body(scene, p.owner), 1e-6), p.id).toBe(true);
    // The first pack allows for a name on each face, turned where the start turns names; later ones read the seats.
    expect(seen[0]!.get('a')).toMatchObject({ N: long.pins[0]!.h / 2, E: 30 });
    expect(Object.values(seen[4]!.get('a')!).filter(d => d > 0).length).toBe(1);
    seen.length = 0;
    placeSolved(long, pack, 0, true);
    expect(seen[0]!.get('a')).toMatchObject({ N: 30, S: 30, E: 30 });
  });

  it('puts unequal peers on one centre under the middle of their provider', () => {
    const core = parse(readFileSync('goldens/synthetic/a-core-map-with-one-dwdm-node-for-each-destination.yaml', 'utf8')
      + 'placement: [{sameRow: [providers_a, providers_b]}, {above: [providers_a, hub_a]}, {above: [providers_b, hub_b]}]\n');
    let unequal = 0;
    for (const layers of ['flow', 'hub'] as const) for (const axis of ['rows', 'relations'] as const) for (const outward of [false, true]) {
      const { net, scene } = solve(core, { layers, axis, outward });
      sound(core, net, scene);
      if (body(scene, 'b1').h !== body(scene, 'b2').h) unequal++;
      for (const [provider, left, right] of [['providers_a', 'a1', 'a2'], ['providers_b', 'b1', 'b2']] as const) {
        expect(middle(scene, left).y).toBe(middle(scene, right).y);
        const [from, to] = [middle(scene, left).x, middle(scene, right).x].sort((a, b) => a - b);
        expect(middle(scene, provider).x).toBeGreaterThan(from!);
        expect(middle(scene, provider).x).toBeLessThan(to!);
      }
    }
    expect(unequal).toBeGreaterThan(0);
  });

  it('gives a frame no more room than its members need, with the title ledge on its side', () => {
    // The row pushes `b` down, and the frame of `b` comes down with it.
    const doc = parse(`groups: {w: {}, e: {}, f: {titleSide: bottom}}
nodes: {a: {group: w}, c: {group: w}, b: {group: e, ports: [long_name]}, d: {group: f}}
links: [[a, c], [c, b.long_name], [c, d]]
placement: [{above: [a, w]}, {sameRow: [c, b, d]}]`);
    const { net, scene } = solve(doc);
    sound(doc, net, scene);
    const room = (id: string) => { const b = body(scene, id), f = body(scene, b.parent!); return [b.y - f.y, f.y + f.h - b.y - b.h]; };
    const item = (id: string) => net.items.find(i => i.id === id)!, ledge = (id: string) => item(id).title.h + 16;
    // Half of the long name would fit over the edges of `b`, but its port stands on a side. The room counts what is there.
    expect(item('b').margin).toBeGreaterThan(20);
    expect(body(scene, 'e').y).toBeGreaterThan(body(scene, 'w').y);
    for (const [id, top, bottom] of [['b', ledge('e'), 0], ['d', 0, ledge('f')]] as const) {
      const [above, below] = room(id), over = scene.pins.filter(p => p.owner === id), b = body(scene, id);
      const side = 16, out = [Math.max(0, ...over.map(p => b.y - p.y)), Math.max(0, ...over.map(p => p.y + p.h - b.y - b.h))];
      for (const [got, want] of [[above!, side + top + out[0]!], [below!, side + bottom + out[1]!]] as const) {
        expect(got).toBeGreaterThanOrEqual(want - 1e-6);
        expect(got).toBeLessThanOrEqual(want + 1);
      }
    }
  });

  it('counts the overhang of a terminal on its own side only', () => {
    const doc = parse(`groups: {g: {}}
nodes: {top: {}, low: {group: g, ports: [a_long_port_name]}, side: {group: g}}
links: [[top, low.a_long_port_name], [low, side]]
placement: [{above: [top, g]}, {sameRow: [low, side]}]`);
    const { net, scene } = solve(doc, { layers: 'flow', outward: true }), low = body(scene, 'low'), frame = body(scene, 'g'), port = scene.pins.find(p => p.owner === 'low' && p.kind === 'named')!;
    sound(doc, net, scene);
    expect(port.side).toBe('N');
    expect(low.y - port.y).toBeGreaterThan(20);
    // The title ledge and the padding stay free over the name; the other sides have the padding alone, or the small dot of a link.
    expect(port.y - frame.y).toBeCloseTo(16 + net.items.find(i => i.id === 'g')!.title.h + 16, 0);
    expect(frame.y + frame.h - low.y - low.h).toBeLessThan(16 + 8);
    const [left, right] = [low, body(scene, 'side')].sort((a, b) => a.x - b.x);
    expect(right!.x - left!.x - left!.w).toBeLessThan(GAP + 16);
  });

  it('keeps the room of side names after a lost cut', () => {
    // `x` stands between two members of the frame, so it can stand neither over the frame nor under it.
    const doc = parse(`groups: {all: {}, g: {parent: all}, h: {parent: all}}
nodes: {c: {group: g}, b: {group: g}, x: {group: all, ports: [name_to_the_frame, name_to_the_other]}, y: {group: h}, z: {group: h}}
links: [[c, x.name_to_the_frame], [b, x.name_to_the_frame], [x.name_to_the_other, y], [x.name_to_the_other, z]]
placement: [{above: [c, x]}, {above: [x, b]}, {above: [y, x]}, {above: [x, z]}]`);
    let sides = '';
    for (const layers of ['flow', 'hub'] as const) for (const axis of ['rows', 'relations', 'columns'] as const) for (const policy of [0, 1]) {
      const { net, scene } = solve(doc, { layers, axis, policy });
      sound(doc, net, scene);
      sides += scene.pins.filter(p => p.kind === 'named').map(p => p.side).join('');
    }
    expect(sides).toMatch(/E.*W|W.*E/);
  });

  it('keeps room for the labels of links between rows and in a column, and for links that jog', () => {
    const gap = (text: string, seed: Partial<Seed>) => {
      const { net, scene } = solve(parse(text), seed), a = extent(scene, body(scene, 'a')), b = extent(scene, body(scene, 'b'));
      return { gap: Math.max(b.top - a.bottom, a.top - b.bottom), label: Math.max(...net.links.map(l => l.label?.h ?? 0)) };
    };
    const rows = gap('nodes: {a: {}, b: {}}\nlinks: [[a, b, {label: two words}]]\nplacement: [{above: [a, b]}]', {});
    expect(rows.label).toBeGreaterThan(5);
    expect(rows.gap).toBeGreaterThanOrEqual(GAP + rows.label + 12);
    const column = gap('nodes: {a: {}, b: {}, c: {}}\nlinks: [[a, b, {label: two words}]]\nplacement: [{sameRow: [a, c]}]', { axis: 'relations' });
    expect(column.gap).toBeGreaterThanOrEqual(GAP + column.label + 12);
  });

  it('pulls each frame down to its members, the inner one first', () => {
    // The row pushes `b` down, and the two frames round it come down with it.
    const doc = parse(`groups: {w: {}, out: {}, in: {parent: out}}
nodes: {a: {group: w}, c: {group: w}, d: {group: w}, b: {group: in}}
links: [[a, c], [c, d], [d, b]]
placement: [{above: [a, c]}, {above: [c, d]}, {sameRow: [d, b]}]`), { net, scene } = solve(doc);
    sound(doc, net, scene);
    const room = (id: string, frame: string) => extent(scene, body(scene, id)).top - body(scene, frame).y - net.items.find(i => i.id === frame)!.title.h - 32;
    expect(room('b', 'in')).toBeLessThan(6);
    expect(room('in', 'out')).toBeLessThan(6);
    expect(body(scene, 'out').y).toBeGreaterThan(body(scene, 'w').y);
  });

  it('keeps the slots of the first pack when the bodies grow, also where a new start would wrap the row', () => {
    const doc = parse('nodes: {top: {}, a: {}, b: {}, c: {}, d: {}}\nlinks: [[top, a], [top, b], [top, c], [top, d]]\nplacement: [{above: [top, a]}]'), net = network(doc);
    const none: Depths = new Map(net.items.map(b => [b.id, { N: 0, E: 0, S: 0, W: 0 }])), wide = { ...net, items: net.items.map(b => ({ ...b, w: b.id === 'top' ? b.w : 400 })) };
    const start = () => relationPacker(net, net.relations!, { layers: 'flow', axis: 'rows' }, 'none');
    const heights = (boxes: Placement) => new Set(['a', 'b', 'c', 'd'].map(id => boxes[id]!.y)).size, pack = start();
    expect([heights(pack(net, none)), heights(pack(wide, none)), heights(start()(wide, none))]).toEqual([1, 1, 2]);
  });

  it('gives a frame in a common row the height that its members need', () => {
    // The row with the lowest node of `w` pushes `b` down, far from `y`. The frame of `b` has a common centre with `x`.
    const doc = parse(`groups: {w: {}, o: {}, e: {parent: o}}
nodes: {a: {group: w}, m: {group: w}, n: {group: w}, c: {group: w}, y: {group: o}, b: {group: e}, x: {group: o}}
links: [[a, m], [m, n], [n, c], [y, b], [y, x], [c, b]]
placement: [{above: [a, m]}, {above: [m, n]}, {above: [n, c]}, {sameRow: [c, b]}]`);
    let rows = 0;
    for (const layers of ['flow', 'hub'] as const) {
      const { net, scene } = solve(doc, { layers }), frame = body(scene, 'e'), title = net.items.find(i => i.id === 'e')!.title.h;
      sound(doc, net, scene);
      if (Math.abs(middle(scene, 'e').y - middle(scene, 'x').y) < 1e-6) rows++;
      expect(frame.h).toBeLessThan(body(scene, 'b').h + title + 16 + 2 * PAD + 14);
    }
    expect(rows).toBeGreaterThan(0);
  });

  it('takes the places along x of the ordinary layout where the slots keep their order', () => {
    const doc = parse(`groups: {g: {}, h: {parent: g}}
nodes: {top: {group: g}, s1: {group: g}, s2: {group: g, label: a wide switch}, s3: {group: h}, s4: {group: h}, out: {}, far: {}}
links: [[top, s1], [top, s2], [top, s3], [top, s4], [s3, out], [s1, far]]
placement: [{above: [top, g]}, {above: [g, out]}]`);
    const net = network(doc);
    // The ordinary layout allows for the margin on each side.
    const none: Depths = new Map(net.items.map(b => [b.id, { N: 0, E: b.kind === 'group' ? 0 : b.margin, S: 0, W: b.kind === 'group' ? 0 : b.margin }]));
    const m = buildModel(net), g = newGeometry(m);
    layout(m, seedSlots(m, net.relations!.statements, { layers: 'flow', axis: 'rows' }).slots, true, g);
    const boxes = relationPacker(net, net.relations!, { layers: 'flow', axis: 'rows' }, 'none')(net, none);
    expect(new Set(m.ids.map(id => boxes[id]!.x)).size).toBeGreaterThan(5);
    for (const [i, id] of m.ids.entries()) expect([id, boxes[id]!.x, boxes[id]!.w]).toEqual([id, Math.round(g.x[i]!), Math.ceil(g.w[i]!)]);
  });
});

/** An order against every link, a nested duo, an empty frame, an isolated node, a mesh and a row that the seed wraps. */
const hard = (flow: string) => parse(`${flow && `sheet: {flow: ${flow}}\n`}groups: {zone: {}, inner: {parent: zone}, void: {label: Void}}
duos: {pair: {nodes: [d1, d2], label: Pair}}
nodes: {s1: {}, s2: {}, s3: {}, s4: {}, s5: {}, s6: {}, s7: {}, s8: {}, s9: {}, top: {}, lone: {}, d1: {group: inner}, d2: {group: inner}, x: {group: zone}, m1: {}, m2: {}, m3: {}}
links: [[top, s1], [top, s2], [top, s3], [top, s4], [top, s5], [top, s6], [top, s7], [top, s8], [top, s9], [d1, d2], [x, d1], [top, m1],
  [m1, m2, {class: sync}], [m1, m3, {class: sync}], [m2, m3, {class: sync}]]
placement: [{above: [s1, top]}, {above: [s9, s1]}, {sameRow: [lone, d1]}, {above: [void, zone]}, {above: [zone, x]}, {above: [m1, m2]}]`);

describe('seeds that the relations oppose', () => {
  it.each(['', 'TB', 'BT', 'LR', 'RL'])('hold with flow "%s", in each start and in a search of grid alone', flow => {
    const doc = hard(flow);
    expect(makeNetwork(doc).items.filter(b => b.kind === 'mesh').length).toBe(1);
    for (const layers of ['hub', 'flow'] as const) for (const axis of ['rows', 'relations', 'columns'] as const) for (const outward of [false, true]) {
      const { net, scene } = solve(doc, { layers, axis, outward });
      sound(doc, net, scene);
    }
    for (const fast of [true, false]) {
      const { recommended, alternatives, work } = autoLayout(doc, { engine: 'grid', fast });
      for (const { drawing } of [recommended, ...alternatives]) expect(evaluate(makeNetwork(doc), drawing).errors).toEqual([]);
      expect(work!.placement!.slots.every(s => s.candidates > 0 || s.duplicateOf !== undefined)).toBe(true);
    }
  }, 60000);

  it.each([['TB', 'y', 1], ['BT', 'y', -1], ['LR', 'x', 1], ['RL', 'x', -1]] as const)('follow flow %s where no relation opposes it', (flow, axis, sign) => {
    const doc = parse(`sheet: {flow: ${flow}}\nnodes: {a: {}, b: {}, c: {}, x: {}, y: {}}\nlinks: [[a, b], [b, c]]\nplacement: [{above: [x, y]}]`);
    const { scene } = solve(doc, { layers: 'flow' }), at = (id: string) => sign * middle(scene, id)[axis];
    expect(at('a')).toBeLessThan(at('b'));
    expect(at('b')).toBeLessThan(at('c'));
  });

  it('draws a chain that no ordinary start draws', () => {
    const chain = parse('nodes: {a: {}, b: {}, c: {}, d: {}, e: {}, f: {}}\nlinks: [[a, b], [b, c], [c, d], [d, e], [e, f], [f, a]]\nplacement: [{above: [a, d]}, {above: [d, b]}, {above: [b, e]}, {above: [e, c]}, {above: [c, f]}]');
    const { recommended, work } = autoLayout(chain);
    expect(recommended.strategy).toBe('relations');
    expect(work!.placement!.ordinary.every(o => o.refused === o.tried && o.tried > 0)).toBe(true);
  });
});

it('chooses preferences in the order of the start, each whole or not at all', () => {
  const doc = parse('nodes: {a: {}, b: {}, c: {}}\nlinks: [[a, b]]\nplacement: [{above: [a, b], strength: preferred}, {above: [b, a], strength: preferred}, {sameRow: [a, c]}]');
  const over = (preferences: Preferences) => { const { scene } = solve(doc, { preferences }); return Math.sign(middle(scene, 'b').y - middle(scene, 'a').y); };
  expect([over('canonical'), over('reverse')]).toEqual([1, -1]);
  // The link puts `a` over `b`. A start without preferences keeps that also when the only preference opposes it.
  const against = parse('nodes: {a: {}, b: {}, c: {}}\nlinks: [[a, b]]\nplacement: [{above: [b, a], strength: preferred}, {sameRow: [a, c]}]');
  for (const [preferences, sign] of [['none', 1], ['canonical', -1], ['reverse', -1]] as const) {
    const { scene } = solve(against, { layers: 'flow', preferences });
    expect([preferences, Math.sign(middle(scene, 'b').y - middle(scene, 'a').y)]).toEqual([preferences, sign]);
  }
});

/** An invented sheet: groups in groups, ports with small and very large names, frame ends, flows and one to three relations. */
function drawn(seed: number): string {
  let state = seed * 7919 + 17;
  const roll = (n: number) => { state = (state * 48271) % 2147483647; return state % n; }, pick = <T>(list: readonly T[]) => list[roll(list.length)]!;
  const groups = Array.from({ length: 1 + roll(3) }, (_, i) => `g${i}`), nodes = Array.from({ length: 4 + roll(4) }, (_, i) => `n${i}`);
  const named = nodes.filter(() => roll(2)), end = (id: string) => named.includes(id) && roll(3) ? `${id}.${pick(['p', 'long_name'])}` : id;
  const links = [...nodes.slice(1).map((id, i) => `[${end(nodes[roll(i + 1)]!)}, ${end(id)}]`), ...(roll(3) ? [] : [`[{group: ${pick(groups)}}, ${pick(nodes)}]`])];
  const any = [...nodes, ...groups], relation = () => {
    const [list, name] = roll(2) ? [nodes, 'sameRow'] : [any, 'above'], a = pick(list);
    return `{${name}: [${a}, ${pick(list.filter(id => id !== a))}]}`;
  };
  return `${roll(3) ? '' : `sheet: {flow: ${pick(['TB', 'BT', 'LR', 'RL'])}}\n`}classes: {big: {portLabel: {fontSize: ${pick([9, 40, 72])}, turn: ${pick(['auto', 'always'])}}}}
groups: {${groups.map((id, i) => `${id}: {${[i && roll(2) ? `parent: ${groups[roll(i)]}` : '', roll(3) ? '' : 'titleSide: bottom', roll(4) ? '' : 'label: A title that is wider than the nodes'].filter(Boolean).join(', ')}}`).join(', ')}}
nodes: {${nodes.map(id => `${id}: {${[roll(3) ? `group: ${pick(groups)}` : '', named.includes(id) ? 'ports: [p, long_name]' : '', roll(2) ? 'class: big' : ''].filter(Boolean).join(', ')}}`).join(', ')}}
links: [${links.join(', ')}]
placement: [${[...new Set(Array.from({ length: 1 + roll(3) }, relation))].join(', ')}]`;
}
it('solves sheets with very large and turned names in each start without a fault', () => {
  let solved = 0, deep = 0;
  for (let seed = 0; seed < 150; seed++) {
    const text = drawn(seed);
    let doc: InputDocument;
    try { doc = parse(text); requirePossible(doc); } catch { continue; }
    for (const [layers, axis, policy, outward] of [['flow', 'rows', 0, true], ['hub', 'relations', 1, false], ['hub', 'rows', 0, false], ['flow', 'columns', 1, false]] as const) {
      const { net, scene } = solve(doc, { layers, axis, policy, outward });
      expect(faults(doc, net, scene), text).toEqual([]);
      solved++;
      if (scene.pins.some(p => (p.side === 'N' || p.side === 'S') && p.h / 2 > GAP)) deep++;
    }
  }
  expect(solved).toBeGreaterThan(200);
  expect(deep).toBeGreaterThan(50);
}, 30000);
