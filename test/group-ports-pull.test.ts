import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as pg from '../src/index.js';
import { placeFree } from '../src/auto/free.js';
import { generalPlacements } from '../src/auto/general.js';
import { placeGrid } from '../src/auto/grid.js';
import { layout, newGeometry } from '../src/auto/grid/layout.js';
import { buildModel } from '../src/auto/grid/model.js';
import { makeNetwork } from '../src/auto/network.js';
import { orderForSearch } from '../src/auto/order.js';
import { center, placeScene } from '../src/auto/place.js';
import { pullPairs, type Pull } from '../src/auto/pull.js';
import { searchFamily } from '../src/auto/search.js';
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

describe('the work for the neighbours through a port (R4)', () => {
  /** `depth` frames, each in the one before, each with the port `p`; two parallel links from each port to the next. */
  const nested = (depth: number) => {
    const groups = Array.from({ length: depth }, (_, i) => `g${i}: {ports: [p]${i ? `, parent: g${i - 1}` : ''}}`);
    const links = ['[lamp, g0.p]', `[g${depth - 1}.p, pine]`];
    for (let i = 1; i < depth; i++) links.push(`[g${i - 1}.p, g${i}.p]`, `[g${i - 1}.p, g${i}.p]`);
    return network(`\ngroups: {${groups.join(', ')}}\nnodes: {lamp: {}, pine: {group: g${depth - 1}}}\nlinks: [${links.join(', ')}]`);
  };

  it.each([6, 17, 60])('reads each far pin once in a chain of %i nested ports: the visits follow the links, not the paths', depth => {
    const net = nested(depth), work = { visits: 0 };
    expect(pullPairs(net, work)).toEqual([['lamp', 'pine']]);
    expect(work.visits).toBeGreaterThan(0);
    expect(work.visits).toBeLessThanOrEqual(2 * net.links.length);
  });

  it('gives each node outside with each member of a wide fan, and reads each link twice at most', () => {
    const names = (prefix: string) => Array.from({ length: 40 }, (_, i) => prefix + i);
    const net = network(`\ngroups: {hall: {ports: [gate]}}\nnodes: {${names('lamp').map(n => n + ': {}').join(', ')}, ${names('pine').map(n => n + ': {group: hall}').join(', ')}}
links: [${[...names('lamp'), ...names('pine')].map(n => `[${n}, hall.gate]`).join(', ')}]`);
    const work = { visits: 0 };
    expect(pullPairs(net, work)).toHaveLength(1600);
    expect(work.visits).toBeLessThanOrEqual(2 * net.links.length);
  });
});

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

describe('a pair of neighbours is no cable', () => {
  const packers: [string, (n: Network) => Placement][] = [
    ['grid', n => placeGrid(n, 0)],
    ['grid, variant 1', n => placeGrid(n, 1)],
    ['free', n => placeFree(n, 0)],
    ['free, variant 1', n => placeFree(n, 1)],
    ['general', n => generalPlacements(n)[0]!(n)],
  ];
  /** A flow from left to right. The node outside has the name `outside`; its label does not change. */
  const flow = (outside: string) => network(`
sheet: {flow: LR}
groups: {hall: {ports: [gate]}}
nodes: {${outside}: {label: Lamp}, pine: {group: hall}, oak: {group: hall}}
links: [[${outside}, hall.gate], [hall.gate, pine], [hall.gate, oak]]`);

  it.each(packers)('%s gives the same boxes for a pair with its two ids the other way: a pair has no direction', (_, pack) => {
    const net = flow('lamp'), found = pullPairs(net);
    expect(found).toEqual([['lamp', 'oak'], ['lamp', 'pine']]);
    expect(pack({ ...net, pull: found.map(([a, b]): Pull => [b, a]) })).toEqual(pack({ ...net, pull: found }));
  });

  it.each(packers)('%s gives the same boxes when the node outside has another name', (_, pack) => {
    const boxes = (outside: string) => {
      const net = flow(outside), { [outside]: box, ...rest } = pack({ ...net, pull: pullPairs(net) });
      return { ...rest, outside: box };
    };
    expect(boxes('zinc')).toEqual(boxes('ash'));
  });

  it('asks for no track in a gutter: the frame of the same cables has the same size', () => {
    // The yard holds ash, elm, fir and the hall; the hall holds oak. The rows of the yard: ash, elm, hall; then fir.
    const net = network(`
groups: {yard: {}, hall: {parent: yard, ports: [gate]}}
nodes: {ash: {group: yard}, oak: {group: hall}, elm: {group: yard}, fir: {group: yard}}
links: [[ash, hall.gate], [hall.gate, oak], [elm, fir]]`);
    const found = pullPairs(net);
    expect(found).toEqual([['ash', 'oak']]);
    const size = (n: Network) => {
      const m = buildModel(n), g = newGeometry(m), yard = m.ids.indexOf('yard');
      const ci = m.contOf[yard]!, members = m.containers[ci]!.members.map(i => m.ids[i]!);
      const slots = m.containers.map(c => [c.members.map((_, i) => i)]);
      slots[ci] = [['ash', 'elm', 'hall'], ['fir']].map(row => row.map(id => members.indexOf(id)));
      layout(m, slots, true, g);
      return { w: g.w[yard], h: g.h[yard], cables: m.containers[ci]!.intra.map(t => t.cables) };
    };
    expect(size({ ...net, pull: found })).toEqual(size(net));
    // The pair still pulls: the weight of the edge between ash and the hall counts it.
    const weight = (n: Network) => buildModel(n).containers.flatMap(c => c.intra).reduce((sum, t) => sum + t.m, 0);
    expect(weight({ ...net, pull: found })).toBe(weight(net) + 1);
  });
});

describe('a scene with the pull', () => {
  const passage = network(`
groups: {hall: {label: Hall, ports: [gate]}}
nodes: {lamp: {ports: [a]}, pine: {group: hall, ports: [a, b]}, oak: {group: hall, ports: [a, b]}, elm: {group: hall, ports: [a, b]}, fir: {group: hall, ports: [a, b]}}
links: [[lamp.a, hall.gate], [hall.gate, fir.a], [pine.b, oak.a], [oak.b, elm.a], [elm.b, fir.b]]`);

  it('gives the packer the neighbours only when the start has them, and the list of the search itself', () => {
    const seen: (Network['pull'])[] = [];
    const spy = (n: Network, variant: number) => { seen.push(n.pull); return placeGrid(n, variant); };
    placeScene(passage, spy, 0);
    expect(seen.every(p => p === undefined)).toBe(true);
    seen.length = 0;
    const found = pullPairs(passage);
    expect(found).toEqual([['fir', 'lamp']]);
    placeScene(passage, spy, 0, false, { pull: found });
    expect(seen.length).toBeGreaterThan(0);
    // The scene computes nothing: each pack gets the list of the search itself.
    for (const p of seen) expect(p).toBe(found);
  });

  it('writes no neighbours on the network of the caller and none on the scene', () => {
    const scene = placeScene(passage, placeGrid, 0, false, { pull: pullPairs(passage) });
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
    expect(pullPairs(plain)).toEqual([]);
    expect(placeScene(plain, spy, 0, false, { pull: pullPairs(plain) })).toEqual(placeScene(plain, placeGrid, 0));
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

describe('the allowance of the starts with the pull', () => {
  const passage = `
groups: {yard: {ports: [p]}, hall: {parent: yard, ports: [p]}}
nodes: {lamp: {ports: [a]}, pine: {group: hall, ports: [a, b]}, oak: {group: hall, ports: [a, b]}, elm: {group: yard, ports: [a, b]}}
links: [[lamp.a, yard.p], [yard.p, hall.p], [hall.p, pine.a], [pine.b, elm.a], [oak.b, elm.b], [pine, oak], [hall.p, oak.a]]`;
  /** In a fast search of the build before the allowance, four starts with the pull took the last proposals of the
   * budget, and the pass with outward names lost its start of `grid` without the aim rule. */
  const displaced = `
sheet: {flow: BT}
classes: {tall: {portLabel: {turn: always, fontSize: 24}}}
groups: {hall: {label: A, ports: [p], class: tall}, yard: {label: A, parent: hall, titleSide: bottom, ports: [q]}}
nodes:
  h0: {group: hall, ports: [a, b]}
  h1: {group: hall, ports: [a, b]}
  h2: {group: hall, ports: [a, b]}
  y0: {group: yard, ports: [a, b]}
  y1: {group: yard, ports: [a, b]}
  o0: {ports: [a, b]}
  o1: {ports: [a, b]}
  o2: {ports: [a, b]}
links: [[hall.p, h1], [hall.p, h0.a], [hall.p, yard.q], [o2.a, hall.p], [yard.q, y1.a], [o0.b, yard.q], [hall.p, yard.q]]`;
  const fixture = readFileSync('test/fixtures/group-ports/a-member-stands-at-the-side-of-its-port.yaml', 'utf8').replace(/^portograph: 3\n/m, '');
  const sheets: [string, string][] = [['a nested passage', passage], ['the sheet with the lost start', displaced], ['the fixture', fixture]];
  const cases = sheets.flatMap(([name, yaml]) => (['established', 'general'] as const).flatMap(family =>
    [true, false].map(fast => [name, family, fast ? 'fast' : 'full', yaml] as const)));

  it.each(cases)('%s, %s, %s: every candidate and refusal of the search without the pull stays', (_, family, mode, yaml) => {
    const net = network(yaml), pull = pullPairs(net), fast = mode === 'fast';
    expect(pull.length).toBeGreaterThan(0);
    const without = searchFamily({ net, family, fast }), compared = searchFamily({ net, family, fast, pull });
    const ordinary = (list: { variant: number }[]) => list.filter(c => !withPull(c.variant));
    // A search that gets no neighbours has no start with the pull.
    expect([...without.candidates, ...without.refused].filter(c => withPull(c.variant))).toEqual([]);
    expect(ordinary(compared.candidates)).toEqual(without.candidates);
    expect(ordinary(compared.refused)).toEqual(without.refused);
    // The copies are compared too, but not in a fast search of `general`: its slot search with the pull is for the full one.
    const copies = [...compared.candidates, ...compared.refused].filter(c => withPull(c.variant));
    if (family === 'general' && fast) expect(copies).toEqual([]);
    else expect(copies.length).toBeGreaterThan(0);
  });

  it('keeps the start of grid without the aim rule and with outward names in the fast search of the sheet that lost it', () => {
    const result = pg.autoLayout(read(displaced), { fast: true });
    const all = [result.recommended, ...result.alternatives, ...result.refused];
    expect(all.some(c => c.engine === 'grid' && c.variant === 301 && c.portOrientation === 'outward')).toBe(true);
    expect(all.some(c => withPull(c.variant))).toBe(true);
  });

  it('has at most a quarter of the proposals of a fast search of free and grid, and one refinement', () => {
    for (const [, yaml] of sheets) {
      const net = network(yaml), pull = pullPairs(net);
      const perFamily = Math.max(2, Math.min(8, Math.floor(60000 / (net.links.length * (net.items.length + net.pins.length)))));
      const without = searchFamily({ net, family: 'established', fast: true }), compared = searchFamily({ net, family: 'established', fast: true, pull });
      expect(compared.routes - without.routes).toBeGreaterThan(0);
      expect(compared.routes - without.routes).toBeLessThanOrEqual(Math.ceil(perFamily / 2));
      expect(compared.refinements - without.refinements).toBeLessThanOrEqual(1);
    }
  });

  it('gives the slot search of general with the pull the share of the slots that its work bound is of the whole bound', () => {
    // A hall with one gate: a chain of twelve members in it and six nodes outside at the gate.
    const members = Array.from({ length: 12 }, (_, i) => 'pine' + i), outside = Array.from({ length: 6 }, (_, i) => 'lamp' + i);
    const net = network(`
groups: {hall: {ports: [gate]}}
nodes: {${outside.map(n => n + ': {ports: [a]}').join(', ')}, ${members.map(n => n + ': {group: hall, ports: [a, b]}').join(', ')}}
links: [${[...outside.map(n => `[${n}.a, hall.gate]`), '[hall.gate, pine0.a]', ...members.slice(1).map((n, i) => `[pine${i}.b, ${n}.a]`)].join(', ')}]`);
    const work = net.links.length * (net.items.length + net.pins.length);
    // The ordinary slot search has 8 slots here. With the pull: 5 of 160 parts of the work, so 120000 * 5 / 160 = 3750.
    expect(Math.floor(120000 / work)).toBeGreaterThanOrEqual(8);
    const slots = Math.floor(3750 / work);
    expect(slots).toBeGreaterThanOrEqual(1);
    expect(slots).toBeLessThanOrEqual(4);
    const compared = searchFamily({ net, family: 'general', fast: false, pull: pullPairs(net) });
    const copies = new Set([...compared.candidates, ...compared.refused].filter(c => withPull(c.variant)).map(c => c.variant));
    expect(copies.size).toBeGreaterThan(0);
    // Each slot has two port policies: the variants 600 and 601 for the first slot.
    expect(Math.max(...copies)).toBeLessThan(600 + 2 * slots);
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

describe('the passage slide on a start with the pull', () => {
  // The tests of the passage pass run without the neighbours (group-ports-passage.test.ts). This one runs with them:
  // a start with the pull that leads gets the slide of the leader as an ordinary start does.
  it('levels the member with the node outside through the gate, and the drawing replays', () => {
    const doc = read(`
groups: {hall: {label: Office, ports: [gate, roof]}}
nodes: {i0: {group: hall, ports: [a, b]}, i1: {group: hall, ports: [a, b]}, i2: {group: hall, ports: [a, b]}, o0: {ports: [a, b]}}
links: [[i0, hall.gate], [i1, hall.roof], [i2.a, hall.roof], [o0, hall.gate]]`);
    const { recommended } = pg.autoLayout(doc), d = recommended.drawing;
    expect([recommended.engine, recommended.variant]).toEqual(['grid', 601]);
    expect(recommended.revisions).toContain('passage-align');
    const inner = d.links.find(w => w.id === 'i0~hall.gate')!.points, outer = d.links.find(w => w.id === 'o0~hall.gate')!.points;
    // Both wires at the gate are level and on one line: two points each, one height for all four.
    expect([inner.length, outer.length]).toEqual([2, 2]);
    expect(new Set([...inner, ...outer].map(p => p.y)).size).toBe(1);
    const saved = pg.saveAutoLayout(doc, d), back = pg.restoreAutoLayout(doc, saved);
    expect(back).toEqual(d);
    expect(pg.saveAutoLayout(doc, back)).toBe(saved);
  });
});
