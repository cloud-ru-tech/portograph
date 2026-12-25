import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { autoLayout, evaluate, makeNetwork, parse } from '../src/index.js';
import type { Candidate, Drawing, InputDocument, PlacementRelation } from '../src/index.js';
import { reviseBlockChords } from '../src/auto/block-chords.js';
import { blockWork } from '../src/auto/blocks.js';
import { crossingCharge } from '../src/auto/detour-price.js';
import { directLines } from '../src/auto/direct-lines.js';
import { compose, missWeight, sizeUnit } from '../src/auto/evaluate.js';
import { winsPlacement } from '../src/auto/foreign-turn.js';
import { freeAlign } from '../src/auto/free-align.js';
import { fitFrames } from '../src/auto/frames.js';
import { orderForSearch } from '../src/auto/order.js';
import { refuses } from '../src/auto/placement-trial.js';
import { center, placeScene } from '../src/auto/place.js';
import { keepsPreferences } from '../src/auto/preferences.js';
import type { Network, Placement, Scene } from '../src/auto/types.js';
import { contested } from './placement-scene.js';

const read = (name: string) => parse(readFileSync(`goldens/synthetic/${name}.yaml`, 'utf8'));

describe('keepsPreferences', () => {
  const doc = parse(`nodes: {a: {}, b: {}, c: {}, d: {}}
placement: [{above: [a, b], strength: preferred}, {above: [a, c], strength: preferred}, {above: [a, d]}, {above: [d, a], strength: preferred}]`);
  const net = makeNetwork(doc);
  const scene = (b: number, c: number, d = 100): Scene => ({ items: net.items.map(i => ({ ...i, x: 0, y: { a: 0, b, c, d }[i.id]!, titleBox: { x: 0, y: 0, w: 1, h: 1 } })), pins: [] });

  it('compares the statements, not their number', () => {
    expect(keepsPreferences(net, scene(100, -100), scene(-100, 100))).toBe(false);
    expect(keepsPreferences(net, scene(100, -100), scene(100, 100))).toBe(true);
    expect(keepsPreferences(net, scene(100, 100), scene(100, -100))).toBe(false);
    expect(keepsPreferences(net, scene(-100, -100), scene(-100, -100))).toBe(true);
  });
  it('reads neither a requirement nor a preference that contradicts one', () => {
    expect(net.relations!.preferences).toEqual(['above a b', 'above a c']);
    expect(keepsPreferences(net, scene(100, 100, -100), scene(100, 100, 100))).toBe(true);
    expect(keepsPreferences(net, scene(100, 100, 100), scene(100, 100, -100))).toBe(true);
    expect(keepsPreferences({}, scene(100, 100), scene(-100, -100))).toBe(true);
  });
});

describe('a pass outside the ranking keeps the preferences that hold', () => {
  function example(placement: string) {
    const doc = parse(`groups: {outer: {}, g: {parent: outer}}\nnodes: {a: {group: g}, b: {group: g}, c: {}}\nlinks: [[a, b]]\nplacement: [${placement}]`), net = makeNetwork(doc);
    const boxes: Placement = { outer: { x: -60, y: -100, w: 650, h: 400 }, g: { x: 0, y: 0, w: 240, h: 200 }, a: { x: 40, y: 80, w: 60, h: 40 }, b: { x: 150, y: 80, w: 60, h: 40 }, c: { x: 700, y: 202, w: 60, h: 40 } };
    const scene = placeScene(net, () => boxes, 0), link = net.links[0]!, point = (id: string) => center(scene.pins.find(p => p.id === id)!);
    const drawing = compose(net, scene, [{ ...link, points: [point(link.from), { x: 125, y: 200 }, point(link.to)] }]);
    expect(evaluate(net, drawing).errors).toEqual([]);
    return fitFrames(net, drawing);
  }
  it('frame fitting', () => {
    // The frame grows past the top of `c` to hold its bent wire.
    const grown = (d: Drawing) => { const g = d.items.find(b => b.id === 'g')!; return g.y + g.h; };
    expect(grown(example('{above: [c, a], strength: preferred}')!.drawing)).toBeGreaterThan(202);
    expect(example('{above: [g, c], strength: preferred}')).toBeUndefined();
  });

  /** The wires by ID, and the misses of a drawing. The two nodes beside it have no link. */
  const wires = ({ drawing }: Pick<Candidate, 'drawing'>) => new Map(drawing.links.map(w => [w.id, w.points]));
  const misses = (net: Network, { drawing }: Pick<Candidate, 'drawing'>) => evaluate(net, drawing).metrics.placementCost! / missWeight;

  /** The pass on the first candidate that it changes so that one preference is lost and one gained: without, and with some of the two. */
  function real<Work>(doc: InputDocument, starts: Candidate[], pass: (net: Network, start: Candidate) => { next?: Candidate | undefined; work: Work }) {
    for (const start of starts) {
      const { next } = pass(orderForSearch(makeNetwork(doc)), start);
      if (!next) continue;
      const { lost, gained, with: place } = contested(doc, start.drawing, next.drawing);
      if (lost && gained) return { next, lost, gained, on: (...placement: PlacementRelation[]) => {
        const { net, drawing } = place(placement), { errors, metrics } = evaluate(net, drawing);
        expect(errors).toEqual([]);
        const before = { ...start, drawing, metrics }, result = pass(net, before);
        return { ...result, misses: [misses(net, before), misses(net, result.next ?? before)] };
      } };
    }
    throw Error('The pass decides no preference on these candidates');
  }

  it('paid crossings of a new placement', () => {
    const doc = read('a-turn-in-another-group-repacks-the-feeds'), { drawing, ...base } = autoLayout(doc).recommended, id = Object.keys(doc.nodes)[0]!;
    const lower = <T extends { y: number }>(box: T) => ({ ...box, y: box.y + 20 });
    const moved: Drawing = { ...drawing, items: drawing.items.map(b => b.id === id ? lower(b) : b), pins: drawing.pins.map(p => p.owner === id ? lower(p) : p) };
    const { lost, gained, with: place } = contested(doc, drawing, moved);
    // The next drawing buys one crossing with a much shorter wire. Its two nodes stand at other heights.
    const accept = (...placement: PlacementRelation[]) => {
      const { net, drawing: before } = place(placement), after = place(placement, moved).drawing, [a, b] = after.links;
      a!.points = [{ x: 0, y: 0 }, { x: 10, y: 0 }]; b!.points = [{ x: 5, y: -1 }, { x: 5, y: 1 }];
      const m = { ...base.metrics, crossings: 1, maxCrossingsPerLink: 1, bends: 1, length: 5000 };
      const n = { ...m, crossings: 2, bends: 0, cost: m.cost - 1, length: m.length - crossingCharge(m, net.links.length, sizeUnit(net), 1) - 1 };
      return winsPlacement(net, { ...base, drawing: before, metrics: m }, { ...base, drawing: after, metrics: n }, new Set([a!.id]));
    };
    expect([accept(), accept(gained!), accept(lost!), accept(lost!, gained!)]).toEqual([true, true, false, false]);
  });

  it('block chords', () => {
    const doc = read('a-mesh-across-a-middle-tier-draws-straight-chords-beside-its-frame');
    const { next, lost, gained, on } = real(doc, autoLayout(doc).alternatives, (net, start) => {
      const ranked = [start], work = blockWork();
      reviseBlockChords(net, ranked, [], work);
      return { next: ranked.length > 1 ? ranked[0] : undefined, work };
    });
    const better = on(gained);
    expect([better.misses, wires(better.next!)]).toEqual([[1, 0], wires(next)]);
    // The pass refuses the copies that lose the preference and finds another one.
    const kept = on(lost);
    expect(kept.misses).toEqual([0, 0]);
    expect(kept.work.guarded).toBeGreaterThan(better.work.guarded);
    expect(wires(kept.next!)).not.toEqual(wires(next));
  });

  it('direct lines', () => {
    const doc = read('an-unseated-lane-end-piece-holds-the-row-between-its-tips');
    const { next, lost, gained, on } = real(doc, autoLayout(doc).alternatives, (net, start) => {
      const ranked = [start], work = directLines(net, ranked, []);
      return { next: ranked.length > 1 ? ranked[0] : undefined, work };
    });
    const better = on(gained);
    expect([better.misses, wires(better.next!)]).toEqual([[1, 0], wires(next)]);
    expect(Object.hasOwn(better.work.guarded, 'preferences')).toBe(false);
    const kept = on(lost);
    expect(kept.misses).toEqual([0, 0]);
    expect(kept.work.guarded.preferences).toBeGreaterThan(0);
  });

  it('the placement trial', () => {
    const doc = read('two-bundles-on-one-face-stand-side-by-side'), { recommended: next, alternatives: [base] } = autoLayout(doc);
    const { lost, gained, with: place } = contested(doc, base!.drawing, next.drawing);
    const verdict = (...placement: PlacementRelation[]) => {
      const [was, now] = [base!, next].map(({ drawing: d }) => { const { net, drawing } = place(placement, d); return { net, drawing, metrics: evaluate(net, drawing).metrics }; });
      return refuses(was!.net, { ...base!, ...was! }, now!);
    };
    // One more miss is a worse term of its own. One for another has no cost.
    expect([verdict(), verdict(gained!), verdict(lost!), verdict(lost!, gained!)]).toEqual([undefined, undefined, 'placementCost', 'preference']);
  });

  it('free alignment', () => {
    const doc = read('a-node-spans-both-peers-to-keep-its-links-straight');
    const { next, lost, gained, on } = real(doc, autoLayout(doc).alternatives, (net, start) => { const { candidate, work } = freeAlign(net, start); return { next: candidate, work }; });
    const better = on(gained);
    expect([better.misses, wires(better.next!)]).toEqual([[1, 0], wires(next)]);
    expect(on(lost)).toMatchObject({ next: undefined, work: { accepted: 0, refused: { placementCost: 1 } } });
    expect(on(lost, gained)).toMatchObject({ next: undefined, misses: [1, 1], work: { accepted: 0, refused: { preference: 1 } } });
  });
});
