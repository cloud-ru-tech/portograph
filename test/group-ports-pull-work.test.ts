import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as pg from '../src/index.js';
import * as pull from '../src/auto/pull.js';
import * as searches from '../src/auto/search.js';

/** One search computes the neighbours through the ports once (ADR-0033, ticket 08): every family, pass and scene of
 * one network gets the same list. `neighbours.off` gives the search without them, for a comparison. */
const neighbours = vi.hoisted(() => ({ off: false }));
vi.mock('../src/auto/pull.js', async original => {
  const real = await original<typeof pull>();
  return { ...real, pullPairs: vi.fn((...args: Parameters<typeof real.pullPairs>) => neighbours.off ? [] : real.pullPairs(...args)) };
});

/** The family searches of one layout, so that a test can count the landscape jobs: a landscape pass whose drawings are
 * all refused leaves no alternative. */
vi.mock('../src/auto/search.js', async original => {
  const real = await original<typeof searches>();
  return { ...real, searchFamily: vi.fn(real.searchFamily) };
});

const passage = pg.parse(`portograph: 3
groups: {yard: {ports: [p]}, hall: {parent: yard, ports: [p]}}
nodes: {lamp: {ports: [a]}, pine: {group: hall, ports: [a, b]}, oak: {group: hall, ports: [a, b]}, elm: {group: yard, ports: [a, b]}}
links: [[lamp.a, yard.p], [yard.p, hall.p], [hall.p, pine.a], [pine.b, elm.a], [oak.b, elm.b], [pine, oak], [hall.p, oak.a]]
`);
const withPull = (v: number) => v >= 600 && v < 620;

describe('the neighbours through a port in one search', () => {
  // A function that `beforeEach` returns is a cleanup, so this one returns nothing.
  beforeEach(() => { neighbours.off = false; vi.mocked(pull.pullPairs).mockClear(); });

  it.each([true, false])('are computed once for all families and scenes (fast: %s)', fast => {
    const result = pg.autoLayout(passage, { fast });
    expect([result.recommended, ...result.alternatives].some(c => withPull(c.variant))).toBe(true);
    expect(vi.mocked(pull.pullPairs)).toHaveBeenCalledTimes(1);
  });
});

describe('the landscape pass and a start with the pull', () => {
  beforeEach(() => { neighbours.off = false; });
  const search = (doc: pg.InputDocument, off: boolean, options: pg.LayoutOptions = {}) => {
    neighbours.off = off;
    vi.mocked(searches.searchFamily).mockClear();
    const result = pg.autoLayout(doc, options), all = [result.recommended, ...result.alternatives];
    return {
      leader: result.recommended, all, routes: result.work!.routes,
      landscape: all.filter(c => c.strategy === 'landscape').length,
      refused: result.refused.filter(r => r.strategy === 'landscape').length,
      jobs: vi.mocked(searches.searchFamily).mock.calls.filter(([job]) => job.landscape).length,
    };
  };

  it('does not start because a start with the pull is taller than wide', () => {
    const doc = pg.parse(`portograph: 3
groups: {hall: {label: Yard of the old mill, ports: [gate, door-to-the-yard]}}
nodes: {h0: {group: hall, ports: [a, b]}, h1: {group: hall, ports: [a, b]}, o0: {ports: [a, b]}, o1: {ports: [a, b]}}
links: [[hall.gate, h0], [hall.gate, h1.a], [o0.a, hall.gate], [hall.door-to-the-yard, h1], [o0.b, hall.door-to-the-yard], [o1, o0], [h1, h0]]
`);
    const alone = search(doc, true), compared = search(doc, false);
    // Without the neighbours the leader is wide, and no landscape pass runs.
    expect(alone.leader.metrics.aspect).toBeGreaterThanOrEqual(1);
    expect(alone.landscape).toBe(0);
    // With them a tall start with the pull leads. It starts no pass.
    expect(withPull(compared.leader.variant)).toBe(true);
    expect(compared.leader.metrics.aspect).toBeLessThan(1);
    expect(compared.landscape).toBe(0);
    expect([alone.jobs, compared.jobs]).toEqual([0, 0]);
  });

  it('does not start when the authored title side leaves only starts with the pull', () => {
    const doc = pg.parse(`portograph: 3
groups: {hall: {label: Greenhouse roof garden, titleSide: bottom, ports: [gate, roof]}}
nodes: {i0: {group: hall, ports: [a, b]}, o0: {ports: [a, b]}, o1: {ports: [a, b]}, o2: {ports: [b]}}
links: [[i0, hall.gate], [o0.a, hall.gate], [o1, i0.b], [o2, hall.roof], [i0.a, o1.b], [i0, o2]]
`);
    const alone = search(doc, true, { engine: 'grid' }), compared = search(doc, false, { engine: 'grid' });
    // Without the neighbours no drawing keeps the title below, so all stay; the leader is wide and no pass runs.
    expect(alone.leader.metrics.aspect).toBeGreaterThanOrEqual(1);
    expect([alone.jobs, alone.landscape, alone.refused]).toEqual([0, 0, 0]);
    // With them only starts with the pull keep the title below, so every ordinary drawing leaves, and the leader is
    // tall. The ordinary drawings still decide the pass, as they were before they left: no job, so no refused
    // landscape drawing, and only the routes of the copies more.
    expect(compared.all.every(c => withPull(c.variant))).toBe(true);
    expect(compared.leader.metrics.aspect).toBeLessThan(1);
    expect([compared.jobs, compared.landscape, compared.refused]).toEqual([0, 0, 0]);
    expect(compared.routes - alone.routes).toBe(2);
  });

  it('still runs when a start with the pull is wide and the best drawing without the pull is tall', () => {
    const doc = pg.parse(`portograph: 3
groups:
  hall: {label: Yard of the old mill, titleSide: bottom, ports: [p, spare]}
  yard: {label: Shed, ports: [q, uplink, gate]}
nodes: {h0: {group: hall, ports: [a, b]}, h1: {group: hall, ports: [a, b]}, y0: {group: yard, ports: [a, b]}, o0: {ports: [a, b]}}
links: [[hall.p, h1.a], [hall.p, h0.a], [o0, hall.p], [yard.q, y0], [o0.a, yard.q], [yard.uplink, y0.a], [o0.b, yard.uplink], [yard.gate, y0]]
`);
    const alone = search(doc, true), compared = search(doc, false);
    expect(alone.landscape).toBeGreaterThan(0);
    // A wide start with the pull leads, and the landscape drawings of the search without the pull are compared too.
    expect(withPull(compared.leader.variant)).toBe(true);
    expect(compared.leader.metrics.aspect).toBeGreaterThanOrEqual(1);
    expect(compared.landscape).toBeGreaterThan(0);
    expect(compared.jobs).toBe(alone.jobs);
    expect(alone.jobs).toBeGreaterThan(0);
  });
});
