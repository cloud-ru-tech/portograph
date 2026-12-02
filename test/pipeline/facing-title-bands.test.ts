import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { layout, parse, score } from '../../src/index.js';
import { rectOverlap } from '../../src/geometry/planar.js';
import { gapBandDemand } from '../../src/layout/gap-band.js';
import { syncLabelBands } from '../../src/layout/bands.js';
import { moveGroup, rebuildBands } from '../../src/layout/skeleton-geometry.js';
import { GROUP_PADDING } from '../../src/layout/group-padding.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';
import type { LayoutModel, Rect } from '../../src/index.js';

const sheet = (name: string) => readFileSync(new URL(`../../goldens/synthetic/${name}.yaml`, import.meta.url), 'utf8');
const run = (source: string) => layout(parse(source), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
const bottom = (box: Rect): number => box.y + box.height;
const bandOf = (model: LayoutModel, id: string) => model.labelBands.find(band => band.group === id)!;
const frameOf = (model: LayoutModel, id: string) => model.frames!.find(frame => frame.id === id)!.box;
const gapHeight = (model: LayoutModel): number => model.tierBands[1]!.bounds!.y - bottom(model.tierBands[0]!.bounds!);

it.each([
  'facing-title-bands-share-a-tier-gap',
  'facing-long-title-bands-share-a-tier-gap',
  'facing-title-bands-keep-a-routed-link',
])('%s keeps both canton frames and title bands apart', async (name) => {
  const model = await run(sheet(name));
  const north = bandOf(model, 'north'), south = bandOf(model, 'south');
  const above = frameOf(model, 'north'), below = frameOf(model, 'south');
  expect(north.side).toBe('bottom');
  expect(south.side).toBe('top');
  expect(bottom(north.bounds)).toBeCloseTo(bottom(above));
  expect(south.bounds.y).toBeCloseTo(below.y);
  expect(below.y - bottom(above)).toBeGreaterThanOrEqual(GROUP_PADDING);
  expect(rectOverlap(north.bounds, south.bounds)).toBe(false);
  expect(score(model).snapshot.gates.G9.violations).toEqual([]);
  expect(score(model).snapshot.passed).toBe(true);
  if (name === 'facing-title-bands-keep-a-routed-link') {
    expect(model.removedLinks ?? []).toEqual([]);
    expect(model.links[0]!.path?.segments).toHaveLength(1);
  }
});

it('reserves no pair room when the band spans are horizontally disjoint', async () => {
  const placed = await run(sheet('facing-title-bands-share-a-tier-gap'));
  const draft = structuredClone(placed);
  const north = frameOf(placed, 'north'), south = frameOf(placed, 'south');
  moveGroup(draft, draft.groups['moss#0']!, north.x + north.width + GROUP_PADDING - south.x, 0);
  rebuildBands(draft);
  syncLabelBands(draft);
  expect(bandOf(draft, 'south').bounds.x).toBeGreaterThan(north.x + north.width);
  const one = 2 * GROUP_PADDING + bandOf(draft, 'north').bounds.height;
  expect(gapBandDemand(draft, 0, 1)).toBeCloseTo(one);
  expect(gapBandDemand(placed, 0, 1)).toBeGreaterThan(one);
});

it('keeps already reserved room for facing title bands in tier groups, flanks and canton members', async () => {
  const source = `portograph: 2
layout: { autoArrange: false }
groups:
  rise: { tier: 0, titleSide: bottom, label: Rise }
  low: { tier: 1, label: Low }
  west: { align: left, of: rise, titleSide: bottom, label: West }
  cove: { align: left, of: low, label: Cove }
nodes:
  hill: { group: rise }
  dune: { group: low }
  rock: { group: west }
  sand: { group: cove }
links: []
`;
  const groups = await run(source);
  const unlabelledCantons = sheet('facing-title-bands-keep-a-routed-link')
    .replace('titleSide: bottom, label: North', "label: ''")
    .replace('titleSide: top, label: South', "label: ''");
  const members = await run(unlabelledCantons);
  for (const [model, above, below] of [[groups, 'rise', 'low'], [groups, 'west', 'cove'], [members, 'fern', 'moss']] as const) {
    const upper = bandOf(model, above), lower = bandOf(model, below);
    expect(upper.side).toBe('bottom');
    expect(lower.side).toBe('top');
    expect(upper.bounds.x + upper.bounds.width).toBeGreaterThan(lower.bounds.x);
    expect(lower.bounds.x + lower.bounds.width).toBeGreaterThan(upper.bounds.x);
    expect(lower.bounds.y - bottom(upper.bounds)).toBeGreaterThanOrEqual(GROUP_PADDING);
    expect(gapBandDemand(model, 0, 1)).toBe(0);
    expect(score(model).snapshot.gates.G9.violations).toEqual([]);
    expect(gapHeight(model)).toBeGreaterThanOrEqual(GROUP_PADDING);
  }
});

it('records a vertical drop across a title when the band has no free span', async () => {
  const model = await run(`portograph: 2
layout: { autoArrange: false }
groups:
  upper: { tier: 0, titleSide: bottom, label: Long horizontal title over several workstations }
  lower: { tier: 1, titleSide: top, label: Lower }
nodes:
  head: { group: upper, class: server }
  tail: { group: lower, class: server }
links:
  - [head, tail]
`);
  const title = model.labels.find(label => label.role === 'group' && label.owner.kind === 'group' && label.owner.id === 'upper');
  expect(title).toMatchObject({ yield: 'halo', crossedBy: [model.links[0]!.id] });
  const path = model.links[0]!.path?.segments;
  expect(path).toHaveLength(1);
  expect(path![0]!.from.x).toBeCloseTo(path![0]!.to.x);
  expect(score(model).snapshot.gates.G3.violations).toEqual([]);
});
