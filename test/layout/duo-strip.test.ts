import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layout, parse, render, restoreFinalLayout, score, serializeLayoutModel } from '../../src/index.js';
import { stageReached, type LayoutModel, type PlacedDuo } from '../../src/model/layout.js';
import type { Rect } from '../../src/model/geometry.js';
import { createLayoutModel } from '../../src/model/model.js';
import { restoreLayoutModel, withLayoutMutation } from '../../src/layout/mutation.js';
import { sidesOne } from '../../src/layout/sides-one.js';
import { sidesTwo } from '../../src/layout/sides-two.js';
import { sizeNodes } from '../../src/layout/size.js';
import { skeleton } from '../../src/layout/skeleton.js';
import { rows } from '../../src/layout/rows.js';
import { lanes } from '../../src/layout/lanes.js';
import { flanks } from '../../src/layout/flanks.js';
import { centre } from '../../src/layout/centre.js';
import { bars } from '../../src/layout/bars.js';
import { bundles } from '../../src/layout/bundles.js';
import { bands } from '../../src/layout/bands.js';
import { linkLabels } from '../../src/layout/link-labels.js';
import { duoStrips, placedDuosFault, refuseDuoLanes } from '../../src/layout/duo-strip.js';
import { holdsNodeMove } from '../../src/layout/move-reservations.js';
import { duoGrowthWindow } from '../../src/layout/growth-guard.js';
import { DuoPlacementRefusal } from '../../src/layout/placement-refusal.js';
import { farEndEntries } from '../../src/layout/reservations.js';
import { resolve } from '../../src/resolve/index.js';
import { route, routeRemainders } from '../../src/route/index.js';
import { pathEnd } from '../../src/layout/path-end.js';
import { createAttempt, placed } from './phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const fixture = (name: string) => readFileSync(new URL(`../../goldens/synthetic/${name}.yaml`, import.meta.url), 'utf8');
const options = { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt };
const draw = (yaml: string) => layout(parse(yaml), options);
const saved = (model: LayoutModel): LayoutModel => JSON.parse(serializeLayoutModel(model)) as LayoutModel;
const record = (model: LayoutModel): PlacedDuo => model.freeze!.placedDuos![0]!;
const duoLinks = (model: LayoutModel) => model.links.filter(link => link.attachments?.from.node === 'alder' || link.attachments?.to.node === 'alder');
const sorted = (model: LayoutModel): string => JSON.stringify(saved(model), (_key, value: unknown) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value);

const span = () => `portograph: 2
layout: {corridorRowOrder: false, feedOrder: false}
groups:
  town: {label: Town}
  sky: {tier: 0, shape: row}
  ridge: {tier: 1, shape: row, canton: town}
  spur: {tier: 1, shape: row}
  bank: {tier: 2, shape: row}
nodes:
  north: {group: sky, ports: [${Array.from({ length: 23 }, (_, i) => `{name: p${i}, side: bottom, order: ${i}}`).join(', ')}, {name: spine, side: bottom, order: 999}]}
  elm: {group: ridge, ports: [a, b]}
  yew: {group: ridge, ports: [a, b]}
  holly: {group: spur, size: {width: 180, height: 45}}
  south: {group: bank, ports: [${Array.from({ length: 23 }, (_, i) => `{name: p${i}, side: top, order: ${i}}`).join(', ')}, {name: spine, side: top, order: 999}]}
duos: {pair: {nodes: [elm, yew]}}
links:
  - [north.spine, south.spine, {id: trunk}]
  - [elm.a, yew.a, {label: ${'m'.repeat(35)}}]
  - [elm.b, yew.b, {label: Up}]
`;

const anonymous = `portograph: 2
groups:
  ridge: {tier: 0, shape: row}
nodes:
  elm: {group: ridge}
  yew: {group: ridge}
duos:
  ridge-pair: {nodes: [elm, yew]}
links:
  - [elm, yew, {id: first, label: 40G, weight: 4}]
  - [elm, yew, {id: second, label: 10G, weight: 2}]
  - [elm, yew, {id: third, label: 1G}]
`;

describe('duo strip', () => {
  it.each(['fw-duo', 'fw-duo-reversed'])('holds the whole firewall labels on their lines in %s', async name => {
    const model = await draw(fixture(name));
    const labels = model.labels.filter(label => label.role === 'link');
    expect(labels).toHaveLength(2);
    expect(labels.every(label => label.onLine === true && label.bounds !== undefined)).toBe(true);
    expect(labels.map(label => label.text).sort()).toEqual(['HA', 'State sync']);
    expect(render(model).match(/<mask id="pg-line-mask/g)).toHaveLength(2);
    expect(model.diagnostics.some(item => item.code === 'LINK_LABEL_OMITTED')).toBe(false);
    for (const gate of Object.values(score(model).snapshot.gates)) expect(gate.violations).toEqual([]);
    // The straight floor of rowLabelNeed for `State sync`: the label (47.58 px), two shorten margins and the two pill halves (29 px).
    const sync = labels.find(label => label.text === 'State sync')!;
    expect(record(model).strip.x1).toBeCloseTo(sync.bounds!.width + 2 * 8 + 29, 6);
    expect(record(model).strip.x1).toBeCloseTo(92.58, 2);
    // Q2: the parser's port order [ha, state] sets the free stack, whatever ELK seats.
    expect(record(model).links.map(seat => seat.label)).toEqual(['on', 'on']);
    expect(labels.sort((a, b) => a.bounds!.y - b.bounds!.y).map(label => label.text)).toEqual(['HA', 'State sync']);
  });

  it('reserves the 34.4 px strip and 15 px pitches with anonymous ports', async () => {
    const model = await draw(anonymous);
    // `40G` 18.42 px and two 8 px margins; anonymous ports add no pill.
    expect(record(model).strip.x1).toBeCloseTo(18.42 + 16, 1);
    expect(record(model).links.map(seat => [seat.pitch, seat.label])).toEqual([[15, 'on'], [15, 'on'], [undefined, 'on']]);
    expect(model.diagnostics.some(item => item.code === 'LINK_LABEL_SHORTENED' || item.code === 'LINK_LABEL_OMITTED')).toBe(false);
    for (const gate of Object.values(score(model).snapshot.gates)) expect(gate.violations).toEqual([]);
  });

  it.each(['duo-three-links', 'duo-three-links-reversed'])('stands one stack at 15 px pitches in %s', async name => {
    const model = await draw(fixture(name));
    for (const link of model.links) {
      expect(link.path).toMatchObject({ fixed: true, segments: [{ from: pathEnd(model, link, 'from'), to: pathEnd(model, link, 'to') }] });
      expect(link.path!.segments[0]!.from.y).toBe(link.path!.segments[0]!.to.y);
    }
    expect(record(model).links.map(link => link.pitch)).toEqual([15, 15, undefined]);
    const ys = model.links.map(link => link.path!.segments[0]!.from.y).sort((a, b) => a - b);
    expect(ys.slice(1).map((y, i) => y - ys[i]!)).toEqual([15, 15]);
    expect(model.diagnostics.some(item => item.code === 'LINK_LABEL_SHORTENED')).toBe(false);
    expect(score(model).snapshot.gates.G6.violations).toEqual([]);
  });

  it('pins a named overlay duo link to its outward pill faces', async () => {
    const text = fixture('fw-duo').replace('{ label: State sync }', '{ label: State sync, route: overlay }');
    const model = await draw(text);
    const overlay = model.links.find(link => link.layer === 'overlay')!;
    expect(overlay.path).toMatchObject({ fixed: true, segments: [{ from: pathEnd(model, overlay, 'from'), to: pathEnd(model, overlay, 'to') }] });
    expect(overlay.path!.segments[0]!.from.x).toBeGreaterThan(model.nodes.alder!.bounds!.x + model.nodes.alder!.bounds!.width);
    for (const gate of Object.values(score(model).snapshot.gates)) expect(gate.violations).toEqual([]);
    expect(() => restoreFinalLayout(sorted(model))).not.toThrow();
  });

  it.each(['duo-weighted-mixed-faces', 'duo-weighted-mixed-faces-reversed'])('uses one stack on unequal faces in %s', async name => {
    const model = await draw(fixture(name));
    expect(record(model).links.map(link => link.pitch)).toEqual([16, 15, 15, undefined]);
    expect(score(model).snapshot.gates.G6.violations).toEqual([]);
    expect(() => restoreFinalLayout(sorted(model))).not.toThrow();
  });

  it('reads the reserved face order before installing a free stack', async () => {
    const text = fixture('duo-three-links');
    const model = await skeleton(sizeNodes(sidesOne(resolve(parse(text)))), { createAttempt });
    const wanted = ['three', 'one', 'two'];
    const right = model.nodes.yew!.ports;
    const face = { node: 'yew', side: 'left' as const, ports: wanted.map(name => right.find(port => port.ref.name === name)!.ref) };
    model.farEndOrder = [face];
    model.reservations = [...model.reservations ?? [], ...farEndEntries([face], 'faceOrder', 0)];
    const result = sidesTwo(model);
    for (const id of ['elm', 'yew']) expect([...result.nodes[id]!.ports].sort((a, b) => a.engineOrder! - b.engineOrder!).map(port => port.ref.name)).toEqual(wanted);
    expect(() => restoreLayoutModel(sorted(result))).not.toThrow();
  });

  it('restores every returned stage after object keys are sorted', async () => {
    const document = parse(fixture('fw-duo'));
    const read = (model: LayoutModel): LayoutModel => {
      const restored = restoreLayoutModel(sorted(model));
      expect(restored.stage).toBe(model.stage);
      expect(restored.freeze?.placedDuos).toEqual(model.freeze?.placedDuos);
      if (stageReached(model.stage, 'sides-two')) {
        expect(record(restored).frame).toBeDefined();
        const forgeries = [
          ['frame box', (item: PlacedDuo) => { item.frame.box.padding += 2; }],
          ['title side', (item: PlacedDuo) => { item.frame.title!.side = 'bottom'; }],
          ['title band', (item: PlacedDuo) => { item.frame.title!.height += 2; }],
          ['title band', (item: PlacedDuo) => { item.frame.title!.feeds.push('foreign-port'); }],
        ] as const;
        for (const [part, forge] of forgeries) {
          const draft = saved(restored);
          forge(record(draft));
          expect(() => restoreLayoutModel(sorted(draft)), model.stage).toThrow(new RegExp(`edge-firewalls.*${part}`));
        }
      } else {
        const draft = saved(restored);
        draft.labelBands.push({ id: 'label-band:duo:edge-firewalls', group: 'edge-firewalls', owner: { kind: 'duo', id: 'edge-firewalls' },
          layer: 'routed', side: 'bottom', clearance: 0, bounds: { x: 0, y: 0, width: 400, height: 100 } });
        expect(() => restoreLayoutModel(sorted(draft)), model.stage).toThrow(/edge-firewalls.*premature.*title band/i);
      }
      return restored;
    };
    let model = read(createLayoutModel(document));
    model = read(resolve(model.document));
    model = read(sidesOne(model));
    model = read(sizeNodes(model));
    // The skeleton writer works on a mutable copy of stage 3.
    model = read(await skeleton(saved(model), { createAttempt }));
    for (const stage of [sidesTwo, rows, lanes, flanks, centre, bars, bundles, bands]) model = read(stage(model));
    expect(routeRemainders(model)).toEqual([]);
    model = read(await route(model));
    model = read(linkLabels(model));
    model = read(withLayoutMutation(model, 'validate', () => {}));
    model = read(withLayoutMutation(model, 'emit', () => {}));
    expect(render(model)).toBe(render(await draw(fixture('fw-duo'))));
  });

  it.each([
    ['moved node', (m: LayoutModel) => { m.nodes.birch!.bounds!.y += 4; }, /edge-firewalls.*row top/],
    ['widened strip', (m: LayoutModel) => { record(m).strip.x1 += 4; }, /edge-firewalls.*strip/],
    ['non-adjacent nodes', (m: LayoutModel) => { m.nodes.birch!.bounds!.x = m.nodes.alder!.bounds!.x; }, /edge-firewalls.*left-to-right/],
    ['forged path', (m: LayoutModel) => { m.links[0]!.path!.segments[0]!.to.y += 4; }, /edge-firewalls.*path/],
    ['unreadable slot', (m: LayoutModel) => { Reflect.deleteProperty(record(m).links[0]!, 'y'); }, /edge-firewalls.*stack/],
    ['forged label place', (m: LayoutModel) => { record(m).links[0]!.label = 'above'; }, /edge-firewalls.*label place/],
    ['missing placed id', (m: LayoutModel) => { m.freeze!.placedDuos = []; }, /edge-firewalls.*missing record/],
    ['duplicate placed id', (m: LayoutModel) => { m.freeze!.placedDuos!.push(record(m)); }, /edge-firewalls.*duplicate record/],
    ['unexpected placed id', (m: LayoutModel) => { record(m).id = 'ghost'; }, /ghost.*unexpected record/],
  ] as const)('refuses a %s in a final save', async (_title, forge, fault) => {
    const model = saved(await draw(fixture('fw-duo')));
    forge(model);
    expect(() => restoreFinalLayout(sorted(model))).toThrow(fault);
  });

  const foreignSheet = () => fixture('fw-duo').replace('  birch:', '  larch: {group: edge}\n  cedar: {group: edge}\n  birch:')
    + '  - [larch, cedar, {id: foreign}]\n';
  it.each([
    ['1, a moved node', (m: LayoutModel) => { m.nodes.birch!.bounds!.y += 4; }, /row top/],
    ['2, a body between the two nodes', (m: LayoutModel, strip: Rect) => {
      m.nodes.larch!.bounds = { ...m.nodes.larch!.bounds!, x: strip.x + 2, y: strip.y, width: 4 };
    }, /another body stands between/],
    ['3, a widened strip', (m: LayoutModel) => { record(m).strip.x1 += 4; }, /strip differs/],
    ['4, a swapped stack', (m: LayoutModel) => { record(m).links.reverse(); }, /stack order or level/],
    ['4, a lower pitch', (m: LayoutModel) => { record(m).links[0]!.pitch! -= 1; }, /neighbour pitch/],
    ['4, a bent path', (m: LayoutModel) => { duoLinks(m)[0]!.path!.segments[0]!.to.y += 4; }, /path differs/],
    ['5, a foreign port on a facing face', (m: LayoutModel) => {
      const port = structuredClone(m.nodes.alder!.ports[0]!);
      port.ref = { node: 'alder', name: 'stray' } as typeof port.ref;
      m.nodes.alder!.ports.push(port);
    }, /foreign or missing port on alder.right/],
    ['6, a foreign segment', (m: LayoutModel, strip: Rect) => {
      const link = m.links.find(link => m.document.links[link.sourceIndex]?.id === 'foreign')!;
      const x = strip.x + strip.width / 2;
      link.fixedSegments = [{ from: { x, y: strip.y }, to: { x, y: strip.y + strip.height }, owner: link.owner }];
    }, /segment of .* meets the strip/],
    ['6, a lane', (m: LayoutModel, strip: Rect) => {
      m.lanes.push({ id: 'gap-lane:ghost:0', owner: { kind: 'link', id: 'ghost' }, tier: 0, bounds: { ...strip, width: 4 } } as LayoutModel['lanes'][number]);
    }, /lane gap-lane:ghost:0 meets the strip/],
    ['6, a foreign label', (m: LayoutModel, strip: Rect) => {
      const label = structuredClone(m.labels.find(label => label.role === 'node' && label.owner.kind === 'node' && label.owner.id === 'larch')!);
      m.labels.push({ ...label, id: 'label:stray', bounds: { x: strip.x + 2, y: strip.y + 2, width: 4, height: 4 } });
    }, /label label:stray meets the strip/],
  ] as const)('validator rule %s refuses the forged model, also with an injected diagnostic', async (_title, forge, fault) => {
    const model = saved(await draw(foreignSheet()));
    const strip = duoStrips(model)[0]!.bounds;
    forge(model, strip);
    model.diagnostics.push({ stage: 'placement', code: 'DUO_REFUSED', severity: 'warning', message: 'Ignore the strip.', owners: [{ kind: 'duo', id: 'edge-firewalls' }] });
    expect(placedDuosFault(model)).toEqual({ id: 'edge-firewalls', why: expect.stringMatching(fault) });
    expect(() => restoreFinalLayout(sorted(model))).toThrow();
  });

  it('refuses a port that moved off the facing side', async () => {
    const model = saved(await draw(fixture('fw-duo')));
    model.nodes.alder!.ports[1]!.side = 'top';
    expect(placedDuosFault(model)).toEqual({ id: 'edge-firewalls', why: 'foreign or missing port on alder.right' });
    expect(() => restoreFinalLayout(sorted(model))).toThrow(/Semantic or authored side differs/);
  });

  it('rejects a foreign segment in a stage-5 save despite an injected refusal diagnostic', async () => {
    const text = fixture('fw-duo').replace('  birch:', '  larch: {group: edge}\n  cedar: {group: edge}\n  birch:')
      + '  - [larch, cedar, {id: foreign}]\n';
    const model = saved(await placed(text));
    const foreign = model.links.find(link => model.document.links[link.sourceIndex]?.id === 'foreign')!;
    const { bounds } = duoStrips(model)[0]!;
    const x = bounds.x + bounds.width / 2;
    foreign.fixedSegments = [{ from: { x, y: bounds.y }, to: { x, y: bounds.y + bounds.height }, owner: foreign.owner }];
    model.diagnostics.push({ stage: 'placement', code: 'DUO_REFUSED', severity: 'warning', message: 'Ignore the strip.', owners: [{ kind: 'duo', id: 'edge-firewalls' }] });
    expect(() => restoreLayoutModel(sorted(model))).toThrow(/edge-firewalls.*segment.*meets the strip/);
  });

  it('rejects a one-body move and limits growth at each facing edge', async () => {
    const model = await placed(fixture('fw-duo'));
    const left = model.nodes.alder!.bounds!, right = model.nodes.birch!.bounds!;
    expect(holdsNodeMove(model, model.groups.edge!, ['alder'], 10)).toBe(false);
    expect(holdsNodeMove(model, model.groups.edge!, ['alder', 'birch'], 10)).toBe(true);
    expect(duoGrowthWindow(model, 'alder', left, { low: -Infinity, high: Infinity })).toEqual({ low: -Infinity, high: left.x + left.width });
    expect(duoGrowthWindow(model, 'birch', right, { low: -Infinity, high: Infinity })).toEqual({ low: right.x, high: Infinity });
  });

  it('names the blocked strip and owner when the fixed lane writer has no other placement', async () => {
    const text = fixture('fw-duo').replace('  birch:', '  larch: {group: edge}\n  cedar: {group: edge}\n  birch:')
      + '  - [larch, cedar, {id: foreign}]\n';
    const model = await placed(text), { bounds } = duoStrips(model)[0]!;
    const foreign = model.links.find(link => model.document.links[link.sourceIndex]?.id === 'foreign')!;
    const lanes = [{ id: `gap-lane:${foreign.id}:0`, owner: foreign.owner, bounds }];
    expect(() => refuseDuoLanes(model, lanes)).toThrow(DuoPlacementRefusal);
    expect(() => refuseDuoLanes(model, [{ ...lanes[0]!, bounds: { ...bounds, x: bounds.x + bounds.width } }])).not.toThrow();
  });

  it('retries the sheet without the duo when the fixed span cannot move aside', async () => {
    const input = span();
    const forced = { ...options, testSpanHints: ['link-1'] };
    const model = await layout(parse(input), forced);
    const control = await layout(parse(input.replace(/^duos: .*\n/m, '')), forced);
    expect(model.duoInput?.refused).toEqual([expect.objectContaining({ id: 'pair', reason: 'strip',
      blocker: expect.objectContaining({ id: 'span:link-1:1', owner: { kind: 'link', id: 'link-1' } }) })]);
    expect(model.freeze!.duoInput).toEqual(model.duoInput);
    expect(model.freeze!.placedDuos).toBeUndefined();
    expect(render(model)).toBe(render(control));
    expect(render(restoreFinalLayout(sorted(model)))).toBe(render(control));
    const forged = saved(model);
    const refusal = forged.duoInput!.refused[0]!;
    if (refusal.reason !== 'strip') throw new Error('Expected strip refusal');
    refusal.blocker.owner = { kind: 'link', id: 'ghost' };
    forged.freeze!.duoInput = forged.duoInput!;
    expect(() => restoreFinalLayout(sorted(forged))).toThrow(/pair.*invalid lane owner ghost/);
  });

  it('stands each label above its link when the test guard refuses the on-line width', async () => {
    const model = await layout(parse(fixture('fw-duo')), { ...options, testDuoStripGuards: ['edge-firewalls'] });
    expect(model.duoInput).toEqual({ refused: [], testStripGuards: ['edge-firewalls'] });
    expect(model.freeze!.duoInput).toEqual(model.duoInput);
    const seats = record(model).links;
    expect(seats.map(seat => seat.label)).toEqual(['above', 'above']);
    // pair.md Section 4, label above: s/2 + t/2 + 2 * 4 + 11 between the two links.
    expect(seats[0]!.pitch).toBe(0.75 + 0.75 + 8 + 11);
    for (const link of model.links) {
      const label = model.labels.find(item => item.role === 'link' && item.owner.kind === 'link' && item.owner.id === link.id)!;
      expect(label.onLine).toBeUndefined();
      expect(label.bounds!.y + label.bounds!.height).toBeLessThan(link.path!.segments[0]!.from.y);
    }
    expect(model.diagnostics.some(item => item.code === 'LINK_LABEL_OMITTED' || item.code === 'LINK_LABEL_SHORTENED')).toBe(false);
    for (const gate of Object.values(score(model).snapshot.gates)) expect(gate.violations).toEqual([]);
    expect(() => restoreFinalLayout(sorted(model))).not.toThrow();
    const forged = saved(model);
    Reflect.deleteProperty(forged, 'duoInput');
    Reflect.deleteProperty(forged.freeze!, 'duoInput');
    expect(placedDuosFault(forged)).toEqual({ id: 'edge-firewalls', why: expect.stringMatching(/label place .* does not match its guard record/) });
    expect(() => restoreFinalLayout(sorted(forged))).toThrow(/edge-firewalls.*label place/);
  });

  it('refuses a test strip guard that names no kept duo', async () => {
    await expect(layout(parse(fixture('fw-duo')), { ...options, testDuoStripGuards: ['ghost'] })).rejects.toThrow(/unexpected test strip guard for ghost/);
  });
});
