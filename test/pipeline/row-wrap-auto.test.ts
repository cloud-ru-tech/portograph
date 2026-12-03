import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { layout, parse, render, score, serializeLayoutModel, type LayoutModel } from '../../src/index.js';
import { restoreLayoutModel } from '../../src/layout/mutation.js';
import { resolve } from '../../src/resolve/index.js';
import { orderedNodeIds } from '../../src/model/declaration-order.js';
import { pathBends } from '../../src/layout/objective.js';
import { chooseLines } from '../../src/layout/row-wrap.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { comparable, firstDifference, MEMBER_ORDER, reversed } from '../../scripts/r3-lib.mjs';

const read = (name: string): string => readFileSync(new URL('../../goldens/synthetic/' + name + '.yaml', import.meta.url), 'utf8');
const options = { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt };
const draw = (yaml: string) => layout(parse(yaml), options);
const twin = (name: string): [string, string] => [read(name), read(name + '-reversed')];
const widths = (model: LayoutModel) => model.rowWraps?.map(({ group, lines }) => [group, lines]) ?? [];
const reason = (model: LayoutModel) => model.wrapRequests?.[0];
const note = (model: LayoutModel, code: string) => model.diagnostics.find(item => item.code === code);
const target = 'a-row-wraps-to-the-width-budget';
const inside = 'a-sheet-inside-its-budget-is-not-wrapped';

function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, next]) => [key, sortedKeys(next)]));
}

it.each([
  [target, [['leaf', 2]]],
  ['two-auto-rows-of-one-tier-share-the-allowance', [['iris', 2], ['lotus', 2]]],
  ['two-tiers-each-take-their-own-allowance', [['iris', 3], ['lotus', 2]]],
] as const)('%s places the chosen lines within the canvas budget', async (name, counts) => {
  for (const yaml of twin(name)) {
    const model = await draw(yaml);
    expect(widths(model)).toEqual(counts);
    expect(model.canvas!.width).toBeLessThanOrEqual(parse(yaml).layout!.maxWidth!);
    expect(note(model, 'WIDTH_BUDGET_UNMET')).toBeUndefined();
    expect(model.staggerRows).toBeUndefined();
  }
});

it('marks only a published first run that fits', async () => {
  for (const yaml of twin(inside)) {
    const model = await draw(yaml);
    expect(widths(model)).toEqual([]);
    expect(reason(model)).toMatchObject({ state: 'one-line', why: 'fits' });
    const early = resolve(parse(yaml), { wraps: { budget: true } });
    expect(reason(early)).not.toMatchObject({ why: 'fits' });
    const forged = structuredClone(early);
    forged.wrapRequests = structuredClone(model.wrapRequests!);
    expect(() => restoreLayoutModel(JSON.stringify(sortedKeys(forged)))).toThrow(/wrap/i);
  }
});

it('gives a canton member its cell allowance and counts the frame margins once', async () => {
  for (const yaml of twin('an-auto-canton-member-keeps-its-frame')) {
    const model = await draw(yaml);
    expect(widths(model)).toEqual([['left#0', 2]]);
    expect(model.wrapInput?.auto?.allowances).toEqual({ left: 495 });
    expect(model.canvas!.width).toBe(566.5);
    expect(model.frames?.find(frame => frame.id === 'zone')?.box.width).toBe(541.5);
    const explicit = await draw(yaml.replace('lines: auto', 'lines: 2'));
    expect(render(model)).toBe(render(explicit));
    const saved = serializeLayoutModel(model);
    expect(render(restoreLayoutModel(JSON.stringify(sortedKeys(JSON.parse(saved)))))).toBe(render(model));
  }
});

it.each(['a-budget-that-no-count-meets-is-unmet', 'an-auto-row-stops-at-the-first-plateau'])(
  '%s takes three lines and names the actual width', async name => {
    for (const yaml of twin(name)) {
      const model = await draw(yaml);
      expect(widths(model)).toEqual([['leaf', 3]]);
      expect(note(model, 'WIDTH_BUDGET_UNMET')?.message).toContain(model.canvas!.width.toFixed(2));
    }
  });

it('keeps one line without a budget and names that limit', async () => {
  for (const yaml of twin('a-wrapped-row-with-no-budget-keeps-one-line')) {
    const model = await draw(yaml);
    expect(reason(model)).toMatchObject({ state: 'one-line', why: 'no-budget' });
    expect(note(model, 'ROW_WRAP_NO_BUDGET')?.owners).toEqual([{ kind: 'group', id: 'leaf' }]);
  }
});

it.each(['an-auto-fit-keeps-the-one-line-first-run', 'a-wide-unkeyed-band-keeps-the-one-line-first-run'])(
  '%s keeps the earlier publication at a width tie', async name => {
    for (const yaml of twin(name)) {
      const model = await draw(yaml);
      const baseline = await draw(yaml.replaceAll('"lines": "auto"', '"lines": 1'));
      expect(widths(model)).toEqual([]);
      expect(reason(model)).not.toMatchObject({ why: 'fits' });
      expect(model.canvas).toEqual(baseline.canvas);
      expect(note(model, 'WIDTH_BUDGET_UNMET')?.message).toContain(model.canvas!.width.toFixed(2));
    }
  });

it('keeps the growth winner and its budget record', async () => {
  for (const yaml of twin('the-growth-choice-keeps-its-own-auto-counts')) {
    const on = await draw(yaml.replace('{"autoArrange":', '{"moveBeforeGrow": true, "autoArrange":'));
    const model = await draw(yaml);
    expect(reason(on)).toMatchObject({ why: 'fits' });
    expect(model.moveBeforeGrowRun?.effective).toBe('off');
    expect(model.canvas!.width).toBeGreaterThan(on.canvas!.width);
    expect(reason(model)).not.toMatchObject({ why: 'fits' });
    expect(note(model, 'WIDTH_BUDGET_UNMET')).toBeDefined();
  }
});

it('keeps a no-gain row and its bus while another row wraps', async () => {
  for (const yaml of twin('an-auto-row-that-chooses-one-line-keeps-its-mesh-bus')) {
    const model = await draw(yaml);
    expect(widths(model)).toEqual([['leaf', 3]]);
    expect(model.wrapRequests?.find(item => item.source === 'sync')).toMatchObject({ state: 'refused', refusal: 'no-gain' });
    expect(model.meshBuses).toHaveLength(1);
    expect(note(model, 'ROW_WRAP_REFUSED')?.owners).toContainEqual({ kind: 'group', id: 'sync' });
    const saved = JSON.parse(serializeLayoutModel(model)) as LayoutModel;
    expect(render(restoreLayoutModel(JSON.stringify(sortedKeys(saved))))).toBe(render(model));
    // Keep the result of the pay rule and both stored copies, but falsify
    // a candidate's span. The column geometry must still reject the claim.
    for (const input of [saved.wrapInput, saved.freeze?.wrapInput]) {
      const refusal = input?.refused?.find(entry => entry.source === 'sync')!.proof;
      if (refusal?.kind !== 'no-gain') throw new Error('Missing no-gain proof');
      const probe = refusal.choice.probes.find(item => item.lines === 2)!;
      if (!('seats' in probe)) throw new Error('Count 2 has no geometry');
      probe.seats.at(-1)!.x += 10;
    }
    expect(() => restoreLayoutModel(JSON.stringify(sortedKeys(saved)))).toThrow(/column bounds/);
  }
});

it('names the 72-unit bound and does not wrap row 73', async () => {
  for (const yaml of twin('an-auto-wrap-does-not-search-a-row-above-the-unit-cap')) {
    const model = await draw(yaml);
    expect(widths(model)).toEqual([]);
    expect(note(model, 'ROW_WRAP_AUTO_SIZE_CAPPED')).toMatchObject({
      message: expect.stringMatching(/73.*72/), owners: [{ kind: 'group', id: 'leaf' }],
    });
  }
});

it('restores a sorted save and rejects a conflicting count', async () => {
  const model = await draw(read(target));
  expect(widths(model)).toEqual([['leaf', 2]]);
  const save = JSON.parse(serializeLayoutModel(model)) as LayoutModel;
  const loaded = restoreLayoutModel(JSON.stringify(sortedKeys(save)));
  expect(render(loaded)).toBe(render(model));
  expect(score(loaded).snapshot).toEqual(score(model).snapshot);
  save.rowWraps![0]!.lines++;
  save.freeze!.rowWraps![0]!.lines++;
  expect(() => restoreLayoutModel(JSON.stringify(sortedKeys(save)))).toThrow(/line count/);
});

it('skips a refused count in the width scan and in the pay rule', () => {
  const boxes = [undefined, { width: 700, height: 100 }, undefined,
    { width: 375, height: 240 }, { width: 370, height: 300 }] as const;
  expect(chooseLines(boxes, 400)).toBe(3);
  expect(chooseLines(boxes, 200)).toBe(3);
});

it('keeps the resolved overlay attachments and width when links are reversed', async () => {
  const yaml = read('an-auto-row-that-chooses-one-line-keeps-its-mesh-bus');
  const model = await draw(yaml), other = await draw(reversed(yaml, 'links'));
  expect(widths(model)).toEqual([['leaf', 3]]);
  expect(comparable({ serializeLayoutModel }, other)).toEqual(comparable({ serializeLayoutModel }, model));
});

it('matches the explicit control of each tied row order and keeps link reversal equal', async () => {
  const [yaml, both] = twin('an-auto-row-under-a-bar-keeps-its-drops');
  const first = await draw(yaml);
  expect(widths(first)).toEqual([['shelf', 2]]);
  expect(first.rowWraps?.[0]?.stems).toHaveLength(2);
  expect(first.links.every(link => !link.removed && pathBends(link) === 0)).toBe(true);
  const attachments = (model: LayoutModel) => model.links.map(link => JSON.stringify(link.attachments)).sort();
  for (const variant of [yaml, both, reversed(yaml, 'nodes'), reversed(yaml, 'links')]) {
    const model = await draw(variant);
    expect(attachments(model)).toEqual(attachments(first));
    const explicit = await draw(variant.replace('"lines": "auto"', '"lines": 2'));
    expect(widths(model)).toEqual(widths(explicit));
    expect(render(model)).toBe(render(explicit));
  }
  const linksReversed = await draw(reversed(yaml, 'links'));
  expect(firstDifference(comparable({ serializeLayoutModel }, linksReversed), comparable({ serializeLayoutModel }, first))).toBeUndefined();
});

it('keeps the same geometry when the node map reverses with explicit declaration order', async () => {
  const yaml = read('an-auto-row-under-a-bar-keeps-its-drops');
  const original = parse(yaml);
  const reversedMap = { ...original, nodes: Object.fromEntries(Object.entries(original.nodes).reverse()), nodeOrder: orderedNodeIds(original) };
  expect(Object.keys(reversedMap.nodes)).toEqual(Object.keys(original.nodes).reverse());
  const first = await layout(original, options), reversedNodes = await layout(reversedMap, options);
  expect(widths(first)).toEqual([['shelf', 2]]);
  expect(firstDifference(comparable({ serializeLayoutModel }, reversedNodes), comparable({ serializeLayoutModel }, first), MEMBER_ORDER)).toBeUndefined();
});
