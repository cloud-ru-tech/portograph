import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { layout, parse, score } from '../../src/index.js';
import type { Course, LayoutModel } from '../../src/index.js';
import { resolve, restoreFinalLayout, restoreLayoutModel, serializeLayoutModel, sidesOne } from '../../src/internal.js';
import { courseEntries, sideFaces } from '../../src/layout/reservations.js';
import { sizeNodes } from '../../src/layout/size.js';
import { portKey } from '../../src/layout/sides-one.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { reversed, comparable } from '../../scripts/r3-lib.mjs';

const fixture = (name: string): string => readFileSync(new URL('../../goldens/synthetic/' + name + '.yaml', import.meta.url), 'utf8');
const read = (yaml: string) => parse(yaml);
const lay = (yaml: string, extra: Parameters<typeof layout>[1] = {}) =>
  layout(read(yaml), { createElkAttempt: createAttempt, ...extra });
function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, next]) => [key, sortedKeys(next)]));
}
const saved = (model: LayoutModel): string => JSON.stringify(sortedKeys(JSON.parse(serializeLayoutModel(model))));

it('an overlapping mesh cannot take a link of an excluded clique, in either clique order', async () => {
  const yaml = fixture('an-overlay-bus-cannot-take-a-wrapped-clique-link');
  for (const text of [yaml, reversed(yaml, 'nodes'), reversed(yaml, 'links')]) {
    const source = read(text), model = resolve(source);
    expect(model.wrapRequests?.[0]?.state).toBe('wrap');
    expect(model.meshBuses).toBeUndefined();
    const plain = resolve({ ...source, links: source.links.map(link => ({ ...link, route: 'overlay' })) });
    expect(model.links.map(link => link.attachments)).toEqual(plain.links.map(link => link.attachments));
    for (const [id, node] of Object.entries(model.nodes)) expect(node.ports).toEqual(plain.nodes[id]!.ports);
    const notes = model.diagnostics.filter(note => note.code === 'MESH_BUS_DECLINED');
    expect(notes).toHaveLength(2);
    const shared = model.links.find(link => link.attachments?.from.node === 'a' && link.attachments.to.node === 'b')!;
    expect(notes).toContainEqual(expect.objectContaining({ message: expect.stringContaining('wrapped-row-overlap'),
      owners: expect.arrayContaining([shared.owner]) }));
    expect((await lay(text)).rowWraps?.[0]?.lines).toBe(2);
  }
  expect((await lay(fixture('a-disjoint-mesh-of-the-tier-keeps-its-bus'))).meshBuses?.[0]?.nodes).toEqual(['d', 'e', 'f']);
});

it('an overlap warning names the protected edge but not the edge taken by a third clique', async () => {
  const yaml = fixture('a-protected-clique-edge-does-not-decline-a-third-clique');
  for (const text of [yaml, reversed(yaml, 'links')]) {
    const model = await lay(text);
    expect(model.rowWraps?.[0]?.lines).toBe(2);
    const edge = model.links.find(link => link.attachments?.from.node === 'a' && link.attachments.to.node === 'b')!;
    const busLink = model.links.find(link => link.attachments?.from.node === 'c' && link.attachments.to.node === 'b')!;
    expect([...(model.meshBuses?.[0]?.nodes ?? [])].sort()).toEqual(['b', 'c', 't']);
    expect(edge.meshBus).toBeUndefined();
    expect(busLink.meshBus).toBeDefined();
    const note = model.diagnostics.find(item => item.code === 'MESH_BUS_DECLINED' && item.message.includes('wrapped-row-overlap'))!;
    expect(note.message).toMatch(/a, b, c .*declined/i);
    expect(note.message).toContain(edge.id);
    expect(note.message).not.toContain('draws as plain overlay links');
    expect(note.owners).toEqual([edge.owner]);
  }
});

const courseSheet = 'a-selected-wrap-refuses-a-stored-overlay-course';
const course = (moves: boolean): Course => ({
  link: 'link-1', kind: 'overlay', side: 'right', from: { face: moves ? 'right' : 'bottom' },
  to: { face: moves ? 'right' : 'top' }, runs: ['perimeter'],
});
it.each([true, false])('a selected wrap refuses a course before stage 2, moves ports=%s', async moves => {
  await expect(lay(fixture(courseSheet), { testCourses: [course(moves)] })).rejects.toThrow(/link-1.*selected wrap.*rack/i);
});

it.each([
  ['resolve', 'field'], ['resolve', 'ledger'], ['resolve', 'both'],
  ['sides-one', 'field'], ['sides-one', 'ledger'], ['sides-one', 'both'],
  ['size', 'field'], ['size', 'ledger'],
] as const)('early restore of %s refuses a course in %s, regardless of faces', (stage, where) => {
  const document = read(fixture(courseSheet));
  for (const moves of [false, true]) {
    const model = resolve(document);
    if (stage !== 'resolve') sidesOne(model);
    if (stage === 'size') sizeNodes(model);
    expect(model.stage).toBe(stage);
    expect(restoreLayoutModel(saved(model)).wrapRequests?.[0]?.state).toBe('wrap');
    if (where !== 'ledger') model.courses = [course(moves)];
    if (where !== 'field') model.reservations = courseEntries([course(moves)], undefined, 'overlay', 1);
    expect(() => restoreLayoutModel(saved(model))).toThrow(/link-1.*selected wrap.*rack/i);
  }
});

it('final restore refuses a wrapped course even when neither face moves', async () => {
  const model = structuredClone(await lay(fixture(courseSheet)));
  expect(restoreFinalLayout(saved(model)).rowWraps?.[0]?.lines).toBe(2);
  const input = course(false);
  model.courses = [input];
  model.freeze!.courses = [input];
  model.reservations = courseEntries([input], undefined, 'overlay', 1);
  expect(() => restoreFinalLayout(saved(model))).toThrow(/link-1.*selected wrap.*rack/i);
});

it.each([
  ['from', 'port'], ['from', 'ledger'], ['from', 'both'],
  ['to', 'port'], ['to', 'ledger'], ['to', 'both'],
] as const)('early restore refuses the %s side hint from %s before the freeze', (end, where) => {
  const yaml = fixture(courseSheet), document = read(yaml);
  const plain = read(yaml.replace('lines: 2', 'lines: 1'));
  const early = sidesOne(resolve(document));
  const ref = early.links[0]!.attachments![end], key = portKey(ref);
  const hints = new Map([[key, 'right' as const]]);
  const donor = sidesOne(resolve(plain), hints);
  donor.reservations = sideFaces(hints, new Map(), 'side', 1);
  expect(restoreLayoutModel(saved(donor)).nodes[ref.node]!.ports[0]?.sideHint).toBe(true);
  if (where !== 'ledger') early.nodes[ref.node]!.ports = donor.nodes[ref.node]!.ports;
  if (where !== 'port') early.reservations = donor.reservations;
  expect(() => restoreLayoutModel(saved(early))).toThrow(new RegExp('Side hint on ' + ref.node + '.*selected wrap'));
});

it.each([
  'a-wrapped-row-reserves-vertical-overlay-track-room', 'an-overlay-link-of-a-wrapped-row-takes-no-course',
])('%s separates overlay tracks without changing the wrap or ports', async name => {
  const yaml = fixture(name);
  // Since the name counter reads a crossing hidden under a body as none (field ticket 28), the room in x (ticket 45) straightens the
  // separated track of the second sheet. The separation is read on the sheet without the room; the room drawing shares no track either.
  const roomOff = name === 'an-overlay-link-of-a-wrapped-row-takes-no-course';
  if (roomOff) {
    const roomy = await lay(yaml);
    expect(roomy.chordRoom?.choice?.groups).toBeDefined();
    expect(score(roomy).snapshot.counters.overlayTrackShares ?? 0).toBe(0);
  }
  for (const text of [yaml, reversed(yaml, 'links')]) {
    const model = await lay(text, roomOff ? { testRoomOff: true } : {});
    expect(model.rowWraps?.[0]?.lines).toBe(2);
    expect(score(model).snapshot.counters.overlayTrackShares ?? 0).toBe(0);
    const row = model.groups.row!;
    const padding = model.labelPadding?.row?.left;
    expect(padding?.room).toBeGreaterThan(20);
    const bodyLeft = Math.min(...row.nodes.map(id => model.nodes[id]!.bounds!.x));
    expect(bodyLeft - row.bounds!.x).toBeCloseTo(padding!.room, 7);
    expect(model.freeze!.placement!.groups.row?.bounds).toEqual(row.bounds);
    const before = new Map(resolve(read(text)).links.map(link => [link.id, link.attachments]));
    for (const link of model.links) expect(link.attachments).toEqual(before.get(link.id));
    const ports = model.links.flatMap(link => Object.values(link.attachments!).map(portKey));
    expect(new Set(ports).size).toBe(ports.length);
    expect(model.courses).toBeUndefined();
    expect(comparable({ serializeLayoutModel }, restoreFinalLayout(saved(model)))).toEqual(comparable({ serializeLayoutModel }, model));
  }
});

it('separates horizontal tracks in a wrapped interline gap without moving ports to other faces', async () => {
  const yaml = fixture('a-wrapped-row-separates-interline-overlay-tracks');
  const plain = await lay(yaml.replace('lines: 2', 'lines: 1'));
  expect(score(plain).snapshot.counters.overlayTrackShares ?? 0).toBe(0);
  for (const text of [yaml, reversed(yaml, 'links')]) {
    const model = await lay(text);
    expect(model.rowWraps?.[0]?.lines).toBe(2);
    expect(score(model).snapshot.counters.overlayTrackShares ?? 0).toBe(0);
    const before = new Map(plain.links.map(link => [link.id, link.attachments]));
    for (const link of model.links) expect(link.attachments).toEqual(before.get(link.id));
    for (const [id, node] of Object.entries(model.nodes)) {
      expect(node.ports.map(port => [portKey(port.ref), port.side]))
        .toEqual(plain.nodes[id]!.ports.map(port => [portKey(port.ref), port.side]));
    }
    expect(model.courses).toBeUndefined();
    expect(model.freeze!.placement!.groups.row?.bounds).toEqual(model.groups.row?.bounds);
    expect(comparable({ serializeLayoutModel }, restoreFinalLayout(saved(model)))).toEqual(comparable({ serializeLayoutModel }, model));
  }
});

it('a wrapped overlay loop gets one bent note on both publication routes', async () => {
  const yaml = fixture('a-wrapped-overlay-loop-keeps-its-bend-note');
  const results = [await lay(yaml), await lay(yaml.replace('overlayOverBodies: false', 'overlayOverBodies: true'))];
  for (const model of results) {
    expect(model.rowWraps?.[0]?.lines).toBe(2);
    expect(model.links[0]?.path?.segments).toHaveLength(5);
    expect(model.diagnostics.filter(note => note.code === 'ROW_WRAP_CHORD_BENT')).toEqual([
      expect.objectContaining({ owners: [model.links[0]!.owner] }),
    ]);
  }
  expect(results[0]!.links[0]!.path).toEqual(results[1]!.links[0]!.path);
});
