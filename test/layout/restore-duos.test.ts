import { describe, expect, it } from 'vitest';
import { layout, parse, parseWithDiagnostics, restoreFinalLayout, serializeLayoutModel } from '../../src/index.js';
import { restoreLayoutModel } from '../../src/layout/mutation.js';
import type { SavedLayout } from '../../src/model/model.js';
import { resolve } from '../../src/resolve/index.js';
import { createAttempt } from './phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

// Review order.yaml and different-ranks.yaml. Generate the saves so the tests use the current format.
const sheet = `portograph: 2
groups: {rack: {tier: 0, shape: row}}
nodes: {fir: {group: rack}, oak: {group: rack}, elm: {group: rack}, ash: {group: rack}}
duos:
  z: {nodes: [oak, fir], label: Canopy, meta: {rack: 3}}
  a: {nodes: [ash, elm]}
`;
const ranks = `portograph: 2
groups: {top: {tier: 0}, rack: {tier: 1}}
nodes: {hub: {group: top}, oak: {group: rack}, fir: {group: rack}}
duos: {x: {nodes: [oak, fir]}}
links: [[hub, oak], [oak, fir]]
`;
const empty = sheet.slice(0, sheet.indexOf('duos:')) + 'duos: {}\n';
const options = { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt };
const early = serializeLayoutModel(resolve(parse(sheet)));
let memo: Promise<string> | undefined;
const final = () => memo ??= layout(parse(sheet), options).then(serializeLayoutModel);
type Duos = NonNullable<SavedLayout['document']['duos']>;

describe.each([
  ['stage 1', async () => early, restoreLayoutModel],
  ['final', final, restoreFinalLayout],
] as const)('restore duos at %s', (_name, saved, restore) => {
  it.each<[string, (duos: Duos) => void, RegExp]>([
    ['duplicate order id', duos => { duos.order = ['z', 'z']; }, /duos\.order repeats ID z/],
    ['missing order id', duos => { duos.order = ['a']; }, /duos\.order omits ID z/],
    ['unexpected order id', duos => { duos.order = ['z', 'absent']; }, /duos\.order names an unexpected ID "absent"/],
    ['inherited order id', duos => { duos.order = ['z', 'constructor']; }, /duos\.order names an unexpected ID "constructor"/],
    ['unknown member', duos => { duos.byId.z!.nodes[0] = 'ghost'; }, /duos\.byId\.z\.nodes.*DUO_NODES.*ghost/],
    ['repeated member of one duo', duos => { duos.byId.z!.nodes[1] = 'oak'; }, /duos\.byId\.z\.nodes.*DUO_NODES.*oak/],
    ['shared member', duos => { duos.byId.a!.nodes[0] = 'fir'; }, /duos\.byId\.a\.nodes\[0\].*DUO_MEMBER.*fir.*duo z/],
    ['foreign key', duos => { Object.assign(duos.byId.z!, { extra: true }); }, /duos\.byId\.z\.extra.*UNKNOWN_KEY/],
    ['invalid title side', duos => { Object.assign(duos.byId.z!, { titleSide: 'left' }); }, /duos\.byId\.z\.titleSide.*INVALID_TYPE/],
    ['blank saved label', duos => { duos.byId.z!.label = ' '; }, /duos\.byId\.z\.label.*INVALID_TYPE/],
    ['metadata without a label', duos => { duos.byId.a!.meta = { rack: 4 }; }, /duos\.byId\.a\.meta.*DUO_KEY_UNUSED/],
  ])('refuses a %s by name', async (_case, forge, fault) => {
    const model = JSON.parse(await saved()) as SavedLayout;
    forge(model.document.duos!);
    expect(() => restore(JSON.stringify(model))).toThrow(fault);
  });

  it('refuses the reserved key from reserved.yaml at its saved metadata path', async () => {
    const result = parseWithDiagnostics(sheet.replace('meta: {rack: 3}', 'meta: {id: 3}'));
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ path: '$.duos.z.meta.id', code: 'RESERVED_META_KEY' }));
    const model = JSON.parse(await saved()) as SavedLayout;
    model.document.duos!.byId.z!.meta = { id: '3' };
    expect(() => restore(JSON.stringify(model))).toThrow('Invalid meta at $.duos.byId.z.meta.id: RESERVED_META_KEY');
  });

  it('keeps the authored order when the map keys are sorted', async () => {
    const model = JSON.parse(await saved()) as SavedLayout;
    const duos = model.document.duos!;
    duos.byId = { a: duos.byId.a!, z: duos.byId.z! };
    const restored = restore(JSON.stringify(model)).document.duos!;
    expect(restored.order).toEqual(['z', 'a']);
    expect(restored.byId.z).toEqual({ nodes: ['oak', 'fir'], label: 'Canopy', meta: { rack: 3 } });
  });
});

it('restores absence but refuses an empty saved duo record at stage 1 and final', async () => {
  // The reviewer added exactly one field to a save of the empty YAML map.
  const document = parse(empty);
  expect(document).not.toHaveProperty('duos');
  for (const [saved, restore] of [
    [serializeLayoutModel(resolve(document)), restoreLayoutModel],
    [await layout(document, options).then(serializeLayoutModel), restoreFinalLayout],
  ] as const) {
    expect(restore(saved).document).not.toHaveProperty('duos');
    const forged = JSON.parse(saved) as SavedLayout;
    forged.document.duos = { byId: {}, order: [] };
    expect(() => restore(JSON.stringify(forged))).toThrow('Invalid duo at $.duos: omit the record when there are no duos');
  }
});

it('restores a duo across rank cells of its authored group but refuses a different authored group', async () => {
  const document = parse(ranks);
  for (const [saved, restore] of [
    [serializeLayoutModel(resolve(document)), restoreLayoutModel],
    [await layout(document, options).then(serializeLayoutModel), restoreFinalLayout],
  ] as const) {
    const model = JSON.parse(saved) as SavedLayout;
    expect(model.document.nodes.oak?.group).toBe('rack#0');
    expect(model.document.nodes.fir?.group).toBe('rack#1');
    expect(restore(saved).document.duos?.byId.x?.nodes).toEqual(['oak', 'fir']);

    model.document.duos!.byId.x!.nodes[1] = 'hub';
    expect(() => restore(JSON.stringify(model))).toThrow(/duos\.byId\.x\.nodes.*DUO_GROUP.*oak.*hub/);
  }
});
