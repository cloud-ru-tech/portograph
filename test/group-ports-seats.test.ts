import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as pg from '../src/index.js';
import { clearExits } from '../src/auto/direct.js';
import { placeGrid } from '../src/auto/grid.js';
import { makeNetwork } from '../src/auto/network.js';
import { center, placeScene, type Placer } from '../src/auto/place.js';
import { keepTitleSides, type Candidate, type Refusal } from '../src/auto/ranking.js';
import type { Drawing, Face, Network, Rect, Scene, Terminal } from '../src/auto/types.js';

/** The seats of the pins on a frame (ADR-0033, ticket 06): the side, the aim of the other ends, the line of a
 * passage and the place of the title beside a name box. */

const read = (yaml: string) => pg.parse('portograph: 3\n' + yaml);
const network = (yaml: string) => makeNetwork(read(yaml));
/** A packer that puts each item at a given corner, with the given size or the measured one when that is larger. */
const fixed = (boxes: Record<string, readonly [number, number, number?, number?]>): Placer => net =>
  Object.fromEntries(net.items.map(b => {
    const [x, y, w = 0, h = 0] = boxes[b.id]!;
    return [b.id, { x, y, w: Math.max(w, b.w), h: Math.max(h, b.h) }];
  }));
const pin = (scene: Scene, id: string) => scene.pins.find(p => p.id === id)!;
const body = (scene: Scene, id: string) => scene.items.find(b => b.id === id)!;
const apart = (a: Rect, b: Rect) => Math.max(b.x - a.x - a.w, a.x - b.x - b.w, b.y - a.y - a.h, a.y - b.y - b.h);

/** A frame of 300 by 300 at the origin, and the corner of a 48 px node beyond each side or inside before it. */
const hall = [0, 0, 300, 300] as const;
const outside: Record<Face, readonly [number, number]> = { N: [126, -200], E: [500, 132], S: [126, 500], W: [-200, 132] };
const inside: Record<Face, readonly [number, number]> = { N: [126, 60], E: [200, 132], S: [126, 200], W: [52, 132] };
const opposite = { N: 'S', S: 'N', E: 'W', W: 'E' } as const;
const sides = ['N', 'E', 'S', 'W'] as const;

describe('the side of a pin on a frame', () => {
  const passage = `
groups: {hall: {ports: [p]}}
nodes: {lamp: {ports: [a]}, pine: {group: hall, ports: [a]}}
links: [[lamp.a, hall.p], [hall.p, pine.a]]`;

  it.each(sides)('follows the outward link to side %s, also against the inward link', side => {
    const scene = placeScene(network(passage), fixed({ hall, lamp: outside[side], pine: inside[opposite[side]] }), 0);
    expect(pin(scene, 'hall.p').side).toBe(side);
  });

  it.each([['a named port', 'hall.p', 'ports: [p]'], ['an unnamed end', 'hall', '']] as const)(
    'with no outward link, %s takes the edge that its member is near', (_, end, ports) => {
      const net = network(`
groups: {hall: {${ports}}}
nodes: {pine: {group: hall, ports: [a]}, oak: {group: hall}}
links: [[${end}, pine.a], [pine, oak]]`);
      // A wide frame. The member is further from the centre along x, but it is nearer to the lower edge.
      const scene = placeScene(net, fixed({ hall: [0, 0, 800, 200], pine: [500, 140], oak: [100, 60] }), 0);
      expect(scene.pins.find(p => p.owner === 'hall')!.side).toBe('S');
    });

  it('counts both ends of a link between two pins on frames from frozen seats', () => {
    const yaml = (groups: string) => `
groups: {${groups}}
nodes: {pine: {group: hall}, oak: {group: yard}}
links: [[hall.p, yard.p], [hall.p, pine], [yard.p, oak]]`;
    const placer = fixed({ hall: [0, 0, 200, 200], yard: [400, 60, 200, 200], pine: [76, 80], oak: [476, 140] });
    const byId = (s: Scene) => [...s.pins].sort((a, b) => a.id < b.id ? -1 : 1).map(({ id, side, x, y }) => ({ id, side, x, y }));
    const one = placeScene(network(yaml('hall: {ports: [p]}, yard: {ports: [p]}')), placer, 0);
    const other = placeScene(network(yaml('yard: {ports: [p]}, hall: {ports: [p]}')), placer, 0);
    expect(byId(other)).toEqual(byId(one));
    expect([pin(one, 'hall.p').side, pin(one, 'yard.p').side]).toEqual(['E', 'W']);
  });
});

describe('the aim of the other end', () => {
  const net = network(`
groups: {hall: {ports: [p]}}
nodes: {lamp: {ports: [a]}, pine: {group: hall, ports: [a]}, oak: {group: hall}}
links: [[lamp.a, hall.p], [hall.p, pine.a], [pine, oak]]`);
  // The member is left of and below the centre of the frame. The port of the frame is on top.
  const placer = fixed({ hall, lamp: outside.N, pine: [36, 196], oak: [220, 60] });

  it('is the seat of the port, and the centre of the group without the rule', () => {
    expect(pin(placeScene(net, placer, 0), 'hall.p').side).toBe('N');
    expect(pin(placeScene(net, placer, 0), 'pine.a').side).toBe('N');
    expect(pin(placeScene(net, placer, 0, false, { aim: false }), 'pine.a').side).toBe('E');
  });

  it('changes no scene without a pin on a frame', () => {
    const plain = network(`
groups: {hall: {}}
nodes: {lamp: {ports: [a, b]}, pine: {group: hall, ports: [a]}, oak: {group: hall, ports: [a]}}
links: [[lamp.a, pine.a], [lamp.b, oak.a], [pine, oak]]`);
    const at = fixed({ hall, lamp: outside.N, pine: [36, 196], oak: [220, 60] });
    expect(placeScene(plain, at, 0, false, { aim: false })).toEqual(placeScene(plain, at, 0));
  });
});

describe('the line of a passage', () => {
  const along = (t: Terminal) => t.side === 'N' || t.side === 'S' ? center(t).x : center(t).y;
  const passage = (members: string, links: string) => network(`
groups: {hall: {ports: [p]}}
nodes: {lamp: {ports: [a]}, ${members}}
links: [[lamp.a, hall.p], ${links}]`);
  /** The corner of a node that is `shift` px off the middle of side `side`, outside or inside. */
  const off = (at: readonly [number, number], side: Face, shift: number) =>
    side === 'N' || side === 'S' ? [at[0] + shift, at[1]] as const : [at[0], at[1] + shift] as const;

  it.each(sides)('is one line through the three terminals on side %s', side => {
    const net = passage('pine: {group: hall, ports: [a]}', '[hall.p, pine.a]');
    const scene = placeScene(net, fixed({ hall, lamp: off(outside[side], side, 12), pine: off(inside[side], side, 8) }), 0);
    const line = ['lamp.a', 'hall.p', 'pine.a'].map(id => along(pin(scene, id)));
    expect(pin(scene, 'hall.p').side).toBe(side);
    expect(line[1]).toBeCloseTo(line[0]!, 9);
    expect(line[2]).toBeCloseTo(line[0]!, 9);
    // The port left the middle of its side for the two partners.
    expect(line[0]).not.toBeCloseTo(150, 0);
  });

  it('takes the outward link first when the three slacks do not meet', () => {
    const net = passage('pine: {group: hall, ports: [a]}', '[hall.p, pine.a]');
    const scene = placeScene(net, fixed({ hall, lamp: off(outside.N, 'N', 60), pine: off(inside.N, 'N', -60) }), 0);
    expect(along(pin(scene, 'hall.p'))).toBeCloseTo(along(pin(scene, 'lamp.a')), 9);
    expect(Math.abs(along(pin(scene, 'pine.a')) - along(pin(scene, 'hall.p')))).toBeGreaterThan(60);
  });

  it('lines up the single side of a port with a fan', () => {
    const net = passage('pine: {group: hall, ports: [a]}, oak: {group: hall, ports: [a]}', '[hall.p, pine.a], [hall.p, oak.a]');
    const scene = placeScene(net, fixed({ hall, lamp: off(outside.N, 'N', 40), pine: [40, 200], oak: [212, 200] }), 0);
    expect(pin(scene, 'hall.p').fan).toBeGreaterThan(0);
    expect(along(pin(scene, 'hall.p'))).toBeCloseTo(along(pin(scene, 'lamp.a')), 9);
  });

  it('lines up an unnamed end with its one partner', () => {
    const net = network(`
groups: {hall: {}}
nodes: {lamp: {ports: [a]}, pine: {group: hall}}
links: [[lamp.a, hall]]`);
    const scene = placeScene(net, fixed({ hall, lamp: off(outside.N, 'N', 40), pine: inside.S }), 0);
    const dot = scene.pins.find(p => p.owner === 'hall')!;
    expect(along(dot)).toBeCloseTo(along(pin(scene, 'lamp.a')), 9);
  });

  it('is the same through two frames for each order of the groups', () => {
    const yaml = (groups: string) => `
groups: {${groups}}
nodes: {lamp: {ports: [a]}, pine: {group: hall, ports: [a]}}
links: [[lamp.a, yard.p], [yard.p, hall.p], [hall.p, pine.a]]`;
    const placer = fixed({ yard: [0, 0, 400, 400], hall: [60, 80, 280, 260], lamp: [190, -200], pine: [170, 160] });
    const byId = (s: Scene) => [...s.pins].sort((a, b) => a.id < b.id ? -1 : 1).map(({ id, side, x, y }) => ({ id, side, x, y }));
    const one = placeScene(network(yaml('yard: {ports: [p]}, hall: {parent: yard, ports: [p]}')), placer, 0);
    const other = placeScene(network(yaml('hall: {parent: yard, ports: [p]}, yard: {ports: [p]}')), placer, 0);
    expect(byId(other)).toEqual(byId(one));
    const line = ['lamp.a', 'yard.p', 'hall.p', 'pine.a'].map(id => along(pin(one, id)));
    for (const x of line) expect(x).toBeCloseTo(line[0]!, 9);
  });

  // On the left and the right side the title strip puts the member below the middle of its frame, where the node outside
  // stands. No terminal has that slack; a move of the node owns that case.
  const flows = { N: 'TB', S: 'BT', W: 'LR', E: 'RL' } as const;
  it.each(sides.flatMap(side => (['free', 'grid', 'general'] as const).map(engine => [side, engine] as const)))(
    'is on side %s in the %s search, and straight on top and bottom', (side, engine) => {
      const doc = read(`
sheet: {flow: ${flows[side]}}
groups: {hall: {ports: [p]}}
nodes: {lamp: {ports: [a]}, pine: {group: hall, ports: [a]}}
links: [[lamp.a, hall.p], [hall.p, pine.a]]`);
      const { drawing } = pg.autoLayout(doc, { engine, fast: true }).recommended;
      expect(pg.evaluate(makeNetwork(doc), drawing).errors).toEqual([]);
      expect(pin(drawing, 'hall.p').side).toBe(side);
      const outer = drawing.links.find(w => w.from === 'lamp.a')!.points;
      const points = side === 'N' || side === 'S' ? drawing.links.flatMap(w => w.points) : outer, axis = side === 'N' || side === 'S' ? 'x' : 'y';
      for (const p of points) expect(p[axis]).toBeCloseTo(points[0]![axis], 6);
    });
});

describe('the title of a group with a name box on its side', () => {
  const sheet = (group: string, lamp: readonly [number, number]) => {
    const net = network(`
groups: {hall: {label: Hall of the tall trees, ${group}}}
nodes: {lamp: {ports: [a]}, pine: {group: hall}}
links: [[lamp.a, hall.uplink-to-the-provider], [hall.uplink-to-the-provider, pine]]`);
    // The frame takes the width that the seats require.
    const packer: Placer = sized => {
      const boxes = fixed({ hall: [0, 0, 0, 200], lamp, pine: [40, 90] })(sized, 0), frame = boxes.hall!;
      return { ...boxes, lamp: { ...boxes.lamp!, x: frame.x + (frame.w - boxes.lamp!.w) / 2 } };
    };
    const scene = placeScene(net, packer, 0);
    clearExits(scene, net);
    return { net, scene };
  };

  it.each([['top', 'ports: [uplink-to-the-provider]', [60, -200], 'N'], ['bottom', 'titleSide: bottom, ports: [uplink-to-the-provider]', [60, 500], 'S']] as const)(
    'stays at the %s, beside the box', (_, group, lamp, side) => {
      const { scene } = sheet(group, lamp);
      const frame = body(scene, 'hall'), port = pin(scene, 'hall.uplink-to-the-provider'), title = frame.titleBox;
      expect(port.side).toBe(side);
      expect(side === 'N' ? title.y - frame.y : frame.y + frame.h - title.y - title.h).toBe(6);
      // The room is on one side of the box, not only in total.
      expect(apart(title, port)).toBeGreaterThanOrEqual(3);
      expect(title.x).toBeGreaterThanOrEqual(frame.x + 6);
      expect(title.x + title.w).toBeLessThanOrEqual(frame.x + frame.w - 6);
      // The frame has the room of the title at both ends, so the port keeps the middle, under its partner.
      expect(frame.w).toBe(2 * (title.w + 12) + port.w + 4 + 8);
      expect(center(port).x).toBeCloseTo(center(pin(scene, 'lamp.a')).x, 9);
    });

  it('gives a valid drawing in each search', () => {
    const doc = read(`
sheet: {flow: TB}
groups: {hall: {label: Hall of the tall trees, ports: [uplink-to-the-provider]}}
nodes: {lamp: {ports: [a]}, pine: {group: hall, ports: [a]}}
links: [[lamp.a, hall.uplink-to-the-provider], [hall.uplink-to-the-provider, pine.a]]`);
    for (const engine of ['free', 'grid', 'general'] as const) {
      const { drawing } = pg.autoLayout(doc, { engine, fast: true }).recommended, frame = body(drawing, 'hall');
      expect(pg.evaluate(makeNetwork(doc), drawing).errors).toEqual([]);
      // The title leaves the top only when a link of a member passes there; it never meets the box.
      expect(pin(drawing, 'hall.uplink-to-the-provider').side).toBe('N');
      expect(apart(frame.titleBox, pin(drawing, 'hall.uplink-to-the-provider'))).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('the authored title side of a frame with a port', () => {
  // The three members leave through the bottom to the port, and their exits close every place of the title there.
  const doc = read(`
groups: {yard: {label: Yard of the old mill, titleSide: bottom, ports: [p]}}
nodes: {ash: {group: yard, ports: [a]}, elm: {group: yard, ports: [a]}, fir: {group: yard, ports: [a]}}
links: [[yard.p, ash.a], [yard.p, elm.a], [yard.p, fir.a]]`);
  const low = (drawing: Drawing) => { const frame = drawing.items.find(b => b.id === 'yard')!; return center(frame.titleBox).y > center(frame).y; };
  const reason = 'The title of group yard is not on its authored side, and another drawing keeps it there';

  it.each([['fast', true], ['full', false]] as const)('stays in each drawing of the %s search when a drawing keeps it', (_, fast) => {
    const { recommended, alternatives, refused } = pg.autoLayout(doc, { fast });
    expect(low(recommended.drawing)).toBe(true);
    for (const { drawing } of alternatives) expect(low(drawing)).toBe(true);
    // The drawings with the title at the top are refused by name.
    expect(refused.filter(r => r.errors.includes(reason)).length).toBeGreaterThan(0);
  });

  it('gives way only when no drawing keeps it, and only on a frame that holds an end', () => {
    const { recommended } = pg.autoLayout(doc, { fast: true });
    const moved = (c: Candidate): Candidate => ({ ...c, variant: c.variant + 1, drawing: { ...c.drawing,
      items: c.drawing.items.map(b => b.id === 'yard' ? { ...b, titleBox: { ...b.titleBox, y: b.y + 6 } } : b) } });
    const top = moved(recommended), refused: Refusal[] = [];
    expect(keepTitleSides([top, recommended], refused)).toEqual([recommended]);
    expect(refused).toMatchObject([{ engine: top.engine, variant: top.variant, errors: [reason] }]);
    // No drawing keeps the side: the title at the top is better than no drawing.
    expect(keepTitleSides([top, moved(top)], refused)).toHaveLength(2);
    expect(refused).toHaveLength(1);
    // One later drawing that keeps the side refuses each earlier one, and is never refused itself.
    expect(keepTitleSides([top, moved(top), recommended], refused)).toEqual([recommended]);
    expect(refused).toHaveLength(3);
    expect(keepTitleSides([recommended], refused)).toEqual([recommended]);
    expect(keepTitleSides([top], refused)).toEqual([top]);
    expect(refused).toHaveLength(3);
    // A frame without an end keeps the rule that it had.
    const bare = (c: Candidate): Candidate => ({ ...c, drawing: { ...c.drawing, pins: c.drawing.pins.filter(p => p.owner !== 'yard') } });
    expect(keepTitleSides([bare(top), bare(recommended)], refused)).toHaveLength(2);
    expect(refused).toHaveLength(3);
  });
});

describe('the authored title side and the landscape drawings', () => {
  // Group `g` with the bottom title: no ordinary drawing of the grid search keeps the bottom. The winner is tall, so
  // the landscape pass runs, and one of its three drawings keeps it.
  const doc = read(`
groups: {g: {label: Cedar, titleSide: bottom, ports: [p]}}
nodes: {a1: {group: g}, a2: {group: g}, m0: {label: "${Array(12).fill('X').join('\\n')}"}}
links: [[a1, g.p], [a1, m0], [a2, m0], [m0, g.p]]`);
  const low = (drawing: Drawing) => { const frame = drawing.items.find(b => b.id === 'g')!; return center(frame.titleBox).y > center(frame).y; };
  const reason = 'The title of group g is not on its authored side, and another drawing keeps it there';

  it('are one set with the ordinary drawings: the first drawing that keeps the side refuses all that do not', async () => {
    const result = pg.autoLayout(doc, { engine: 'grid' }), { recommended, alternatives, refused } = result;
    expect(recommended.strategy).toBe('landscape');
    expect(low(recommended.drawing)).toBe(true);
    expect(pg.evaluate(makeNetwork(doc), recommended.drawing).errors).toEqual([]);
    // Only the landscape start 161 stays: the later passes work on it, so a copy of it with a revision can stand beside it.
    for (const c of [recommended, ...alternatives]) expect([c.variant, low(c.drawing)]).toEqual([161, true]);
    // The six ordinary drawings and two landscape drawings have the title at the top.
    expect(refused.filter(r => r.errors.includes(reason))).toHaveLength(8);
    expect(refused.filter(r => r.errors.includes(reason) && r.strategy !== 'landscape')).toHaveLength(6);
    // The workers load the built files. They give the same drawing, refusals and work.
    const built = await import(pathToFileURL('dist/index.js').href) as typeof pg;
    expect(JSON.parse(JSON.stringify(await built.autoLayoutParallel(doc, { engine: 'grid' })))).toEqual(JSON.parse(JSON.stringify(result)));
  });

  it('keep every drawing of a search in which none keeps the side', () => {
    // The fast search has no landscape pass.
    const { recommended, alternatives, refused } = pg.autoLayout(doc, { engine: 'grid', fast: true });
    expect([recommended, ...alternatives].map(c => low(c.drawing))).toEqual([false, false, false, false, false]);
    expect(refused.filter(r => r.errors.includes(reason))).toEqual([]);
  });
});

describe('the twin of a start, without the aim rule', () => {
  const variants = (net: Network | string, options: pg.LayoutOptions) => {
    const result = pg.autoLayout(typeof net === 'string' ? read(net) : net as never, options);
    return [result.recommended, ...result.alternatives, ...result.refused].map(c => c.variant);
  };
  const framed = `
groups: {yard: {ports: [p]}, hall: {parent: yard, ports: [p]}}
nodes: {lamp: {ports: [a]}, pine: {group: hall, ports: [a, b]}, oak: {group: hall, ports: [a, b]}, elm: {group: yard, ports: [a, b]}}
links: [[lamp.a, yard.p], [yard.p, hall.p], [hall.p, pine.a], [pine.b, elm.a], [oak.b, elm.b], [pine, oak], [hall.p, oak.a]]`;
  const twin = (v: number) => v >= 300 && v < 500;

  it.each(['free', 'grid', 'general'] as const)('is compared in the %s search of a sheet with an end on a frame', engine => {
    expect(variants(framed, { engine, fast: false }).some(twin)).toBe(true);
  });

  it('is absent on a sheet without an end on a frame', () => {
    const plain = framed.replaceAll('ports: [p]', '').replace('[lamp.a, yard.p], [yard.p, hall.p], [hall.p, pine.a]', '[lamp.a, pine.a]').replace(', [hall.p, oak.a]', '');
    for (const engine of ['free', 'grid', 'general'] as const) expect(variants(plain, { engine, fast: false }).some(twin)).toBe(false);
  });
});

describe('the fixture sheets of the seat rules', () => {
  const fixture = (name: string) => pg.parse(readFileSync('test/fixtures/group-ports/' + name + '.yaml', 'utf8'));
  const engines = ['free', 'grid', 'general', undefined] as const;

  it('a passage is one straight line', () => {
    const doc = fixture('a-passage-is-one-straight-line');
    for (const engine of engines) for (const fast of [true, false]) {
      const { drawing } = pg.autoLayout(doc, { engine, fast }).recommended;
      expect(pg.evaluate(makeNetwork(doc), drawing).errors).toEqual([]);
      expect(pin(drawing, 'hall.door').side).toBe('N');
      const points = drawing.links.flatMap(w => w.points);
      for (const p of points) expect(p.x).toBeCloseTo(points[0]!.x, 6);
    }
  });

  it('the title stands beside the port of its side', () => {
    const doc = fixture('the-title-stands-beside-the-port-of-its-side'), net = makeNetwork(doc);
    // The scene of the first grid start, before any route.
    const scene = placeScene(net, placeGrid, 0);
    clearExits(scene, net);
    const frame = body(scene, 'hall'), port = pin(scene, 'hall.door-to-the-garden');
    expect(port.side).toBe('N');
    expect(frame.titleBox.y - frame.y).toBe(6);
    expect(apart(frame.titleBox, port)).toBeGreaterThanOrEqual(3);
    for (const engine of engines) {
      const { drawing } = pg.autoLayout(doc, { engine, fast: true }).recommended;
      expect(pg.evaluate(net, drawing).errors).toEqual([]);
    }
  });
});
