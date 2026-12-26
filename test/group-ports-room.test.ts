import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as pg from '../src/index.js';
import { clearExits } from '../src/auto/direct.js';
import { placeFree } from '../src/auto/free.js';
import { generalPlacements } from '../src/auto/general.js';
import { gridCache, placeGrid } from '../src/auto/grid.js';
import { makeNetwork } from '../src/auto/network.js';
import { orientGroups } from '../src/auto/orient.js';
import { needsRoom, placeScene, type PackWork, type Placer } from '../src/auto/place.js';
import type { Face, Network, Placement, Rect, Scene } from '../src/auto/types.js';

/** The inner room of a frame for the boxes of its own ports (ADR-0033, ticket 07): only on the sides that hold a
 * box, in every packer, with a bounded loop between side and size. */

const read = (yaml: string) => pg.parse('portograph: 3\n' + yaml);
const network = (yaml: string) => makeNetwork(read(yaml));
const pin = (scene: Scene, id: string) => scene.pins.find(p => p.id === id)!;
const body = (scene: Scene, id: string) => scene.items.find(b => b.id === id)!;
const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const none = { N: 0, E: 0, S: 0, W: 0 };
/** The clear distance from each line of a frame to the nearest member body. */
const insets = (boxes: Placement, frame: string, members: readonly string[]): Record<Face, number> => {
  const f = boxes[frame]!, m = members.map(id => boxes[id]!);
  return {
    N: Math.min(...m.map(b => b.y)) - f.y, S: f.y + f.h - Math.max(...m.map(b => b.y + b.h)),
    W: Math.min(...m.map(b => b.x)) - f.x, E: f.x + f.w - Math.max(...m.map(b => b.x + b.w)),
  };
};

const sheet = `
groups: {hall: {label: Hall, ports: [gate-of-the-long-road]}}
nodes: {lamp: {ports: [a]}, pine: {group: hall, ports: [a, b]}, oak: {group: hall, ports: [a]}}
links: [[lamp.a, hall.gate-of-the-long-road], [hall.gate-of-the-long-road, pine.a], [pine.b, oak.a]]`;

describe('a packer and the inner room of a frame', () => {
  const net = network(sheet), members = ['pine', 'oak'];
  const packers: [string, (n: Network) => Placement][] = [
    ['grid', n => placeGrid(n, 0)],
    ['free', n => placeFree(n, 0)],
    ['general', n => generalPlacements(net)[0]!(n)],
  ];

  it.each(packers)('%s adds the room to the pad of its side and moves no other side', (_, pack) => {
    const plain = insets(pack(net), 'hall', members);
    for (const side of ['E', 'S', 'W'] as const) {
      const roomy = insets(pack({ ...net, room: { hall: { ...none, [side]: 20 } } }), 'hall', members);
      for (const other of ['N', 'E', 'S', 'W'] as const) expect(roomy[other], `${side} ${other}`).toBeCloseTo(plain[other] + (other === side ? 20 : 0), 6);
    }
  });

  it.each(packers)('%s lets the title strip hold the room of the top, up to its height', (_, pack) => {
    const plain = insets(pack(net), 'hall', members);
    expect(insets(pack({ ...net, room: { hall: { ...none, N: 8 } } }), 'hall', members).N).toBeCloseTo(plain.N, 6);
    const deep = insets(pack({ ...net, room: { hall: { ...none, N: 60 } } }), 'hall', members);
    expect(deep.N).toBeGreaterThan(plain.N);
    expect(deep.N).toBeGreaterThanOrEqual(60);
    expect(deep.S).toBeCloseTo(plain.S, 6);
  });

  // The strip of the title above the members: the pad under it is not part of it (grid/layout.ts, free/graph.ts).
  const strip = net.items.find(b => b.id === 'hall')!.title.h + 16;
  it.each(packers)('%s keeps the pad of the top under the room that the title strip does not hold', (_, pack) => {
    const plain = insets(pack(net), 'hall', members);
    const deep = insets(pack({ ...net, room: { hall: { ...none, N: strip + 20 } } }), 'hall', members);
    // The room is the inner half of a box less the half of a dot, which the pad holds. So the pad stays.
    expect(deep.N).toBeGreaterThanOrEqual(plain.N + 20 - 1);
    expect(deep.N).toBeLessThanOrEqual(plain.N + 20 + 1);
  });

  it.each(packers)('%s reads the room of a frame only from its own entry', (_, pack) => {
    // A group with the name of a key that every object inherits, and no entry in the table.
    for (const id of ['constructor', 'toString', 'valueOf', 'hasOwnProperty']) {
      const odd = network(sheet.replace('groups: {', `groups: {${id}: {}, `).replace('lamp: {ports: [a]}', `lamp: {group: ${id}, ports: [a]}`));
      const place = pack === packers[2]![1] ? (n: Network) => generalPlacements(odd)[0]!(n) : pack;
      const plain = place(odd), roomy = place({ ...odd, room: { hall: { ...none, E: 20 } } });
      for (const box of Object.values(roomy)) for (const v of [box.x, box.y, box.w, box.h]) expect(Number.isFinite(v), id).toBe(true);
      expect(roomy[id]!.w, id).toBeCloseTo(plain[id]!.w, 6);
      expect(roomy[id]!.h, id).toBeCloseTo(plain[id]!.h, 6);
    }
  });

  it('a reflection leaves a frame inside with unequal room as the packer made it', () => {
    const nested = network(`
groups: {yard: {}, hall: {parent: yard, ports: [gate-of-the-long-road]}}
nodes: {lamp: {ports: [a]}, moss: {ports: [a]}, pine: {group: hall, ports: [a]}, oak: {group: hall, ports: [a]}, elm: {group: yard, ports: [a, b]}}
links: [[lamp.a, hall.gate-of-the-long-road], [hall.gate-of-the-long-road, pine.a], [pine, oak], [oak.a, elm.a], [elm.b, moss.a]]`);
    const inner = (boxes: Placement) => insets(boxes, 'hall', ['pine', 'oak']);
    let mirrored = 0;
    for (const [room, sides] of [[{ ...none, W: 24 }, ['W', 'E']], [{ ...none, S: 24 }, ['N', 'S']]] as const) {
      const sized = { ...nested, room: { hall: room } }, packed = placeGrid(sized, 0), before = inner(packed);
      // Each place of the node outside asks for another reflection of the yard.
      for (const at of [[-400, 0], [900, 0], [0, -400], [0, 900]] as const) {
        const moved = { ...structuredClone(packed), lamp: { ...packed.lamp!, x: at[0], y: at[1] } };
        const after = inner(orientGroups(sized, moved));
        for (const side of sides) expect(after[side]).toBe(before[side]);
        if (JSON.stringify(after) !== JSON.stringify(before)) mirrored++;
      }
    }
    // The other axis, with equal room on its two sides, is still reflected.
    expect(mirrored).toBeGreaterThan(0);
  });

  it('the grid search keeps its slots when only the room changes', () => {
    const grid = gridCache();
    const sized = { ...net, room: { hall: { ...none, W: 10 } } };
    grid.place(sized, 0);
    expect(grid.stats.searches).toBe(1);
    const next = grid.place({ ...net, room: { hall: { ...none, E: 30 } } }, 0);
    expect(grid.stats.searches).toBe(1);
    expect(next).toEqual(grid.place({ ...net, room: { hall: { ...none, E: 30 } } }, 0));
    // Another size is another search.
    grid.place({ ...net, items: net.items.map(b => b.id === 'pine' ? { ...b, w: b.w + 40 } : b), room: { hall: { ...none, E: 30 } } }, 0);
    expect(grid.stats.searches).toBe(2);
  });

  it('the grid search keeps its slots at the first change from no room to room', () => {
    // The first pack of each scene has no room. Three members in a chain: a search with room found another arrangement.
    const chain = network(`
groups: {wood: {label: Tall tree in the forest, ports: [p]}}
nodes: {lamp: {}, ash: {group: wood}, elm: {group: wood}, fir: {group: wood}}
links: [[lamp, wood.p], [ash, elm], [elm, fir]]`);
    // The same slots can round to another pixel, so two members in one column or row count as level within 1 px.
    const way = (d: number) => Math.abs(d) <= 1 ? 0 : Math.sign(d);
    const ids = ['ash', 'elm', 'fir'], order = (at: Placement) => ids.flatMap(a => ids.map(b => [way(at[a]!.x + at[a]!.w / 2 - at[b]!.x - at[b]!.w / 2), way(at[a]!.y - at[b]!.y)]));
    for (const variant of [0, 1, 2]) {
      const grid = gridCache(), bare = grid.place(chain, variant);
      expect(grid.stats.searches).toBe(1);
      for (const side of ['N', 'E', 'S', 'W'] as const) {
        const roomy = grid.place({ ...chain, room: { wood: { ...none, [side]: 6.5 } } }, variant);
        expect(grid.stats.searches, `${variant} ${side}`).toBe(1);
        expect(order(roomy), `${variant} ${side}`).toEqual(order(bare));
      }
      // The network without room is still the same placement, and a caller cannot change it.
      bare.wood!.x = 1e6;
      expect(grid.place(chain, variant).wood!.x).not.toBe(1e6);
      expect(grid.stats.searches).toBe(1);
    }
  });
});

describe('the room that a scene asks for', () => {
  /** Each network that the packer got, with the placement of `place`. */
  const spy = (place: Placer) => {
    const rooms: (Network['room'])[] = [];
    const packer: Placer = (n, variant) => { rooms.push(structuredClone(n.room)); return place(n, variant); };
    return { rooms, packer };
  };

  it('is the inner half of the deepest box of a side, less the half of a dot, and nothing on the other sides', () => {
    const net = network(sheet.replace('nodes:', 'sheet: {flow: LR}\nnodes:'));
    const { rooms, packer } = spy(placeGrid);
    const scene = placeScene(net, packer, 0), port = pin(scene, 'hall.gate-of-the-long-road');
    expect(port.side).toBe('W');
    expect(rooms[0]).toBeUndefined();
    expect(rooms.at(-1)).toEqual({ hall: { ...none, W: port.w / 2 - 3 } });
    // The box is clear of the members by the pad that every frame has.
    const frame = body(scene, 'hall');
    for (const id of ['pine', 'oak']) expect(body(scene, id).x - (frame.x + port.w / 2)).toBeGreaterThanOrEqual(16 - 3);
  });

  it.each([
    ['a sheet with dots', sheet.replace('ports: [gate-of-the-long-road]', '').replaceAll('hall.gate-of-the-long-road', 'hall')],
    ['a sheet with no end on a frame', sheet.replace('ports: [gate-of-the-long-road]', '').replace('[lamp.a, hall.gate-of-the-long-road], [hall.gate-of-the-long-road, pine.a]', '[lamp.a, pine.a]')],
  ])('%s asks for none', (_, yaml) => {
    const net = network(yaml), { rooms, packer } = spy(placeGrid);
    placeScene(net, packer, 0);
    expect(needsRoom(net)).toBe(false);
    expect(rooms.every(r => r === undefined)).toBe(true);
  });

  it('gives room for the box of a declared port with no link, and its frame keeps the authored title side', () => {
    // A declared group port is new input: its sheet may change though no link ends on the frame (ADR-0033).
    const yaml = `
groups: {yard: {label: Yard of the old mill, titleSide: bottom, ports: [gate-of-the-long-road]}}
nodes: {lamp: {}, ash: {group: yard}}
links: [[ash, lamp]]`;
    const net = network(yaml), { rooms, packer } = spy(placeGrid);
    const scene = placeScene(net, packer, 0), port = pin(scene, 'yard.gate-of-the-long-road');
    expect(port.active).toBe(false);
    expect(needsRoom(net)).toBe(true);
    const depth = port.side === 'N' || port.side === 'S' ? port.h : port.w;
    expect(depth / 2 - 3).toBeGreaterThan(0);
    expect(rooms.at(-1)).toEqual({ yard: { ...none, [port.side]: depth / 2 - 3 } });
    expect(overlap(port, body(scene, 'ash'))).toBe(false);
    const low = (frame: Rect & { titleBox: Rect }) => frame.titleBox.y + frame.titleBox.h / 2 > frame.y + frame.h / 2;
    for (const fast of [true, false]) {
      const { recommended, alternatives } = pg.autoLayout(read(yaml), { fast });
      for (const { drawing } of [recommended, ...alternatives]) expect(low(drawing.items.find(b => b.id === 'yard')!), `${fast}`).toBe(true);
    }
  });

  it('ends after five packs when side and size chase each other, with room for the seats that it keeps', () => {
    const net = network(sheet);
    // A packer that mirrors the node outside at each pack: the port wants the other side each time.
    let turn = 0;
    const mirror: Placer = n => {
      const at = placeGrid(n, 0), frame = at.hall!, left = turn++ % 2 === 0;
      return { ...at, lamp: { ...at.lamp!, x: left ? frame.x - 300 : frame.x + frame.w + 300, y: frame.y + frame.h / 2 - at.lamp!.h / 2 } };
    };
    const { rooms, packer } = spy(mirror), work: PackWork = { scenes: 0, packs: 0, union: 0, most: 0 };
    const scene = placeScene(net, packer, 0, false, { work });
    expect(rooms.length).toBe(5);
    expect(work).toEqual({ scenes: 1, packs: 5, union: 1, most: 5 });
    const last = rooms.at(-1)!.hall!, port = pin(scene, 'hall.gate-of-the-long-road');
    // The last pack had the room of both sides, and the port stands on one of them.
    expect(last.W).toBeGreaterThan(0);
    expect(last.E).toBeGreaterThan(0);
    expect(last[port.side]).toBeGreaterThanOrEqual(port.w / 2 - 3);
    const frame = body(scene, 'hall');
    for (const id of ['pine', 'oak']) expect(overlap(port, body(scene, id))).toBe(false);
    expect(port.side === 'W' ? port.x + port.w / 2 : port.x + port.w / 2 - frame.w).toBeCloseTo(frame.x, 6);
  });

  it('keeps the members of a group with a bottom title clear of a box on its top side', () => {
    const net = network(`
classes: {tall: {portLabel: {turn: always}}}
sheet: {flow: TB}
groups: {hall: {label: Hall of trees, titleSide: bottom, class: tall, ports: [gate-of-the-long-road]}}
nodes: {lamp: {ports: [a]}, pine: {group: hall, ports: [a]}, oak: {group: hall, ports: [a]}}
links: [[lamp.a, hall.gate-of-the-long-road], [hall.gate-of-the-long-road, pine.a], [hall.gate-of-the-long-road, oak.a]]`);
    for (const pack of [placeGrid, placeFree]) {
      const scene = placeScene(net, pack, 0);
      clearExits(scene, net);
      const port = pin(scene, 'hall.gate-of-the-long-road'), frame = body(scene, 'hall');
      expect(port.side).toBe('N');
      expect(port.h).toBeGreaterThan(60);
      expect(frame.titleBox.y + frame.titleBox.h / 2).toBeGreaterThan(frame.y + frame.h / 2);
      for (const p of scene.pins.filter(p => p.owner === 'pine' || p.owner === 'oak')) expect(p.y - (port.y + port.h)).toBeGreaterThanOrEqual(8);
    }
  });
});

describe('the room of a scene and the names of its groups', () => {
  const engines = [undefined, 'free', 'grid', 'general'] as const;
  // A group with the name of a key that every object inherits has no entry in the room table.
  it.each(['constructor', 'toString', 'valueOf', 'hasOwnProperty'])('a group with the ID %s and no port gets a drawing in each engine', id => {
    const doc = read(`groups: {${id}: {}, hall: {ports: [gate]}}\nnodes: {lamp: {group: ${id}}}\nlinks: [[lamp, hall.gate]]`);
    for (const engine of engines) {
      const { recommended } = pg.autoLayout(doc, { engine, fast: true });
      expect(pg.evaluate(makeNetwork(doc), recommended.drawing).errors, `${engine}`).toEqual([]);
    }
  });

  it.each(['constructor', 'toString', 'valueOf'])('a passage through two frames, one with the ID %s, gets a drawing in each engine', id => {
    const doc = read(`groups: {${id}: {ports: [gate-of-the-long-road]}, hall: {ports: [gate]}}\nnodes: {lamp: {group: ${id}}, pine: {group: hall}}\n` +
      `links: [[lamp, ${id}.gate-of-the-long-road], [${id}.gate-of-the-long-road, hall.gate], [hall.gate, pine]]`);
    for (const engine of engines) expect(() => pg.autoLayout(doc, { engine, fast: true }), `${engine}`).not.toThrow();
  });

  it('keeps a child frame clear of a deep box on the top of its owner before routing, in each packer', () => {
    const net = network(`
classes: {tall: {portLabel: {turn: always, fontSize: 36}}}
sheet: {flow: TB}
groups: {hall: {class: tall, ports: [uplink]}, nook: {parent: hall}}
nodes: {lamp: {}}
links: [[lamp, hall.uplink]]`);
    for (const pack of [placeFree, placeGrid, generalPlacements(net)[0]!]) for (const variant of [0, 1]) {
      const scene = placeScene(net, pack, variant), port = pin(scene, 'hall.uplink'), child = body(scene, 'nook');
      expect(port.side).toBe('N');
      expect(port.h).toBeGreaterThan(100);
      // The inner half of the box, and the pad of a frame under it.
      expect(child.y - (port.y + port.h)).toBeGreaterThanOrEqual(8);
    }
  });
});

describe('the check of a port and the frames in its group', () => {
  const doc = read('groups: {yard: {ports: [uplinkabc]}, hall: {parent: yard}}\nnodes: {}');
  const net = makeNetwork(doc);

  it.each([[undefined, true], [undefined, false], ['free', false], ['grid', false], ['general', false]] as const)(
    'gives a drawing with the port clear of the child frame, engine %s, fast %s', (engine, fast) => {
      const result = pg.autoLayout(doc, { engine, fast });
      for (const { drawing } of [result.recommended, ...result.alternatives]) {
        expect(overlap(pin(drawing, 'yard.uplinkabc'), body(drawing, 'hall'))).toBe(false);
        expect(pg.evaluate(net, drawing).errors).toEqual([]);
      }
    });

  it('refuses a port that overlaps a child frame of its owner', () => {
    const { drawing } = pg.autoLayout(doc, { fast: true }).recommended;
    const port = pin(drawing, 'yard.uplinkabc');
    // Move the child frame under the inner half of the box.
    const moved = structuredClone(drawing), hall = body(moved, 'hall');
    const dx = port.x + port.w / 2 - hall.w / 2 - hall.x, dy = port.y + port.h / 2 - 1 - hall.y + (port.side === 'S' ? 2 - hall.h : 0);
    hall.x += dx; hall.y += dy; hall.titleBox.x += dx; hall.titleBox.y += dy;
    if (port.side === 'E') { hall.x = port.x + 2 - hall.w; hall.y = port.y; }
    if (port.side === 'W') { hall.x = port.x + port.w - 2; hall.y = port.y; }
    hall.titleBox = { ...hall.titleBox, x: hall.x + 6, y: hall.y + 20 };
    expect(overlap(port, hall)).toBe(true);
    expect(pg.evaluate(net, moved).errors).toContain('Port yard.uplinkabc overlaps the frame of hall in its own group');
  });
});

describe('the starts of a sheet whose frames need room', () => {
  const reasons = (yaml: string, options: pg.LayoutOptions) => pg.autoLayout(read(yaml), options).refused.flatMap(r => r.errors).filter(e => e.includes('no inner room'));

  it('leaves the mesh rows out, with a reason', () => {
    const mesh = `
groups: {hall: {ports: [gate-of-the-long-road]}}
nodes: {lamp: {}, pine: {group: hall}, oak: {group: hall}, elm: {group: hall}}
links:
  - [pine, oak, {class: sync}]
  - [oak, elm, {class: sync}]
  - [elm, pine, {class: sync}]
  - [lamp, hall.gate-of-the-long-road]
  - [hall.gate-of-the-long-road, pine]`;
    expect(reasons(mesh, { engine: 'grid', fast: false })).toContain('The mesh rows start has no inner room for the ports of a group');
    expect(reasons(mesh.replace('ports: [gate-of-the-long-road]', '').replaceAll('hall.gate-of-the-long-road', 'hall'), { engine: 'grid', fast: false })).toEqual([]);
  });

  it('leaves the fan start out, with a reason', () => {
    const fan = `
groups: {hall: {ports: [gate-of-the-long-road]}}
nodes: {hub: {group: hall}, a: {group: hall}, b: {group: hall}, c: {group: hall}, d: {group: hall}, e: {group: hall}}
links: [[hub, a], [hub, b], [hub, c], [hub, d], [hub, e]]`;
    expect(reasons(fan, { engine: 'grid', fast: false })).toContain('The fan start has no inner room for the ports of a group');
  });

  it('counts the packs of its scenes in the work report, at most five a scene', () => {
    const { work } = pg.autoLayout(read(sheet), { fast: false });
    expect(work!.framePacks!.scenes).toBeGreaterThan(0);
    expect(work!.framePacks!.packs).toBeGreaterThanOrEqual(work!.framePacks!.scenes);
    expect(work!.framePacks!.most).toBeLessThanOrEqual(5);
    const plain = sheet.replace('ports: [gate-of-the-long-road]', '').replaceAll('hall.gate-of-the-long-road', 'hall');
    expect(pg.autoLayout(read(plain), { fast: false }).work!.framePacks).toBeUndefined();
  });
});

describe('the fixture sheets of the room rules', () => {
  const fixture = (name: string) => pg.parse(readFileSync('test/fixtures/group-ports/' + name + '.yaml', 'utf8'));
  const collision = /Collision between .*(yard|hall|shed)\.[a-z-]+( |$)/;

  it.each([
    'a-frame-grows-only-on-the-side-of-its-port',
    'nested-and-facing-frames-with-long-port-names-keep-their-gap',
  ])('%s: valid in each search, and no start puts a body under a port of a group', name => {
    const doc = fixture(name), net = makeNetwork(doc);
    for (const engine of ['free', 'grid', 'general', undefined] as const) for (const fast of [true, false]) {
      const result = pg.autoLayout(doc, { engine, fast });
      for (const c of [result.recommended, ...result.alternatives]) expect(pg.evaluate(net, c.drawing).errors).toEqual([]);
      expect(result.refused.flatMap(r => r.errors).filter(e => collision.test(e))).toEqual([]);
    }
  });

  it('a-frame-grows-only-on-the-side-of-its-port: the other three sides keep the pad of a frame without ports', () => {
    const doc = fixture('a-frame-grows-only-on-the-side-of-its-port'), net = makeNetwork(doc);
    const scene = placeScene(net, placeGrid, 0), port = pin(scene, 'hall.gate-of-the-long-road');
    const boxes = Object.fromEntries(scene.items.map(b => [b.id, b])), own = insets(boxes, 'hall', ['pine', 'oak']);
    // The same frame with a dot in place of the port.
    const dots = makeNetwork(pg.parse(readFileSync('test/fixtures/group-ports/a-frame-grows-only-on-the-side-of-its-port.yaml', 'utf8')
      .replace('ports: [gate-of-the-long-road]', '').replaceAll('hall.gate-of-the-long-road', 'hall')));
    const bare = placeScene(dots, placeGrid, 0), plain = insets(Object.fromEntries(bare.items.map(b => [b.id, b])), 'hall', ['pine', 'oak']);
    expect(port.side).toBe('W');
    // The grid rounds each box to a whole pixel.
    expect(Math.abs(own.W - (plain.W + port.w / 2 - 3))).toBeLessThanOrEqual(1);
    for (const side of ['N', 'E', 'S'] as const) expect(Math.abs(own[side] - plain[side])).toBeLessThanOrEqual(1);
  });

  it('a relation holds over a frame with a deep port on its top', () => {
    const doc = fixture('above-holds-over-a-frame-with-a-turned-port'), net = makeNetwork(doc);
    for (const fast of [true, false]) {
      const result = pg.autoLayout(doc, { fast });
      const { drawing } = result.recommended;
      expect(pg.evaluate(net, drawing).errors).toEqual([]);
      const port = pin(drawing, 'hall.gate-of-the-long-road'), lamp = body(drawing, 'lamp');
      expect(port.side).toBe('N');
      expect(lamp.y + lamp.h).toBeLessThanOrEqual(port.y);
      for (const id of ['pine', 'oak']) expect(overlap(port, body(drawing, id))).toBe(false);
    }
  });
});
