import { fitWidthBudget } from '../../src/pipeline/width-budget.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { open, type Round } from '../../src/pipeline/round.js';
import { placeRowWraps } from '../../src/layout/placed-wrap.js';
import { WrapPlacementRefusal } from '../../src/layout/placement-refusal.js';
import { moveGroup } from '../../src/layout/skeleton-geometry.js';
import { rebuildNodeGeometry } from '../../src/layout/node-geometry.js';
import { openWrapRefusalTests } from '../../src/layout/read/lines.js';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { layout, parse } from '../../src/index.js';
import { resolve, restoreLayoutModel } from '../../src/internal.js';
import { placed, createAttempt } from '../layout/phase-two-fixture.js';
import { createEnv } from '../../src/pipeline/env.js';
import { firstState } from '../../src/pipeline/initial.js';
import { right } from '../../src/geometry/planar.js';

const fixture = (name: string) => readFileSync(new URL('../../goldens/synthetic/' + name + '.yaml', import.meta.url), 'utf8');
const twins = (name: string) => [fixture(name), fixture(name + '-reversed')];
const wide = 'a-wide-node-sets-the-pitch-of-its-period';
const three = 'a-row-of-three-nodes-with-lines-four-stands-in-three-lines';
const cases = [
  [wide, 2, [0, 0, 421.5], [0, 61.5], 561.5],
  ['a-six-unit-row-on-two-lines', 2, [0, 0, 121.5, 121.5, 543, 543], [0, 61.5], 683],
  ['a-six-unit-row-on-three-lines', 3, [0, 0, 0, 421.5, 421.5, 421.5], [0, 61.5, 123], 861.5],
  ['a-short-last-period-stands-at-the-start-of-its-lines', 4, [0, 0, 0, 0, 121.5], [0, 61.5, 123, 184.5], 261.5],
  [three, 3, [0, 0, 0], [0, 61.5, 123], 140],
] as const;

it.each(cases)('%s places the specified lines and box under reversal', async (name, lines, offsets, tops, width) => {
  for (const text of twins(name)) {
    const model = await placed(text);
    expect(model.rowWraps).toEqual([expect.objectContaining({ group: 'row', lines, offsets, tops, held: [], stems: [] })]);
    expect(model.groups.row!.bounds!.width).toBe(width);
    expect(restoreLayoutModel(JSON.stringify(model)).rowWraps).toEqual(model.rowWraps);
  }
});

it('a named side pill on an unlinked row clears the next unit of its line', async () => {
  for (const text of twins('a-named-side-pill-on-an-unlinked-row')) {
    const model = await placed(text);
    expect(model.rowWraps).toHaveLength(1);
    const [left, , next] = model.rowWraps![0]!.units.map(([node]) => model.nodes[node!]!);
    const pill = left!.ports.find(port => port.side === 'right')!.pill!;
    const facing = next!.ports.find(port => port.side === 'left')!.pill!;
    expect(right(pill.bounds)).toBeLessThan(facing.bounds.x);
  }
});

it('a routed self-link keeps a keyed row on one line and owns the decline', () => {
  for (const text of twins('a-routed-self-link-keeps-a-keyed-row-on-one-line')) {
    expect(resolve(parse(text)).wrapRequests).toEqual([
      expect.objectContaining({ state: 'declined', reason: 'link-inside',
        owners: [{ kind: 'link', id: 'a:near->a:far' }] }),
    ]);
  }
});

function restart(order: string[], testWrapRefusals: { group: string; at: number }[], testMaxReruns?: number) {
  const groups = Object.fromEntries(order.map(group => [group, { tier: group.charCodeAt(0) - 97, lines: 2, label: 'Neru ' + group }]));
  const nodes = Object.fromEntries(order.flatMap(group => [group + '1', group + '2'].map(node => [node, { group }])));
  return createEnv(parse(JSON.stringify({ portograph: 2, layout: { autoArrange: false, moveBeforeGrow: false }, groups, nodes })),
    { createElkAttempt: createAttempt, testWrapRefusals, ...(testMaxReruns === undefined ? {} : { testMaxReruns }) });
}

it.each([
  { hook: [{ group: 'a', at: 1 }], expected: ['refused', 'wrap', 'wrap'], probes: 1, wraps: 2 },
  { hook: ['a', 'b', 'c'].map(group => ({ group, at: 1 })), expected: ['refused', 'refused', 'refused'], probes: 1, wraps: 0 },
  { hook: ['a', 'b', 'c'].map((group, at) => ({ group, at: at + 1 })), expected: ['refused', 'refused', 'one-line'], probes: 2, wraps: 0 },
  { hook: [{ group: 'a', at: 1 }], max: 0, expected: ['one-line', 'one-line', 'one-line'], probes: 0, wraps: 0 },
])('keeps the first $probes refusals and places $wraps wraps on either declaration order', async ({ hook, max, expected, probes, wraps }) => {
  for (const order of [['a', 'b', 'c'], ['c', 'b', 'a']]) {
    const env = restart(order, hook, max);
    const close = openWrapRefusalTests(true);
    const result = await firstState(env).finally(close);
    const model = result.kept7e;
    expect(model.wrapRequests?.map(request => request.state)).toEqual(expected);
    expect(model.rowWraps?.length ?? 0).toBe(wraps);
    expect(env.wrapProbes).toBe(probes);
    expect(env.wrapStarts).toBe(probes);
    expect(env.placements - env.gateRuns - env.wrapProbes).toBe(1);
    expect(model.diagnostics.filter(note => note.code === 'ROW_WRAP_REFUSED')).toHaveLength(3 - wraps);
    if (expected.includes('one-line')) expect(model.diagnostics.some(note => note.message.includes('retries-spent'))).toBe(true);
  }
});

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted((value as Record<string, unknown>)[key])]));
}

it('restores both held copies of valid noncompact geometry with sorted JSON keys', async () => {
  const model = structuredClone(await placed(fixture(wide)));
  const node = model.nodes.c!, group = model.groups.row!;
  node.bounds!.x += 40;
  group.bounds!.width += 40;
  model.tierBands[0]!.bounds!.width += 40;
  model.canvas!.width += 40;
  rebuildNodeGeometry(model, ['c'], 'current');
  model.rowWraps![0]!.offsets[2] = 461.5;
  model.freeze!.rowWraps![0]!.offsets[2] = 461.5;
  const restored = restoreLayoutModel(JSON.stringify(sorted(model)));
  expect(restored.rowWraps?.[0]?.offsets).toEqual([0, 0, 461.5]);
});

it.each([
  ['swapped line', 3], ['moved unit', 3], ['offsets', 3], ['tops', 3],
  ['widths', 3], ['reserved widths', 5], ['heights', 3], ['reserved heights', 4],
  ['held', 8], ['stems', 8],
] as const)('rejects frozen %s by rule %s', async (kind, rule) => {
  const model = structuredClone(await placed(fixture(wide).replace('width: 400', 'width: 100')));
  const copies = [model.rowWraps![0]!, model.freeze!.rowWraps![0]!];
  const a = model.nodes.a!.bounds!, b = model.nodes.b!.bounds!, c = model.nodes.c!.bounds!;
  if (kind === 'swapped line') [a.y, b.y, c.y] = [b.y, a.y, b.y];
  if (kind === 'moved unit') c.x += 8;
  if (kind === 'widths' || kind === 'reserved widths') a.width = 130;
  if (kind === 'heights' || kind === 'reserved heights') a.height = 70;
  for (const wrap of copies) {
    if (kind === 'offsets') wrap.offsets[2]! += 5;
    if (kind === 'tops') wrap.tops[1]! += 5;
    if (kind === 'reserved widths') wrap.widths[0] = 130;
    if (kind === 'reserved heights') wrap.heights[0] = 70;
    if (kind === 'held') wrap.held.push({ node: 'a', side: 'top', x: [], ports: [] });
    if (kind === 'stems') wrap.stems.push({ node: 'a', side: 'top', port: 'a.p', link: 'not-a-link' });
  }
  expect(() => restoreLayoutModel(JSON.stringify(model))).toThrow(new RegExp('lost-lines.*rule ' + rule));
});

it.each(['bands', 'bar-slot', 'test', 'twice', 'unkeyed'] as const)('rejects a forged %s on a frozen wrapped row', async kind => {
  const model = structuredClone(await placed(fixture(three).replace('lines: 4', 'lines: 2').replace(/ {2}c:.*\n/, '')));
  const reason = kind === 'bar-slot' || kind === 'test' ? kind : 'bands';
  const refused = { source: kind === 'unkeyed' ? 'unknown' : 'row', refusal: reason, text: 'Neru refused' } as const;
  const input = { refused: kind === 'twice' ? [refused, refused] : [refused] };
  model.wrapInput = input;
  model.freeze!.wrapInput = input;
  const request = { source: 'row', requested: 2, cells: ['row'], state: 'refused', refusal: reason, text: refused.text } as const;
  model.wrapRequests = [{ ...request, cells: ['row'] }];
  model.freeze!.wrapRequests = model.wrapRequests;
  delete model.rowWraps;
  delete model.freeze!.rowWraps;
  Object.assign(model.nodes.a!.bounds!, { x: 0, y: 0 });
  Object.assign(model.nodes.b!.bounds!, { x: 0, y: 61.5 });
  expect(() => restoreLayoutModel(JSON.stringify(model))).toThrow(kind === 'bands' ? /one line/i : /wrapInput.*(row|unknown)/i);
});

it('rejects a placed wrap before stage 5 even for a selected request', async () => {
  const model = resolve(parse(fixture(wide)));
  model.rowWraps = (await placed(fixture(wide))).rowWraps!;
  expect(model.wrapRequests?.[0]?.state).toBe('wrap');
  expect(() => restoreLayoutModel(JSON.stringify(model))).toThrow(/Premature rowWraps/);
});

it('a real round trial that refuses a wrap does not change the baseline or its policy', async () => {
  const close = openWrapRefusalTests(true);
  try {
    const env = restart(['a', 'b', 'c'], [{ group: 'a', at: 1 }, { group: 'b', at: 3 }]);
    const baseline = await firstState(env), model = baseline.kept7e, policy = model.wrapInput;
    expect(model.rowWraps?.map(row => row.group)).toEqual(['b', 'c']);
    expect(policy?.refused?.map(entry => entry.source)).toEqual(['a']);
    const round: Round<void> = {
      id: 'turn', label: 'wrap refusal test', routed: false, children: [],
      budget: { protects: [], tie: 0, visits: 1, again: false, retries: [], reopens: false, floor: 0 },
      enabled: () => true, gain: () => [], skip: () => {}, tolerates: () => false,
      measure: async () => undefined, reserve: (_env, state) => state.kept, holdsAt7e: () => undefined,
      judge: () => undefined, commit: () => {}, refuse: () => {},
    };
    expect(await open(env, baseline, round, undefined)).toMatchObject({ at: 'place', error: { code: 'wrap' } });
    expect(baseline.kept7e).toBe(model);
    expect(env.wrapInput).toBe(policy);
    expect(env.wrapProbes).toBe(1);
    expect(env.wrapStarts).toBe(2);
  } finally { close(); }
});

it('a failing band refuses every selected wrap of the band in source order', async () => {
  for (const sorted of [true, false]) {
    const ids = sorted ? ['east', 'west'] : ['west', 'east'];
    const groups = Object.fromEntries([...ids.map(id => [id, { tier: 0, lines: 2 }]), ['flank', { align: 'left', of: 'east' }]]);
    const nodes = Object.fromEntries(ids.flatMap(group => [1, 2].map(n => [group + n, { group }])));
    const document = parse(JSON.stringify({ portograph: 2, layout: { autoArrange: false }, groups, nodes }));
    const model = structuredClone(await placed(document));
    delete model.rowWraps;
    const west = model.groups.west!;
    moveGroup(model, west, model.groups.east!.bounds!.x - west.bounds!.x, 0);
    // The existing flank prevents the band close-up. The two wrapped boxes now overlap.
    expect(() => placeRowWraps(model)).toThrow(expect.objectContaining({
      code: 'wrap', owners: [{ kind: 'group', id: 'east' }, { kind: 'group', id: 'west' }],
      refused: [
        expect.objectContaining({ source: 'east', refusal: 'bands', text: expect.stringContaining('Groups east and west overlap') }),
        expect.objectContaining({ source: 'west', refusal: 'bands', text: expect.stringContaining('Groups east and west overlap') }),
      ],
    }));
  }
});

it.each([false, true])('a width-budget stagger uses the baseline wrap policy, spent=%s', async spent => {
  const name = 'a-keyed-row-beside-a-legacy-stagger';
  const base = parse(fixture(name)
    .replace('groups:\n', 'groups:\n  altro: {tier: 2, lines: 2}\n')
    .replace('nodes:\n', 'nodes:\n  x1: {group: altro}\n  x2: {group: altro}\n'));
  const close = openWrapRefusalTests(true);
  try {
    let compared = 0;
    const result = await fitWidthBudget(base, {
      createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt,
      ...(spent ? { testMaxReruns: 0 } : { testWrapRefusals: [{ group: 'altro', at: 1 }] }),
    }, async (document, options, staggers) => {
      if (staggers === undefined) return layout(document, options);
      compared++;
      const env = createEnv(document, { ...options, testWrapRefusals: [{ group: 'wrap', at: 1 }] });
      if (spent) {
        expect(options.fixedWraps).toEqual({ spent: true });
        const trial = await firstState(env);
        expect(trial.kept7e.rowWraps).toBeUndefined();
        expect(trial.kept7e.wrapInput).toEqual({ spent: true });
        expect(env.wrapProbes).toBe(0);
        // Keep this test at the comparison seam. Its trial did not produce a routed drawing.
        throw new WrapPlacementRefusal([{ source: 'wrap', refusal: 'test', text: 'stop this test trial' }]);
      }
      expect(options.fixedWraps?.refused?.map(entry => entry.source)).toEqual(['altro']);
      try {
        await firstState(env);
      } catch (error) {
        expect(error).toMatchObject({ code: 'wrap', owners: [{ kind: 'group', id: 'wrap' }] });
        expect(env.wrapProbes).toBe(0);
        expect(env.wrapStarts).toBe(1);
        throw error;
      }
      throw new Error('test expected a wrap refusal at the trial');
    });
    expect(compared).toBe(1);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'ROW_STAGGER_REFUSED',
      message: expect.stringContaining(spent ? 'stop this test trial' : 'test refused the wrapped row wrap') }));
    if (spent) expect(result.wrapInput).toEqual({ spent: true });
    else expect(result.rowWraps?.map(row => row.group)).toEqual(['wrap']);
  } finally { close(); }
});
