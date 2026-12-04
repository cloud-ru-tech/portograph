import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { layout, parse } from '../../src/index.js';
import { resolve, restoreLayoutModel } from '../../src/internal.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { reversed } from '../../scripts/r3-lib.mjs';

vi.mock(import('../../src/resolve/index.js'), async importOriginal => {
  const actual = await importOriginal();
  return { ...actual, resolve: vi.fn(actual.resolve) };
});

const yaml = (name: string): string => readFileSync(new URL('../fixtures/row-wrap-review/' + name + '.yaml', import.meta.url), 'utf8');
const options = { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt };
const run = (source: string) => layout(parse(source), options);
const restore = (value: object) => restoreLayoutModel(JSON.stringify(value));
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted((value as Record<string, unknown>)[key])]));
}

it('keeps the keyed lift unit in its bands when its members are all in a child frame', async () => {
  const source = yaml('minimal-published-lift');
  const base = await run(source.replace('    lines: 3\n', ''));
  expect(base.groupLifts?.some(lift => lift.units.includes('lab') && lift.offset > 0)).toBe(true);
  const model = await run(source);
  expect(model.wrapRequests).toEqual([expect.objectContaining({ source: 'lab', cells: [], reason: 'ranks' })]);
  expect(model.groupLifts?.some(lift => lift.units.includes('lab') && lift.offset > 0) ?? false).toBe(false);
  expect([model.groups['nest#0']!.tier, model.groups['nest#1']!.tier]).toEqual([1, 2]);
});

it.each([1, 0])('early restore rejects the forged keyed lift when the stored band is %s', band => {
  const model = resolve(parse(yaml('early-lift-forgery')));
  expect(model.wrapRequests?.[0]).toMatchObject({ state: 'wrap' });
  model.groupLifts = [{ units: ['tray'], members: ['tray'], tiers: [1], from: [1], to: [0], offset: 1, side: 'left',
    straight: ['link-1'], reason: 'rose', sideEntry: ['link-1'] }];
  Object.assign(model.wrapRequests![0]!, { state: 'declined', reason: 'same-tier-link' });
  model.groups.tray!.tier = band;
  expect(() => restore(model)).toThrow(/lift.*keyed row/i);
});

it.each(['keyed', 'unkeyed'] as const)('restores early and frozen %s JSON after a recursive key sort', async key => {
  const original = yaml('sorted-map');
  const source = key === 'keyed' ? original : original.replace('    lines: 3\n', '');
  const doc = parse(source);
  const early = resolve(doc);
  const frozen = await run(source);
  for (const model of [early, frozen]) {
    expect(model.links.map(link => link.attachments!.to.node)).toEqual(['z', 'a']);
    const restored = restoreLayoutModel(JSON.stringify(sorted(model)));
    expect(restored.links).toEqual(model.links);
    expect(restored.wrapRequests).toEqual(model.wrapRequests);
    expect(restored.nodes).toEqual(model.nodes);
    expect(restored.groups).toEqual(model.groups);
    expect(restored.labels).toEqual(model.labels);
    expect(restored.labelBands).toEqual(model.labelBands);
    expect(restored.canvas).toEqual(model.canvas);
  }
});

it('early restore rejects an altered group band even when no lift was recorded', () => {
  const early = resolve(parse(yaml('early-lift-forgery')));
  early.groups.tray!.tier = 0;
  expect(() => restore(early)).toThrow(/group identity/i);
});

it('sorted early restore still rejects a changed group expansion attachment', () => {
  const early = resolve(parse(yaml('sorted-map')));
  early.links[0]!.attachments!.to.node = 'a';
  expect(() => restoreLayoutModel(JSON.stringify(sorted(early)))).toThrow(/resolved semantics/i);
});

it.each(['missing', 'duplicate', 'unexpected'] as const)('rejects a %s expanded link by its ID on early restore', kind => {
  const early = resolve(parse(yaml('sorted-map')));
  const first = early.links[0]!;
  if (kind === 'missing') early.links.shift();
  else if (kind === 'duplicate') early.links.push(first);
  else early.links[0] = { ...first, id: 'foreign' };
  const id = kind === 'unexpected' ? 'foreign' : first.id;
  expect(() => restore(early)).toThrow(new RegExp(kind + ' record ' + id, 'i'));
});

it('matches early expanded link records by ID when their array order changes', () => {
  const early = resolve(parse(yaml('sorted-map')));
  early.links.reverse();
  expect(restore(early).links).toEqual(early.links);
});

it('uses the authored ID when reversing nodes changes a layout link ID', () => {
  const eligible = yaml('r3-owner');
  expect(resolve(parse(eligible)).wrapRequests?.[0]?.state).toBe('wrap');
  const source = eligible.replace('tier: 0', 'tier: 1');
  for (const text of [source, reversed(source, 'nodes'), reversed(source, 'links')]) {
    const model = resolve(parse(text));
    expect(model.wrapRequests?.[0]).toMatchObject({ reason: 'same-tier-link', owners: [{ kind: 'link', id: 'plain' }, { kind: 'link', id: 'visible' }] });
  }
});

it('numbered ports keep the resolved end and the wrap request when nodes are reversed', () => {
  const source = yaml('r3-port').replace('  - - head.feed\n    - fern', '  - - head.feed#2\n    - fern')
    .replace('  - - head.feed\n    - jade', '  - - head.feed#1\n    - jade');
  const original = resolve(parse(source));
  const twin = resolve(parse(reversed(source, 'nodes')));
  expect(original.wrapRequests?.[0]).toMatchObject({ state: 'wrap' });
  expect(twin.wrapRequests).toEqual(original.wrapRequests);
});

it('implicit port allocation can change the resolved end and the wrap request', () => {
  // parse/link-order.ts:57 gives unnumbered named ports out in node-declaration order.
  const source = yaml('r3-port');
  const original = resolve(parse(source));
  const twin = resolve(parse(reversed(source, 'nodes')));
  expect(original.wrapRequests?.[0]).toMatchObject({ reason: 'end-face', owners: [{ kind: 'port', id: 'port:["head",false,"feed",1]' }] });
  expect(twin.wrapRequests?.[0]).toMatchObject({ state: 'wrap' });
});

it.each([
  ['case-7', 'group-link', 'link', 'north->rack[head->fern]'],
  ['case-9', 'same-tier-link', 'link', 'head->fern'],
] as const)('keeps stable owners for %s under node reversal', (name, reason, kind, id) => {
  const originalSource = yaml(name);
  const source = name === 'case-9' ? originalSource.replace('tier: 0', 'tier: 1') : originalSource;
  const original = resolve(parse(source));
  const twin = resolve(parse(reversed(source, 'nodes')));
  expect(original.wrapRequests?.[0]).toMatchObject({ reason, owners: expect.arrayContaining([{ kind, id }]) });
  expect(twin.wrapRequests).toEqual(original.wrapRequests);
});

it('a shared member port names every attached link after the port owner', () => {
  const source = yaml('shared-three');
  for (const text of [source, reversed(source, 'nodes'), reversed(source, 'links')]) {
    const model = resolve(parse(text));
    const owners = [{ kind: 'port', id: 'port:["a",false,"p",1]' },
      ...['u', 'v', 'w'].map(node => ({ kind: 'link', id: node + '->a:p' }))];
    expect(model.wrapRequests?.[0]).toMatchObject({ reason: 'shared-port', owners });
    expect(model.diagnostics.find(note => note.code === 'ROW_WRAP_DECLINED')?.owners).toEqual(owners);
  }
});

it('passes the width budget bit into lift eligibility, placement and replay', async () => {
  const spy = vi.mocked(resolve);
  spy.mockClear();
  const model = await run(yaml('lift-budget'));
  expect(model.wrapRequests?.[0]).toMatchObject({ requested: 'auto', state: 'one-line' });
  expect(spy.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(spy.mock.calls.map(([, opts]) => opts?.wraps?.budget)).toEqual(Array(spy.mock.calls.length).fill(true));
});
