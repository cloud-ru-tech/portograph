import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { layout, parse, type LayoutModel } from '../../src/index.js';
import { resolve, restoreLayoutModel, serializeLayoutModel, sidesOne, sizeNodes, skeleton } from '../../src/internal.js';
import { validateRowWraps } from '../../src/layout/placed-wrap.js';
import { sidesTwo } from '../../src/layout/sides-two.js';
import { portId } from '../../src/layout/skeleton-graph.js';
import { reversed } from '../../scripts/r3-lib.mjs';
import { pathBends } from '../../src/layout/objective.js';
import { strictCrossing } from '../../src/layout/read/crossings.js';
import * as slotSearch from '../../src/layout/wrap-slot-order.js';
import * as scene from '../../src/layout/read/chord-room.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const fixture = (name: string): string => readFileSync(new URL('../../goldens/synthetic/' + name + '.yaml', import.meta.url), 'utf8');
const lay = (yaml: string, extra?: Parameters<typeof layout>[1]) => layout(parse(yaml), {
  createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt, ...extra,
});

function overlayPairs(model: LayoutModel): number {
  const links = model.links.filter(link => link.layer === 'overlay' && link.path && link.meshBus === undefined && !link.removed);
  return links.reduce((count, a, i) => count + links.slice(i + 1).filter(b =>
    a.path!.segments.some(s => b.path!.segments.some(t => strictCrossing(s, t)))).length, 0);
}

it.each([
  ['a-wrapped-row-with-overlay-links-only', 0, 569.5, 426.5],
  ['a-wrapped-row-with-overlay-links-only-reversed', 0, 569.5, 426.5],
  ['a-free-wrap-with-chords-on-both-faces', 14, 438, 540.5],
  ['a-free-wrap-with-chords-to-two-far-nodes', 18, 565, 365],
] as const)('%s keeps its canvas and draws %i overlay crossing pairs', async (name, pairs, width, height) => {
  const draw = await lay(fixture(name));
  expect(draw.rowWraps?.[0]?.group).toBe('row');
  expect(draw.canvas?.width).toBeCloseTo(width, 5);
  expect(draw.canvas?.height).toBeCloseTo(height, 5);
  expect(draw.links.every(link => !link.removed && pathBends(link) === 0)).toBe(true);
  expect(draw.labels.some(label => label.omitted)).toBe(false);
  expect(overlayPairs(draw)).toBe(pairs);
});

const ticket = 'a-wrapped-row-with-overlay-links-only';
const keyedPaths = (model: LayoutModel) => new Map(model.links.map(link => [
  JSON.stringify([portId(link.attachments!.from), portId(link.attachments!.to)]), link.path!.segments.map(({ from, to }) => ({ from, to })),
]));

it.each([
  ticket, 'a-free-wrap-with-chords-on-both-faces', 'a-free-wrap-with-chords-to-two-far-nodes',
])('%s keeps the stage-4 record and draws the same geometry by attachment under either reversal', async name => {
  const yaml = fixture(name), written = await lay(yaml);
  const a = written.groups.row!, wrap = written.rowWraps![0]!;
  expect(a.rowOrder).toEqual(a.rowOrderDecision?.after);
  expect(wrap.units.flat()).not.toEqual(a.rowOrder);
  for (const kind of ['links', 'nodes'] as const) {
    const draw = await lay(reversed(yaml, kind));
    expect(keyedPaths(draw)).toEqual(keyedPaths(written));
    expect(draw.rowWraps![0]!.units).toEqual(wrap.units);
  }
});

it('keeps the parser order of the ports after the authored far keys', async () => {
  const yaml = fixture(ticket).replace(/, order: (?:7|8|9|10|11|12)(?= })/g, '');
  const draw = await lay(yaml);
  const face = draw.rowWraps![0]!.slotOrder!.farFaces[0]!;
  expect(face.ports).toEqual(draw.document.nodes.z!.ports.map(port => portId({ ...port, node: 'z' })));
  expect(overlayPairs(draw)).toBe(0);
});

it('keeps the stage-4 assignment and does not reserve new slots when corridor order is off or crossings tie', async () => {
  for (const yaml of [
    fixture(ticket).replace('layout: {', 'layout: { corridorRowOrder: false,'),
    fixture('a-wide-title-does-not-reorder-an-overlay-row'),
  ]) {
    const draw = await lay(yaml), wrap = draw.rowWraps![0]!;
    expect(wrap.units.flat()).toEqual(draw.groups[wrap.group]!.rowOrder);
    expect(wrap.slotOrder).toBeUndefined();
  }
});

it.each(scene.ROOM_GUARD_KEYS)('declines a slot trial when the shared %s counter rises', async key => {
  const roomGuards = scene.roomGuards;
  // Real layouts supply the geometry. Increase one score input at a time to exercise every guard.
  const read = vi.spyOn(scene, 'roomGuards').mockImplementation(model => {
    const guards = roomGuards(model);
    return { ...guards, [key]: model.rowWraps?.some(wrap => wrap.slotOrder !== undefined) ? guards[key] + 10 : guards[key] };
  });
  try {
    const draw = await lay(fixture(ticket));
    expect(draw.rowWraps?.[0]?.slotOrder).toBeUndefined();
    expect(overlayPairs(draw)).toBe(6);
  } finally { read.mockRestore(); }
});

it('does not finish another layout when stage 5 offers the standing slots', async () => {
  const source = fixture(ticket);
  const runs = async (yaml: string) => {
    const stages = { rows: 0, 'link-labels': 0 };
    const model = await lay(yaml, { onProgress: ({ stage }) => {
      if (stage === 'rows' || stage === 'link-labels') stages[stage]++;
    } });
    return { model, stages };
  };
  const standing = await runs(source.replace('layout: {', 'layout: { corridorRowOrder: false,'));
  const search = vi.spyOn(slotSearch, 'chooseWrapSlotOrder').mockReturnValue(undefined);
  try {
    const actual = await runs(source);
    expect(search).toHaveBeenCalled();
    expect(actual.model.rowWraps?.[0]?.slotOrder).toBeUndefined();
    expect(overlayPairs(actual.model)).toBe(6);
    expect(actual.stages).toEqual(standing.stages);
  } finally { search.mockRestore(); }
});

it('names the sheet-size cap before trying a new slot order', async () => {
  const source = fixture(ticket);
  // 13 nodes and 12 links in the ticket plus 126 isolated nodes gives 151 items.
  const extra = Array.from({ length: 126 }, (_, at) => `  unused${at}: { group: spare }`).join('\n');
  const yaml = source.replace('nodes:', '  spare: { tier: 2, shape: grid }\nnodes:')
    .replace('links:', extra + '\nlinks:');
  const draw = await lay(yaml);
  expect(draw.rowWraps?.[0]?.slotOrder).toBeUndefined();
  expect(draw.diagnostics).toContainEqual(expect.objectContaining({
    code: 'ROW_WRAP_SLOT_SIZE_CAPPED', owners: [{ kind: 'group', id: 'row' }],
  }));
});

function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, next]) => [key, sortedKeys(next)]));
}

it('restores a slot reservation by node id with sorted JSON keys', async () => {
  const draw = await lay(fixture(ticket));
  expect(draw.rowWraps![0]!.slotOrder).toBeDefined();
  const saved = JSON.parse(serializeLayoutModel(draw)) as LayoutModel;
  saved.rowWraps![0]!.slotOrder!.seats.reverse();
  expect(restoreLayoutModel(JSON.stringify(sortedKeys(saved))).rowWraps).toEqual(draw.rowWraps);
});

it.each(['missing', 'duplicate', 'foreign', 'bijection', 'geometry', 'far order'] as const)(
  'refuses a %s in the slot reservation at validation and restore', async fault => {
    const draw = await lay(fixture(ticket)), resume = JSON.parse(serializeLayoutModel(draw)) as LayoutModel;
    expect(resume.rowWraps![0]!.slotOrder).toBeDefined();
    for (const wrap of [resume.rowWraps![0]!, resume.freeze!.rowWraps![0]!]) {
      const record = wrap.slotOrder!, first = record.seats[0]!, second = record.seats[1]!;
      if (fault === 'missing') record.seats.pop();
      if (fault === 'duplicate') second.node = first.node;
      if (fault === 'foreign') second.node = 'z';
      if (fault === 'bijection') second.slot = first.slot;
      if (fault === 'geometry') wrap.yOffsets[0]! += 1;
      if (fault === 'far order') record.farFaces[0]!.ports.reverse();
    }
    expect(() => validateRowWraps(resume)).toThrow(/lost-lines.*row/);
    expect(() => restoreLayoutModel(JSON.stringify(sortedKeys(resume)))).toThrow(/lost-lines.*row/);
  },
);

it('rejects a slot reservation before stage 5', async () => {
  const yaml = fixture(ticket), draw = await lay(yaml), early = resolve(parse(yaml));
  expect(draw.rowWraps![0]!.slotOrder).toBeDefined();
  const forged = { ...early, rowWraps: draw.rowWraps! };
  expect(() => restoreLayoutModel(serializeLayoutModel(forged))).toThrow(/Premature rowWraps/);
});

it('refuses a frozen copy that assigns two members to one slot', async () => {
  const draw = await lay(fixture(ticket)), saved = JSON.parse(serializeLayoutModel(draw)) as LayoutModel;
  const seats = saved.freeze!.rowWraps![0]!.slotOrder!.seats;
  seats[1]!.slot = seats[0]!.slot;
  expect(() => restoreLayoutModel(JSON.stringify(sortedKeys(saved)))).toThrow(/lost-lines.*row/);
});

it('names the bounded search and keeps the stage-4 slots when the row has nine multi-chord members', async () => {
  const source = fixture(ticket);
  const links = source.slice(source.indexOf('links:') + 'links:\n'.length);
  const z = source.split('\n').find(line => line.startsWith('  z:'))!;
  const sheet = source.replace('links:', z.replace('  z:', '  y:') + '\nlinks:')
    .replace(/^ {2}a(?:10|11|12):.*\n|^ {2}- \[a(?:10|11|12),.*\n/gm, '')
    + links.replace(/^ {2}- \[a(?:10|11|12),.*\n/gm, '').replaceAll(', z.', ', y.');
  const draw = await lay(sheet), wrap = draw.rowWraps![0]!;
  expect(wrap.units.flat()).toEqual(draw.groups.row!.rowOrder);
  expect(draw.diagnostics).toContainEqual(expect.objectContaining({
    code: 'ROW_WRAP_SLOT_SEARCH_LIMIT', owners: [{ kind: 'group', id: 'row' }],
  }));
});

it('writes the slot reservation in stage 5 and restores it before routing', async () => {
  const draft = sizeNodes(sidesOne(resolve(parse(fixture(ticket)))));
  await skeleton(draft, { createAttempt });
  const stage5 = sidesTwo(draft, undefined, undefined, undefined, new Set(['row']));
  const wrap = stage5.rowWraps![0]!;
  expect(stage5.stage).toBe('sides-two');
  expect(wrap.slotOrder?.seats).toHaveLength(12);
  expect(stage5.groups.row!.rowOrder).toEqual(stage5.groups.row!.rowOrderDecision?.after);
  expect(restoreLayoutModel(JSON.stringify(sortedKeys(stage5))).rowWraps).toEqual(stage5.rowWraps);
});

it('does not assign new slots to a wrapped bundle with held faces', async () => {
  const draw = await lay(fixture('a-bundled-wrap-reserves-room-for-crossing-overlay-tracks'));
  const wrap = draw.rowWraps!.find(row => row.held.length > 0)!;
  expect(wrap.slotOrder).toBeUndefined();
  expect(wrap.units.flat()).toEqual(draw.groups[wrap.group]!.rowOrder);
});

it('refuses a trade that reverses part of a protected far face', async () => {
  const draw = await lay(fixture(ticket)), saved = JSON.parse(serializeLayoutModel(draw)) as LayoutModel;
  const face = saved.rowWraps![0]!.slotOrder!.farFaces[0]!;
  const ports = new Map(saved.nodes[face.node]!.ports.map(port => [portId(port.ref), port]));
  const first = ports.get(face.ports[0]!)!, second = ports.get(face.ports[1]!)!;
  [first.anchor!.x, second.anchor!.x] = [second.anchor!.x, first.anchor!.x];
  expect(() => validateRowWraps(saved)).toThrow(/lost-lines.*far face/);
  expect(() => restoreLayoutModel(JSON.stringify(sortedKeys(saved)))).toThrow(/lost-lines.*far face/);
});

it('refuses both saved copies without the reservation for a changed assignment', async () => {
  const draw = await lay(fixture(ticket)), saved = JSON.parse(serializeLayoutModel(draw)) as LayoutModel;
  delete saved.rowWraps![0]!.slotOrder;
  delete saved.freeze!.rowWraps![0]!.slotOrder;
  expect(() => validateRowWraps(saved)).toThrow(/lost-lines.*units do not match rowOrder/);
  expect(() => restoreLayoutModel(JSON.stringify(sortedKeys(saved)))).toThrow(/lost-lines.*units do not match rowOrder/);
});
