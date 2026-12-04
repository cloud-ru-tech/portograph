import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { layout, parse, render, score, serializeLayoutModel, type LayoutModel } from '../../src/index.js';
import { restoreLayoutModel } from '../../src/layout/mutation.js';
import { resolve } from '../../src/resolve/index.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const review = (name: string) => readFileSync(new URL('../fixtures/row-wrap-auto-review/' + name + '.yaml', import.meta.url), 'utf8');
const golden = (name: string) => readFileSync(new URL('../../goldens/synthetic/' + name + '.yaml', import.meta.url), 'utf8');
const draw = (yaml: string) => layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
const clone = (model: LayoutModel) => JSON.parse(serializeLayoutModel(model)) as LayoutModel;
function sort(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sort);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, next]) => [key, sort(next)]));
}
const restore = (m: LayoutModel) => restoreLayoutModel(JSON.stringify(sort(m)));
const routed = 'an-auto-row-under-a-bar-keeps-its-drops';
const leaf = 'a-row-wraps-to-the-width-budget';

it('keeps the independent fit after a routed count refuses', async () => {
  const model = await draw(review('stem-auto'));
  expect(model.canvas!.width).toBeLessThanOrEqual(600);
  expect(model.rowWraps?.some(row => row.group === 'other')).toBe(true);
  expect(model.diagnostics.some(note => note.code === 'ROW_WRAP_AUTO_FIT_REFUSED')).toBe(false);
  expect(score(model).snapshot.counters.removedLinks).toBe(0);
  expect(render(restore(clone(model)))).toBe(render(model));
});

it('keeps an independent wrap when the one-line retry changes overlay order', async () => {
  const model = await draw(review('fallback-auto'));
  expect(model.canvas!.width).toBeCloseTo(601.508, 2);
  expect(model.groups.row!.rowOrder).toEqual(['c', 'b', 'a']);
  expect(model.rowWraps?.map(row => [row.group, row.lines])).toEqual([['leaf', 2]]);
  expect(render(restore(clone(model)))).toBe(render(model));
});

it('charges the canton feed span to every count before choosing a line', async () => {
  const model = await draw(review('canton-850-auto'));
  expect(model.canvas).toMatchObject({ width: 849.5, height: 770.5 });
  expect(model.rowWraps?.map(row => [row.group, row.lines])).toEqual([['leaf', 2]]);
  expect(render(restore(clone(model)))).toBe(render(model));
});

async function forgedThree(name: string, group: string) {
  const yaml = golden(name), honest = await draw(yaml);
  const bad = clone(await draw(yaml.replace('"lines": "auto"', '"lines": 3')));
  bad.document.groups[group]!.lines = 'auto';
  for (const copy of [bad, bad.freeze!]) {
    copy.wrapInput = structuredClone(honest.wrapInput!);
    copy.wrapRequests![0]!.requested = 'auto';
    copy.wrapInput.auto!.choices![0]!.lines = 3;
  }
  return { bad, honest, yaml };
}

it('rejects a widened routed probe in both frozen and resolve saves', async () => {
  const { bad, honest } = await forgedThree(routed, 'shelf');
  for (const copy of [bad, bad.freeze!]) {
    const probe = copy.wrapInput!.auto!.choices![0]!.probes[1]!;
    if (!('seats' in probe)) throw new Error('Expected the two-line seats');
    probe.seats.at(-1)!.x += 200;
  }
  const early = resolve(honest.document, { wraps: honest.wrapInput! });
  expect(restore(early).wrapRequests?.[0]).toMatchObject({ state: 'wrap', lines: 2 });
  // Set both copies only after obtaining the stage-1 control.
  early.wrapInput = structuredClone(bad.wrapInput!);
  const request = early.wrapRequests![0]!;
  if (request.state !== 'wrap') throw new Error('Expected a pending wrap');
  request.lines = 3;
  for (const layout of [bad, early]) expect(() => restore(layout)).toThrow(/probe|preflight/i);
});

it('rejects an invented title floor in a routed no-gain proof', async () => {
  const yaml = golden(routed), honest = await draw(yaml);
  const one = clone(await draw(yaml.replace('"lines": "auto"', '"lines": 1')));
  one.document.groups.shelf!.lines = 'auto';
  const input = structuredClone(honest.wrapInput!);
  const choice = input.auto!.choices![0]!;
  delete input.auto!.choices;
  choice.lines = 1;
  choice.inset.minWidth = 1_500;
  const text = 'shelf chooses one line at its allowance.';
  input.refused = [{ source: 'shelf', refusal: 'no-gain', text, proof: { kind: 'no-gain', choice } }];
  for (const copy of [one, one.freeze!]) {
    copy.wrapInput = structuredClone(input);
    copy.wrapRequests = [{ source: 'shelf', requested: 'auto', cells: ['shelf'], state: 'refused', refusal: 'no-gain', text }];
  }
  one.freeze!.wrapAutoBodies = [{ source: 'shelf', members: structuredClone(choice.members) }];
  expect(() => restore(one)).toThrow(/title|inset|preflight/i);
});

it('rejects an allowance the first band did not supply', async () => {
  const { bad, honest } = await forgedThree(leaf, 'leaf');
  for (const copy of [bad, bad.freeze!]) copy.wrapInput!.auto!.allowances!.leaf = 325;
  expect(() => restore(bad)).toThrow(/allowance|band/i);
  const early = resolve(honest.document, { wraps: honest.wrapInput! });
  early.wrapInput = structuredClone(bad.wrapInput!);
  early.wrapRequests = structuredClone(bad.wrapRequests!);
  expect(() => restore(early)).toThrow(/allowance|band/i);
});

it('rejects a stagger trial with a forged first-run fit', async () => {
  const model = await draw(review('eligible-stagger'));
  expect(model.canvas!.width).toBe(669.5);
  expect(model.staggerRows?.map(row => row.group)).toEqual(['legacy']);
  const bad = clone(model);
  for (const copy of [bad, bad.freeze!]) {
    copy.wrapInput!.auto!.fits = true;
    const request = copy.wrapRequests![0]!;
    if (request.state !== 'one-line') throw new Error('Expected the first-run request');
    request.why = 'fits';
  }
  expect(() => restore(bad)).toThrow(/fits|first run/i);
});
