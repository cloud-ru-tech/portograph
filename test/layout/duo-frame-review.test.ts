import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { layout, parse, render, restoreFinalLayout, score, serializeLayoutModel } from '../../src/index.js';
import { restoreLayoutModel, withLayoutMutation } from '../../src/layout/mutation.js';
import { duoFrames } from '../../src/layout/duo-frame.js';
import { labelArea, labelCrossesBorder } from '../../src/score/model.js';
import type { LayoutModel } from '../../src/model/layout.js';
import { rebuildNodeGeometry } from '../../src/layout/node-geometry.js';
import { createLayoutModel } from '../../src/model/model.js';
import { placed, createAttempt } from './phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const fixture = (name: string) => readFileSync(new URL(
  name.startsWith('duo-framed-feeds') || name === 'fw-duo' ? `../../goldens/synthetic/${name}.yaml` : `../fixtures/duo-frame/${name}.yaml`,
  import.meta.url,
), 'utf8');
const draw = (source: string) => layout(parse(source), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
const saved = (model: LayoutModel): LayoutModel => JSON.parse(serializeLayoutModel(model)) as LayoutModel;
const sorted = (model: LayoutModel): string => JSON.stringify(model, (_key, value: unknown) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value);

it('keeps an authored top title clear of both straight vertical feeds', async () => {
  const model = await draw(fixture('two-feeds'));
  const { gates, counts } = score(model).snapshot;
  expect(model.freeze!.placedDuos![0]!.frame.title!.feeds).toHaveLength(2);
  expect(model.labels.find(item => item.owner.kind === 'duo')!.crossedBy).toEqual([]);
  expect(gates.G3.violations).toEqual([]);
  expect(counts.routed.turns).toBe(0);
  expect(() => restoreFinalLayout(sorted(saved(model)))).not.toThrow();
});

it.each(['duo-framed-feeds', 'duo-framed-feeds-reversed'])('keeps %s straight and at four crossings', async name => {
  const model = await draw(fixture(name));
  const { counts, counters } = score(model).snapshot;
  expect(counts.routed.turns).toBe(0);
  expect(counts.routed.crossings).toBe(4);
  expect(counters.overlayTrackShares ?? 0).toBe(0);
  expect(counters.removedLinks).toBe(0);
});

it('reserves the whole Handoff label away from the duo border and scores a forged crossing', async () => {
  const model = await draw(fixture('handoff'));
  const box = duoFrames(model)[0]!.bounds;
  const label = model.labels.find(item => item.role === 'link' && item.text === 'Handoff')!;
  expect(label.omitted).not.toBe(true);
  expect(labelCrossesBorder(labelArea(label), box)).toBe(false);
  const draft = saved(model);
  const moved = draft.labels.find(item => item.id === label.id)!;
  moved.bounds!.x = box.x + box.width - moved.bounds!.width / 2;
  expect(score(draft).snapshot.counters.labelBorderCrossings).toBeGreaterThan(0);
});

it('refuses a fabricated halo while a clear span holds the title', async () => {
  const model = saved(await draw(fixture('clear')));
  const x = model.nodes.a!.ports.find(port => port.side === 'top')!.anchor!.x;
  for (const labels of [model.labels, model.freeze!.placement!.labels]) {
    const title = labels.find(item => item.owner.kind === 'duo')!;
    title.bounds!.x = x - title.bounds!.width / 2;
    title.yield = 'halo';
    title.crossedBy = ['link-1'];
  }
  expect(() => restoreLayoutModel(sorted(model))).toThrow(/title.*clear span/i);
  expect(() => restoreFinalLayout(sorted(model))).toThrow(/title.*clear span/i);
});

it('refuses a containing row that lost the padding beside the frame', async () => {
  const model = saved(await placed(fixture('handoff')));
  const box = duoFrames(model)[0]!.bounds, parent = model.groups.ridge!.bounds!;
  parent.width += parent.x - box.x;
  parent.x = box.x;
  expect(() => restoreLayoutModel(sorted(model))).toThrow(/duo pair.*padding/i);
});

it('refuses a foreign pill that pushes through the frame border', async () => {
  const model = saved(await placed(fixture('foreign-pill')));
  const box = duoFrames(model)[0]!.bounds;
  const node = model.nodes.c!, dx = box.x + box.width + 1 - node.bounds!.x;
  node.bounds!.x += dx;
  for (const port of node.ports) port.anchor!.x += dx;
  rebuildNodeGeometry(model, ['c'], 'current');
  expect(() => restoreLayoutModel(sorted(model))).toThrow(/duo pair.*(pill|gap)/i);
});

it('refuses a title band injected into an early save', () => {
  const model = saved(createLayoutModel(parse(fixture('two-feeds'))));
  model.labelBands.push({ id: 'label-band:duo:pair', group: 'pair', owner: { kind: 'duo', id: 'pair' },
    layer: 'routed', side: 'bottom', clearance: 0, bounds: { x: 0, y: 0, width: 400, height: 100 } });
  expect(() => restoreLayoutModel(sorted(model))).toThrow(/premature.*title band/i);
});

it('counts one shared top port as one vote', async () => {
  const model = await placed(fixture('port-vote'));
  expect(duoFrames(model)[0]!.band!.side).toBe('top');
});

it.each(['avoidable', 'port-vote'])('reserves a title span beside the shared feed in %s', async name => {
  const model = await draw(fixture(name));
  expect(duoFrames(model)[0]!.band!.side).toBe('top');
  expect(score(model).snapshot.gates.G3.violations).toEqual([]);
  expect(model.labels.find(item => item.owner.kind === 'duo')!.crossedBy).toEqual([]);
  expect(() => restoreFinalLayout(sorted(saved(model)))).not.toThrow();
});

it('refuses a saved title span on the wrong side of a shared feed', async () => {
  const model = saved(await draw(fixture('avoidable')));
  model.freeze!.placedDuos![0]!.frame.title!.shoulder = 'right';
  expect(() => restoreLayoutModel(sorted(model))).toThrow(/title band differs/i);
  expect(() => restoreFinalLayout(sorted(model))).toThrow(/title band differs/i);
});

it('puts the painted title inside its SVG duo group', async () => {
  const svg = render(await draw(fixture('two-feeds')));
  const group = /<g class="duo[^"]*" data-id="pair"[^>]*>(.*?)<\/g>/.exec(svg)?.[1];
  expect(group).toMatch(/<text[^>]+group-label/);
});

it.each(['single-member-2', 'single-member-3'])('keeps the top title beside the separate ports of %s', async name => {
  const model = await draw(fixture(name));
  expect(duoFrames(model)[0]!.band!.side).toBe('top');
  expect(model.labels.find(item => item.owner.kind === 'duo')!.crossedBy).toEqual([]);
  const { counts, gates } = score(model).snapshot;
  expect(counts.routed.turns).toBe(0);
  expect(counts.routed.crossings).toBe(0);
  expect(gates.G3.violations).toEqual([]);
  expect(() => restoreFinalLayout(sorted(saved(model)))).not.toThrow();
});

it('chooses the same lower crossing order around the duo from either declaration order', async () => {
  for (const name of ['route-change', 'route-change-other-order']) {
    const stage = await placed(fixture(name));
    expect(stage.groups.upper!.rowOrder).toEqual(['b', 'a']);
    expect(stage.groups.lower!.rowOrder).toEqual(['e', 'c', 'd']);
  }
  const a = await draw(fixture('route-change'));
  const b = await draw(fixture('route-change-other-order'));
  for (const model of [a, b]) {
    const { counts, counters } = score(model).snapshot;
    expect(counts.routed.turns).toBe(0);
    expect(counts.routed.crossings).toBe(1);
    expect(counters.removedLinks).toBe(0);
    expect(model.canvas).toMatchObject({ width: 282, height: 301 });
    expect(() => restoreFinalLayout(sorted(saved(model)))).not.toThrow();
  }
  expect(a.groups.upper!.rowOrder).toEqual(b.groups.upper!.rowOrder);
  expect(a.groups.lower!.rowOrder).toEqual(b.groups.lower!.rowOrder);
});

it('keeps the authored row order when the corridor order is off', async () => {
  const yaml = fixture('route-change-other-order').replace('portograph: 2', 'portograph: 2\nlayout: {corridorRowOrder: false}');
  const model = await draw(yaml);
  expect(model.groups.upper!.rowOrder).toEqual(['b', 'a']);
  expect(model.groups.lower!.rowOrder).toEqual(['c', 'd', 'e']);
  expect(score(model).snapshot.counts.routed.crossings).toBe(2);
});

it.each([10, 23])('refuses a parent title inset shortened by %i px in both sorted saves', async shift => {
  const draft = saved(await draw(fixture('fw-duo').replace('shape: row', 'shape: row, label: edge')));
  for (const copy of [draft, draft.freeze!.placement!]) {
    const parent = copy.groups.edge!;
    for (const box of [parent.bounds!, copy.tierBands[0]!.bounds!]) {
      box.y += shift;
      box.height -= shift;
    }
    copy.labelBands.find(band => band.group === 'edge')!.bounds.y += shift;
    copy.labels.find(label => label.owner.kind === 'group' && label.owner.id === 'edge')!.bounds!.y += shift;
  }
  draft.canvas!.y += shift;
  draft.canvas!.height -= shift;
  expect(() => restoreLayoutModel(sorted(draft))).toThrow(/duo edge-firewalls.*padding/i);
  expect(() => restoreFinalLayout(sorted(draft))).toThrow(/duo edge-firewalls.*padding/i);
  expect(() => withLayoutMutation(draft, 'validate', () => {})).toThrow(/duo edge-firewalls.*padding/i);
});
