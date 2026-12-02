import { readdirSync, readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { layout, parse, render, restoreFinalLayout, score, serializeLayoutModel } from '../../src/index.js';
import { restoreLayoutModel } from '../../src/layout/mutation.js';
import { orderedGroupIds, orderedNodeIds, type SavedLayout } from '../../src/model/model.js';
import type { LayoutModel } from '../../src/model/layout.js';
import { resolve } from '../../src/resolve/index.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const corpus = new URL('../../goldens/synthetic/', import.meta.url);
const options = { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt };
const read = (file: string) => parse(readFileSync(new URL(file, corpus), 'utf8'));

/** Treat objects as unordered and keep every array in the order the producer wrote it. */
const sortKeys = (json: string): string => JSON.stringify(JSON.parse(json), (_key, value: unknown) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, (value as Record<string, unknown>)[key]]))
    : value);

const witnesses = [
  ['group-link', 'a-saved-group-link-keeps-its-declaration-order.yaml'],
  ['bundle', 'a-saved-bundle-keeps-its-declaration-order.yaml'],
  ['canton', 'a-canton-group-frames-two-tiers.yaml'],
  ['ranked group', 'a-group-ranks-a-plain-chain.yaml'],
] as const;

describe.each(witnesses)('sorted save with a %s', (kind, file) => {
  let final: LayoutModel;
  beforeAll(async () => { final = await layout(read(file), options); });

  it('keeps the document order and resolved records at resolve', () => {
    const original = resolve(read(file));
    const restored = restoreLayoutModel(sortKeys(serializeLayoutModel(original)));
    expect(orderedGroupIds(restored.document)).toEqual(orderedGroupIds(original.document));
    expect(orderedNodeIds(restored.document)).toEqual(orderedNodeIds(original.document));
    expect(Object.keys(restored.document.frames ?? {})).toEqual(Object.keys(original.document.frames ?? {}));
    expect(resolve(restored.document)).toEqual(original);
  });

  it('keeps the score and SVG at the final stage', () => {
    if (kind === 'group-link') expect(final.groupLinks[0]?.groups).toEqual(['upper', 'tray']);
    if (kind === 'bundle') expect(final.bundles[0]?.nodes).toEqual(['z', 'a']);
    if (kind === 'canton') expect(final.frames?.filter(frame => frame.parent === 'west')).toHaveLength(2);
    if (kind === 'ranked group') expect(final.frames?.find(frame => frame.id === 'site')?.cells).toHaveLength(3);
    const restored = restoreFinalLayout(sortKeys(serializeLayoutModel(final)));
    expect(score(restored)).toEqual(score(final));
    expect(render(restored)).toBe(render(final));
  });

  it('still loads without the new record', () => {
    expect(restoreFinalLayout(JSON.stringify(final))).toEqual(final);
    const restored = restoreFinalLayout(sortKeys(JSON.stringify(final)));
    expect(restored.groupLinks).toEqual(final.groupLinks);
    expect(restored.bundles).toEqual(final.bundles);
    expect(restored.frames).toEqual(final.frames);
  });
});

it.each(witnesses.slice(0, 2))('uses the saved %s pair in an older resolve file', (_kind, file) => {
  const original = resolve(read(file));
  const restored = restoreLayoutModel(sortKeys(JSON.stringify(original)));
  const replayed = resolve(restored.document);
  expect(replayed.groupLinks).toEqual(original.groupLinks);
  expect(replayed.bundles).toEqual(original.bundles);
});

it('records nonalphabetic node declarations even when parse omits nodeOrder', () => {
  const document = read(witnesses[0][1]);
  const declared = ['z', 'a', 'b', 'y'];
  expect(document.nodeOrder).toBeUndefined();
  expect(Object.keys(document.nodes)).toEqual(declared);
  const saved = sortKeys(serializeLayoutModel(resolve(document)));
  const wire = JSON.parse(saved) as SavedLayout;
  expect(Object.keys(wire.document.nodes)).toEqual(['a', 'b', 'y', 'z']);
  expect(wire.declarationOrder?.nodes).toEqual(declared);
  expect(orderedNodeIds(restoreLayoutModel(saved).document)).toEqual(declared);
});

it.each(['legacy', 'current'] as const)('keeps the original pill ID when only one port ref is sorted in a %s save', kind => {
  const snapshot = new URL('../../goldens/m1-sip-edge.layout.json', import.meta.url);
  const saved = JSON.parse(readFileSync(snapshot, 'utf8')) as LayoutModel;
  saved.runtime = { stages: [] };
  const before = kind === 'legacy' ? JSON.stringify(saved) : serializeLayoutModel(saved);
  const original = restoreFinalLayout(before);
  const edited = JSON.parse(before) as SavedLayout;
  const port = edited.nodes['provider-1']!.ports[0]!;
  expect(Object.keys(port.ref)).toEqual(['node', 'name', 'ordinal']);
  port.ref = JSON.parse(sortKeys(JSON.stringify(port.ref))) as typeof port.ref;
  expect(Object.keys(port.ref)).toEqual(['name', 'node', 'ordinal']);
  const restored = restoreFinalLayout(JSON.stringify(edited));
  expect(restored.labels).toEqual(saved.labels);
  expect(score(restored)).toEqual(score(original));
  expect(render(restored)).toBe(render(original));
});

it.each([
  [['upper'], 'omits ID tray'],
  [['upper', 'tray', 'upper'], 'repeats ID upper'],
  [['upper', 'alien'], 'names an unexpected ID "alien"'],
] as const)('rejects the bad declaration order %j by ID', (groups, message) => {
  const model = resolve(read(witnesses[0][1]));
  const saved = JSON.parse(serializeLayoutModel(model)) as SavedLayout;
  saved.declarationOrder!.groups = [...groups];
  expect(() => restoreLayoutModel(JSON.stringify(saved))).toThrow(`declarationOrder.groups ${message}`);
});

it('keeps fixed peer ports in one rank when their reference keys are sorted', () => {
  const original = resolve(parse(`portograph: 2
groups: {upper: {tier: 0}, site: {tier: 1, shape: ranked}}
nodes:
  source: {group: upper}
  z: {group: site, ports: [{name: p, side: right}]}
  a: {group: site, ports: [{name: p, side: left}]}
links: [[source, z], [z.p, a.p]]`));
  expect(original.document.frames).toBeUndefined();
  const restored = restoreLayoutModel(sortKeys(serializeLayoutModel(original)));
  expect(resolve(restored.document)).toEqual(original);
});

it('restores a saved reservation for nested stems with sorted keys', async () => {
  const original = await layout(read('a-nested-tip-row-holds-no-allocated-row.yaml'), options);
  expect(original.stemDepths?.length).toBeGreaterThan(0);
  const restored = restoreFinalLayout(sortKeys(serializeLayoutModel(original)));
  expect(restored.stemDepths).toEqual(original.stemDepths);
  expect(render(restored)).toBe(render(original));
});

const files = readdirSync(corpus).filter(file => file.endsWith('.yaml') && file !== 'stage-inputs.yaml').sort();
// Cover the whole file list at a fixed stride. A full pass would run hundreds of extra layouts.
const SAMPLE_STRIDE = 19;
const sample = files.filter((_, index) => index % SAMPLE_STRIDE === 0);

it.each(sample)('restores a byte-equal SVG with sorted keys for %s', async file => {
  const original = await layout(read(file), options);
  const restored = restoreFinalLayout(sortKeys(serializeLayoutModel(original)));
  expect(render(restored)).toBe(render(original));
});
