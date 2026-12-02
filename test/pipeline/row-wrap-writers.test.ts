import { withAspect } from '../aspect-fixture.js';
import { attemptCounters } from '../../src/layout/attempt-counters.js';
import { stepOverChords } from '../../src/layout/chord-clear.js';
import { overlayPath, sharedBlockers, straightChord } from '../../src/layout/overlay-paths.js';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import * as api from '../../src/index.js';
import { layout, parse } from '../../src/index.js';
import type { LayoutModel, LayoutLink, PathSegment } from '../../src/model/layout.js';
import { reserveAcrossRunRoom, reserveLinkLabelRoom } from '../../src/layout/bands.js';
import { moveGroup, union } from '../../src/layout/skeleton-geometry.js';
import { rebuildNodeGeometry } from '../../src/layout/node-geometry.js';
import { rowLabelSplit } from '../../src/layout/row-label-room.js';
import { bottom, right } from '../../src/geometry/planar.js';
import { validateRowWraps } from '../../src/layout/placed-wrap.js';
import { comparable, firstDifference, reversed } from '../../scripts/r3-lib.mjs';
import { createAttempt, placed } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const fixture = (name: string) => readFileSync(new URL('../../goldens/synthetic/' + name + '.yaml', import.meta.url), 'utf8');
const twins = (name: string) => [fixture(name), fixture(name + '-reversed')];
const run = (text: string) => layout(parse(text), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
const label = 'Varen and Nimel shared a wide signal on Kelra. '.repeat(4);
const geometry = (model: LayoutModel, id: string): number[][] => {
  const group = model.groups[id]!, box = group.bounds!;
  return group.rowOrder!.map(node => {
    const n = model.nodes[node]!;
    return [n.bounds!.x - box.x, n.bounds!.y - box.y, n.bounds!.width, n.bounds!.height,
      ...n.ports.flatMap(port => [port.anchor!.x - box.x, port.anchor!.y - box.y])];
  });
};

it('a keyed row beside a downward legacy stagger keeps its relative geometry under reversal', async () => {
  const name = 'a-keyed-row-beside-a-legacy-stagger';
  const results: LayoutModel[] = [];
  for (const text of twins(name)) {
    const model = await run(text), plain = await run(text.replace(', lines: 3', ''));
    expect(model.rowWraps?.map(wrap => wrap.group)).toEqual(['wrap']);
    expect(model.staggerRows?.[0]?.side).toBe('bottom');
    expect(model.staggerRows).toEqual(plain.staggerRows);
    expect(geometry(model, 'legacy')).toEqual(geometry(plain, 'legacy'));
    results.push(model);
  }
  // R3 keeps an order that the document makes meaningful. The only order the author gives
  // these unlinked members is their declaration order. Stage 5 keeps the stage-4 row order.
  expect(results.map(model => model.rowWraps![0]!.units.flat())).toEqual([
    ['w1', 'w2', 'w3'], ['w3', 'w2', 'w1'],
  ]);
  const linkReversed = await run(reversed(fixture(name), 'links'));
  expect(linkReversed.rowWraps).toHaveLength(1);
  expect(firstDifference(comparable(api, results[0]!), comparable(api, linkReversed))).toBeUndefined();
  expect(geometry(results[0]!, 'legacy')).toEqual(geometry(results[1]!, 'legacy'));
});

const cutSheet = 'a-label-room-cut-never-splits-a-wrapped-row';

function standAt(model: LayoutModel, split: number, left: boolean): void {
  const group = model.groups.row!;
  const a = model.nodes[group.rowOrder![0]!]!.bounds!, c = model.nodes[group.rowOrder![2]!]!.bounds!;
  const target = left ? split + 20 : split - (right(a) + c.x) / 2 + a.x;
  moveGroup(model, group, target - a.x, 0);
  rebuildNodeGeometry(model, group.nodes, 'current');
  validateRowWraps(model);
}

function appendRiser(model: LayoutModel, x: number): void {
  const id = 'cut-test-riser', lane = 'cut-test-lane', owner = { kind: 'link' as const, id: model.links[0]!.id };
  model.lanes.push({ id: lane, owner, layer: 'routed', group: 'row', tier: 0, side: 'right', x, bounds: { x: x - 5, y: 0, width: 10, height: 20 } });
  // This is a geometry probe, not a new mesh detector fixture. Only the cut reads and writes this riser.
  (model.meshBuses ??= []).push({ id, owner: { kind: 'mesh-bus', id }, layer: 'overlay', class: 'flow', row: 0, placement: 'in-frame', frames: [], nodes: [], ports: [], members: [], dissolved: [],
    riser: { x, lanes: [lane], from: { x, y: 0 }, to: { x, y: 20 } } });
}

function expectCutRefused(model: LayoutModel, link: LayoutLink, run: () => boolean): void {
  const before = structuredClone({ nodes: model.nodes, lanes: model.lanes, meshBuses: model.meshBuses, labelPadding: model.labelPadding });
  expect(model.rowWraps).toHaveLength(1);
  expect(run()).toBe(false);
  expect({ nodes: model.nodes, lanes: model.lanes, meshBuses: model.meshBuses, labelPadding: model.labelPadding }).toEqual(before);
  expect(model.diagnostics).toContainEqual(expect.objectContaining({ code: 'LINK_LABEL_ROOM_UNRESERVED',
    message: expect.stringContaining('the room would split the wrapped row row'),
    owners: [{ kind: 'link', id: link.id }, { kind: 'group', id: 'row' }] }));
}

it('a same-tier link label cannot cut a wrapped row, lane or riser', async () => {
  for (const text of twins(cutSheet)) {
    const model = structuredClone(await placed(text)), link = model.links[0]!;
    const split = rowLabelSplit(model, link)!;
    expect(Number.isFinite(split)).toBe(true);
    standAt(model, split, false);
    appendRiser(model, split + 80);
    model.document.links[link.sourceIndex]!.label = label;
    const shortfalls: Parameters<typeof reserveLinkLabelRoom>[1] = [];
    expectCutRefused(model, link, () => reserveLinkLabelRoom(model, shortfalls, undefined, 'rows'));
    expect(shortfalls).toEqual([]);
  }
});

it('a label cut left of all wrap members moves them as a whole', async () => {
  for (const text of twins(cutSheet)) {
    const model = structuredClone(await placed(text)), link = model.links[0]!;
    const split = rowLabelSplit(model, link)!;
    standAt(model, split, true);
    const before = geometry(model, 'row'), x = model.groups.row!.bounds!.x;
    model.document.links[link.sourceIndex]!.label = label;
    expect(reserveLinkLabelRoom(model, [], undefined, 'rows')).toBe(true);
    expect(model.groups.row!.bounds!.x).toBeGreaterThan(x);
    expect(geometry(model, 'row')).toEqual(before);
    validateRowWraps(model);
  }
});

it('a cut for room across a side run cannot split a wrap', async () => {
  const grid = `portograph: 2
groups:
  stack: {tier: 0, label: Kilven, shape: grid}
nodes:
${Array.from({ length: 9 }, (_, i) => `  n${i + 1}: {group: stack, class: router, label: N${i + 1}}`).join('\n')}
links:
  - {from: n1, to: n7, class: sync, label: Kalyn}`;
  for (const text of [grid, reversed(grid, 'nodes')]) {
    const model = structuredClone(await run(withAspect(text, '1:1'))), link = model.links[0]!;
    await addWrap(model, 1);
    moveGroup(model, model.groups.row!, 0, 4000);
    const bodies = union(model.groups.stack!.nodes.map(node => model.nodes[node]!.bounds!));
    const split = right(bodies), x = split + 4;
    standAt(model, split, false);
    appendRiser(model, split + 80);
    const sideRun: PathSegment = { from: { x, y: bodies.y + 20 }, to: { x, y: bottom(bodies) - 20 }, owner: link.owner };
    const shortfalls: Parameters<typeof reserveAcrossRunRoom>[2] = [];
    expectCutRefused(model, link, () => reserveAcrossRunRoom(model, () => {}, shortfalls, () => sideRun));
    expect(shortfalls).toEqual([]);
  }
});

async function addWrap(model: LayoutModel, tier: number): Promise<void> {
  const part = structuredClone(await placed(fixture('a-wide-node-sets-the-pitch-of-its-period')));
  const group = part.groups.row!;
  group.tier = tier;
  const authored = part.document.groups.row!;
  if (authored.tier === undefined) throw new Error('test row is not a tier group');
  model.document.groups.row = { ...authored, tier };
  Object.assign(model.document.nodes, part.document.nodes);
  Object.assign(model.nodes, part.nodes);
  model.groups.row = group;
  model.rowWraps = part.rowWraps!;
  model.wrapRequests = part.wrapRequests!;
}

it('a cut for the horizontal run of a cross-tier overlay L cannot split a wrap', async () => {
  const model = structuredClone(await run(fixture('an-overlay-turns-once-into-a-lateral-side-west-last')));
  const link = model.links.find(item => item.layer === 'overlay')!;
  await addWrap(model, 3);
  moveGroup(model, model.groups.row!, 0, 4000);
  model.document.links[link.sourceIndex]!.label = label;
  for (const id of ['lb', 'shim', 'pad', 'mid', 'cache']) {
    const node = model.nodes[id]!;
    node.bounds!.y += 100;
    for (const port of node.ports) if (port.anchor) port.anchor.y += 100;
    rebuildNodeGeometry(model, [id], 'current');
  }
  expect(overlayPath(model, link).segments).toHaveLength(2);
  const split = (right(model.nodes.lb!.bounds!) + model.nodes.outlet!.bounds!.x) / 2;
  standAt(model, split, false);
  appendRiser(model, split + 80);
  const shortfalls: Parameters<typeof reserveLinkLabelRoom>[1] = [];
  expectCutRefused(model, link, () => reserveLinkLabelRoom(model, shortfalls, undefined, 'rows'));
  expect(shortfalls).toEqual([]);
});

it('a node of a placed wrap does not step out of a chord on its own', async () => {
  const model = structuredClone(await placed(`portograph: 2
layout: {autoArrange: false}
groups:
  upper: {tier: 0}
  row: {tier: 1, lines: 2}
  lower: {tier: 2}
nodes:
  src: {group: upper}
  hold1: {group: upper}
  hold2: {group: upper}
  hold3: {group: upper}
  a: {group: row}
  b: {group: row}
  c: {group: row}
  dst: {group: lower}
links:
  - [a, a, {route: overlay}]
  - [src, dst, {route: overlay}]`));
  expect(model.rowWraps).toHaveLength(1);
  expect(model.rowWraps![0]!.units.flat()).toEqual(['a', 'b', 'c']);
  const c = model.nodes.c!.bounds!, x = c.x + c.width / 2;
  for (const id of ['src', 'dst']) {
    const node = model.nodes[id]!, anchor = node.ports[0]!.anchor!;
    const dx = x + (anchor.y - c.y - c.height / 2) / 4 - anchor.x;
    node.bounds!.x += dx;
    for (const port of node.ports) if (port.anchor) port.anchor.x += dx;
  }
  model.groups.row!.bounds!.width += 120;
  rebuildNodeGeometry(model, ['src', 'dst'], 'current');
  const before = geometry(model, 'row'), control = structuredClone(model);
  delete control.rowWraps;
  // The group already had its turn. The control demonstrates the old node move on this geometry.
  const link = model.links.find(item => item.attachments?.from.node === 'src')!;
  expect(straightChord(model, link, sharedBlockers(model, new Set(['c'])))).toBeDefined();
  expect(straightChord(model, link)).toBeUndefined();
  const counted = attemptCounters.cheapTrials;
  stepOverChords(control, undefined, new Set(['row']));
  expect(attemptCounters.cheapTrials).toBeGreaterThan(counted);
  const controlTrials = attemptCounters.cheapTrials;
  stepOverChords(model, undefined, new Set(['row']));
  expect(attemptCounters.cheapTrials).toBe(controlTrials);
  expect(geometry(model, 'row')).toEqual(before);
  validateRowWraps(model);
});
