import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { layout, parse } from '../../src/index.js';
import type { LayoutModel } from '../../src/index.js';
import { resolve, restoreLayoutModel, sidesOne, sizeNodes, skeleton, sidesTwo } from '../../src/internal.js';
import { columnCandidates } from '../../src/layout/column-arrangement.js';
import { floatComponents } from '../../src/layout/lift.js';
import { dropsBothWays, plainHubEnds, wrapUnits } from '../../src/resolve/wrap-requests.js';
import { createEnv } from '../../src/pipeline/env.js';
import { fitWidthBudget } from '../../src/pipeline/width-budget.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const fixture = (name: string): string => readFileSync(new URL('../../goldens/synthetic/' + name + '.yaml', import.meta.url), 'utf8');
const twins = (name: string): string[] => [fixture(name), fixture(name + '-reversed')];
const unkey = (yaml: string): string => yaml.replace(/, lines: \d+/, '');
const options = { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt };
const ranked = 'a-ranked-group-with-two-ranks-keeps-one-line';
const eligible = 'an-unlinked-row-keeps-one-line';
const triangle = 'an-overlay-triangle-keeps-its-mesh-bus';
const budget = 'an-auto-wrap-with-a-budget';
const noBudget = 'an-auto-wrap-without-a-budget';
const fan = 'a-group-with-lines-one-does-not-stagger';

const row = { kind: 'group', id: 'row' };
const link = (id: string) => ({ kind: 'link', id });
const port = (node: string) => ({ kind: 'port', id: 'port:["' + node + '",false,"feed",1]' });
const declined = (reason: string, owners: object[], cells = ['row'], requested: number | 'auto' = 2) =>
  ({ source: 'row', requested, cells, state: 'declined', reason, owners });
const line = (why: string, requested: number | 'auto') => ({ source: 'row', requested, cells: ['row'], state: 'one-line', why });

const cases = [
  [ranked, declined('ranks', [row], ['row#0', 'row#1'])],
  ['an-empty-keyed-group', declined('one-unit', [row])],
  ['a-keyed-group-of-one-node', declined('one-unit', [row])],
  ['a-keyed-parent-with-one-rank-and-a-child', declined('ranks', [row])],
  ['a-wrap-with-a-link-between-units', declined('link-inside', [link('a->b')])],
  ['a-wrap-with-a-level-routed-end', declined('same-tier-link', [link('h->a')])],
  ['a-wrap-with-a-fixed-end-on-the-wrong-face', declined('end-face', [port('a'), port('h')])],
  ['a-wrap-with-a-shared-port', declined('shared-port', [port('h'), link('h:feed->a'), link('h:feed->b')])],
  ['a-wrap-with-a-group-link', declined('group-link', [link('h->a'), link('h->b'), link('j->a'), link('j->b')])],
  ['a-wrap-with-overlay-over-bodies-off', declined('overlay-option-off', [link('a->b')])],
  ['a-wrap-with-an-external-bundle', declined('unbuilt-bundle', [{ kind: 'bundle', id: 'bundle:["a->z","a->z@2"]' }])],
  ['a-wrap-with-a-link-label', declined('unbuilt-label', [link('h->a')])],
  ['a-wrap-in-a-canton', declined('unbuilt-canton', [row], ['row#0'])],
  [budget, declined('unbuilt-auto', [row], ['row'], 'auto')],
  [triangle, declined('unbuilt-overlay', [link('a->b'), link('a->c'), link('b->c')])],
  ['a-wrap-with-a-routed-end', declined('unbuilt-routed-end', [link('h->a')])],
  [eligible, declined('unbuilt-placement', [row])],
  ['a-wrap-with-two-decline-reasons', declined('link-inside', [link('a->b@2')])],
] as const;

it.each(cases)('%s keeps the first reason and its owners under declaration reversal', (name, request) => {
  for (const yaml of twins(name)) {
    const source = parse(yaml);
    const model = resolve(source, source.layout?.maxWidth === undefined ? {} : { wraps: { budget: true } });
    expect(model).toHaveProperty('wrapRequests', [request]);
    expect(model).not.toHaveProperty('rowWraps');
    const notes = model.diagnostics.filter(note => note.code.startsWith('ROW_WRAP_'));
    expect(notes).toEqual([expect.objectContaining({ code: 'ROW_WRAP_DECLINED', severity: 'warning', owners: request.owners })]);
    expect(notes[0]!.message).toContain(request.reason);
    if (name === triangle) {
      expect(model.meshBuses).toHaveLength(1);
      expect(model.links.map(item => item.meshBus)).toEqual(Array(3).fill(model.meshBuses![0]!.id));
    }
    if (name === ranked) {
      expect(model.document.frames!.row).toHaveProperty('lines', 2);
      expect(model.document.groups['row#0']).not.toHaveProperty('lines');
    }
    expect(restoreLayoutModel(JSON.stringify(model))).toHaveProperty('wrapRequests', [request]);
  }
});

async function beforeFive(yaml: string): Promise<LayoutModel> {
  const model = sizeNodes(sidesOne(resolve(parse(yaml))));
  await skeleton(model, { createAttempt });
  return model;
}
const restored = (model: LayoutModel): LayoutModel => restoreLayoutModel(JSON.stringify(model));

it('a group with lines one does not stagger under a budget', async () => {
  for (const yaml of twins(fan)) {
    const plain = await layout(parse(unkey(yaml)), options);
    expect(plain.staggerRows?.map(item => item.group)).toEqual(['row']);
    const keyed = await layout(parse(yaml), options);
    expect(keyed).toHaveProperty('wrapRequests', [line('key', 1)]);
    expect(keyed.staggerRows).toBeUndefined();
    expect(keyed.diagnostics.filter(note => note.code.startsWith('ROW_WRAP_'))).toEqual([]);
  }
});

it('a keyed row is no column beside its flank', async () => {
  for (const yaml of twins('a-keyed-row-is-no-column')) {
    const plain = sidesTwo(await beforeFive(unkey(yaml)));
    expect(plain.groupArrangements?.row?.chosen).toBe('column');
    const keyed = sidesTwo(await beforeFive(yaml));
    expect(columnCandidates(keyed).reasons.get('row')).toBe('the author set the lines');
    expect(keyed.groupArrangements?.row?.chosen).not.toBe('column');
  }
});

it('a keyed row keeps its float component in its bands', async () => {
  for (const yaml of twins('a-keyed-row-does-not-rise')) {
    const plain = await layout(parse(unkey(yaml)), options);
    expect(plain.groups.lab?.tier).toBe(0);
    const document = parse(yaml);
    expect(floatComponents(resolve(document))).toContainEqual(expect.objectContaining({ units: ['lab', 'lab-floor'], scope: 'a keyed row' }));
    expect((await layout(document, options)).groups.lab?.tier).toBe(1);
  }
});

it('auto without a budget stays on one line through the command and both restores', async () => {
  for (const yaml of twins(noBudget)) {
    const early = restored(await beforeFive(yaml));
    const frozen = restored(await layout(parse(yaml), options));
    for (const model of [early, frozen]) {
      expect(model).not.toHaveProperty('wrapInput');
      expect(model).toHaveProperty('wrapRequests', [line('no-budget', 'auto')]);
      expect(model.diagnostics).toContainEqual(expect.objectContaining({ code: 'ROW_WRAP_NO_BUDGET', severity: 'info', owners: [row] }));
    }
  }
});

it('the width driver records its budget through both restores', async () => {
  for (const yaml of twins(budget)) {
    const result = await fitWidthBudget(parse(yaml), options, async (document, runOptions) => {
      expect(document.layout?.maxWidth).toBeUndefined();
      expect(runOptions).toHaveProperty('wrapBudget', true);
      const early = resolve(document, { wraps: createEnv(document, runOptions).wrapInput! });
      expect(restored(early)).toHaveProperty('wrapRequests', [declined('unbuilt-auto', [row], ['row'], 'auto')]);
      return layout(document, runOptions);
    });
    expect(restored(result)).toHaveProperty('wrapInput', { budget: true });
    expect(result).toHaveProperty('wrapRequests', [declined('unbuilt-auto', [row], ['row'], 'auto')]);
  }
});

it('the width driver passes the budget bit to its stagger trial and keeps it on publication', async () => {
  for (const yaml of twins(fan)) {
    const document = parse(unkey(yaml)
      .replace('groups:\n', 'groups:\n  spare: { tier: 2, lines: auto }\n')
      .replace('nodes:\n', 'nodes:\n  x: { group: spare }\n  y: { group: spare }\n'));
    const trialGroups: string[] = [];
    const result = await fitWidthBudget(document, options, async (input, runOptions, staggers) => {
      expect(input.layout?.maxWidth).toBeUndefined();
      expect(runOptions).toHaveProperty('wrapBudget', true);
      trialGroups.push(...(staggers ?? []).map(item => item.group));
      const early = resolve(input, { wraps: createEnv(input, runOptions).wrapInput! });
      const actual = await layout(input, runOptions);
      for (const stage of [early, actual]) {
        expect(restored(stage)).toHaveProperty('wrapRequests', [expect.objectContaining({ source: 'spare', reason: 'unbuilt-auto' })]);
      }
      return actual;
    });
    expect(trialGroups).toEqual(['row']);
    expect(restored(result)).toHaveProperty('wrapInput', { budget: true });
    const staggered = await layout(document, options);
    expect(staggered.staggerRows?.map(item => item.group)).toEqual(['row']);
    expect(restored(staggered).wrapInput).toEqual({ budget: true });
    expect(staggered.wrapRequests).toEqual([expect.objectContaining({ source: 'spare', reason: 'unbuilt-auto' })]);
  }
});

it('an unkeyed sheet has no wrap input on its last run even with a width budget', async () => {
  for (const yaml of twins(budget)) {
    const model = await layout(parse(yaml.replace(', lines: auto', '')), { ...options, testMaxReruns: 0 });
    for (const field of ['wrapInput', 'wrapRequests', 'rowWraps']) {
      expect(model).not.toHaveProperty(field);
      expect(model.freeze).not.toHaveProperty(field);
    }
  }
});

it.each(['early', 'frozen'] as const)('%s restore checks requests against the document', async stage => {
  const place = stage === 'early' ? beforeFive : (yaml: string) => layout(parse(yaml), options);
  for (const yaml of twins(eligible)) {
    const original = await place(yaml);
    const check = (changed: object, failure: RegExp): void => {
      const copy = { ...original, ...changed };
      if (original.freeze !== undefined) copy.freeze = { ...original.freeze, ...changed };
      expect(() => restoreLayoutModel(JSON.stringify(copy))).toThrow(failure);
    };
    check({ wrapRequests: undefined }, /wrap requests/i);
    check({ wrapRequests: [{ ...line('key', 1), source: 'upper', cells: ['upper'] }] }, /wrap requests/i);
    check({ wrapRequests: [declined('ranks', [row])] }, /wrap requests/i);
    check({ wrapRequests: [declined('unbuilt-overlay', [row])] }, /wrap requests/i);
    check({ wrapInput: { refused: [{ source: 'upper', refusal: 'bands', text: 'Fixture refusal' }] } }, /wrapInput.*upper/i);
    check({ wrapInput: { refused: [{ source: 'row', refusal: 'bands', text: 'Fixture refusal' }] },
      wrapRequests: [{ source: 'row', requested: 2, cells: ['row'], state: 'refused', refusal: 'bands', text: 'Fixture refusal' }] }, /wrapInput.*row/i);
    check({ wrapInput: { budget: true }, wrapRequests: [declined('unbuilt-auto', [row])] }, /wrapInput.*budget/i);
    check({ rowWraps: [] }, /rowWraps/i);
  }
  for (const yaml of twins(ranked)) {
    expect(restored(await place(yaml))).toHaveProperty('wrapRequests', [declined('ranks', [row], ['row#0', 'row#1'])]);
  }
  for (const yaml of twins('a-wrap-with-a-fixed-end-on-the-wrong-face')) {
    expect(restored(await place(yaml))).toHaveProperty('wrapRequests', [declined('end-face', [port('a'), port('h')])]);
  }
});

it('early restore checks the resolved attachment, mesh bus and port identity', () => {
  const model = resolve(parse(fixture('a-wrap-with-a-routed-end')));
  model.links[0]!.attachments!.to.node = 'b';
  expect(() => restored(model)).toThrow(/resolved semantics/i);

  const plain = resolve(parse(fixture(eligible)));
  plain.meshBuses = resolve(parse(fixture(triangle))).meshBuses!;
  expect(() => restored(plain)).toThrow(/resolved semantics/i);

  const portModel = resolve(parse(fixture('a-wrap-with-a-fixed-end-on-the-wrong-face')));
  portModel.nodes.a!.ports[0]!.ref.ordinal += 1;
  expect(() => restored(portModel)).toThrow(/port identity/i);
});

it('frozen restore refuses two members on separate lines at the same x', async () => {
  const model = JSON.parse(JSON.stringify(sidesTwo(await beforeFive(fixture(eligible))))) as LayoutModel;
  Object.assign(model.nodes.a!.bounds!, { x: 0, y: 0 });
  Object.assign(model.nodes.b!.bounds!, { x: 0, y: 61.5 });
  expect(() => restored(model)).toThrow(/one line/i);
});

it('tests the plain-hub and both-ways predicates while routed-end takes precedence', () => {
  for (const yaml of twins('a-wrap-with-a-routed-end')) {
    const model = resolve(parse(yaml));
    const routed = model.links[0]!;
    const { from: far, to: own } = routed.attachments!;
    const up = { link: routed, own, far, way: 'up' } as const;
    expect(plainHubEnds(model, [up])).toEqual([]);
    model.document.groups.upper!.shape = 'row';
    expect(plainHubEnds(model, [up])).toEqual([up]);

    const down = { ...up, way: 'down' } as const;
    expect(dropsBothWays([up])).toBe(false);
    expect(dropsBothWays([up, down])).toBe(true);
    expect(dropsBothWays([up, { ...down, link: { ...routed, layer: 'overlay' } }])).toBe(false);
    expect(plainHubEnds(model, [{ ...up, way: 'level' }])).toEqual([]);
    expect(wrapUnits(model, model.groups.row!)).toEqual([['a'], ['b']]);
  }
});

it('sorts requests by source, with a different declaration order on each run', () => {
  const yaml = fixture(eligible).replace('upper: { tier: 0 }', 'upper: { tier: 0, lines: 1 }');
  for (const input of [yaml, fixture(eligible + '-reversed').replace('upper: { tier: 0 }', 'upper: { tier: 0, lines: 1 }')]) {
    expect(resolve(parse(input)).wrapRequests?.map(request => request.source)).toEqual(['row', 'upper']);
  }
});

it('the freeze records its own copies of the input and requests', async () => {
  const model = await layout(parse(fixture(budget)), options);
  expect(model.freeze!.wrapInput).toEqual(model.wrapInput);
  expect(model.freeze!.wrapRequests).toEqual(model.wrapRequests);
  expect(model.freeze!.wrapInput).not.toBe(model.wrapInput);
  expect(model.freeze!.wrapRequests).not.toBe(model.wrapRequests);
  const copy = JSON.parse(JSON.stringify(model)) as LayoutModel;
  delete copy.freeze!.wrapInput;
  expect(() => restored(copy)).toThrow(/frozen wrap input/i);
  copy.freeze!.wrapInput = { budget: true };
  delete copy.freeze!.wrapRequests;
  expect(() => restored(copy)).toThrow(/frozen wrap requests/i);
});
