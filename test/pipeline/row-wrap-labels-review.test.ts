import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { LayoutModel } from '../../src/model/layout.js';
import { layout, parse, score } from '../../src/index.js';
import { pathBends } from '../../src/layout/objective.js';
import { bottom, right } from '../../src/geometry/planar.js';
import { areaBounds, areaOverlap } from '../../src/geometry/oriented.js';
import { labelArea } from '../../src/score/model.js';
import { firstDifference, comparable, reversed } from '../../scripts/r3-lib.mjs';
import { LINK_LABEL_CODES, produceLinkLabels, resolve, restoreFinalLayout, restoreLayoutModel, serializeLayoutModel } from '../../src/internal.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { EXTERIOR_GAP_GRAIN, leastHoldingFloor } from '../../src/layout/wrap-label-gaps.js';

// Field ticket 28, review 1: the records and claims a sorted save may carry before or after the stage that owns them.
const fixture = (name: string) => readFileSync(new URL('../../goldens/synthetic/' + name + '.yaml', import.meta.url), 'utf8');
const lay = (yaml: string) => layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
const bundled = 'a-label-of-a-far-line-bundle-member-stands-outside-the-row';

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, next]) => [key, sorted(next)]));
}
const save = (model: LayoutModel) => JSON.stringify(sorted(JSON.parse(serializeLayoutModel(model))));
const farMember = (model: LayoutModel) => model.links.find(link => link.bundle !== undefined
  && model.rowWraps![0]!.stems.some(stem => stem.link === link.id) && model.document.links[link.sourceIndex]!.label)!;

it('a stage-1 save refuses a give-up record of the label room that 7f writes', () => {
  const early = resolve(parse(fixture(bundled)));
  expect(restoreLayoutModel(save(early)).stage).toBe('resolve');
  const forged = JSON.parse(save(early)) as LayoutModel;
  forged.labelRoomUnsettled = ['link-1'];
  expect(() => restoreLayoutModel(JSON.stringify(sorted(forged)))).toThrow(/label rooms 7f gave up.*stage bands/);
});

it('a final save refuses a give-up record that names a far-line label', async () => {
  const model = await lay(fixture(bundled));
  const link = farMember(model);
  expect(restoreFinalLayout(save(model)).labelRoomUnsettled).toBeUndefined();
  // The control: a longer text on the short gap is refused by the reservation replay.
  const short = structuredClone(model);
  short.document.links[link.sourceIndex]!.label = 'Elm uplink through the north distribution panel';
  short.labels = short.labels.filter(label => !['link', 'legend', 'mesh-bus'].includes(label.role ?? ''));
  short.diagnostics = short.diagnostics.filter(note => !(LINK_LABEL_CODES as readonly string[]).includes(note.code));
  delete short.legend;
  produceLinkLabels(short);
  expect(() => restoreFinalLayout(save(short))).toThrow(new RegExp(link.id + ' needs [0-9.]+ px along its tier gap window'));
  // The same save with the give-up record: a far-line room is never given up, so the record is forged.
  short.labelRoomUnsettled = [link.id];
  expect(() => restoreFinalLayout(save(short))).toThrow(new RegExp('gave up is forged: ' + link.id + ' is an exterior label of a placed wrap'));
  // On a model whose room holds, the record is refused for the same reason.
  const holding = structuredClone(model);
  holding.labelRoomUnsettled = [link.id];
  expect(() => restoreFinalLayout(save(holding))).toThrow(new RegExp('gave up is forged: ' + link.id + ' is an exterior label of a placed wrap'));
});

it('an early save refuses a link label that stage 9 owns', async () => {
  const model = await lay(fixture(bundled));
  const label = model.labels.find(item => item.role === 'link' && item.owner.kind === 'link' && item.owner.id === farMember(model).id)!;
  const early = JSON.parse(save(resolve(parse(fixture(bundled))))) as LayoutModel;
  early.labels.push(structuredClone(label));
  expect(() => restoreLayoutModel(JSON.stringify(sorted(early)))).toThrow(/resolve model holds a claim of a later stage/);
});

const twins = (name: string) => [fixture(name), fixture(name + '-reversed')];
const oneLine = (yaml: string) => yaml.replace(/lines: [23]/, 'lines: 1');
function quality(model: LayoutModel) {
  const { snapshot } = score(model);
  return {
    gates: Object.entries(snapshot.gates).filter(([, gate]) => !gate.passed).map(([id]) => id),
    bends: model.links.reduce((sum, link) => sum + (pathBends(link) ?? 0), 0),
    crossings: snapshot.metrics.crossings.count,
    omitted: model.labels.filter(label => label.role === 'link' && label.omitted).length,
    shortened: model.diagnostics.filter(note => note.code === 'LINK_LABEL_SHORTENED').length,
    linkName: snapshot.counters.linkOverForeignName, pillName: snapshot.counters.pillOverNodeName,
  };
}

it.each(['a-bundle-label-with-no-side-keeps-one-line', 'a-far-line-label-beside-a-near-label-keeps-one-line'])('%s', async name => {
  for (const [index, yaml] of twins(name).entries()) {
    const model = await lay(yaml), flat = await lay(oneLine(yaml));
    // The twin reverses the authored row order, a meaning of the document: its lines can hold both labels, and then it wraps with both.
    if (index === 1 && model.rowWraps !== undefined) {
      expect(quality(model)).toEqual(quality(flat));
      expect(quality(model)).toMatchObject({ gates: [], omitted: 0, shortened: 0, linkName: 0, pillName: 0 });
      continue;
    }
    expect(model.rowWraps).toBeUndefined();
    const request = model.wrapRequests?.[0];
    expect(request).toMatchObject({ state: 'refused', refusal: 'label-side' });
    const note = model.diagnostics.find(item => item.code === 'ROW_WRAP_REFUSED')!;
    const labelled = model.links.filter(link => model.document.links[link.sourceIndex]!.label).map(link => link.id);
    // The refusal names the label that has no side and every drop or label that blocks it.
    expect(note.owners!.flatMap(owner => owner.kind === 'link' ? [owner.id] : [])).toEqual(expect.arrayContaining(labelled));
    expect(quality(model)).toEqual(quality(flat));
    expect(quality(model)).toMatchObject({ gates: [], omitted: 0, shortened: 0, linkName: 0, pillName: 0 });
    for (const id of labelled) {
      const label = model.labels.find(item => item.role === 'link' && item.owner.kind === 'link' && item.owner.id === id)!;
      expect(label.text).toBe(model.document.links[model.links.find(link => link.id === id)!.sourceIndex]!.label);
    }
    const restored = restoreLayoutModel(save(model));
    expect(restored.wrapRequests).toEqual(model.wrapRequests);
    // A refusal record whose blocker is no drop of the row is forged.
    const forged = JSON.parse(save(model)) as LayoutModel;
    const entry = forged.wrapInput!.refused![0]!;
    expect(entry.proof?.kind).toBe('label-side');
    if (entry.proof?.kind === 'label-side') entry.proof.blockers = ['nobody'];
    expect(() => restoreLayoutModel(JSON.stringify(sorted(forged)))).toThrow();
  }
});

it('an overlay label of a wrap stands whole outside the row, not over the bodies its chord passes', async () => {
  const name = 'an-overlay-label-of-a-wrap-stands-outside-the-row';
  for (const yaml of twins(name)) {
    const model = await lay(yaml), flat = await lay(oneLine(yaml));
    expect(model.rowWraps?.[0]?.lines).toBe(3);
    const link = model.links.find(item => model.document.links[item.sourceIndex]!.label)!;
    const label = model.labels.find(item => item.role === 'link' && item.owner.kind === 'link' && item.owner.id === link.id)!;
    expect(label.omitted).toBeUndefined();
    expect(label.text).toBe('Cedar distribution circuit');
    const area = labelArea(label), bounds = areaBounds(area);
    expect(bottom(bounds)).toBeLessThanOrEqual(model.groups.row!.bounds!.y);
    expect(bounds.y).toBeGreaterThanOrEqual(bottom(model.groups.far!.bounds!));
    for (const node of Object.values(model.nodes)) {
      expect(areaOverlap(area, node.bounds!)).toBe(false);
    }
    expect(label.support).toEqual({ kind: 'link-segment', link: link.id, segment: 0 });
    const { omitted, shortened, gates } = quality(model);
    expect({ omitted, shortened, gates }).toEqual({ omitted: 0, shortened: 0, gates: [] });
    expect(quality(flat)).toMatchObject({ omitted: 0, shortened: 0 });
    expect(restoreLayoutModel(save(model)).labels).toEqual(model.labels);
    const projection = (item: LayoutModel) => comparable({ serializeLayoutModel }, item);
    expect(firstDifference(projection(model), projection(await lay(reversed(yaml, 'links'))))).toBeUndefined();
    expect(right(bounds)).toBeGreaterThan(bounds.x);
  }
});

// Owner ruling (field ticket 28, fix 3): an overlay chord of a wrapped row may pass under a foreign body; the name it hides is no defect.
it.each([
  'a-label-on-each-line-of-an-overlay-wrap', 'a-label-on-each-line-of-an-overlay-wrap-reversed',
  'an-overlay-label-of-a-wrap-stands-outside-the-row', 'an-overlay-label-of-a-wrap-stands-outside-the-row-reversed',
  'a-port-trade-keeps-a-wrapped-row-valid', 'a-protected-clique-edge-does-not-decline-a-third-clique-reversed',
  'a-selected-wrap-refuses-a-stored-overlay-course', 'a-wide-title-does-not-reorder-an-overlay-row',
  'a-wide-title-does-not-reorder-an-overlay-row-reversed', 'a-wrapped-row-separates-interline-overlay-tracks-reversed',
  'a-wrapped-row-with-overlay-links-only', 'a-wrapped-row-with-overlay-links-only-reversed',
  'an-overlay-bus-cannot-take-a-wrapped-clique-link', 'an-overlay-bus-cannot-take-a-wrapped-clique-link-reversed',
])('%s counts no hidden name crossing', async name => {
  const model = await lay(fixture(name));
  const { counters } = score(model).snapshot;
  expect(counters.linkOverForeignName).toBe(0);
  expect(counters.pillOverNodeName).toBe(0);
});

// Field ticket 28, re-check 2, finding 1: the labels that compete for one exterior gap are reserved together, at the least gap that holds them.
it.each(['five-overlay-labels-of-a-wrap-share-their-gap', 'five-overlay-labels-of-a-wrap-share-their-gap-reversed'])('%s', async name => {
  const yaml = fixture(name), model = await lay(yaml), flat = await lay(oneLine(yaml));
  expect(model.rowWraps?.[0]?.lines).toBe(5);
  for (const link of model.links) {
    const label = model.labels.find(item => item.role === 'link' && item.owner.kind === 'link' && item.owner.id === link.id)!;
    expect(label.omitted).toBeUndefined();
    expect(label.text).toBe(model.document.links[link.sourceIndex]!.label);
  }
  const { gates, omitted, shortened, linkName, pillName } = quality(model);
  expect({ gates, omitted, shortened, linkName, pillName }).toEqual({ gates: [], omitted: 0, shortened: 0, linkName: 0, pillName: 0 });
  expect(quality(flat)).toMatchObject({ omitted: 0, shortened: 0 });
  // The growth names the exterior labels that set it, and stays below the 360 px gap of the review's probe.
  const grown = model.diagnostics.find(item => item.code === 'TIER_GAP_GROWN')!;
  expect(grown.message).toMatch(/set by the exterior labels of a placed wrap/);
  expect(model.groups.row!.bounds!.y - bottom(model.groups.far!.bounds!)).toBeLessThan(360);
  expect(restoreLayoutModel(save(model)).labels).toEqual(model.labels);
});

it('the least floor of an exterior label gap is found to its grain', () => {
  const threshold = 237.3, base = 70.1;
  const found = leastHoldingFloor(base, base + 750, floor => floor >= base + threshold)!;
  expect(found).toBeGreaterThanOrEqual(base + threshold);
  expect(found - EXTERIOR_GAP_GRAIN).toBeLessThan(base + threshold);
  // A gap that no floor up to the cap holds asks for nothing.
  expect(leastHoldingFloor(base, base + 100, () => false)).toBeUndefined();
});

// Field ticket 28, re-check 2, finding 3: the give-up record of an overlay label of a placed wrap is forged, as for a far-line label.
it('a final save refuses a give-up record that names an overlay label of a placed wrap', async () => {
  const input = fixture('a-label-on-each-line-of-an-overlay-wrap')
    .replace(', label: Aster', '').replace('label: Birch', 'label: B').replace(', label: Cedar', '');
  const model = structuredClone(await lay(input));
  const link = model.links.find(item => model.document.links[item.sourceIndex]!.label)!;
  expect(restoreFinalLayout(save(model)).labelRoomUnsettled).toBeUndefined();
  model.document.links[link.sourceIndex]!.label = 'Birch uplink through the north distribution panel';
  model.labels = model.labels.filter(label => !['link', 'legend', 'mesh-bus'].includes(label.role ?? ''));
  model.diagnostics = model.diagnostics.filter(note => !(LINK_LABEL_CODES as readonly string[]).includes(note.code));
  delete model.legend;
  produceLinkLabels(model);
  expect(() => restoreFinalLayout(save(model))).toThrow(new RegExp(link.id + ' needs [0-9.]+ px along its tier gap window'));
  model.labelRoomUnsettled = [link.id];
  expect(() => restoreFinalLayout(save(model))).toThrow(new RegExp('gave up is forged: ' + link.id + ' is an exterior label of a placed wrap'));
});
