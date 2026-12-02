import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { layout, parse } from '../../src/index.js';
import type { Diagnostic, LayoutModel } from '../../src/model/layout.js';
import { restoreLayoutModel, withLayoutMutation } from '../../src/internal.js';
import { rebuildNodeGeometry } from '../../src/layout/node-geometry.js';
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
const shiftMember = (model: LayoutModel): void => {
  model.nodes.c!.bounds!.y += 35;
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

it('republishes the live command’s test refusal but not a different saved refusal', async () => {
  const model = await layout(parse(vertical), { ...options, testWrapRefusals: [{ at: 1, group: 'shelf' }] });
  const restore = (input: LayoutModel, source: LayoutModel): LayoutModel => restoreLayoutModel(JSON.stringify(sorted(input)), source);
  expect(model.wrapInput?.refused?.[0]).toMatchObject({ refusal: 'test', source: 'shelf' });
  expect(restore(model, model).wrapInput).toEqual(model.wrapInput);
  expect(() => restore(model, structuredClone(model))).toThrow(/wrapInput.*test/i);
  const draft = structuredClone(model);
  draft.wrapInput!.refused![0]!.text = 'a different refusal';
  expect(() => restore(draft, model)).toThrow(/wrapInput.*test/i);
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
