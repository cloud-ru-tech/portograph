import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layout, parse, render, restoreFinalLayout, score, serializeLayoutModel } from '../../src/index.js';
import type { LayoutModel, PlacedDuo } from '../../src/model/layout.js';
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

const fixedBox = (n: number) => `portograph: 2
groups:
  town: {label: Town}
  ridge: {tier: 0, shape: row, canton: town}
  relay: {tier: 0, shape: grid}
nodes:
  elm: {group: ridge, ports: [a, b], size: {width: 50, height: 96}}
  yew: {group: ridge, ports: [a, b], size: {width: 50, height: 96}}
  pine: {group: relay, size: {width: 50, height: 120}}
duos: {pair: {nodes: [elm, yew]}}
links:
  - [elm.a, yew.a, {label: ${'m'.repeat(n)}}]
  - [elm.b, yew.b, {label: Up}]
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

  it('uses the above-label pitch when the fixed grid refuses only the on-line width', async () => {
    const model = await draw(fixedBox(19));
    const savedDuo = record(model), text = 'm'.repeat(19);
    expect(savedDuo.widthGuard?.blocker).toMatchObject({ kind: 'box', id: 'relay' });
    expect(savedDuo.links.map(link => link.label)).toEqual(['on', 'above']);
    expect(savedDuo.links[0]!.pitch).toBe(23.25);
    const label = model.labels.find(label => label.role === 'link' && label.text === text)!;
    const link = model.links.find(link => model.document.links[link.sourceIndex]?.label === text)!;
    expect(label.onLine).toBeUndefined();
    expect(label.bounds!.y + label.bounds!.height).toBeLessThan(link.path!.segments[0]!.from.y);
    expect(score(model).snapshot.gates.G3.violations).toEqual([]);
    expect(() => restoreFinalLayout(sorted(model))).not.toThrow();
  });

  it('retries without the duo if neither width clears the fixed grid', async () => {
    const input = fixedBox(21), model = await draw(input);
    const control = await draw(input.replace(/^duos: .*\n/m, ''));
    expect(model.duoInput?.refused).toEqual([expect.objectContaining({ id: 'pair', reason: 'strip',
      blocker: expect.objectContaining({ kind: 'box', id: 'relay' }) })]);
    expect(render(model)).toBe(render(control));
    expect(() => restoreFinalLayout(sorted(model))).not.toThrow();
  });
});
