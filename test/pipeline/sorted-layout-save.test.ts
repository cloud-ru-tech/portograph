import { readdirSync, readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { layout, parse, render, restoreFinalLayout, score, serializeLayoutModel } from '../../src/index.js';
import { bands, bars, bundles, centre, flanks, lanes, linkLabels, route, rows, sidesOne, sidesTwo, sizeNodes, skeleton } from '../../src/internal.js';
import { restoreLayoutModel } from '../../src/layout/mutation.js';
import { createLayoutModel, orderedGroupIds, orderedNodeIds, type SavedLayout } from '../../src/model/model.js';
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

it.each([
  ['group', 'groups', witnesses[1][1], /declarationOrder\.groups.*upper.*tray/],
  ['frame', 'frames', witnesses[2][1], /declarationOrder\.frames.*west/],
  ['node', 'nodes', witnesses[1][1], /declarationOrder\.nodes.*z.*b/],
] as const)('refuses an edited %s permutation in a final save', async (_kind, field, file, message) => {
  const model = await layout(read(file), options);
  const saved = JSON.parse(serializeLayoutModel(model)) as SavedLayout;
  saved.declarationOrder![field].reverse();
  expect(() => restoreFinalLayout(sortKeys(JSON.stringify(saved)))).toThrow(message);
});

it('checks a group permutation even before resolve and without titles', () => {
  const original = createLayoutModel(parse(`portograph: 2
groups: {z: {tier: 0, label: ''}, a: {tier: 1, label: ''}}
nodes: {}
links: []`));
  const saved = JSON.parse(serializeLayoutModel(original)) as SavedLayout;
  saved.declarationOrder!.groups.reverse();
  expect(() => restoreLayoutModel(sortKeys(JSON.stringify(saved)))).toThrow(/declarationOrder\.groups.*z.*a/);
});

it('uses the document order when a caller resolves the saved document alone', () => {
  const original = resolve(read(witnesses[1][1]));
  const saved = JSON.parse(sortKeys(serializeLayoutModel(original))) as SavedLayout;
  expect(resolve(saved.document)).toEqual(original);
});

it.each([
  ['ranked group-link', `portograph: 2
groups: {up: {tier: 0}, west: {tier: 1}, east: {tier: 2, shape: row}}
nodes: {p: {group: up}, z: {group: west}, a: {group: west}, q: {group: east}, s: {group: east}}
links: [[p,z],[z,a],[west,east,{class: flow, route: group-link}]]`],
  ['mesh bus', `portograph: 2
groups: {g: {tier: 0}, h: {tier: 0}}
nodes: {z: {group: g}, a: {group: h}, b: {group: g}}
links: [[z,a,{class: sync}],[z,b,{class: sync}],[a,b,{class: sync}]]`],
] as const)('reads declaration order from a legacy %s', (kind, yaml) => {
  const original = resolve(parse(yaml));
  if (kind === 'mesh bus') expect(original.meshBuses?.[0]?.nodes).toEqual(['z', 'a', 'b']);
  else expect(original.links.filter(link => link.groupLink).map(link => link.attachments?.from.node)).toEqual(['z', 'z', 'a', 'a']);
  const restored = restoreLayoutModel(sortKeys(JSON.stringify(original)));
  const replayed = resolve(restored.document);
  expect(replayed.links).toEqual(original.links);
  expect(replayed.meshBuses).toEqual(original.meshBuses);
});

it('reads legacy member order before resolve', () => {
  const normalised = createLayoutModel(parse(`portograph: 2
groups: {g: {tier: 0, shape: row}}
nodes: {z: {group: g}, a: {group: g}}
links: [[z,a],[z,a]]`));
  const restored = restoreLayoutModel(sortKeys(JSON.stringify(normalised)));
  expect(orderedNodeIds(restored.document)).toEqual(['z', 'a']);
  expect(resolve(restored.document).bundles[0]?.nodes).toEqual(['z', 'a']);
});

it('keeps the legacy final group paint order from the saved title bands', async () => {
  const model = await layout(read(witnesses[1][1]), options);
  expect(model.labelBands.map(band => band.group)).toEqual(['upper', 'tray']);
  const restored = restoreFinalLayout(sortKeys(JSON.stringify(model)));
  expect(render(restored)).toBe(render(model));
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
  delete saved.declarationOrder;
  saved.document.savedOrder!.groups = [...groups];
  expect(() => restoreLayoutModel(JSON.stringify(saved))).toThrow(`document.savedOrder.groups ${message}`);
  delete saved.document.savedOrder;
  saved.document.groupOrder = [...groups];
  expect(() => restoreLayoutModel(JSON.stringify(saved))).toThrow(`document.groupOrder ${message}`);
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

// The frame and its child sort in the opposite order from their declarations.
const nested = () => parse(readFileSync(new URL('a-group-link-member-inside-one-frame-is-straight.yaml', corpus), 'utf8')
  .replaceAll('site', 'west').replaceAll('zone', 'annex'));

async function freezeResolved(model: LayoutModel): Promise<LayoutModel> {
  const sized = sizeNodes(sidesOne(model));
  await skeleton(sized, { createAttempt });
  return sidesTwo(sized);
}

async function finishFrozen(model: LayoutModel): Promise<LayoutModel> {
  const banded = bands(bundles(bars(centre(flanks(lanes(rows(model)))))));
  return linkLabels(await route(banded, { createAttempt: createAvoidAttempt }));
}

it('restores the same SVG from final, frozen and resolve saves of a nested group-link', async () => {
  const document = nested();
  const resolved = resolve(document);
  expect(resolved.document.groupOrder).toBeUndefined();
  expect(resolved.document.frames?.annex?.parent).toBe('west');
  expect(resolved.groupLinks[0]?.groups).toEqual(['west#0', 'annex#1']);

  const resolveSave = sortKeys(serializeLayoutModel(resolved));
  const frozen = await freezeResolved(resolved);
  const freezeSave = sortKeys(serializeLayoutModel(frozen));
  const final = await finishFrozen(frozen);
  const svg = render(final);
  expect(render(await finishFrozen(restoreLayoutModel(freezeSave)))).toBe(svg);
  expect(render(await finishFrozen(await freezeResolved(restoreLayoutModel(resolveSave))))).toBe(svg);
  expect(render(restoreFinalLayout(sortKeys(serializeLayoutModel(final))))).toBe(svg);
});

it('replays a nested group-link from the sorted document and its stored order', () => {
  const original = resolve(nested());
  const saved = JSON.parse(sortKeys(serializeLayoutModel(original))) as SavedLayout;
  expect(orderedGroupIds(saved.document)).toEqual(['upstream', 'west#0', 'annex#1']);
  const replayed = resolve(saved.document);
  expect(Object.keys(replayed.document.frames!)).toEqual(['west', 'annex']);
  expect(replayed).toEqual(original);
});


it('keeps the SVG of a legacy canton resolve save after a key sort', async () => {
  const resolved = resolve(parse(`portograph: 2
groups:
  west: {}
  zulu: {tier: 0, canton: west, shape: row}
  alfa: {tier: 0, canton: west, shape: row}
  2: {tier: 1, shape: row}
nodes: {z: {group: zulu}, a: {group: alfa}, y: {group: zulu}, b: {group: alfa}, "3": {group: "2"}}
links: [[zulu, alfa, {class: flow, route: group-link}]]`));
  expect(resolved.document.groupOrder).toEqual(['zulu#0', 'alfa#0', '2']);
  expect(resolved.frames).toEqual([]);
  const legacy = JSON.stringify(resolved);
  const finish = async (model: LayoutModel) => render(await finishFrozen(await freezeResolved(model)));
  const sorted = sortKeys(legacy);
  const svg = await finish(restoreLayoutModel(legacy));
  expect(await finish(restoreLayoutModel(sorted))).toBe(svg);
  expect(await finish(resolve((JSON.parse(sorted) as SavedLayout).document))).toBe(svg);
});

const memberFrameSheet = `portograph: 2
groups:
  west: {}
  zulu: {tier: 0, canton: west, shape: row}
  two: {tier: 0, canton: west, shape: row}
nodes: {z: {group: zulu}, a: {group: two}}
links: []`;
const namedFrame = () => resolve(parse(memberFrameSheet));

const rekeyFrame = (json: string): string => sortKeys(json.replaceAll('"two"', '"2"').replaceAll('"two#0"', '"2#0"'));
const frameOrderInSave = (model: LayoutModel) => (JSON.parse(serializeLayoutModel(model)) as SavedLayout).declarationOrder!.frames;

it('keeps the checked numeric frame order through stage 1 and full restore', () => {
  const numeric = rekeyFrame(serializeLayoutModel(namedFrame()));
  const savedDocument = (JSON.parse(numeric) as SavedLayout).document;
  expect(Object.keys(savedDocument.frames!)).toEqual(['2', 'west', 'zulu']);
  expect(frameOrderInSave(resolve(savedDocument))).toEqual(['west', 'zulu', '2']);
  expect(frameOrderInSave(restoreLayoutModel(numeric))).toEqual(['west', 'zulu', '2']);
});

it('keeps the positions of a canton member renamed to a numeric frame ID', async () => {
  const spelled = serializeLayoutModel(namedFrame());
  const position = async (json: string, member: string): Promise<number[]> => {
    const { document } = JSON.parse(json) as SavedLayout;
    const final = await layout(document, options);
    const published = restoreFinalLayout(sortKeys(serializeLayoutModel(final)));
    return ['zulu', member].map(id => published.frames!.find(frame => frame.id === id)!.box.x);
  };
  const expected = await position(sortKeys(spelled), 'two');
  expect(expected[0]).toBeLessThan(expected[1]!);
  expect(await position(rekeyFrame(spelled), '2')).toEqual(expected);
});


it('records the declaration order of a numeric frame ID at rank expansion', () => {
  const numeric = memberFrameSheet.replace('  two:', '  2:').replace('group: two', 'group: "2"');
  expect(frameOrderInSave(resolve(parse(numeric)))).toEqual(['west', 'zulu', '2']);
});


it('keeps JavaScript frame-key positions in a legacy canton resolve save', async () => {
  const resolved = resolve(parse(`portograph: 2
groups:
  west: {}
  zulu: {tier: 0, canton: west, shape: row}
  "2": {tier: 0, canton: west, shape: row}
  9: {tier: 1, shape: row}
nodes: {a: {group: zulu}, b: {group: "2"}, c: {group: zulu}, d: {group: "2"}, e: {group: "9"}}
links: [[zulu, "2", {class: flow, route: group-link}]]`));
  delete resolved.document.frameOrder;
  expect(Object.keys(resolved.document.frames!)).toEqual(['2', 'west', 'zulu']);
  expect(resolved.document.groupOrder).toEqual(['zulu#0', '2#0', '9']);
  const legacy = JSON.stringify(resolved);
  const finish = async (model: LayoutModel) => finishFrozen(await freezeResolved(model));
  const original = await finish(restoreLayoutModel(legacy));
  const memberX = (id: string) => original.frames!.find(frame => frame.id === id)!.box.x;
  expect(memberX('2')).toBeLessThan(memberX('zulu'));
  const sorted = sortKeys(legacy);
  const svg = render(original);
  expect(render(await finish(restoreLayoutModel(sorted)))).toBe(svg);
  expect(render(await finish(resolve((JSON.parse(sorted) as SavedLayout).document)))).toBe(svg);
});

it('keeps a modern string frame order that differs from the rank cells', () => {
  const resolved = resolve(parse(`portograph: 2
groups:
  west: {}
  zulu: {tier: 0, canton: west, shape: row}
  alfa: {tier: 0, canton: west, shape: row}
  9: {tier: 1, shape: row}
nodes: {z: {group: zulu}, a: {group: alfa}, b: {group: "9"}}
links: []`));
  const saved = JSON.parse(serializeLayoutModel(resolved)) as SavedLayout;
  const order = ['west', 'alfa', 'zulu'];
  saved.declarationOrder!.frames = order;
  saved.document.savedOrder!.frames = order;
  const sorted = sortKeys(JSON.stringify(saved));
  expect(frameOrderInSave(restoreLayoutModel(sorted))).toEqual(order);
  expect(frameOrderInSave(resolve((JSON.parse(sorted) as SavedLayout).document))).toEqual(order);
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
