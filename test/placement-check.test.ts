import { describe, expect, it } from 'vitest';
import { evaluate, makeNetwork, parseTopology, restoreAutoLayout, restoreFinalLayout, saveAutoLayout, score } from '../src/index.js';
import type { InputDocument, PlacementRelation } from '../src/index.js';
import { digest } from '../src/auto/digest.js';
import { eps } from '../src/auto/evaluate.js';
import { snapshotNetwork } from '../src/auto/network.js';
import type { Body, Drawing, Scene, Terminal } from '../src/auto/types.js';
import { compilePlacement } from '../src/placement/compile.js';
import { measurePlacement, placementErrors, placementText, rowTolerance } from '../src/placement/measure.js';
import { exhaustedText, PlacementTally, type SearchName } from '../src/placement/attempts.js';
import { draw } from './placement-scene.js';
import type { Seat } from './placement-scene.js';

/** Boxes that hold only what the measurement reads. */
const body = (id: string, y: number, h = 40) => ({ id, x: 0, y, w: 60, h }) as Body;
const port = (id: string, owner: string, y: number, h: number) => ({ id, owner, side: 'S', x: 0, y, w: 8, h }) as Terminal;
const nodes = (ids: string[], placement: PlacementRelation[]): InputDocument =>
  ({ portograf: 1, groups: {}, nodes: Object.fromEntries(ids.map(id => [id, { group: '', ports: [] }])), links: [], placement });
const measure = (placement: PlacementRelation[], scene: Scene) =>
  measurePlacement(compilePlacement(nodes(scene.items.map(b => b.id), placement), scene.pins)!, scene);

describe('row measure', () => {
  it('compares the centres of unequal bodies, inclusive at 0.5 px', () => {
    const row = (shift: number) => measure([{ sameRow: ['b', 'a'] }], { items: [body('a', 0, 40), body('b', -20 + shift, 80)], pins: [port('b.p', 'b', 90, 300)] }).records[0]!;
    expect(rowTolerance).toBe(0.5);
    expect(row(0)).toMatchObject({ held: true, range: 0 });
    // Equal centres have no two ends to name.
    expect(row(0).limiting).toBeUndefined();
    expect(placementText([row(0)])).toBe('sameRow [a, b] holds. Centre range 0 px.');
    expect(row(0.5)).toMatchObject({ held: true, range: 0.5, limiting: ['a', 'b'] });
    expect(row(0.5 + 1 / 1024)).toMatchObject({ held: false, limiting: ['a', 'b'] });
    expect(row(-0.75)).toMatchObject({ held: false, range: 0.75, limiting: ['b', 'a'] });
  });

  it('does not let pairwise drift accumulate through required rows, and measures a preferred row alone', () => {
    const items = [body('a', 0), body('b', 0.4), body('c', 0.8)];
    const chain = measure([{ sameRow: ['a', 'b'] }, { sameRow: ['b', 'c'] }], { items, pins: [] }).records;
    for (const record of chain) expect(record).toMatchObject({ held: false, range: expect.closeTo(0.8), limiting: ['a', 'c'] });
    const loose = measure([{ sameRow: ['a', 'b'] }, { sameRow: ['b', 'c'], strength: 'preferred' }], { items, pins: [] }).records;
    expect(loose.map(r => r.held)).toEqual([true, true]);
    expect(loose[0]!.range).toBeCloseTo(0.4);
  });
});

describe('merged rows', () => {
  const doc = nodes(['a', 'b', 'c', 'd', 'e'], [{ sameRow: ['c', 'd'] }, { above: ['a', 'e'] }, { sameRow: ['a', 'd'] }]);
  const compiled = compilePlacement(doc)!;
  const scene = (d: number, e: number): Scene => ({ items: [body('a', 0), body('b', 0), body('c', 0.4), body('d', d), body('e', e)], pins: [] });

  it('reports one row once, with the statements that form it', () => {
    expect(placementErrors(compiled, scene(0.8, 40))).toEqual([
      'PLACEMENT_VIOLATION: $.placement[2] sameRow [a, d] and $.placement[0] sameRow [c, d] failed as one row. Centre range 0.8 px between a and d.']);
  });

  it('counts one row once, and every proposal and placement as it was', () => {
    const tally = new PlacementTally(compiled);
    tally.refuse(scene(0.8, 40));
    tally.route(scene(0.4, 39));
    tally.route(scene(0.4, 40));
    tally.unplaced();
    const { placement } = tally.result();
    expect(placement).toEqual({ tried: 4, refused: 1, routed: 2, held: [2, 2] });
    const text = (...searches: SearchName[]) => exhaustedText(compiled, [], [placement!, placement!], searches, { attempted: 3, attempts: [{ tried: 2, refused: 0, routed: 2, held: [2, 1] }] }).split('\n');
    expect(text('full')).toEqual([
      'No valid drawing found. Relation scenes tried: 3, routed: 2. Other proposals tried: 8. Refused before routing: 2. Without a placement: 2. Routed, or placed with routes: 4.',
      'Required above [a, e] held in 6 of 8 placements.',
      'Required sameRow [a, d] and sameRow [c, d] held as one row in 5 of 8 placements.',
    ]);
    expect(text('fast', 'fallback')[0]).toBe('No valid drawing found. Relation scenes tried: 3, routed: 2. Other proposals tried: 8. Refused before routing: 2. Without a placement: 2. Routed, or placed with routes: 4. The counts add the fast search and the full search after it, which can repeat a proposal.');
    expect(text('full', 'loops')[0]).toContain(' The counts add the full search and a last full search with deeper loops for the labelled self-links, which can repeat a proposal.');
    expect(text('fast', 'fallback', 'loops')[0]).toContain(' The counts add the fast search, the full search after it and a last full search with deeper loops for the labelled self-links, which can repeat a proposal.');
    expect(new PlacementTally(undefined).result()).toEqual({});
  });

  it('keeps a routing failure apart from the refused retry after it', () => {
    const failure = (variant: number, ...errors: string[]) => ({ engine: 'free', variant, stage: 'route' as const, errors });
    const lines = exhaustedText(compiled, [failure(0, 'No clear path; PLACEMENT_VIOLATION: retry'), failure(1, 'Overlap', 'PLACEMENT_VIOLATION: drawing')], [], ['full'], { attempted: 0, attempts: [] }).split('\n');
    expect(lines.slice(1, 3)).toEqual(['Placement failed on free/1: PLACEMENT_VIOLATION: drawing', 'Routing failed on free/0: No clear path; PLACEMENT_VIOLATION: retry']);
  });

  it('adds the first cause of the last search that the text does not show yet', () => {
    const failure = (variant: number, stage: 'place' | 'route', error: string) => ({ engine: 'grid', variant, stage, errors: [error] });
    const before = [failure(0, 'place', 'No room'), failure(200, 'route', 'No clear exit')];
    const lines = (...last: ReturnType<typeof failure>[]) =>
      exhaustedText(compiled, [...before, ...last], [], ['full', 'loops'], { attempted: 0, attempts: [] }, last).split('\n').slice(1, -2);
    const shown = ['Placement failed on grid/0: No room', 'Routing failed on grid/200: No clear exit'];
    expect(lines(failure(0, 'place', 'No room'), failure(200, 'route', 'No clear exit'))).toEqual(shown);
    expect(lines(failure(200, 'route', 'No clear exit'), failure(203, 'route', 'No label'), failure(1, 'route', 'No path')))
      .toEqual([...shown, 'Routing failed in the last search on grid/203: No label']);
    // Without an earlier failure of the stage, its first line has the cause already.
    before.pop();
    expect(lines(failure(203, 'route', 'No label'), failure(1, 'route', 'No path'))).toEqual([shown[0], 'Routing failed on grid/203: No label']);
  });

  it('names the surviving routes with every error in the final check', () => {
    const errors = ['Surviving routes: PLACEMENT_VIOLATION: one', 'PLACEMENT_VIOLATION: two'];
    const lines = exhaustedText(compiled, [{ engine: 'general', variant: -1, stage: 'check', strategy: 'surviving-routes', errors }], [], ['full'], { attempted: 0, attempts: [] }).split('\n');
    expect(lines[1]).toBe('The final check failed on general/-1: ' + errors.join('; '));
  });
});

describe('above measure', () => {
  const gap = (y: number) => measure([{ above: ['a', 'b'] }], { items: [body('a', 0), body('b', y)], pins: [] }).records[0]!;
  it('accepts touching and the stage 5 tolerance, and refuses a larger overlap', () => {
    expect(gap(40)).toMatchObject({ held: true, gap: 0, limiting: ['a', 'b'] });
    expect(gap(40 - eps / 2).held).toBe(true);
    expect(gap(40 - 2 * eps).held).toBe(false);
    expect(measure([{ above: ['a', 'b'] }], { items: [body('a', 0), body('b', -eps, 40)], pins: [] }).records[0]!.held).toBe(false);
    const edge = measure([{ above: ['a', 'b'] }], { items: [body('b', -eps), body('a', -40)], pins: [] }).records[0]!;
    expect(edge).toMatchObject({ held: true, gap: -eps });
  });

  it('prints a miss smaller than the print step in full', () => {
    const near = measure([{ above: ['a', 'b'] }], { items: [body('b', -1.04e-5), body('a', -40)], pins: [] }).records[0]!;
    expect(near.held).toBe(false);
    expect(placementText([near])).toBe('above [a, b] failed. Gap −0.0000104 px.');
    const wide = measure([{ sameRow: ['a', 'b'] }], { items: [body('a', -20), body('b', -19.4999996)], pins: [] }).records[0]!;
    expect(placementText([wide])).toMatch(/^sameRow \[a, b\] failed\. Centre range 0\.50000040* ?\d* px/);
    expect(placementText([{ ...wide, range: 12.3456 }])).toContain('Centre range 12.35 px');
  });

  it('accepts the roundoff of a scaled scene', () => {
    for (const scale of [1.5, 2.5, 4]) for (const y of [0.1, 7.3, 1234.7])
      expect(measure([{ above: ['a', 'b'] }], { items: [body('a', y * scale, 0.3), body('b', y * scale + 0.1 + 0.2)], pins: [] }).records[0]!.held).toBe(true);
  });

  it('counts the terminals of both extents and names the limiting one', () => {
    const { records } = measure([{ above: ['a', 'b'] }], { items: [body('a', 0), body('b', 43)], pins: [port('a.idle', 'a', 34, 12), port('b.up', 'b', 41, 12)] });
    expect(records[0]).toMatchObject({ held: false, gap: -5, terminals: { upper: { id: 'a.idle' }, lower: { id: 'b.up' } } });
  });
});

describe('geometry of a measured item', () => {
  const placement: PlacementRelation[] = [{ above: ['a', 'b'], strength: 'preferred' }];
  const doc = nodes(['a', 'b', 'c'], placement);
  const compiled = compilePlacement(doc, [{ id: 'a.p', owner: 'a' }])!;
  const items = [body('a', 0), body('b', 100), body('c', 0)], pins = [port('a.p', 'a', 35, 10)];
  it.each([
    ['a missing body', { items: items.slice(1), pins }, 'Missing or invalid body a'],
    ['a duplicate body', { items: [...items, body('b', 0)], pins }, 'Duplicate body b'],
    ['a non-finite body', { items: [body('a', NaN), ...items.slice(1)], pins }, 'Missing or invalid body a'],
    ['a missing terminal', { items, pins: [] }, 'Missing or invalid port a.p'],
    ['a duplicate terminal', { items, pins: [...pins, ...pins] }, 'Duplicate port a.p'],
    ['a terminal of another owner', { items, pins: [port('a.p', 'c', 35, 10)] }, 'Missing or invalid port a.p'],
    ['an unexpected terminal', { items, pins: [...pins, port('b.x', 'b', 0, 10)] }, 'Unexpected port b.x on b'],
    ['a non-finite terminal', { items, pins: [port('a.p', 'a', Infinity, 10)] }, 'Missing or invalid port a.p'],
  ])('refuses %s, also for a preference', (_name, scene, error) => {
    expect(measurePlacement(compiled, scene)).toEqual({ errors: [error], records: [] });
    expect(placementErrors(compiled, scene)).toEqual([error]);
  });
  it('leaves other items to the ordinary checks', () => {
    expect(measurePlacement(compiled, { items: items.slice(0, 2), pins }).errors).toEqual([]);
  });
});

describe('member and ancestor', () => {
  const nested = (placement: string, extra = '') => parseTopology(`groups: {G: {}, H: {parent: G}, J: {parent: H}, K: {parent: H}}
nodes: {a: {group: H}, x: {group: G}, y: {group: J}, out: {}${extra}}
placement: [${placement}]`);
  const pairs = (doc: InputDocument) => compilePlacement(doc)!.statements[0]!.pairs.map(p => `${p.upper}>${p.lower}`);

  it('compares a member with every sibling subtree on its path, in both directions', () => {
    // K is an empty frame. Neither H nor G meets its own member.
    expect(pairs(nested('{above: [a, G]}'))).toEqual(['a>J', 'a>K', 'a>x']);
    expect(pairs(nested('{above: [G, a]}'))).toEqual(['J>a', 'K>a', 'x>a']);
  });
  it('takes in a new sibling without an edit of the statement', () => {
    expect(pairs(nested('{above: [a, G]}', ', n: {group: H}'))).toEqual(['a>J', 'a>K', 'a>n', 'a>x']);
  });
  it('moves a subgroup as a unit, and compares unrelated operands once', () => {
    expect(pairs(nested('{above: [J, G]}'))).toEqual(['J>K', 'J>a', 'J>x']);
    expect(pairs(nested('{above: [J, H]}'))).toEqual(['J>K', 'J>a']);
    expect(pairs(nested('{above: [G, out]}'))).toEqual(['G>out']);
  });
  it('keeps the authored tree when a duo gets a frame or overlay links become a mesh bar', () => {
    const doc = parseTopology(`groups: {G: {}}
nodes: {a: {group: G}, b: {group: G}, c: {group: G}, out: {}}
duos: {near: {nodes: [a, b]}, far: {nodes: [c, out]}}
links: [[a, b, {class: sync}], [b, c, {class: sync}], [a, c, {class: sync}]]
placement: [{above: [a, G]}]`);
    const net = makeNetwork(doc);
    expect(net.items.map(b => b.id)).toEqual(expect.arrayContaining([':duo:near', ':mesh:0']));
    expect(net.relations!.statements[0]!.pairs).toEqual([{ upper: 'a', lower: 'b' }, { upper: 'a', lower: 'c' }]);
    // The tap is a terminal of the authored node, so it counts for its extent.
    expect(net.relations!.measured).toEqual([{ id: 'a', pins: [':mesh:0:0:source'] }, { id: 'b', pins: [':mesh:0:1:source'] }, { id: 'c', pins: [':mesh:0:2:source'] }]);
  });

  it('lets a mesh bar stand higher than the member', () => {
    const doc = parseTopology(`groups: {G: {}}
nodes: {a: {group: G}, b: {group: G}, c: {group: G}}
links: [[a, b, {class: sync}], [b, c, {class: sync}], [a, c, {class: sync}]]
placement: [{above: [a, G]}]`);
    const seats: Record<string, Seat> = {};
    for (const [i, x] of [224, 324, 424].entries()) { seats[`:mesh:0:${i}:source`] = ['N', x]; seats[`:mesh:0:${i}:joint`] = ['S', x]; }
    const d = draw(doc, { G: [0, 0, 500, 300], ':mesh:0': [20, 40, 460], a: [200, 100], b: [300, 180], c: [400, 180] }, seats);
    expect(evaluate(makeNetwork(doc), d).errors).toEqual([]);
    const low = draw(doc, { G: [0, 0, 500, 300], ':mesh:0': [20, 40, 460], a: [200, 180], b: [300, 180], c: [400, 180] }, seats);
    expect(evaluate(makeNetwork(doc), low).errors).toEqual([
      'PLACEMENT_VIOLATION: $.placement[0] above [a, G] failed against b. Gap −39 px at the north port of b (:mesh:0:1:source).']);
  });

  it('lets a generated duo frame stand higher than the member', () => {
    const doc = parseTopology(`groups: {G: {}}
nodes: {a: {group: G}, b: {group: G}, c: {group: G}}
duos: {pair: {nodes: [a, b]}}
placement: [{above: [a, G]}]`);
    const at = (c: number) => evaluate(makeNetwork(doc), draw(doc, { G: [0, 0, 400, 300], ':duo:pair': [20, 40, 120, 200], a: [40, 80], b: [40, 160], c: [240, c] }, {})).errors;
    expect(at(120)).toEqual([]);
    expect(at(100)).toEqual(['PLACEMENT_VIOLATION: $.placement[0] above [a, G] failed against c. Gap −16 px.']);
  });
});

/** One terminal on the south face of the upper item. `b` stands to the right, `gap` px under the outer edge of the terminal. */
const south: [string, string, string, Seat, Record<string, Seat>][] = [
  ['idle named', 'nodes: {a: {ports: [idle]}, b: {}, c: {}}\nplacement: [{above: [a, b]}]', 'a.idle', ['S', 24], {}],
  ['turned named', 'nodes: {a: {ports: [idle]}, b: {}, c: {}}\nplacement: [{above: [a, b]}]', 'a.idle', ['S', 24, true], {}],
  ['unnamed', 'nodes: {a: {}, b: {}, c: {}}\nlinks: [[a, c]]\nplacement: [{above: [a, b]}]', 'a:0:from', ['S', 24], { 'c:0:to': ['N', 24] }],
  ['frame', 'groups: {a: {}}\nnodes: {b: {}, c: {}}\nlinks: [[a, c]]\nplacement: [{above: [a, b]}]', 'a:0:from', ['S', 24], { 'c:0:to': ['N', 24] }],
];

describe('whole drawing', () => {
  it.each(south)('refuses the south terminal (%s) that projects 1 px too far past a body in another column, also on replay', (_name, source, pin, seat, rest) => {
    const doc = parseTopology(source), net = makeNetwork(doc);
    const place = (gap: number): Drawing => {
      const probe = draw(doc, { a: [0, 0, 100, 100], b: [300, 0], c: [0, 300] }, { [pin]: seat, ...rest });
      const t = probe.pins.find(p => p.id === pin)!;
      return draw(doc, { a: [0, 0, 100, 100], b: [300, t.y + t.h + gap], c: [0, 300] }, { [pin]: seat, ...rest });
    };
    const good = place(0), bad = place(-1);
    expect(evaluate(net, good).errors).toEqual([]);
    const text = `PLACEMENT_VIOLATION: $.placement[0] above [a, b] failed. Gap −1 px at the south port of a (${pin}).`;
    expect(evaluate(net, bad).errors).toEqual([text]);
    expect(() => saveAutoLayout(doc, bad)).toThrow(expect.objectContaining({ code: 'PLACEMENT_VIOLATION' }));
    const saved = JSON.parse(saveAutoLayout(doc, good));
    expect(restoreAutoLayout(doc, JSON.stringify(saved))).toEqual(good);
    // A digest proves that the file is intact, not that the drawing is valid (R5).
    const forged = JSON.stringify({ ...saved, drawing: bad, geometry: digest(bad) });
    for (const restore of [() => restoreAutoLayout(doc, forged), () => restoreFinalLayout(forged)])
      expect(restore).toThrow(expect.objectContaining({ code: 'PLACEMENT_VIOLATION', message: `Invalid saved geometry: ${text} Run portograph layout again.` }));
  });

  const doc = parseTopology('nodes: {a: {}, b: {}, c: {}}\nplacement: [{sameRow: [b, a]}, {above: [a, c]}, {above: [b, c], strength: preferred}]');
  const good = draw(doc, { a: [0, 0], b: [100, 0], c: [50, 100] }, {});

  it('reports every missed requirement and no missed preference', () => {
    const bad = draw(doc, { a: [0, 90], b: [100, 0], c: [200, 100] }, {});
    expect(evaluate(makeNetwork(doc), bad).errors).toEqual([
      'PLACEMENT_VIOLATION: $.placement[1] above [a, c] failed. Gap −26 px.',
      'PLACEMENT_VIOLATION: $.placement[0] sameRow [a, b] failed. Centre range 90 px between b and a.',
    ]);
    const missed = { ...doc, placement: [doc.placement![2]!] };
    expect(evaluate(makeNetwork(missed), draw(missed, { a: [0, 0], b: [100, 90], c: [200, 100] }, {})).errors).toEqual([]);
  });

  it('keeps the identity errors for missing and duplicate geometry', () => {
    const net = makeNetwork(doc);
    const without = { ...good, items: good.items.filter(b => b.id !== 'a') };
    expect(evaluate(net, without).errors).toEqual(['Wrong number of distinct nodes or groups', 'Missing or invalid body a']);
    const twice = { ...good, items: [...good.items, good.items[0]!] };
    expect(evaluate(net, twice).errors).toContain('Duplicate body a');
  });

  it('replays with sorted keys, permuted statements and the default strength written out', () => {
    const saved = JSON.parse(saveAutoLayout(doc, good));
    expect(saved.document.placement).toEqual(doc.placement);
    expect(JSON.stringify(saved.drawing)).not.toContain('relations');
    const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1).map(([k, x]) => [k, sorted(x)])) : v;
    expect(restoreAutoLayout(doc, JSON.stringify(sorted(saved)))).toEqual(good);
    expect(restoreFinalLayout(JSON.stringify(sorted(saved))).drawing).toEqual(good);
    const permuted: InputDocument = { ...doc, placement: [{ above: ['b', 'c'], strength: 'preferred' }, { above: ['a', 'c'], strength: 'required' }, { sameRow: ['a', 'b'] }] };
    expect(restoreAutoLayout(permuted, JSON.stringify(saved))).toEqual(good);
    expect(score(restoreFinalLayout(JSON.stringify(saved))).errors).toEqual([]);
  });

  it('names the first input path that differs, and asks for a new layout', () => {
    const saved = saveAutoLayout(doc, good), [row, over, wish] = doc.placement!;
    const restore = (placement: PlacementRelation[] | undefined) => () => restoreAutoLayout({ ...doc, placement }, saved);
    const mismatch = (path: string) => expect.objectContaining({ code: 'PLACEMENT_MISMATCH', message: `Saved layout belongs to a different topology: ${path}. Run portograph layout again.` });
    const strength = (index: number, before: string, after: string) => mismatch(`$.placement[${index}].strength is ${before} in the saved layout and ${after} in the input`);
    expect(restore([{ ...row!, strength: 'preferred' }, over!, wish!])).toThrow(strength(0, 'required', 'preferred'));
    expect(restore([row!, over!, { ...wish!, strength: 'required' }])).toThrow(strength(2, 'preferred', 'required'));
    expect(restore([row!, { above: ['c', 'a'] }, wish!])).toThrow(mismatch('$.placement[1] differs'));
    expect(restore([row!, over!])).toThrow(mismatch('$.placement differs'));
    expect(restore(undefined)).toThrow(mismatch('$.placement differs'));
    expect(() => restoreAutoLayout({ ...doc, nodes: { ...doc.nodes, a: { ...doc.nodes.a!, label: 'A' } } }, saved))
      .toThrow('Saved layout belongs to a different topology: $.nodes.a.label differs. Run portograph layout again.');
    // The first path does not depend on the key order of the file, and a list that only grows differs at its new entry.
    const file = JSON.parse(saved), moved: InputDocument = { ...doc, nodes: { a: { ...doc.nodes.a!, label: 'A' }, b: doc.nodes.b!, c: { ...doc.nodes.c!, label: 'C' } } };
    for (const nodes of [file.document.nodes, Object.fromEntries(Object.entries(file.document.nodes).reverse())])
      expect(() => restoreAutoLayout(moved, JSON.stringify({ ...file, document: { ...file.document, nodes } }))).toThrow('$.nodes.a.label differs');
    expect(() => restoreAutoLayout({ ...doc, links: [{ from: { node: 'a' }, to: { node: 'c' } }] }, saved)).toThrow('$.links[0] differs');
    expect(() => restoreAutoLayout(doc, JSON.stringify({ ...JSON.parse(saved), topology: '0'.repeat(64) })))
      .toThrow('The topology digest of the saved layout is damaged or modified. Run portograph layout again.');
    for (const document of [null, undefined, 'text', { ...file.document, placement: [{ above: ['a'] }] }])
      expect(() => restoreAutoLayout({ ...doc, placement: [] }, JSON.stringify({ ...file, document })))
        .toThrow('Saved layout belongs to a different topology: its input is absent or damaged. Run portograph layout again.');
  });

  it('replays a layout that was saved without relations, and refuses it for a sheet that now has one', () => {
    const plain = parseTopology('nodes: {a: {}, b: {}, c: {}}'), old = draw(plain, { a: [0, 0], b: [100, 0], c: [50, 100] }, {});
    const saved = saveAutoLayout(plain, old);
    expect(JSON.parse(saved).topology).toBe(digest(plain));
    expect(saveAutoLayout(plain, restoreAutoLayout(plain, saved))).toBe(saved);
    expect(Object.hasOwn(JSON.parse(saveAutoLayout({ ...plain, placement: [] }, old)).document, 'placement')).toBe(false);
    expect(() => restoreAutoLayout(doc, saved)).toThrow('different topology: $.placement[1] differs.');
    expect(snapshotNetwork(doc, good).relations).toEqual(makeNetwork(doc).relations);
  });
});
