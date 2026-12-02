import { readFileSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';
import { layout, parse } from '../../src/index.js';
import { createLayoutModel } from '../../src/model/index.js';
import type { PortRef } from '../../src/model/document.js';
import type { LayoutLink, LayoutModel } from '../../src/model/layout.js';
import { LABEL_PADDING_GRAIN, labelPaddingFault, reserveAcrossRunRoom, trackRoomPadding, trackRoomShort, type AcrossRunRoom } from '../../src/layout/bands.js';
import { linkLayer } from '../../src/layout/link-layer.js';
import { rebuildNodeGeometry } from '../../src/layout/node-geometry.js';
import { createOverlayTrackRunReader, overlayTrackRuns } from '../../src/layout/overlay-paths.js';
import { bodiesOf, reachBeyond, trackLabelHeight, trackLabelRoom, trackRoomNeed } from '../../src/layout/overlay-tracks.js';
import { moveGroup } from '../../src/layout/skeleton-geometry.js';
import { PLACEMENT_EPS } from '../../src/layout/tolerance.js';
import { readCacheCounts } from '../../src/model/read-cache.js';
import { linkStrokeWidth } from '../../src/theme/geometry.js';
import { createAttempt } from './phase-two-fixture.js';

let sheet: LayoutModel, twoTiers: LayoutModel;

const open = (name: string): Promise<LayoutModel> => {
  const yaml = readFileSync(new URL(`../../goldens/synthetic/${name}.yaml`, import.meta.url), 'utf8');
  return layout(parse(yaml), { createElkAttempt: createAttempt });
};
beforeAll(async () => {
  sheet = await open('a-label-beside-a-detour-in-a-group-padding-keeps-clear-of-the-border');
  twoTiers = await open('a-label-beside-a-detour-grows-its-own-group-only');
});

// The old reader asks for the separation again at every link. The geometry predicates stay shared.
function oldRooms(model: LayoutModel, link: LayoutLink): AcrossRunRoom[] {
  if (linkLayer(link) !== 'overlay' || link.meshBus !== undefined || link.attachments === undefined) return [];
  const stroke = linkStrokeWidth(link), height = trackLabelHeight(model, link);
  const label = height === undefined ? undefined : trackLabelRoom(stroke, height);
  const grain = (room: number): number => Math.ceil(room / LABEL_PADDING_GRAIN - PLACEMENT_EPS) * LABEL_PADDING_GRAIN;
  return overlayTrackRuns(model, link).flatMap(({ base, drawn }) => {
    const room = trackRoomNeed(model, base, drawn, stroke, label, grain);
    return room === undefined ? [] : [{ ...room, track: true }];
  });
}

function oldShort(model: LayoutModel): boolean {
  return model.links.some(link => oldRooms(model, link).some(room => {
    const group = model.groups[room.group]!, box = group.bounds!;
    const bodies = bodiesOf(model, group.nodes);
    const held = reachBeyond(bodies, room.side, {
      x: room.side === 'right' ? box.x + box.width : box.x,
      y: room.side === 'bottom' ? box.y + box.height : box.y,
    });
    return room.padding - held > PLACEMENT_EPS;
  }));
}

function trackLookups(): number {
  const tally = readCacheCounts().overlayTracks!;
  return tally.hits + tally.misses;
}

it('reads the separation once in a track-room scan with six eligible links', () => {
  const referenceStart = trackLookups();
  expect(oldShort(sheet)).toBe(false);
  expect(trackLookups() - referenceStart).toBe(6);

  const start = trackLookups();
  expect(trackRoomShort(sheet)).toBe(false);
  expect(trackLookups() - start).toBe(1);
});

it('matches the old room scan on seeded geometry', () => {
  let state = 39;
  const next = (): number => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0);
  let nonempty = 0;
  for (let i = 0; i < 48; i++) {
    const model = structuredClone(twoTiers);
    for (const node of Object.values(model.nodes)) {
      const dx = next() % 17 - 8;
      node.bounds!.x += dx;
      for (const port of node.ports) if (port.anchor) port.anchor.x += dx;
    }
    const box = model.groups.row!.bounds!;
    box.height += next() % 15 - 10;
    rebuildNodeGeometry(model, Object.keys(model.nodes), 'current');
    const read = createOverlayTrackRunReader(model);
    for (const link of model.links.filter(item => linkLayer(item) === 'overlay')) {
      const expected = oldRooms(model, link);
      nonempty += expected.length;
      expect(trackRoomPadding(model, link, trackLabelHeight(model, link), read), `seed 39, case ${i}, ${link.id}`).toEqual(expected);
    }
    expect(trackRoomShort(model), `seed 39, case ${i}`).toBe(oldShort(model));
  }
  expect(nonempty).toBeGreaterThan(0);
});

it('keeps the recorded room at the exact tolerance and rejects a smaller room', () => {
  const model = structuredClone(twoTiers);
  const link = 'link-6', item = model.links.find(candidate => candidate.id === link)!;
  const { group, side, padding } = oldRooms(model, item)[0]!;
  expect({ group, side, padding }).toEqual({ group: 'row', side: 'top', padding: 18.5 });
  expect(model.document.links[item.sourceIndex]!.label).toBeUndefined();
  const atTolerance = padding - PLACEMENT_EPS;
  expect(atTolerance + PLACEMENT_EPS).toBe(padding);
  for (const [offset, fault] of [[-PLACEMENT_EPS / 2, true], [0, false], [PLACEMENT_EPS / 2, false]] as const) {
    model.labelPadding = { [group]: { [side]: { room: atTolerance + offset, links: [link] } } };
    expect(labelPaddingFault(model) !== undefined).toBe(fault);
  }
});

it('reads the new geometry after room growth before it scans the next link', () => {
  const model = structuredClone(twoTiers), group = model.groups.row!;
  const box = group.bounds!;
  const top = bodiesOf(model, group.nodes).y - 17.5;
  box.height -= top - box.y;
  box.y = top;
  expect(oldShort(model)).toBe(true);
  const reference = structuredClone(model);
  type Shortfalls = Parameters<typeof reserveAcrossRunRoom>[2];
  const oldShortfalls: Shortfalls = [], shortfalls: Shortfalls = [];
  const settle = (draft: LayoutModel) => (ids: string[]): void => { rebuildNodeGeometry(draft, ids, 'current'); };
  const unusedRun = (): never => { throw new Error('an overlay track scan must not read a link label'); };
  expect(reserveAcrossRunRoom(reference, settle(reference), oldShortfalls, unusedRun, 'tracks')).toBe(true);

  const start = trackLookups();
  expect(reserveAcrossRunRoom(model, settle(model), shortfalls, undefined, 'tracks')).toBe(true);
  expect(trackLookups() - start).toBe(2);
  expect(shortfalls).toEqual(oldShortfalls);
  expect(shortfalls).toHaveLength(1);
  expect(model).toEqual(reference);
});

/** Explicit 7f geometry. Two short detours pass the middle body on the same side. */
function detourRow(side: 'top' | 'right'): LayoutModel {
  const members = ['a', 'b', 'mid', 'c', 'd'];
  const pairs = [['a', 'c'], ['b', 'd'], ['a', 'd'], ['b', 'c']] as const;
  const ref = (node: string): PortRef => ({ node, anonymous: true, ordinal: 1 });
  const model = createLayoutModel({
    portograph: 2, profile: 'network', groups: { row: { tier: 0, shape: 'row' } },
    nodes: Object.fromEntries(members.map(id => [id, { group: 'row', label: id, ports: [{ anonymous: true as const, ordinal: 1, side }] }])),
    links: pairs.map(([from, to]) => ({ from: ref(from), to: ref(to) })),
    layout: { overlayOverBodies: false },
  });
  const horizontal = side === 'top';
  model.groups.row!.bounds = horizontal
    ? { x: -20, y: -28, width: 258, height: 80 }
    : { x: -52, y: -20, width: 80, height: 258 };
  for (const [i, id] of members.entries()) {
    const node = model.nodes[id]!, at = i * 45;
    node.bounds = horizontal ? { x: at, y: 0, width: 20, height: 30 } : { x: -30, y: at, width: 30, height: 20 };
    node.ports[0]!.anchor = horizontal ? { x: at + 10, y: 0 } : { x: 0, y: at + 10 };
  }
  for (const [i, [from, to]] of pairs.entries()) {
    const link = model.links[i]!;
    link.id = from + to;
    link.owner = { kind: 'link', id: link.id };
    link.layer = 'overlay';
    link.attachments = { from: ref(from), to: ref(to) };
  }
  return model;
}

it('rejects short right padding on the second link of one validator read', () => {
  const model = detourRow('right');
  // The bodies end at x = 0. The anonymous port clearance is 7.75 px and ac moves out by one 5.5 px track pitch.
  // The run then keeps 5.25 px from the border: the gap plus half of each stroke.
  const need = 7.75 + 5.5 + 5.25;
  const faults = [[17, `row right records 17 px and ac needs ${need} px`], [need - PLACEMENT_EPS, undefined]] as const;
  for (const [room, expected] of faults) {
    model.labelPadding = { row: { right: { room, links: ['bc', 'ac'] } } };
    const start = trackLookups();
    expect(labelPaddingFault(model)).toBe(expected);
    expect(trackLookups() - start).toBe(1);
  }
});

it('keeps the ordered parent run points and returns detached copies on reuse', () => {
  const model = detourRow('right');
  const read = createOverlayTrackRunReader(model);
  const bc = model.links.find(link => link.id === 'bc')!, ac = model.links.find(link => link.id === 'ac')!;
  // These are the parent reader's points in traversal order. The vertical run sits between two horizontal runs.
  const expected = [
    { base: [{ x: 0, y: 10 }, { x: 7.75, y: 10 }], drawn: [{ x: 0, y: 10 }, { x: 13.25, y: 10 }] },
    { base: [{ x: 7.75, y: 10 }, { x: 7.75, y: 145 }], drawn: [{ x: 13.25, y: 10 }, { x: 13.25, y: 145 }] },
    { base: [{ x: 7.75, y: 145 }, { x: 0, y: 145 }], drawn: [{ x: 13.25, y: 145 }, { x: 0, y: 145 }] },
  ];
  read(bc);
  const first = read(ac);
  expect(first).toEqual(expected);
  first[1]!.base[0].x += 100;
  first[1]!.drawn[0].x += 100;
  expect(read(ac)).toEqual(expected);
});

it('reads fresh tracks when the run callback moves the row between links', () => {
  const model = detourRow('top'), row = model.groups.row!;
  model.document.links[1]!.label = 'x';
  const callbacks: string[] = [], settled: string[][] = [];
  const shortfalls: Parameters<typeof reserveAcrossRunRoom>[2] = [];
  const moved = reserveAcrossRunRoom(model, ids => settled.push([...ids]), shortfalls, (draft, link) => {
    callbacks.push(link.id);
    moveGroup(draft, draft.groups.row!, 0, 100);
    return undefined;
  });
  expect(callbacks).toEqual(['bd']);
  expect(moved).toBe(true);
  expect(settled).toEqual([row.nodes]);
  expect(shortfalls).toEqual([{ link: 'bd', axis: 'overlay track in the top padding of row', required: 40.5, room: 28 }]);
  expect(model.labelPadding).toEqual({ row: { top: { room: 40.5, links: ['bd'] } } });
});
