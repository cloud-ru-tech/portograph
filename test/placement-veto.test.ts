import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { autoLayout, evaluate, makeNetwork, parse } from '../src/index.js';
import type { Drawing } from '../src/index.js';
import { reviseBlockChords } from '../src/auto/block-chords.js';
import { blockWork } from '../src/auto/blocks.js';
import { crossingCharge } from '../src/auto/detour-price.js';
import { directLines } from '../src/auto/direct-lines.js';
import { compose, sizeUnit } from '../src/auto/evaluate.js';
import { winsPlacement } from '../src/auto/foreign-turn.js';
import { freeAlign } from '../src/auto/free-align.js';
import { fitFrames } from '../src/auto/frames.js';
import { orderForSearch } from '../src/auto/order.js';
import { refuses } from '../src/auto/placement-trial.js';
import { center, placeScene } from '../src/auto/place.js';
import type { Placement, Scene } from '../src/auto/types.js';

/** The real rule, and one that finds a lost preference in every replacement: a pass that asks it then changes nothing. */
const veto = vi.hoisted(() => ({ all: false }));
vi.mock('../src/auto/preferences.js', async original => {
  const real = await original<typeof import('../src/auto/preferences.js')>();
  return { keepsPreferences: (...args: Parameters<typeof real.keepsPreferences>) => !veto.all && real.keepsPreferences(...args) };
});
afterEach(() => { veto.all = false; });
const { keepsPreferences } = await vi.importActual<typeof import('../src/auto/preferences.js')>('../src/auto/preferences.js');

const read = (name: string) => parse(readFileSync(`goldens/synthetic/${name}.yaml`, 'utf8'));
const vetoed = <T>(run: () => T) => { veto.all = true; try { return run(); } finally { veto.all = false; } };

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

  it('paid crossings of a new placement', () => {
    const doc = read('a-turn-in-another-group-repacks-the-feeds'), net = makeNetwork(doc), base = autoLayout(doc).recommended;
    const m = { ...base.metrics, crossings: 1, maxCrossingsPerLink: 1, bends: 1, length: 5000 }, d = base.drawing, [a, b] = d.links;
    const n = { ...m, crossings: 2, bends: 0, cost: m.cost - 1, length: m.length - crossingCharge(m, net.links.length, sizeUnit(net), 1) - 1 };
    a!.points = [{ x: 0, y: 0 }, { x: 10, y: 0 }]; b!.points = [{ x: 5, y: -1 }, { x: 5, y: 1 }];
    const accept = () => winsPlacement(net, { ...base, metrics: m }, { ...base, metrics: n }, new Set([a!.id]));
    expect(accept()).toBe(true);
    expect(vetoed(accept)).toBe(false);
  });

  it('block chords', () => {
    const doc = read('a-block-routes-only-the-refused-member-around-a-body'), net = makeNetwork(doc);
    const base = autoLayout(doc).alternatives.find(c => c.engine === 'general' && c.variant === 12 && c.metrics.bends)!;
    const run = () => { const ranked = [base], work = blockWork(); reviseBlockChords(net, ranked, [], work); return { added: ranked.length - 1, work }; };
    expect(run()).toMatchObject({ added: 1, work: { changed: 1 } });
    const refused = vetoed(run);
    expect(refused).toMatchObject({ added: 0, work: { changed: 0 } });
    expect(refused.work.guarded).toBeGreaterThan(0);
  });

  const trial = read('two-bundles-on-one-face-stand-side-by-side'), net = orderForSearch(makeNetwork(trial));
  const { recommended: next, alternatives } = autoLayout(trial), base = alternatives[0]!;
  it('direct lines', () => {
    const start = alternatives.find(c => c.metrics.bends && directLines(net, [c], []).changed)!;
    const ranked = [start], work = vetoed(() => directLines(net, ranked, []));
    expect(ranked).toEqual([start]);
    expect(work.guarded.preferences).toBeGreaterThan(0);
  });

  it('the placement trial', () => {
    expect(refuses(net, base, next)).toBeUndefined();
    expect(vetoed(() => refuses(net, base, next))).toBe('preference');
    // One more miss is a worse term of its own.
    expect(refuses(net, base, { ...next, metrics: { ...next.metrics, placementCost: 1 } })).toBe('placementCost');
  });

  it('free alignment', () => {
    const doc = read('a-node-spans-both-peers-to-keep-its-links-straight'), own = orderForSearch(makeNetwork(doc)), start = autoLayout(doc).alternatives[0]!;
    expect(freeAlign(own, start).candidate).toBeDefined();
    const { candidate, work } = vetoed(() => freeAlign(own, start));
    expect(candidate).toBeUndefined();
    expect(work).toMatchObject({ accepted: 0, refused: { preference: 1 } });
  });
});
