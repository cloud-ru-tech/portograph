import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as pg from '../src/index.js';
import { placeFree } from '../src/auto/free.js';
import { generalPlacements } from '../src/auto/general.js';
import { placeGrid } from '../src/auto/grid.js';
import { makeNetwork } from '../src/auto/network.js';
import { orderForSearch } from '../src/auto/order.js';
import { center, placeScene } from '../src/auto/place.js';
import { pullPairs, type Pull } from '../src/auto/pull.js';
import type { Network, Placement } from '../src/auto/types.js';

/** The pull through a port (ADR-0033, ticket 08): the item beyond an outward end and the item beyond an inward end of
 * one pin on a frame are placement neighbours. */

const read = (yaml: string) => pg.parse('portograph: 3\n' + yaml);
const network = (yaml: string) => orderForSearch(makeNetwork(read(yaml)));
const pairs = (yaml: string) => pullPairs(network(yaml)).map(p => p.join(' '));

describe('the neighbours through a port', () => {
  it('joins the node outside and the member of a passage', () => {
    expect(pairs(`
groups: {hall: {ports: [gate]}}
nodes: {lamp: {ports: [a]}, pine: {group: hall, ports: [a]}, oak: {group: hall}}
links: [[lamp.a, hall.gate], [hall.gate, pine.a], [pine, oak]]`)).toEqual(['lamp pine']);
  });

  it('joins each node outside with each member, once for parallel links, in the order of the ids', () => {
    expect(pairs(`
groups: {hall: {ports: [gate]}}
nodes: {lamp: {}, mast: {}, pine: {group: hall}, oak: {group: hall}}
links: [[mast, hall.gate], [lamp, hall.gate], [lamp, hall.gate], [hall.gate, pine], [hall.gate, oak], [oak, hall.gate]]`))
      .toEqual(['lamp oak', 'lamp pine', 'mast oak', 'mast pine']);
  });

  it('gives no pair for a port with links on one side only, for a dot and for a sheet with no end on a frame', () => {
    expect(pairs(`
groups: {hall: {ports: [gate, door]}}
nodes: {lamp: {}, pine: {group: hall}}
links: [[lamp, hall.gate], [hall.door, pine]]`)).toEqual([]);
    expect(pairs(`
groups: {hall: {}}
nodes: {lamp: {}, pine: {group: hall}}
links: [[lamp, hall], [hall, pine], [lamp, pine]]`)).toEqual([]);
    expect(pairs('nodes: {lamp: {}, pine: {}}\nlinks: [[lamp, pine]]')).toEqual([]);
  });

  it('follows a chain of ports through nested frames to the items beyond it', () => {
    expect(pairs(`
groups: {yard: {ports: [road]}, hall: {parent: yard, ports: [gate]}}
nodes: {lamp: {}, pine: {group: hall}, oak: {group: yard}}
links: [[lamp, yard.road], [yard.road, hall.gate], [hall.gate, pine], [pine, oak]]`)).toEqual(['lamp pine']);
  });

  it('follows a link between the ports of two frames side by side to the members of both', () => {
    expect(pairs(`
groups: {hall: {ports: [gate]}, shed: {ports: [door]}}
nodes: {pine: {group: hall}, oak: {group: hall}, elm: {group: shed}}
links: [[hall.gate, shed.door], [hall.gate, pine], [oak, hall.gate], [shed.door, elm]]`)).toEqual(['elm oak', 'elm pine']);
  });

  it('takes the frame itself as the neighbour when no member stands beyond a far port', () => {
    expect(pairs(`
groups: {hall: {ports: [gate]}, shed: {ports: [door]}}
nodes: {pine: {group: hall}, elm: {group: shed}}
links: [[hall.gate, shed.door], [hall.gate, pine]]`)).toEqual(['pine shed']);
  });

  it('never joins an item with a frame that holds it', () => {
    expect(pairs(`
groups: {yard: {}, hall: {parent: yard, ports: [gate]}}
nodes: {pine: {group: hall}}
links: [[yard, hall.gate], [hall.gate, pine]]`)).toEqual([]);
  });

  it('does not pull through a link between two ports of one group, nor through a self-link', () => {
    expect(pairs(`
groups: {hall: {ports: [gate, door]}}
nodes: {lamp: {}, mast: {}, pine: {group: hall}}
links: [[lamp, hall.gate], [hall.gate, hall.door], [hall.door, mast], [hall.door, hall.door], [hall.door, pine]]`)).toEqual(['mast pine']);
  });

  it('does not depend on the order of the groups, nodes and links (R3)', () => {
    const one = pairs(`
groups: {yard: {ports: [road]}, hall: {parent: yard, ports: [gate]}, shed: {ports: [door]}}
nodes: {lamp: {}, mast: {}, pine: {group: hall}, oak: {group: hall}, elm: {group: shed}}
links: [[lamp, yard.road], [mast, yard.road], [yard.road, hall.gate], [hall.gate, pine], [hall.gate, oak], [shed.door, yard.road], [shed.door, elm]]`);
    const other = pairs(`
groups: {shed: {ports: [door]}, hall: {parent: yard, ports: [gate]}, yard: {ports: [road]}}
nodes: {elm: {group: shed}, oak: {group: hall}, pine: {group: hall}, mast: {}, lamp: {}}
links: [[shed.door, elm], [shed.door, yard.road], [hall.gate, oak], [hall.gate, pine], [yard.road, hall.gate], [mast, yard.road], [lamp, yard.road]]`);
    expect(one).toEqual(['elm oak', 'elm pine', 'lamp oak', 'lamp pine', 'mast oak', 'mast pine']);
    expect(other).toEqual(one);
  });
});

/** Four members in a chain, and two nodes outside that each reach the frame through a port of its own. */
const chain = `
groups: {hall: {label: Hall, ports: [gate, door]}}
nodes: {lamp: {ports: [a]}, mast: {ports: [a]}, pine: {group: hall, ports: [a, b]}, oak: {group: hall, ports: [a, b]}, elm: {group: hall, ports: [a, b]}, fir: {group: hall, ports: [a, b]}}
links: [[lamp.a, hall.gate], [mast.a, hall.door], [pine.b, oak.a], [oak.b, elm.a], [elm.b, fir.a]]`;
const apart = (boxes: Placement, a: string, b: string) => { const p = center(boxes[a]!), q = center(boxes[b]!); return Math.hypot(p.x - q.x, p.y - q.y); };

describe('a packer and the neighbours through a port', () => {
  const net = network(chain);
  const ends: Pull[] = [['fir', 'lamp'], ['mast', 'pine']], swapped: Pull[] = [['lamp', 'pine'], ['fir', 'mast']];
  const packers: [string, (n: Network) => Placement][] = [
    ['grid', n => placeGrid(n, 0)],
    ['free', n => placeFree(n, 0)],
    ['general', n => generalPlacements(n)[0]!(n)],
  ];
  /** How much nearer the pairs of `ends` stand than the pairs of `swapped`, px. */
  const gain = (boxes: Placement) => apart(boxes, 'lamp', 'pine') + apart(boxes, 'mast', 'fir') - apart(boxes, 'lamp', 'fir') - apart(boxes, 'mast', 'pine');

  it.each(packers)('%s puts each member at the side of the node that it is a neighbour of', (_, pack) => {
    expect(gain(pack({ ...net, pull: ends }))).toBeGreaterThan(0);
    expect(gain(pack({ ...net, pull: swapped }))).toBeLessThan(0);
  });

  it.each(packers)('%s packs a network with no neighbours as it packs one without the field', (_, pack) => {
    expect(pack({ ...net, pull: [] })).toEqual(pack(net));
  });

  it.each(packers)('%s gives the same boxes for the neighbours in another order (R3)', (_, pack) => {
    expect(pack({ ...net, pull: [...ends].reverse() })).toEqual(pack({ ...net, pull: ends }));
  });
});

describe('a scene with the pull', () => {
  const passage = network(`
groups: {hall: {label: Hall, ports: [gate]}}
nodes: {lamp: {ports: [a]}, pine: {group: hall, ports: [a, b]}, oak: {group: hall, ports: [a, b]}, elm: {group: hall, ports: [a, b]}, fir: {group: hall, ports: [a, b]}}
links: [[lamp.a, hall.gate], [hall.gate, fir.a], [pine.b, oak.a], [oak.b, elm.a], [elm.b, fir.b]]`);

  it('gives the packer the neighbours of the network only when the start asks for them', () => {
    const seen: (Network['pull'])[] = [];
    const spy = (n: Network, variant: number) => { seen.push(n.pull); return placeGrid(n, variant); };
    placeScene(passage, spy, 0);
    expect(seen.every(p => p === undefined)).toBe(true);
    seen.length = 0;
    placeScene(passage, spy, 0, false, { pull: true });
    expect(seen.length).toBeGreaterThan(0);
    for (const p of seen) expect(p).toEqual([['fir', 'lamp']]);
  });

  it('writes no neighbours on the network of the caller and none on the scene', () => {
    const scene = placeScene(passage, placeGrid, 0, false, { pull: true });
    expect(passage.pull).toBeUndefined();
    expect(JSON.stringify(scene)).not.toContain('"pull"');
  });

  it('is the scene without the pull on a network with no passage', () => {
    const plain = network(`
groups: {hall: {label: Hall, ports: [gate]}}
nodes: {lamp: {ports: [a]}, pine: {group: hall, ports: [a]}}
links: [[lamp.a, hall.gate], [lamp.a, pine.a]]`);
    const seen: (Network['pull'])[] = [];
    const spy = (n: Network, variant: number) => { seen.push(n.pull); return placeGrid(n, variant); };
    expect(placeScene(plain, spy, 0, false, { pull: true })).toEqual(placeScene(plain, placeGrid, 0));
    expect(seen.every(p => p === undefined)).toBe(true);
  });
});

/** The variants of the starts with the pull: `PULL` of `search.ts`, the `general` starts and the wider channel included. */
const withPull = (v: number) => v >= 600 && v < 620;

describe('the starts with the pull', () => {
  const proposals = (yaml: string, options: pg.LayoutOptions) => {
    const result = pg.autoLayout(read(yaml), options);
    return [result.recommended, ...result.alternatives, ...result.refused];
  };
  const passage = `
groups: {yard: {ports: [p]}, hall: {parent: yard, ports: [p]}}
nodes: {lamp: {ports: [a]}, pine: {group: hall, ports: [a, b]}, oak: {group: hall, ports: [a, b]}, elm: {group: yard, ports: [a, b]}}
links: [[lamp.a, yard.p], [yard.p, hall.p], [hall.p, pine.a], [pine.b, elm.a], [oak.b, elm.b], [pine, oak], [hall.p, oak.a]]`;
  /** The same sheet without the node outside: the ports have links on one side, so there is no pair of neighbours. */
  const oneSided = passage.replace('[lamp.a, yard.p], ', '');

  it.each(['free', 'grid', 'general'] as const)('are compared in the %s search of a sheet with a passage', engine => {
    const all = proposals(passage, { engine, fast: false });
    expect(all.some(c => withPull(c.variant))).toBe(true);
    // The ordinary starts and the twins stay in the comparison.
    expect(all.some(c => c.variant < 300)).toBe(true);
    expect(all.some(c => c.variant >= 300 && c.variant < 500)).toBe(true);
  });

  it('have the aim rule and upright names, and no landscape copy', () => {
    for (const engine of ['free', 'grid', 'general', undefined] as const) for (const fast of [true, false]) {
      const all = proposals(passage, { engine, fast });
      expect(all.filter(c => c.variant >= 620)).toEqual([]);
      expect(all.filter(c => withPull(c.variant) && c.portOrientation === 'outward')).toEqual([]);
    }
  });

  it('are at most four in free and grid together and two for each start of general', () => {
    const count = (engine: pg.Engine) => new Set(proposals(passage, { engine, fast: false }).filter(c => withPull(c.variant)).map(c => c.variant % 10)).size;
    expect(count('free')).toBeLessThanOrEqual(2);
    expect(count('grid')).toBeLessThanOrEqual(2);
    expect(new Set(proposals(passage, { engine: 'general', fast: false }).filter(c => withPull(c.variant)).map(c => c.variant)).size).toBeLessThanOrEqual(20);
  });

  it('are absent on a sheet with no pin on a frame that has links on both sides', () => {
    const plain = 'nodes: {lamp: {ports: [a]}, pine: {ports: [a, b]}, oak: {ports: [a]}}\nlinks: [[lamp.a, pine.a], [pine.b, oak.a]]';
    for (const yaml of [oneSided, plain]) for (const engine of ['free', 'grid', 'general', undefined] as const)
      expect(proposals(yaml, { engine, fast: false }).filter(c => c.variant >= 600)).toEqual([]);
  });

  it('give the same search in worker threads (R3)', async () => {
    const doc = read(passage);
    // The workers load the built search (scripts/ensure-build.mjs builds dist/ first).
    const built = await import('../dist/index.js' as string) as typeof pg;
    for (const fast of [true, false]) {
      const serial = pg.autoLayout(doc, { fast }), parallel = await built.autoLayoutParallel(doc, { fast });
      expect(parallel.recommended.drawing).toEqual(serial.recommended.drawing);
      expect(parallel.alternatives.map(c => [c.engine, c.variant])).toEqual(serial.alternatives.map(c => [c.engine, c.variant]));
    }
  });
});

describe('the fixture sheet of the neighbours through a port', () => {
  const doc = pg.parse(readFileSync('test/fixtures/group-ports/a-member-stands-at-the-side-of-its-port.yaml', 'utf8'));
  const net = makeNetwork(doc);

  it('has a valid drawing in every search, and it replays', () => {
    for (const engine of ['free', 'grid', 'general', undefined] as const) for (const fast of [true, false]) {
      const result = pg.autoLayout(doc, { engine, fast });
      for (const c of [result.recommended, ...result.alternatives]) expect(pg.evaluate(net, c.drawing).errors).toEqual([]);
      const { drawing } = result.recommended;
      expect(pg.restoreAutoLayout(doc, pg.saveAutoLayout(doc, drawing))).toEqual(drawing);
    }
  });

  it('gets its drawing from a start with the pull in the free search: no link crosses another', () => {
    for (const fast of [true, false]) {
      const { recommended } = pg.autoLayout(doc, { engine: 'free', fast });
      expect(withPull(recommended.variant)).toBe(true);
      expect(recommended.metrics.crossings).toBe(0);
    }
  });

  it('gets its drawing from a start with the pull in the full search: the chain does not turn back', () => {
    for (const engine of ['general', undefined] as const) {
      const { recommended } = pg.autoLayout(doc, { engine, fast: false });
      expect(withPull(recommended.variant)).toBe(true);
      expect(recommended.metrics.crossings).toBe(0);
      expect(recommended.metrics.bends).toBeLessThanOrEqual(2);
    }
  });

  it('keeps the drawing without the pull where that one is better: the fast grid search', () => {
    const { recommended } = pg.autoLayout(doc, { engine: 'grid', fast: true });
    expect(withPull(recommended.variant)).toBe(false);
  });
});
