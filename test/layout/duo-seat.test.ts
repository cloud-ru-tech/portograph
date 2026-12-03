import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layout, parse, render, restoreFinalLayout, serializeLayoutModel } from '../../src/index.js';
import { restoreLayoutModel } from '../../src/layout/mutation.js';
import { hintRefusal } from '../../src/layout/side-hints.js';
import { portKey, sidesOne } from '../../src/layout/sides-one.js';
import { bundlesBesideDuos } from '../../src/layout/bundle-neighbours.js';
import { entryFailure, reservation } from '../../src/layout/reservations.js';
import { sizeNodes } from '../../src/layout/size.js';
import { skeleton } from '../../src/layout/skeleton.js';
import { resolve } from '../../src/resolve/index.js';
import { createLayoutModel } from '../../src/model/model.js';
import type { LayoutModel } from '../../src/model/layout.js';
import { createAttempt, placed } from './phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const fixture = (name: string) => readFileSync(new URL(`../../goldens/synthetic/${name}.yaml`, import.meta.url), 'utf8');
const row = fixture('duo-seat-row');
const plain = row.replace(/^duos:\n {2}ridge-pair: [^\n]+\n/m, '');
const options = { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt };
const sized = (text: string) => sizeNodes(sidesOne(resolve(parse(text))));
const seat = (text: string) => skeleton(sized(text), { createAttempt });
const mixed = `portograph: 2
groups: {ridge: {tier: 0, shape: row}}
nodes: {elm: {group: ridge}, yew: {group: ridge}}
duos: {pair: {nodes: [elm, yew]}}
links:
  - [elm, yew, {id: first, label: A}]
  - [elm, yew, {id: second, label: B, route: overlay}]
`;
const mixedPills = mixed.replace('elm: {group: ridge}', 'elm: {group: ridge, ports: [a, b, c, d]}')
  .replace(/links:[\s\S]*$/, 'links: [[elm.a, yew], [elm.b, yew], [elm.c, yew], [elm.d, yew]]\n');
const flanked = row.replace('  ridge: {tier: 0, shape: row}', '  ridge: {tier: 0, shape: row}\n  relay: {align: right, of: ridge}')
  .replace('  larch: {group: ridge}', '  larch: {group: ridge}\n  pole: {group: relay}')
  .replace('[cedar, larch]}', '[larch, cedar]}') + '  - [alder, pole]\n';
const atCedar = (model: LayoutModel, id: string) => {
  const ref = model.links.find(link => model.document.links[link.sourceIndex]?.id === id)!.attachments!.from;
  return model.nodes.cedar!.ports.find(port => portKey(port.ref) === portKey(ref))!;
};
const inCanton = row.replace('  ridge: {tier: 0, shape: row}', [
  '  north: {label: North}',
  '  ridge: {tier: 0, shape: row, canton: north}',
  '  spur: {tier: 0, shape: row, canton: north}',
].join('\n')).replace('  larch: {group: ridge}', '  larch: {group: ridge}\n  holly: {group: spur}');
const inRanks = row
  .replace('  ridge: {tier: 0, shape: row}', '  sky: {tier: 0}\n  ridge: {tier: 1, shape: ranked}\n  bank: {tier: 2}')
  .replace('  larch: {group: ridge}', '  larch: {group: ridge}\n  fir: {group: ridge}\n  top: {group: sky}\n  tail: {group: bank}')
  + '  - [top, cedar]\n  - [top, alder]\n  - [top, larch]\n  - [cedar, fir]\n  - [fir, tail]\n';
const ring = row
  .replace('  cedar: {group: ridge}', '  cedar: {group: ridge, ports: {side: left, list: [one, two]}}')
  .replace('  larch: {group: ridge}', '  larch: {group: ridge, ports: {side: right, list: [one, two]}}')
  .replace('  alder: {group: ridge}', '  alder: {group: ridge, ports: [{name: east, side: right}, {name: west, side: left}, {name: eo, side: right}, {name: wo, side: left}]}')
  + '  - [larch.one, alder.west]\n  - [larch.two, alder.wo]\n  - [alder.east, cedar.one]\n  - [alder.eo, cedar.two]\n';

function sortedKeys(json: string): string {
  return JSON.stringify(JSON.parse(json), (_key, value: unknown) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value);
}

describe('duo stages 2 to 4', () => {
  it('publishes the installed 15 px pitch of a mixed routed and overlay duo', async () => {
    const model = await layout(parse(mixed), options);
    for (const id of ['elm', 'yew']) {
      const ys = model.nodes[id]!.ports.map(port => port.anchor!.y).sort((a, b) => a - b);
      expect(ys[1]! - ys[0]!).toBeCloseTo(15, 5);
    }
    expect(model.links.map(link => link.layer).sort()).toEqual(['overlay', 'routed']);
    expect(model.links.every(link => link.path !== undefined && link.removed !== true)).toBe(true);
    expect(render(model)).toContain('<svg');
  });

  it('creates a stage-4 seat with one top and rejects disjoint bodies at final restore', async () => {
    const skeletonModel = await seat(row);
    const text = row.replace('  alder: {group: ridge}', '  alder: {group: ridge, size: {width: 50, height: 180}}')
      .replace(/links:[\s\S]*$/, 'links: []\n');
    const final = JSON.parse(serializeLayoutModel(await layout(parse(text), options))) as LayoutModel;
    final.nodes.larch!.bounds!.y += 90;
    final.freeze!.placement!.nodes.larch!.bounds!.y += 90;
    for (const labels of [final.labels, final.freeze!.placement!.labels]) for (const label of labels) {
      if (label.owner.kind === 'node' && label.owner.id === 'larch' && label.bounds !== undefined) label.bounds.y += 90;
    }
    expect.soft(skeletonModel.nodes.larch!.bounds!.y).toBe(skeletonModel.nodes.cedar!.bounds!.y);
    expect(() => restoreFinalLayout(JSON.stringify(final))).toThrow(/ridge-pair.*row top/);
  });

  it('reserves the same 45 px stack span on named and anonymous faces', () => {
    const model = sized(mixedPills);
    expect(model.nodes.elm!.size!.height).toBe(80);
    expect(model.nodes.yew!.size!.height).toBe(77);
    for (const [id, side] of [['elm', 'right'], ['yew', 'left']] as const) {
      expect(model.nodes[id]!.pairPitch?.[side]?.map(pair => pair.min)).toEqual(Array<number>(6).fill(15));
    }
  });

  it('reserves the same 46 px weighted stack span with different end insets', () => {
    const text = mixedPills.replace('[[elm.a, yew], [elm.b, yew]', '[[elm.a, yew, {weight: 4}], [elm.b, yew, {weight: 4}]');
    const model = sized(text);
    expect.soft(model.nodes.elm!.size!.height - 35).toBe(46);
    expect.soft(model.nodes.yew!.size!.height - 32).toBe(46);
    model.nodes.yew!.size!.height = 78;
    expect(() => restoreLayoutModel(serializeLayoutModel(model))).not.toThrow();
  });

  it('refuses a seat in a plain flanked row and keeps the control drawing', async () => {
    const control = await layout(parse(flanked.replace(/^duos:\n {2}ridge-pair: [^\n]+\n/m, '')), options);
    const model = await layout(parse(flanked), options);
    expect(model.duoInput?.refused).toEqual([expect.objectContaining({ id: 'ridge-pair', reason: 'seat' })]);
    expect(model.reservations?.some(entry => entry.kind === 'duoSeat')).toBe(false);
    expect(model.groups.ridge!.rowOrder).toEqual(control.groups.ridge!.rowOrder);
    expect(render(model)).toBe(render(control));
  });

  it('refuses an early forged pill pitch and an undersized common stack', () => {
    const forged = sized(mixedPills);
    expect(() => restoreLayoutModel(serializeLayoutModel(forged))).not.toThrow();
    forged.nodes.elm!.sidePitch!.right = 1;
    forged.nodes.elm!.size!.height = 56;
    expect.soft(() => restoreLayoutModel(serializeLayoutModel(forged))).toThrow(/pitch.*elm\.right/i);
    const short = sized(mixedPills);
    short.nodes.yew!.size!.height = 76;
    expect(() => restoreLayoutModel(serializeLayoutModel(short))).toThrow(/capacity.*yew\.left/i);
  });

  it('refuses a pending course into the facing face at resolve restore', () => {
    const model = resolve(parse(row + '  - [cedar, alder, {id: foreign}]\n'));
    const link = model.links.find(item => model.document.links[item.sourceIndex]?.id === 'foreign')!;
    const course = { link: link.id, kind: 'skirt', from: { face: 'right' }, to: { face: 'top' }, runs: ['gap', 'u'] } as const;
    model.reservations = [reservation('course', link.owner, '', 'course', 1, {
      course: { ...course, runs: [...course.runs] },
    })];
    expect(() => restoreLayoutModel(serializeLayoutModel(model))).toThrow(/Course face.*refused: duo/);
  });

  it.each([
    ['normalised', (text: string) => createLayoutModel(parse(text))],
    ['sides-one', (text: string) => sidesOne(resolve(parse(text)))],
    ['size', sized], ['skeleton', seat],
  ] as const)('refuses a foreign course onto the reserved face at %s restore', async (stage, build) => {
    const text = row + '  - [cedar, alder, {id: foreign}]\n';
    const model = await build(text);
    const link = resolve(parse(text)).links.find(item => item.id === 'link-1')!;
    const course = { link: link.id, kind: 'skirt', from: { face: 'right' }, to: { face: 'top' }, runs: ['gap', 'u'] } as const;
    const pending = { ...course, runs: [...course.runs] };
    if (stage === 'normalised') model.reservations = [reservation('course', link.owner, '', 'course', 1, { course: pending })];
    else model.courses = [pending];
    expect(() => restoreLayoutModel(serializeLayoutModel(model))).toThrow(/Course face.*refused: duo/);
  });

  it('refuses a duo seat whose bodies have both left the owning frame cell', async () => {
    const model = await seat(inCanton), cell = model.groups['ridge#0']!;
    const entry = model.reservations!.find(item => item.kind === 'duoSeat')!;
    expect(entryFailure(entry, model, 'round')).toBeUndefined();
    const dy = cell.bounds!.height + 10;
    for (const id of ['cedar', 'larch']) {
      model.nodes[id]!.bounds!.y += dy;
      for (const port of model.nodes[id]!.ports) if (port.anchor) port.anchor.y += dy;
    }
    expect.soft(entryFailure(entry, model, 'round')).toMatch(/cedar.*outside.*ridge#0/);
    expect(() => restoreLayoutModel(serializeLayoutModel(model))).toThrow(/ridge-pair.*cedar.*outside.*ridge#0/);
  });

  it('refuses an unreadable corner before comparing the duo capacity', () => {
    const model = sized(mixedPills);
    model.nodes.yew!.size!.height = 36;
    const clean = serializeLayoutModel(model);
    expect(() => restoreLayoutModel(clean)).toThrow(/capacity.*yew\.left/i);
    const forged = JSON.parse(clean);
    forged.nodes.yew.portCorners = [{ axis: 'y', lateral: 'left', horizontal: 'top' }];
    expect(() => restoreLayoutModel(JSON.stringify(forged))).toThrow(/port corner reservation.*yew/i);
  });

  it('refuses a finite stored pitch whose capacity overflows during early restore', () => {
    const text = mixedPills.replace('yew: {group: ridge}', 'yew: {group: ridge, ports: {side: top, list: [cap, brim]}}');
    const model = sized(text);
    model.nodes.yew!.sidePitch!.top = 1e308;
    expect(() => restoreLayoutModel(serializeLayoutModel(model))).toThrow('Invalid port capacity on yew.top');
  });

  it.each([
    ['unreadable box', (model: LayoutModel) => { Reflect.deleteProperty(model.nodes.larch!.bounds!, 'x'); }, /ridge-pair.*larch.*box/],
    ['repeated row members', (model: LayoutModel) => { model.groups.ridge!.rowOrder!.push('cedar', 'larch'); }, /ridge-pair.*repeat.*cedar/],
  ] as const)('refuses %s at early restore by duo id', async (_case, forge, error) => {
    const model = await seat(row);
    // Keep this setup valid independently of the test for the writer's common top.
    model.nodes.larch!.bounds!.y = model.nodes.cedar!.bounds!.y;
    expect(() => restoreLayoutModel(serializeLayoutModel(model))).not.toThrow();
    forge(model);
    expect(() => restoreLayoutModel(serializeLayoutModel(model))).toThrow(error);
  });

  it('fixes facing ports and moves a same-tier foreign end off the facing face', async () => {
    const text = row + '  - [cedar, alder, {id: foreign}]\n';
    const model = sidesOne(resolve(parse(text))), first = atCedar(model, 'peer');
    expect(first.side).toBe('right');
    expect(model.nodes.larch!.ports[0]!.side).toBe('left');
    expect(hintRefusal(model, first.ref)).toBe('duo');
    expect(atCedar(model, 'foreign').sizingSide).toBe('top');
    const final = await placed(text);
    expect(atCedar(final, 'peer').side).toBe('right');
    const naturalSide = final.nodes.alder!.bounds!.x > final.nodes.cedar!.bounds!.x ? 'top' : 'left';
    expect(atCedar(final, 'foreign').side).toBe(naturalSide);
  });

  it('refuses a side or lane hint into the strip and a course face into the strip', () => {
    const text = row + '  - [cedar, alder, {id: foreign}]\n';
    const model = resolve(parse(text));
    const foreign = atCedar(model, 'foreign').ref;
    expect(hintRefusal(model, foreign, 'right')).toBe('duo');
    expect(hintRefusal(model, foreign, 'left')).not.toBe('duo');
    expect(() => sidesOne(resolve(parse(text)), new Map([[portKey(foreign), 'right']]), new Set([portKey(foreign)]))).toThrow(/refused: duo/);
    expect(() => sidesOne(resolve(parse(text)), new Map(), new Set(), new Map([[portKey(foreign), 'right']]))).toThrow(/refused: duo/);
  });

  it('only redirects the winning natural side of a shared foreign port', () => {
    const text = row.replace('  ridge: {tier: 0, shape: row}', '  sky: {tier: 0}\n  ridge: {tier: 1, shape: row}\n  bank: {tier: 2}')
      .replace('  cedar: {group: ridge}', '  cedar: {group: ridge, ports: [branch]}')
      .replace('  larch: {group: ridge}', '  larch: {group: ridge}\n  top: {group: sky}\n  tail: {group: bank}')
      + '  - [cedar.branch, alder]\n  - [cedar.branch, top]\n  - [cedar.branch, tail]\n';
    const model = sidesOne(resolve(parse(text)));
    expect(model.nodes.cedar!.ports.find(port => port.ref.name === 'branch')?.side).toBe('bottom');
  });

  it('reserves 62 px for three labelled anonymous links without widening the nodes', () => {
    const text = row.replace('  - [cedar, larch, {id: peer}]', [
      '  - [cedar, larch, {id: heavy, weight: 4, label: 40G}]',
      '  - [cedar, larch, {id: medium, weight: 2, label: 10G}]',
      '  - [cedar, larch, {id: light, label: 1G}]',
    ].join('\n'));
    const unlabelled = sized(text.replaceAll(/, label: [^}]+/g, ''));
    const model = sized(text);
    for (const [node, side] of [['cedar', 'right'], ['larch', 'left']] as const) {
      expect(model.nodes[node]!.pairPitch?.[side]).toEqual(expect.arrayContaining([
        expect.objectContaining({ rule: 'duo', min: 15 }),
      ]));
      expect(model.nodes[node]!.size!.height).toBe(62);
      expect(model.nodes[node]!.size!.width).toBe(unlabelled.nodes[node]!.size!.width);
    }
  });

  it.each(['duo-three-links', 'duo-three-links-reversed'])('reserves a 65 px named face on %s', name => {
    const model = sized(fixture(name));
    for (const [node, side] of [['elm', 'right'], ['yew', 'left']] as const) {
      expect(model.nodes[node]!.pairPitch?.[side]?.map(pair => pair.min)).toEqual([15, 15, 15]);
      expect(model.nodes[node]!.size!.height).toBe(65);
    }
  });

  it('seats a split pair in a free row (also with the declaration reversed)', async () => {
    expect((await seat(plain)).groups.ridge!.rowOrder).toEqual(['cedar', 'alder', 'larch']);
    for (const text of [row, fixture('duo-seat-row-reversed')]) {
      const model = await seat(text);
      const order = model.groups.ridge!.rowOrder!;
      expect(order.indexOf('larch')).toBe(order.indexOf('cedar') + 1);
      expect(model.nodes.cedar!.bounds!.x).toBeLessThan(model.nodes.larch!.bounds!.x);
      expect(model.reservations).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'duoSeat', owner: { kind: 'duo', id: 'ridge-pair' } }),
      ]));
    }
  });

  it.each([['rank cell', inRanks], ['canton member', inCanton]])('seats the duo within its %s', async (_case, text) => {
    const model = await seat(text);
    const group = model.groups['ridge#0']!;
    expect(group.frame).toBe('ridge');
    const order = group.rowOrder!;
    expect(order.indexOf('larch')).toBe(order.indexOf('cedar') + 1);
    const entry = model.reservations?.find(item => item.kind === 'duoSeat');
    expect(entry?.payload).toEqual({ group: 'ridge#0', left: 'cedar', right: 'larch' });
    expect(restoreLayoutModel(sortedKeys(serializeLayoutModel(model))).groups['ridge#0']!.rowOrder).toEqual(order);
    if (_case === 'canton member') expect(model.groups['ridge#0']!.bounds!.x).toBeLessThan(model.groups['spur#0']!.bounds!.x);
  });

  it('drops a conflicting bundle neighbour and keeps a compatible one', () => {
    const conflict = { left: 'cedar', right: 'alder', bundle: 'conflict', members: 8 };
    const compatible = { left: 'larch', right: 'alder', bundle: 'compatible', members: 2 };
    expect(bundlesBesideDuos([conflict, compatible], [['cedar', 'larch']])).toEqual([compatible]);
  });

  it('lets a foreign bundle keep its links but not the duo’s facing seat', async () => {
    const text = row.replace('  alder: {group: ridge}', '  alder: {group: ridge, ports: {side: left, list: [one, two]}}')
      + '  - [cedar, alder.one]\n  - [cedar, alder.two]\n';
    const baseline = await seat(text.replace(/^duos:\n {2}ridge-pair: [^\n]+\n/m, ''));
    expect(baseline.reservations?.find(entry => entry.kind === 'bundleNeighbours')?.payload.pairs).toEqual([['cedar', 'alder']]);
    const model = await seat(text);
    expect(model.bundles).toHaveLength(1);
    expect(model.reservations?.some(entry => entry.kind === 'bundleNeighbours')).toBe(false);
    expect(model.reservations?.some(entry => entry.kind === 'duoSeat')).toBe(true);
  });

  it('refuses the seat when a flank requires the interior member at the outer edge', async () => {
    const text = row
      .replace('  ridge: {tier: 0, shape: row}', '  ridge: {tier: 0, shape: row}\n  relay: {align: right, of: ridge}')
      .replace('  larch: {group: ridge}', '  larch: {group: ridge}\n  pole: {group: relay}')
      + '  - [cedar, pole]\n';
    await expect(seat(text)).rejects.toThrow(/ridge-pair.*seat.*flank/);
  });

  it('refuses a closed ring by duo id and places again without the seat', async () => {
    await expect(seat(ring)).rejects.toThrow(/ridge-pair.*seat.*ring/);
    const model = await layout(parse(ring), options);
    expect(model.duoInput?.refused).toEqual([expect.objectContaining({ id: 'ridge-pair', reason: 'seat' })]);
    expect(model.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'DUO_REFUSED', message: expect.stringMatching(/ridge-pair.*seat.*ring/) }),
    ]));
    expect(model.reservations?.some(item => item.kind === 'duoSeat')).toBe(false);
    expect(restoreFinalLayout(sortedKeys(serializeLayoutModel(model))).duoInput).toEqual(model.duoInput);
  });

  it('records why a duo row cannot stagger or stand as a column', async () => {
    expect((await placed(row)).groupArrangements?.ridge).toEqual({ chosen: 'row', reason: 'duo' });
  });

  it.each([
    ['skeleton', seat, restoreLayoutModel],
    ['final', (text: string) => layout(parse(text), options), restoreFinalLayout],
  ] as const)('restores by id from %s with sorted keys and refuses a forged seat', async (_stage, build, restore) => {
    const model = await build(row), json = serializeLayoutModel(model);
    expect(restore(sortedKeys(json)).groups.ridge!.rowOrder).toEqual(['cedar', 'larch', 'alder']);
    const entry = model.reservations?.find(item => item.kind === 'duoSeat');
    if (entry === undefined) throw new Error('Expected a duoSeat');
    expect(entryFailure(entry, model, 'round')).toBeUndefined();
    const saved = JSON.parse(json) as typeof model;
    const forged = { ...entry, payload: { ...entry.payload, right: 'alder' } };
    expect(entryFailure(forged, model, 'round')).toMatch(/ridge-pair/);
    Object.assign(saved, { reservations: [forged, ...saved.reservations!.filter(item => item.kind !== 'duoSeat')] });
    expect(() => restore(JSON.stringify(saved))).toThrow(/ridge-pair/);
    Object.assign(saved, { reservations: saved.reservations!.filter(item => item.kind !== 'duoSeat') });
    expect(() => restore(JSON.stringify(saved))).toThrow(/missing.*duoSeat.*ridge-pair/i);
    Object.assign(saved, { reservations: [entry, entry, ...saved.reservations!] });
    expect(() => restore(JSON.stringify(saved))).toThrow(/duoSeat.*ridge-pair.*held twice/i);
    Object.assign(saved, { reservations: [{ ...entry, owner: { kind: 'duo', id: 'ghost' } }, ...saved.reservations!.slice(2)] });
    expect(() => restore(JSON.stringify(saved))).toThrow(/unexpected.*duoSeat.*ghost/i);
  });
});
