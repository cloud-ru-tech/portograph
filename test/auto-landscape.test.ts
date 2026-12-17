import { describe, expect, it } from 'vitest';
import { autoLayout, evaluate, makeNetwork, parseTopology } from '../src/index.js';
import { bentMembers, detectBlocks } from '../src/auto/blocks.js';
import { preferLandscape, type Candidate } from '../src/auto/ranking.js';
import type { Metrics } from '../src/auto/evaluate.js';

// An invented six-stage pipeline. Without a sheet aspect the established search
// stacks it into a portrait column (about 0.5) with no crossings.
const PIPELINE = `groups:
  g0: {label: Ingest}
  g1: {label: Partition}
  g2: {label: Process}
  g3: {label: Cache}
  g4: {label: Catalog}
  g5: {label: Explore}
nodes:
  g0n0: {group: g0, label: Worker 1.1, icon: server, ports: [p1, p2, p3, p4]}
  g1n0: {group: g1, label: Store 2.1, icon: server, ports: [q1, p2]}
  g1n1: {group: g1, label: Store 2.2, icon: server, ports: [q1, p2]}
  g1n2: {group: g1, label: Store 2.3, icon: server, ports: [q1, p2]}
  g2n0: {group: g2, label: Relay 3.1, icon: server, ports: [q1, q2, p3]}
  g2n1: {group: g2, label: App 3.2, icon: server, ports: [q1, p2]}
  g3n0: {group: g3, label: App 4.1, icon: server, ports: [q1, q2, p3, p4, q5]}
  g4n0: {group: g4, label: Store 5.1, icon: server, ports: [q1, p2]}
  g4n1: {group: g4, label: Store 5.2, icon: server, ports: [q1, p2]}
  g5n0: {group: g5, label: Worker 6.1, icon: server, ports: [q1, q2]}
links:
  - [g0n0.p1, g1n0.q1]
  - [g0n0.p2, g1n1.q1]
  - [g0n0.p3, g1n2.q1]
  - [g1n0.p2, g2n0.q1]
  - [g1n1.p2, g2n1.q1]
  - [g1n2.p2, g2n0.q2]
  - [g2n0.p3, g3n0.q1]
  - [g2n1.p2, g3n0.q2]
  - [g3n0.p3, g4n0.q1]
  - [g3n0.p4, g4n1.q1]
  - [g4n0.p2, g5n0.q1]
  - [g4n1.p2, g5n0.q2]
  - [g0n0.p4, g3n0.q5]
`;

const sheet = (extra: string) => `sheet: {nodeContent: card${extra}}\n${PIPELINE}`;

function layout(yaml: string) {
  const doc = parseTopology(yaml);
  const search = autoLayout(doc);
  const all = [search.recommended, ...search.alternatives];
  return { net: makeNetwork(doc), search, all, landscape: all.filter(c => c.strategy === 'landscape') };
}

function metrics(aspect: number, cost: number, crossings = 0): Metrics {
  return {
    crossings, maxCrossingsPerLink: crossings ? 1 : 0, shallowCrossings: 0, crowdedBends: 0, traceTurns: 0,
    bends: 0, length: 1000, area: 1e5, aspect, againstFlow: 0, peerDistance: 0, refinementCost: cost, cost,
  };
}

function candidate(variant: number, aspect: number, cost: number, crossings = 0): Candidate {
  return {
    engine: 'general', variant, metrics: metrics(aspect, cost, crossings),
    drawing: { items: [], pins: [], links: [], canvas: { x: 0, y: 0, w: 100 * aspect, h: 100 } },
  };
}

describe('landscape pass for a sheet without aspect or flow', () => {
  it('keeps the complete two-by-two cut ahead of a cheaper landscape alternative',()=>{
    const {net,search,all}=layout(sheet(''));
    const {ids}=detectBlocks(net);
    expect(ids.size).toBe(4);
    const wide=all.find(c=>c.metrics.aspect>1.15 && !c.metrics.crossings)!;
    expect(wide.metrics.cost).toBeLessThan(search.recommended.metrics.cost);
    expect(bentMembers(wide.drawing,ids).size).toBeGreaterThan(0);
    expect(bentMembers(search.recommended.drawing,ids).size).toBe(0);
    expect(search.recommended.metrics.crossings).toBe(0);
    expect(evaluate(net,search.recommended.drawing).errors).toEqual([]);
  });

  it('recommends a valid landscape drawing with no crossings for a pipeline without a solid cut', () => {
    const { net, search } = layout(sheet('').replace('g4n1.p2, g5n0.q2]','g4n1.p2, g5n0.q2, {class: dashed}]'));
    expect(detectBlocks(net).ids.size).toBe(0);
    const { metrics: m, drawing } = search.recommended;
    expect(evaluate(net, drawing).errors).toEqual([]);
    expect(m.crossings).toBe(0);
    expect(m.aspect).toBeGreaterThan(1.15);
  });

  it('does not trade a crossing for the aspect when renamed ids find no landscape drawing without one', () => {
    // With these ids, no search finds a landscape drawing without a crossing, not even with a
    // stated 16:9 aspect. The portrait column stays.
    const renamed = sheet('').replace(/\bg(\d)n(\d)\b/g, 'unit$2of$1').replace(/\bg(\d)\b/g, 'stage$1');
    const { net, search, landscape } = layout(renamed);
    expect(evaluate(net, search.recommended.drawing).errors).toEqual([]);
    expect(search.recommended.metrics.crossings).toBe(0);
    expect(landscape.length).toBeGreaterThan(0);
  });

  it('keeps an explicit vertical flow and an explicit portrait aspect', () => {
    for (const extra of [', flow: TB', ', aspect: "9:16"']) {
      const { landscape } = layout(sheet(extra));
      expect(landscape).toEqual([]);
    }
  });

  it('adds no landscape pass to a network that is already landscape', () => {
    const { landscape, search } = layout(`nodes: {a: [], b: [], c: [], d: []}
links: [[a, b], [b, c], [c, d]]`);
    expect(landscape).toEqual([]);
    expect(search.recommended.metrics.aspect).toBeGreaterThanOrEqual(1);
  });
});

describe('landscape preference in the selection', () => {
  it('prefers a landscape drawing over a portrait leader with no more crossings', () => {
    const list = [candidate(0, 0.5, 3.6), candidate(1, 1.6, 3.8)];
    preferLandscape(list);
    expect(list.map(c => c.variant)).toEqual([1, 0]);
  });

  it('does not trade a crossing for the aspect', () => {
    const list = [candidate(0, 0.5, 3.6), candidate(1, 1.6, 3.62, 1)];
    preferLandscape(list);
    expect(list[0]!.variant).toBe(0);
  });

  it('rejects a better ratio that shrinks the drawing at screen fit', () => {
    const wide = candidate(1, 1.5, 3.7);
    wide.drawing.canvas = { x: 0, y: 0, w: 180, h: 120 };
    const list = [candidate(0, 0.5, 3.6), wide];
    preferLandscape(list);
    expect(list[0]!.variant).toBe(0);
  });

  it('rejects longer cables when the fit gain does not cover the increase', () => {
    const wide = candidate(1, 1.5, 3.7);
    wide.metrics.length *= 1.3;
    wide.drawing.canvas = { x: 0, y: 0, w: 135, h: 90 };
    const list = [candidate(0, 0.5, 3.6), wide];
    preferLandscape(list);
    expect(list[0]!.variant).toBe(0);
  });

  it.each(['maxCrossingsPerLink', 'shallowCrossings', 'crowdedBends', 'bends'] as const)(
    'protects the original winner against extra %s even with equal crossings', key => {
      const list = [candidate(0, 0.5, 3.6, 2), candidate(1, 1.5, 3.3, 2)];
      list[1]!.metrics[key]++;
      preferLandscape(list);
      expect(list[0]!.variant).toBe(0);
    },
  );

  it('preserves an existing square leader', () => {
    const square = [candidate(0, 1.0, 3.6), candidate(1, 1.6, 3.8)];
    preferLandscape(square);
    expect(square[0]!.variant).toBe(0);
  });

  it('does not prefer a strip that is further from the reference aspect than the portrait leader', () => {
    const list = [candidate(0, 0.7, 3.6), candidate(1, 4.8, 3.7)];
    preferLandscape(list);
    expect(list[0]!.variant).toBe(0);
  });
});
