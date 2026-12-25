import { describe, expect, it } from 'vitest';
import { canonicalDrawing, firstDifference, reversed, reversedPlacement } from '../scripts/r3-lib.mjs';
import { autoLayout, makeNetwork, parse } from '../src/index.js';
import { orderForSearch } from '../src/auto/order.js';
import { placeScene, placeSolved } from '../src/auto/place.js';
import type { Face, Network, Placement, Scene } from '../src/auto/types.js';

type Bundle = { x: number; y: number; links: number; group?: string; /** Every second link runs to the hub. */ mixed?: boolean };
/**
 * A node `hub` at the origin, and for each neighbour its centre and its links to the hub. The packer never moves a centre,
 * unless `later` gives the centres from the second pack on.
 */
function star(around: Record<string, Bundle>, { label = 'hub', name = 'p', classes = '', groups = '', idle = 0, more = '', later = [] as Record<string, { x: number; y: number }>[] } = {}) {
  const ids = Object.keys(around), ports = (id: string) => Array.from({ length: around[id]!.links }, (_, i) => `${name}${id}${i}`);
  const doc = parse(`${classes}${groups}nodes:
  hub: {label: ${label}, ${classes && 'class: big, '}ports: [${[...ids.flatMap(ports), ...Array.from({ length: idle }, (_, i) => `idle${i}`)].join(', ')}]}
${ids.map(id => `  ${id}: {${around[id]!.group ? `group: ${around[id]!.group}, ` : ''}ports: [${ports(id).join(', ')}]}`).join('\n')}
links: [${ids.flatMap(id => ports(id).map((p, i) => around[id]!.mixed && i % 2 ? `[${id}.${p}, hub.${p}]` : `[hub.${p}, ${id}.${p}]`)).join(', ')}${more}]`);
  const net = orderForSearch(makeNetwork(doc));
  const packer = () => {
    let packs = 0;
    return (sized: Network): Placement => {
      const centres = later[Math.min(packs++, later.length) - 1] ?? around;
      return Object.fromEntries(sized.items.map(({ id, w, h }) => {
        const { x, y } = centres[id] ?? { x: 0, y: 0 };
        return [id, { x: x - w / 2, y: y - h / 2, w, h }];
      }));
    };
  };
  return { plain: (outward = false) => placeScene(net, packer(), 1, outward), slim: (policy: boolean | 'measured' = false, previous?: Scene, toward = true) => placeSolved(net, packer(), 1, policy, previous, toward) };
}
const box = ({ items }: Scene, id = 'hub') => items.find(b => b.id === id)!;
const sides = ({ pins }: Scene, id = 'hub') => Object.fromEntries((['N', 'E', 'S', 'W'] as Face[]).map(side => [side, pins.filter(p => p.owner === id && p.side === side).length]));
const names = ({ pins }: Scene, side: Face) => pins.filter(p => p.owner === 'hub' && p.side === side).sort((a, b) => side === 'N' || side === 'S' ? a.x - b.x : a.y - b.y).map(p => p.id.replace(/^hub\.p|\d+$/g, ''));
const shape = (scene: Scene) => ({ ...sides(scene), w: Math.round(box(scene).w), h: Math.round(box(scene).h) });

describe('a node with many ports on both axes', () => {
  // By the angle alone 12 ports go to the top and 14 to the right. The right node also lies completely above the hub.
  const both = { up: { x: 0, y: -900, links: 12 }, side: { x: 1400, y: -900, links: 14 } };

  it('gathers them on one axis when the other nodes lie beyond that side', () => {
    const { plain, slim } = star(both), before = plain(true), { scene } = slim(true);
    expect(sides(before)).toEqual({ N: 12, E: 14, S: 0, W: 0 });
    const [was, now] = [box(before), box(scene)];
    expect(now.w * now.h).toBeLessThanOrEqual(0.7 * was.w * was.h);
    expect(Math.min(was.w, was.h) - Math.min(now.w, now.h)).toBeGreaterThanOrEqual(72);
    // One port fits beside the title in any case, so the right side stays in use.
    expect(sides(scene)).toEqual({ N: 25, E: 1, S: 0, W: 0 });
  });

  it('does the same for the other axis', () => {
    const { plain, slim } = star({ right: { x: 1400, y: 0, links: 14 }, below: { x: 1000, y: 1100, links: 12 } });
    expect(sides(plain(true))).toEqual({ N: 0, E: 14, S: 12, W: 0 });
    const { scene } = slim(true), hub = box(scene);
    expect(sides(scene).E).toBeGreaterThan(20);
    expect(hub.w).toBeLessThan(120);
  });

  it('uses the side toward the other end', () => {
    const { slim } = star({ up: { x: 0, y: -900, links: 12 }, high: { x: 1400, y: -900, links: 8 }, low: { x: 1400, y: 900, links: 8 } });
    expect(sides(slim(true).scene)).toEqual({ N: 19, E: 1, S: 8, W: 0 });
  });

  it('keeps the ports of a node that stands beside it, because their links would go round', () => {
    const level = { up: { x: 0, y: -900, links: 12 }, side: { x: 1400, y: 0, links: 14 } }, { plain, slim } = star(level);
    expect(shape(slim(true).scene)).toEqual(shape(plain(true)));
  });

  it('leaves a node alone when the change is small', () => {
    const { plain, slim } = star({ up: { x: 0, y: -900, links: 4 }, side: { x: 1400, y: -900, links: 4 } });
    expect(sides(plain(true))).toEqual({ N: 4, E: 4, S: 0, W: 0 });
    expect(shape(slim(true).scene)).toEqual(shape(plain(true)));
  });

  it('needs a clearly smaller area and a visibly shorter side, each alone', () => {
    const classes = 'classes: {big: {title: {fontSize: 28}}}\n', at = (up: number, side: number) => ({ up: { x: 0, y: -900, links: up }, side: { x: 1400, y: -900, links: side } });
    const as = (w: number, h: number) => ({ items: [{ id: 'hub', w, h }] }) as unknown as Scene;
    // What the rule would give, from a previous drawing with a flat node.
    const change = ({ plain, slim }: ReturnType<typeof star>) => { const was = box(plain()), now = box(slim(false, as(900, 10)).scene); return { area: now.w * now.h / (was.w * was.h), saving: Math.min(was.w, was.h) - Math.min(now.w, now.h) }; };
    const low = star(at(4, 4)), long = star(at(4, 6), { classes, label: 'Core' });
    expect(change(low).area).toBeLessThan(0.7);
    expect(change(low).saving).toBeLessThan(72);
    expect(change(long).area).toBeGreaterThan(0.7);
    expect(change(long).saving).toBeGreaterThan(72);
    for (const { plain, slim } of [low, long]) expect(shape(slim(false).scene)).toEqual(shape(plain()));
    // Just above the limit of the area: 0.76, and 90 px saved.
    const near = star({ up: { x: 0, y: -900, links: 9 }, side: { x: 1400, y: -900, links: 8 } }, { classes: 'classes: {big: {title: {fontSize: 48}}}\n', label: 'Core' });
    expect(shape(near.slim(true).scene)).toEqual(shape(near.plain(true)));
  });

  it('takes the axis with the smaller box', () => {
    // Both nodes lie beyond the top and beyond the right. Upright names are longer than high, so the right is better.
    const around = { a: { x: 900, y: -1400, links: 12 }, b: { x: 1400, y: -900, links: 12 } };
    const upright = sides(star(around, { name: 'uplink' }).slim(false).scene);
    expect(upright.E).toBeGreaterThan(20);
    // With a high title there is much free room on the sides, and turned names stand on top.
    expect(sides(star(around, { name: 'uplink', label: 'A long name of a router' }).slim(true).scene).N).toBeGreaterThan(20);
  });

  it('orders the ports on the new side by the place of the other ends there', () => {
    // From top to bottom `far` comes first, from left to right it comes last.
    const { slim } = star({ up: { x: 0, y: -900, links: 12 }, near: { x: 1400, y: -900, links: 7 }, far: { x: 3200, y: -1900, links: 7 } });
    const top = names(slim(true).scene, 'N');
    expect(top).toEqual([...top].sort((a, b) => ['up', 'near', 'far'].indexOf(a) - ['up', 'near', 'far'].indexOf(b)));
    expect(new Set(top).size).toBe(3);
  });

  it('leaves those ports on the short sides that point there most', () => {
    const classes = 'classes: {big: {title: {fontSize: 72}}}\n';
    const { slim } = star({ up: { x: 0, y: -900, links: 14 }, steep: { x: 1500, y: -1300, links: 8 }, level: { x: 1500, y: -300, links: 8 } }, { classes, label: 'Core' });
    expect(new Set(names(slim(true).scene, 'E'))).toEqual(new Set(['level']));
  });

  it('splits the links to one node in their own order, not in the order of the port names', () => {
    const classes = 'classes: {big: {title: {fontSize: 72}}}\n', around = { up: { x: 0, y: -900, links: 14 }, side: { x: 1500, y: -900, links: 14, mixed: true } };
    const stay = star(around, { classes, label: 'Core' }).slim(true).scene.pins.filter(p => p.owner === 'hub' && p.side === 'E').map(p => /\d+$/.exec(p.id)![0]).sort();
    // The links from the hub (even numbers) stand before the links to the hub, each part in the order of the text.
    expect(stay.length).toBeGreaterThan(1);
    expect(stay).toEqual(['0', '10', '12', '2', '4', '6', '8'].slice(0, stay.length));
  });

  it('keeps a port with one end beside the node', () => {
    // Every port of the right bundle has a second link to a node on the level of the hub.
    const more = Array.from({ length: 14 }, (_, i) => `, [hub.pside${i}, level]`).join('');
    const around = { ...both, level: { x: 1400, y: 0, links: 1 } }, { plain, slim } = star(around, { more });
    expect(sides(plain(true)).E).toBeGreaterThanOrEqual(14);
    expect(shape(slim(true).scene)).toEqual(shape(plain(true)));
  });

  it('gives idle ports the room that the rule makes free', () => {
    const { scene } = star(both, { idle: 20 }).slim(true), at = (side: Face) => names(scene, side).filter(n => /idle/.test(n)).length;
    // The top is full now, so all of them go to the free bottom and to the left.
    expect([at('N'), at('S') + at('W')]).toEqual([0, 20]);
  });

  it('keeps the ports that fit beside a large title', () => {
    const classes = 'classes: {big: {title: {fontSize: 72}}}\n', { slim } = star(both, { classes, label: 'Core' });
    expect(sides(slim(true).scene).E).toBeGreaterThan(sides(star(both).slim(true).scene).E!);
  });

  it('only tells that a previous drawing would change the node when the scene does not go toward it', () => {
    const { plain, slim } = star({ up: { x: 0, y: -900, links: 5 }, side: { x: 1400, y: -900, links: 5 } }), fresh = slim(true);
    const own = slim(true, plain(true), false);
    expect(own.scene).toEqual(fresh.scene);
    expect([fresh.differs, own.differs, slim(true, fresh.scene, false).differs]).toEqual([false, true, false]);
    expect(slim(true, plain(true)).scene).not.toEqual(fresh.scene);
  });

  it('keeps the form of a previous drawing near the threshold, and leaves it for a much smaller box', () => {
    const at = (up: number, side: number) => star({ up: { x: 0, y: -900, links: up }, side: { x: 1400, y: -900, links: side } });
    const near = at(5, 5), wide = box(near.plain(true)), flat = box(near.slim(true).scene), ratio = flat.w * flat.h / (wide.w * wide.h);
    // Between the two limits: without a previous drawing the node gets flat.
    expect(ratio).toBeGreaterThan(0.5);
    expect(ratio).toBeLessThan(0.7);
    const boxOf = (w: number, h: number) => ({ items: [{ ...wide, w, h }] }) as unknown as Scene;
    expect(shape(near.slim(true, near.plain(true)).scene)).toEqual(shape(near.plain(true)));
    expect(shape(near.slim(true, near.slim(true).scene).scene)).toEqual(shape(near.slim(true).scene));
    // A node that was flat stays flat also where the saving alone would be too small.
    const small = at(4, 4);
    expect(shape(small.slim(true).scene)).toEqual(shape(small.plain(true)));
    expect(sides(small.slim(true, boxOf(300, 50)).scene)).toMatchObject({ N: 7, E: 1 });
    // The large node is now less than half of its old box, so an old drawing does not hold it back.
    const large = at(20, 20);
    expect(sides(large.slim(true, large.plain(true)).scene).N).toBeGreaterThan(35);
  });

  it('takes the axis that moves fewer ports when both boxes have the same area', () => {
    // The title is as wide as it is high: 199 by 61 px as a row that moves 9 ports, and turned as a column that moves 4.
    const { scene } = star({ a: { x: 1300, y: 1200, links: 9 }, b: { x: -1500, y: -600, links: 8 } }, { classes: 'classes: {big: {title: {fontSize: 13}}}\n', label: 'c' }).slim(true);
    expect(shape(scene)).toMatchObject({ E: 8, w: 61, h: 199 });
  });

  // First all four neighbours lie beyond the top. Then one stands on each side, and no port can move to the top or the bottom.
  const four = { a: { x: 0, y: -900, links: 12 }, b: { x: 0, y: -1100, links: 12 }, c: { x: 1400, y: -900, links: 12 }, d: { x: 1500, y: -1000, links: 12 } };
  const cross = { a: { x: 0, y: -900 }, b: { x: 0, y: 900 }, c: { x: 1400, y: 0 }, d: { x: -1400, y: 0 } };

  it('gives a node that loses its gathered form the size of its own ports', () => {
    const first = box(star(four).slim(true).scene), { scene } = star(four, { later: [cross] }).slim(true);
    const plain = star(Object.fromEntries(Object.entries(cross).map(([id, at]) => [id, { ...at, links: 12 }]))).plain(true);
    expect(first.w).toBeGreaterThan(2 * box(plain).w);
    expect(shape(scene)).toEqual(shape(plain));
  });

  it('holds the first axis when only the other axis is possible in a later pack', () => {
    // At the end two neighbours lie beyond the left side also, and two stand beside the node.
    const last = { a: { x: -900, y: -1400 }, b: { x: -950, y: -1500 }, c: { x: 1400, y: 0 }, d: { x: 1500, y: 0 } };
    const fresh = star(Object.fromEntries(Object.entries(last).map(([id, at]) => [id, { ...at, links: 12 }]))).slim(true).scene;
    expect(sides(fresh)).toMatchObject({ N: 2, W: 22 });
    expect(sides(star(four, { later: [cross, last] }).slim(true).scene)).toEqual({ N: 24, E: 24, S: 0, W: 0 });
  });

  it('leaves the ports of a frame where they are', () => {
    const ids = { up: { x: 0, y: -1500, links: 30 }, side: { x: 2400, y: -1500, links: 30 } };
    const text = (kind: string) => `${kind === 'frame' ? 'groups: {hub: {}}' : ''}
nodes: {${kind === 'frame' ? 'm: {group: hub}' : 'hub: {}'}, up: {}, side: {}}
links: [${Object.entries(ids).flatMap(([id, { links }]) => Array<string>(links).fill(kind === 'frame' ? `[{group: hub}, ${id}]` : `[hub, ${id}]`)).join(', ')}]`;
    const lay = (kind: string) => {
      const net = orderForSearch(makeNetwork(parse(text(kind)))), centre = (id: string) => id in ids ? ids[id as 'up'] : { x: 0, y: 0 };
      const pack = (sized: Network): Placement => Object.fromEntries(sized.items.map(({ id, w, h }) => [id, { x: centre(id).x - w / 2, y: centre(id).y - h / 2, w, h }]));
      return [placeScene(net, pack, 1, false), placeSolved(net, pack, 1, false).scene];
    };
    const [plain, slim] = lay('frame'), [wide, flat] = lay('node');
    expect(sides(plain!).E).toBeGreaterThan(20);
    expect(shape(slim!)).toEqual(shape(plain!));
    expect(sides(flat!).E).toBeLessThan(sides(wide!).E! / 2);
  });

  it('does not change an ordinary start', () => {
    const { plain } = star(both);
    expect(sides(plain(false)).E).toBe(14);
  });

  it('settles in at most five packs', () => {
    for (const policy of [true, false, 'measured'] as const) expect(star(both).slim(policy).packs).toBeLessThanOrEqual(5);
  });
});

describe('the measured turn of port names', () => {
  const above = { up: { x: 0, y: -900, links: 14 }, down: { x: 0, y: 900, links: 14 } };
  it('turns the names when upright ones make the nodes clearly larger', () => {
    const { slim } = star(above, { name: 'uplink' });
    expect(slim('measured').outward).toBe(true);
    expect(slim('measured').scene).toEqual(slim(true).scene);
    expect(box(slim('measured').scene).w).toBeLessThan(box(slim(false).scene).w / 2);
  });
  it('does not count a frame', () => {
    const groups = `groups: {g: {label: ${'a frame with a very long name '.repeat(80)}}}\n`;
    expect(star({ ...above, down: { ...above.down, group: 'g' } }, { name: 'uplink', groups }).slim('measured').outward).toBe(true);
  });
  it('leaves them upright on the left and the right, and where the title sets the width', () => {
    const across = { left: { x: -900, y: 0, links: 3 }, right: { x: 900, y: 0, links: 3 } };
    for (const { slim } of [star(across, { name: 'uplink' }), star({ up: { x: 0, y: -900, links: 1 } })]) {
      expect(slim('measured').outward).toBe(false);
      expect(slim('measured').scene).toEqual(slim(false).scene);
    }
  });
});

it('does not read the order of the input', () => {
  const ports = (n: number, p: string) => Array.from({ length: n }, (_, i) => p + i);
  const text = `groups: {g: {}}
nodes:
  t: {group: g, ports: [${ports(10, 't')}]}
  r: {group: g, ports: [${[...ports(10, 't'), ...ports(9, 'a'), ...ports(9, 'b'), ...ports(9, 'c')]}]}
  a: {ports: [${ports(9, 'a')}]}
  b: {ports: [${ports(9, 'b')}]}
  c: {ports: [${ports(9, 'c')}]}
links:
${[...ports(10, 't').map(p => `  - [t.${p}, r.${p}]`), ...['a', 'b', 'c'].flatMap(n => ports(9, n).map(p => `  - [r.${p}, ${n}.${p}]`))].join('\n')}
placement:
  - {above: [t, g]}
  - {sameRow: [a, b]}
`;
  const lay = (yaml: string) => canonicalDrawing(autoLayout(parse(yaml)).recommended.drawing), written = lay(text);
  for (const turned of [...(['nodes', 'links'] as const).map(key => reversed(text, key)), reversedPlacement(text)]) {
    expect(turned).not.toBe(text);
    expect(firstDifference(written, lay(turned))).toBeUndefined();
  }
});
