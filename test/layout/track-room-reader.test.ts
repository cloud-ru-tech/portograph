import { readFileSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';
import { layout, parse } from '../../src/index.js';
import type { LayoutLink, LayoutModel } from '../../src/model/layout.js';
import { LABEL_PADDING_GRAIN, labelPaddingFault, reserveAcrossRunRoom, trackRoomPadding, trackRoomShort, type AcrossRunRoom } from '../../src/layout/bands.js';
import { linkLayer } from '../../src/layout/link-layer.js';
import { rebuildNodeGeometry } from '../../src/layout/node-geometry.js';
import { createOverlayTrackRunReader, overlayTrackRuns } from '../../src/layout/overlay-paths.js';
import { bodiesOf, reachBeyond, trackLabelHeight, trackLabelRoom, trackRoomNeed } from '../../src/layout/overlay-tracks.js';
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
