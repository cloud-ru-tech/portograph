import { describe, expect, it } from 'vitest';
import { autoLayout, evaluate, makeNetwork, parse, parseWithDiagnostics, rankCandidates } from '../src/index.js';
import type { Candidate, Drawing, InputDocument, PlacementRelation } from '../src/index.js';
import { wins } from '../src/auto/adaptive.js';
import { clearanceDebt } from '../src/auto/clearance.js';
import { missWeight, rankedTerms } from '../src/auto/evaluate.js';
import { stabilityCost } from '../src/auto/stability.js';
import { draw, type Box, type Seat } from './placement-scene.js';

/** The boxes of a sheet without ports, every node 60 by 40, and a wire between the facing sides of its two nodes. */
const at = (doc: InputDocument, boxes: Record<string, Box>): Drawing => draw(doc, boxes, Object.fromEntries(makeNetwork(doc).pins.map((pin): [string, Seat] => {
  const net = makeNetwork(doc), link = net.links.find(l => l.from === pin.id || l.to === pin.id)!;
  const other = net.pins.find(p => p.id === (link.from === pin.id ? link.to : link.from))!.owner;
  const [x, y] = boxes[pin.owner]!, [u, v] = boxes[other]!;
  return [pin.id, y === v ? [x < u ? 'E' : 'W', y + 20] : [y < v ? 'S' : 'N', x + 30]];
})));
const box = (x: number, y: number): Box => [x, y, 60, 40];
const sheet = (placement: PlacementRelation[]): InputDocument => ({ ...parse('nodes: {a: {}, b: {}, c: {}}\nlinks: [[a, b]]'), placement });
const wish = (relation: { above: [string, string] } | { sameRow: string[] }): PlacementRelation => ({ ...relation, strength: 'preferred' });
const metrics = (doc: InputDocument, boxes: Record<string, Box>) => {
  const { errors, metrics: m } = evaluate(makeNetwork(doc), at(doc, boxes));
  expect(errors).toEqual([]);
  return m;
};
/** The cost that the relations of `doc` add to a drawing of these boxes, and the metric that shows it. */
const priced = (doc: InputDocument, boxes: Record<string, Box>) => {
  const m = metrics(doc, boxes), plain = metrics({ ...doc, placement: [] }, boxes);
  expect(m.cost - plain.cost).toBeCloseTo(m.placementCost ?? 0, 9);
  expect(m.refinementCost - plain.refinementCost).toBeCloseTo(m.placementCost ?? 0, 9);
  expect(rankedTerms({}, m)).toEqual({ ...rankedTerms({}, plain), placementCost: m.placementCost ?? 0 });
  return m.placementCost;
};
const candidate = (doc: InputDocument, boxes: Record<string, Box>, extra: Partial<Candidate> = {}): Candidate => {
  const drawing = at(doc, boxes);
  return { engine: 'grid', variant: 0, drawing, metrics: evaluate(makeNetwork(doc), drawing).metrics, ...extra };
};

const column = { a: box(0, 0), b: box(0, 200), c: box(200, 0) };
const turned = { a: box(0, 200), b: box(0, 0), c: box(200, 200) };

describe('the cost of a missed preference', () => {
  const both = sheet([wish({ above: ['a', 'b'] }), wish({ sameRow: ['a', 'c'] })]);

  it('is one weight for each miss, once in the refinement cost and once in the cost', () => {
    expect(missWeight).toBeGreaterThan(0);
    expect(priced(both, column)).toBe(0);
    expect(priced(both, { ...column, c: box(200, 60) })).toBe(missWeight);
    expect(priced(both, { ...turned, c: box(200, 60) })).toBe(2 * missWeight);
  });

  it('does not read the distance, the length of the row or the size of a group', () => {
    const near = { ...column, c: box(200, 1) }, far = { ...column, c: box(200, 900) };
    expect([priced(both, near), priced(both, far)]).toEqual([missWeight, missWeight]);
    const ids = Array.from({ length: 10 }, (_, i) => 'n' + i);
    const wide: InputDocument = { ...sheet([wish({ above: ['a', 'g'] })]), groups: { g: {} } };
    wide.nodes = { ...wide.nodes, ...Object.fromEntries(ids.map(id => [id, { group: 'g', ports: [] }])) };
    const members = Object.fromEntries(ids.map((id, i): [string, Box] => [id, box(400 + 100 * i, 0)]));
    const frame: Record<string, Box> = { ...members, g: [380, -40, 1000, 120] };
    expect(priced(wide, { ...column, ...frame })).toBe(missWeight);
    expect(priced({ ...wide, placement: [wish({ sameRow: ['b', ...ids] })] }, { ...column, ...frame })).toBe(missWeight);
    // A statement that holds beside it changes nothing.
    expect(priced({ ...wide, placement: [...wide.placement!, wish({ sameRow: ids })] }, { ...column, ...frame })).toBe(missWeight);
  });

  it('is absent without a preference that can hold', () => {
    for (const placement of [[], [{ above: ['a', 'b'] }], [{ above: ['a', 'b'] }, wish({ above: ['b', 'a'] })]] as PlacementRelation[][])
      expect(Object.hasOwn(metrics(sheet(placement), column), 'placementCost')).toBe(false);
    expect(rankedTerms({}, metrics(sheet([]), column)).placementCost).toBe(0);
  });

  it('leaves out a proven conflict, which has one warning and no part in the order', () => {
    const text = 'nodes: {a: {}, b: {}, c: {}}\nlinks: [[a, b]]\nplacement:\n  - {above: [a, b]}\n  - {above: [b, a], strength: preferred}\n  - {sameRow: [a, c], strength: preferred}';
    const parsed = parseWithDiagnostics(text);
    expect(parsed.diagnostics.map(d => d.code)).toEqual(['PLACEMENT_CONFLICT']);
    const doc = parse(text), without = { ...doc, placement: doc.placement!.filter((_, i) => i !== 1) };
    const boxes = [column, { ...column, c: box(200, 60) }];
    for (const b of boxes) expect(metrics(doc, b)).toEqual(metrics(without, b));
    expect(boxes.map(b => priced(doc, b))).toEqual([0, missWeight]);
  });
});

describe('the ranking with preferences', () => {
  const order = (doc: InputDocument, boxes: Record<string, Box>[], previous?: Drawing) => {
    const list = boxes.map((b, variant) => candidate(doc, b, { variant }));
    rankCandidates(list, previous);
    return list.map(c => c.variant);
  };

  it('breaks a tie of two equal drawings, for either direction', () => {
    expect(metrics(sheet([]), column).cost).toBeCloseTo(metrics(sheet([]), turned).cost, 9);
    for (const boxes of [[column, turned], [turned, column]]) {
      const first = (above: [string, string]) => boxes[order(sheet([wish({ above })]), boxes)[0]!];
      expect(first(['a', 'b'])).toBe(column);
      expect(first(['b', 'a'])).toBe(turned);
    }
  });

  it('keeps the order for two preferences that exclude each other, in either authored order', () => {
    const pair = [wish({ above: ['a', 'b'] }), wish({ above: ['b', 'a'] })];
    for (const placement of [pair, [...pair].reverse()]) for (const boxes of [[column, turned], [turned, column]]) {
      expect(boxes.map(b => priced(sheet(placement), b))).toEqual([missWeight, missWeight]);
      expect(order(sheet(placement), boxes)).toEqual(order(sheet([]), boxes));
    }
  });

  it('lets a miss win when the drawing that holds it is much worse to read', () => {
    const doc = sheet([wish({ above: ['a', 'b'] })]), plain = (boxes: Record<string, Box>) => metrics({ ...doc, placement: [] }, boxes).cost;
    // The first length that costs more than the miss.
    let far = 200;
    while (plain({ ...column, b: box(0, far) }) - plain(turned) <= missWeight) far *= 2;
    expect(order(doc, [{ ...column, b: box(0, far) }, turned])).toEqual([1, 0]);
    expect(order(doc, [{ ...column, b: box(0, 210) }, turned])).toEqual([0, 1]);
  });

  it('keeps the comparison with the previous drawing among close calls', () => {
    const doc = sheet([wish({ above: ['a', 'b'] })]), other = { ...column, c: box(-200, 0) };
    // The premise: a miss costs more than the band of the close calls.
    expect(missWeight).toBeGreaterThan(0.1);
    for (const [i, previous] of [column, other].entries()) {
      const old = at(doc, previous);
      expect(stabilityCost(old, old)).toBe(0);
      expect(order(doc, [column, other], old)[0]).toBe(i);
      // A miss is no close call: the previous drawing does not bring it back.
      expect(order(doc, [column, turned], at(doc, turned))[0]).toBe(0);
    }
  });

  it('prices the final drawing by the misses that its report shows', () => {
    const doc = sheet([wish({ above: ['a', 'b'] }), wish({ sameRow: ['a', 'c'] })]), { recommended, alternatives, placement } = autoLayout(doc);
    expect(recommended.metrics.placementCost).toBe(missWeight * placement!.filter(p => !p.held).length);
    expect(new Set([recommended, ...alternatives].map(c => c.metrics.placementCost)).size).toBeGreaterThan(1);
  });
});

describe('the price that the owner chose', () => {
  /** The first drawing of the whole search, with the price of a miss that `weight` gives. */
  const decides = (text: string, weight: number) => {
    const { recommended, alternatives } = autoLayout(parse(text));
    const list = [recommended, ...alternatives].map((c): Candidate => {
      const { placementCost = 0, cost, refinementCost } = c.metrics, change = placementCost / missWeight * weight - placementCost;
      const { selectionCost: _cost, stabilityCost: _stability, ...rest } = c;
      return { ...rest, metrics: { ...c.metrics, placementCost: placementCost + change, cost: cost + change, refinementCost: refinementCost + change } };
    });
    rankCandidates(list);
    return list[0]!.metrics.placementCost ? 'missed' : 'held';
  };
  const found = (text: string) => autoLayout(parse(text)).placement!.map(p => p.held);
  const row = (ids: string, links: string, groups = '') => `${groups}nodes: {${ids}}\nlinks: [${links}]\nplacement: [{sameRow: [${ids.match(/\w+(?=: \{)/g)!.filter(id => id !== 'isp').join(', ')}], strength: preferred}]`;

  it('is 2: a ring of five on one row wins at 2 and loses at 1', () => {
    expect(missWeight).toBe(2);
    const ring = row('a: {}, b: {}, c: {}, d: {}, e: {}', '[a, b], [b, c], [c, d], [d, e], [e, a]');
    expect(found(ring)).toEqual([true]);
    expect([decides(ring, 1), decides(ring, 2)]).toEqual(['missed', 'held']);
  });

  it('is not without a limit: a row across two sites with a common provider still loses at 2', () => {
    const sites = row('isp: {}, n1: {group: north}, n2: {group: north}, s1: {group: south}, s2: {group: south}', '[isp, n1], [isp, n2], [isp, s1], [isp, s2], [n1, s1], [n2, s2]', 'groups: {north: {}, south: {}}\n');
    expect(found(sites)).toEqual([false]);
    expect([decides(sites, 2), decides(sites, 5)]).toEqual(['missed', 'held']);
    expect(autoLayout(parse(sites.replace(', strength: preferred', ''))).placement!.map(p => p.held)).toEqual([true]);
  });
});

describe('a rule of the revisions past the ranking', () => {
  // The two outer nodes stand over and under `a`. Either way one preference holds and one is missed, at the same cost.
  const doc: InputDocument = { ...parse('nodes: {a: {}, b: {}, c: {}}\nlinks: [[a, b], [a, c]]'), placement: [wish({ above: ['a', 'b'] }), wish({ above: ['a', 'c'] })] };
  const net = makeNetwork(doc);
  const low = { a: box(0, 200), b: box(0, 400), c: box(0, 0) }, high = { a: box(0, 200), b: box(0, 0), c: box(0, 400) };
  const revised = (boxes: Record<string, Box>, revision: 'frame-routes' | 'compact') => candidate(doc, boxes, { revisions: [revision] });

  it('cannot give one held preference for another at the same cost', () => {
    const leader = candidate(doc, low), next = revised(high, 'frame-routes');
    expect([leader.metrics.placementCost, next.metrics.placementCost]).toEqual([missWeight, missWeight]);
    expect(next.metrics.cost).toBeCloseTo(leader.metrics.cost, 9);
    next.metrics.cost = leader.metrics.cost;
    expect(wins(net, leader, next)).toBe(false);
    // The same clear border wins where the preference stays, and on the same boxes without a preference.
    expect(wins(net, leader, revised(low, 'frame-routes'))).toBe(true);
    expect(wins({}, leader, next)).toBe(true);
  });

  it('may gain a preference', () => {
    const gain = { ...doc, placement: [wish({ above: ['b', 'a'] })] }, leader = candidate(gain, low), next = { ...candidate(gain, high), revisions: ['frame-routes' as const] };
    expect([leader.metrics.placementCost, next.metrics.placementCost]).toEqual([missWeight, 0]);
    // Other terms take the whole gain, so the ranking does not decide.
    next.metrics.cost = leader.metrics.cost;
    expect(wins(makeNetwork(gain), leader, next)).toBe(true);
  });

  it('nor for a visible gap between parallel runs', () => {
    const leader = candidate(doc, low), next = { ...revised(high, 'compact'), revisions: ['clearance' as const] };
    // Two level runs 3 px apart read as one stroke; the revision takes them apart.
    const wires = leader.drawing.links.map((w, i) => ({ ...w, points: [{ x: 0, y: 300 + 3 * i }, { x: 600, y: 300 + 3 * i }] }));
    leader.drawing = { ...leader.drawing, links: wires };
    next.metrics.cost = leader.metrics.cost;
    expect(clearanceDebt(next.drawing)).toBeLessThan(clearanceDebt(leader.drawing));
    expect(wins({}, leader, next)).toBe(true);
    expect(wins(net, leader, next)).toBe(false);
  });

  it('can when the whole drawing wins the ranking', () => {
    const leader = candidate(doc, { ...low, c: box(0, -400) }), next = revised(high, 'compact');
    expect(next.metrics.cost).toBeLessThan(leader.metrics.cost);
    expect(wins(net, leader, next)).toBe(true);
  });
});
