import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { layout, parse, render, restoreFinalLayout, serializeLayoutModel } from '../../src/index.js';
import type { Diagnostic, LayoutModel } from '../../src/model/layout.js';
import { orderedGroupIds, orderedNodeIds, type SavedLayout } from '../../src/model/model.js';
import { restoreLayoutModel, withLayoutMutation } from '../../src/internal.js';
import { republishLayoutModel } from '../../src/layout/mutation.js';
import { rebuildNodeGeometry } from '../../src/layout/node-geometry.js';
import { NO_MOVE_EPS } from '../../src/layout/tolerance.js';
import { moveGroup } from '../../src/layout/skeleton-geometry.js';
import { withdrawSeatSet } from '../../src/layout/seat-set.js';
import { createEnv } from '../../src/pipeline/env.js';
import { firstState } from '../../src/pipeline/initial.js';
import { bandsWithoutWithdrawnSeats } from '../../src/pipeline/seat-retry.js';
import { createAttempt, placed } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const vertical = `portograph: 2
layout: {autoArrange: false, moveBeforeGrow: false}
groups:
  shelf: {tier: 0, lines: 2, label: Reserve shelf}
nodes:
  a: {group: shelf, size: {width: 100, height: 130}}
  b: {group: shelf, size: {width: 100, height: 90}}
  c: {group: shelf, size: {width: 100, height: 40}}
`;
const options = { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt };
const shiftMember = (model: LayoutModel, distance = 35): void => {
  model.nodes.c!.bounds!.y += distance;
  rebuildNodeGeometry(model, ['c'], 'current');
};
const golden = (name: string): string => readFileSync(new URL('../../goldens/synthetic/' + name + '.yaml', import.meta.url), 'utf8');

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== 'object') return value;
  const fields = value as Record<string, unknown>;
  return Object.fromEntries(Object.keys(fields).sort().map(key => [key, sorted(fields[key])]));
}

it('refuses a stage 6 writer that moves only one member within its line', async () => {
  const model = await placed(vertical);
  expect(model.rowWraps?.[0]?.units).toEqual([['a'], ['b'], ['c']]);
  expect(model.nodes.c!.bounds!.y - model.nodes.a!.bounds!.y).toBe(45);
  expect(() => withLayoutMutation(model, 'rows', shiftMember)).toThrow(/wrapped row shelf.*c|c.*wrapped row shelf/i);
});

it('lets a checked writer move the whole wrapped row without changing its reservation', async () => {
  const model = await placed(vertical);
  expect(model.rowWraps?.[0]?.yOffsets).toEqual([0, 0, 45]);
  const moved = withLayoutMutation(model, 'rows', draft => moveGroup(draft, draft.groups.shelf!, 0, 35));
  expect(moved.rowWraps).toEqual(model.rowWraps);
  for (const id of ['a', 'b', 'c']) expect(moved.nodes[id]!.bounds!.y - model.nodes[id]!.bounds!.y).toBe(35);
});

it.each([
  { name: 'just below the no-move edge', distance: NO_MOVE_EPS * .75, held: true },
  { name: 'just above the no-move edge', distance: NO_MOVE_EPS * 1.25, held: false },
  { name: 'the reviewer’s subpixel move', distance: NO_MOVE_EPS * 500, held: false },
])('checks $name in the writer and the saved record', async ({ distance, held }) => {
  const model = await placed(vertical);
  expect(model.rowWraps?.[0]?.yOffsets).toEqual([0, 0, 45]);
  const changed = structuredClone(model);
  shiftMember(changed, distance);
  const write = () => withLayoutMutation(model, 'rows', draft => shiftMember(draft, distance));
  const read = () => restoreLayoutModel(JSON.stringify(sorted(changed)));
  if (held) {
    expect(write().nodes.c!.bounds!.y).toBe(changed.nodes.c!.bounds!.y);
    expect(read().nodes.c!.bounds!.y).toBe(changed.nodes.c!.bounds!.y);
  } else {
    expect(write).toThrow(/wrapped row shelf.*c/i);
    expect(read).toThrow(/lost-lines.*shelf.*rule 3.*yOffsets/i);
  }
});

it.each(['sides-two', 'final'] as const)('rejects a sorted %s restore with a moved member inside the same line', async stage => {
  const model = structuredClone(stage === 'sides-two' ? await placed(vertical) : await layout(parse(vertical), options));
  expect(model.rowWraps?.[0]?.units).toEqual([['a'], ['b'], ['c']]);
  shiftMember(model);
  const snapshot = model.freeze!.placement;
  if (snapshot !== undefined) {
    snapshot.nodes.c!.bounds = { ...model.nodes.c!.bounds! };
    snapshot.labels = model.labels.filter(item => ['node', 'description', 'pill', 'group'].includes(item.role ?? ''));
  }
  expect(() => restoreLayoutModel(JSON.stringify(sorted(model)))).toThrow(/lost-lines.*shelf.*rule 3.*yOffsets/i);
});

it('restores declaration order and placed wraps after sorting the saved JSON keys', async () => {
  const model = await layout(parse(`portograph: 2
layout: {autoArrange: false, moveBeforeGrow: false}
groups:
  west: {tier: 0, lines: 2, label: West reserve}
  east: {tier: 1, lines: 2, label: East reserve}
nodes:
  z: {group: west}
  m: {group: east}
  a: {group: west}
  b: {group: east}
  c: {group: west}
`), options);
  expect(model.rowWraps?.map(item => [item.group, item.units])).toEqual([
    ['east', [['m'], ['b']]], ['west', [['z'], ['a'], ['c']]],
  ]);
  const saved = JSON.parse(serializeLayoutModel(model)) as SavedLayout;
  expect(saved.declarationOrder).toEqual({ groups: ['west', 'east'], nodes: ['z', 'm', 'a', 'b', 'c'], frames: [] });
  // Arrays are matched by group ID even when the two copies have different record orders.
  saved.freeze!.rowWraps!.reverse();
  const restored = restoreFinalLayout(JSON.stringify(sorted(saved)));
  expect(orderedGroupIds(restored.document)).toEqual(['west', 'east']);
  expect(orderedNodeIds(restored.document)).toEqual(['z', 'm', 'a', 'b', 'c']);
  expect(restored.groups.west!.rowOrder).toEqual(['z', 'a', 'c']);
  expect(restored.rowWraps).toEqual(model.rowWraps);
  expect(restored.freeze!.rowWraps).toEqual(model.rowWraps);
  expect(render(restored)).toBe(render(model));
});

it('keeps the previous placement and names all owners when a seat-set retry refuses a wrap', async () => {
  const yaml = golden('a-child-row-stands-under-its-parents-ports')
    .replace('groups:\n', 'groups:\n  spare: {tier: 2, lines: 2}\n')
    .replace('nodes:\n', 'nodes:\n  spare1: {group: spare}\n  spare2: {group: spare}\n');
  const hook: { group: string; at: number }[] = [];
  const env = createEnv(parse(yaml), { ...options, testWrapRefusals: hook });
  const state = await firstState(env), base = state.kept7e;
  expect(base.rowWraps?.map(item => item.group)).toEqual(['spare']);
  expect(base.reservations?.some(item => item.kind === 'seatSet' && item.owner.kind === 'group' && item.owner.id === 'site#1')).toBe(true);
  const previous = new Map([['unrelated', 'an earlier seat already withdrew']]);
  env.seatSetDeclined = previous;
  const bands = env.bands;
  let banded: LayoutModel | undefined;
  env.bands = async (model, ...args) => {
    const outcome = await bands(model, ...args);
    const draft = structuredClone(outcome.model);
    draft.stage = 'bundles';
    withdrawSeatSet(draft, 'site#1', 'controlled withdrawal for review');
    draft.stage = outcome.model.stage;
    banded = draft;
    return { ...outcome, model: draft };
  };
  hook.push({ at: env.placements + 1, group: 'spare' });
  const notes: Diagnostic[] = [];
  const placements = env.placements, gateRuns = env.gateRuns;
  const result = await bandsWithoutWithdrawnSeats(env, state.kept, base, false, notes);
  expect(result.placed).toBe(base);
  expect(result.banded.model).toBe(banded);
  expect(env.wrapStarts).toBe(1);
  expect(env.wrapProbes).toBe(0);
  expect(env.placements - placements).toBe(1);
  expect(env.gateRuns - gateRuns).toBe(1);
  expect(env.seatSetDeclined).toBe(previous);
  expect([...previous.keys()]).toEqual(['unrelated']);
  expect(notes).toContainEqual(expect.objectContaining({ code: 'SEAT_SET_RETRY_REFUSED',
    owners: [{ kind: 'group', id: 'site#1' }, { kind: 'group', id: 'spare' }],
    message: expect.stringContaining('spare (test)'),
  }));
});

it('rejects the same test refusal before, during and after an unrelated layout with a test hook', async () => {
  const document = parse(vertical);
  const model = await layout(document, { ...options, testWrapRefusals: [{ at: 1, group: 'shelf' }] });
  expect(model.wrapRequests?.[0]).toMatchObject({ state: 'refused', refusal: 'test' });
  const saved = JSON.stringify(model);
  const restore = (): LayoutModel => restoreLayoutModel(saved);
  expect(restore).toThrow(/wrapInput.*test/i);
  const concurrent = layout(document, { ...options, testWrapRefusals: [] });
  try {
    expect(restore).toThrow(/wrapInput.*test/i);
  } finally {
    expect((await concurrent).rowWraps).toHaveLength(1);
  }
  expect(restore).toThrow(/wrapInput.*test/i);
});

it('republishes the live command’s test refusal with only the allowed updates', async () => {
  const model = await layout(parse(vertical), { ...options, testWrapRefusals: [{ at: 1, group: 'shelf' }] });
  const notes: Diagnostic[] = [...model.diagnostics, { stage: 'placement', code: 'TEST_REPUBLISH', severity: 'info', message: 'A new note.' }];
  const published = republishLayoutModel(model, { diagnostics: notes });
  expect(model.wrapInput?.refused?.[0]).toMatchObject({ refusal: 'test', source: 'shelf' });
  expect(published).toEqual({ ...model, diagnostics: notes });
  expect(() => restoreLayoutModel(JSON.stringify(published))).toThrow(/wrapInput.*test/i);
  expect(() => republishLayoutModel(structuredClone(model), { diagnostics: notes })).toThrow(/wrapInput.*test/i);
  const doc = parse(vertical.replace('Reserve shelf', 'Separate call'));
  expect(() => Reflect.apply(republishLayoutModel, undefined, [model, { document: doc }])).toThrow(/republish.*document/i);
  expect(() => Reflect.apply(republishLayoutModel, undefined, [model, { wrapInput: {} }])).toThrow(/republish.*wrapInput/i);
});

it('does not let a live test snapshot authorize JSON of another document or command', async () => {
  const first = parse(vertical);
  const second = parse(vertical.replace('Reserve shelf', 'Separate call') + '  z: {group: shelf}\n');
  const hooks = { ...options, testWrapRefusals: [{ at: 1, group: 'shelf' }] };
  const [a, b, sameDocument] = await Promise.all([layout(first, hooks), layout(second, hooks), layout(first, hooks)]);
  expect(a.document).not.toEqual(b.document);
  expect(a.document).toEqual(sameDocument.document);
  expect(a.wrapInput).toEqual(b.wrapInput);
  expect(a.wrapInput).toEqual(sameDocument.wrapInput);
  expect(a.wrapInput?.refused?.[0]).toMatchObject({ refusal: 'test', source: 'shelf' });
  // Exercise the previous JavaScript call form even after the typed API stops taking a donor.
  const readWithDonor = (saved: LayoutModel) => Reflect.apply(restoreLayoutModel, undefined, [JSON.stringify(saved), a]);
  expect(() => readWithDonor(b)).toThrow(/wrapInput.*test/i);
  expect(() => readWithDonor(sameDocument)).toThrow(/wrapInput.*test/i);
  expect(() => readWithDonor(a)).toThrow(/wrapInput.*test/i);
});

it('does not let a live test snapshot authorize a forged refusal on an ordinary layout', async () => {
  const donor = await layout(parse(vertical), { ...options, testWrapRefusals: [{ at: 1, group: 'shelf' }] });
  const second = parse(vertical.replace('Reserve shelf', 'Separate call') + '  z: {group: shelf}\n');
  const ordinary = await layout(second, { ...options, fixedWraps: { refused: [{ source: 'shelf', refusal: 'bands', text: 'failed band' }] } });
  const forged = structuredClone(ordinary);
  for (const copy of [forged, forged.freeze!]) {
    copy.wrapInput = structuredClone(donor.wrapInput!);
    copy.wrapRequests = structuredClone(donor.wrapRequests!);
  }
  expect(ordinary.wrapRequests?.[0]).toMatchObject({ state: 'refused', refusal: 'bands' });
  expect(() => Reflect.apply(restoreLayoutModel, undefined, [JSON.stringify(forged), donor])).toThrow(/wrapInput.*test/i);
});

it('catalogs both orders of the ticket 23 fixtures with their current expectations', () => {
  const catalog = readFileSync(new URL('../../goldens/README.md', import.meta.url), 'utf8');
  const fixtures = [
    'a-keyed-row-beside-a-legacy-stagger', 'a-label-room-cut-never-splits-a-wrapped-row',
    'a-named-side-pill-on-an-unlinked-row', 'a-routed-self-link-keeps-a-keyed-row-on-one-line',
    'a-row-of-three-nodes-with-lines-four-stands-in-three-lines', 'a-short-last-period-stands-at-the-start-of-its-lines',
    'a-six-unit-row-on-three-lines', 'a-six-unit-row-on-two-lines', 'a-wide-node-sets-the-pitch-of-its-period',
    'an-unlinked-row-keeps-one-line',
  ];
  for (const name of fixtures) for (const tail of ['', '-reversed']) {
    expect(catalog).toContain('synthetic/' + name + tail + '.yaml');
    expect(golden(name + tail).split('\n')[0]).toMatch(/^# Expected \(ticket 23\):/);
  }
  expect(catalog).not.toContain('declines unbuilt-placement');
});
