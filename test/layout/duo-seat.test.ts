import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layout, parse, restoreFinalLayout, serializeLayoutModel } from '../../src/index.js';
import { restoreLayoutModel } from '../../src/layout/mutation.js';
import { hintRefusal } from '../../src/layout/side-hints.js';
import { portKey, sidesOne } from '../../src/layout/sides-one.js';
import { bundlesBesideDuos } from '../../src/layout/bundle-neighbours.js';
import { entryFailure } from '../../src/layout/reservations.js';
import { sizeNodes } from '../../src/layout/size.js';
import { skeleton } from '../../src/layout/skeleton.js';
import { resolve } from '../../src/resolve/index.js';
import type { LayoutModel } from '../../src/model/layout.js';
import { createAttempt, placed } from './phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const fixture = (name: string) => readFileSync(new URL(`../../goldens/synthetic/${name}.yaml`, import.meta.url), 'utf8');
const row = fixture('duo-seat-row');
const plain = row.replace(/^duos:\n {2}ridge-pair: [^\n]+\n/m, '');
const options = { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt };
const sized = (text: string) => sizeNodes(sidesOne(resolve(parse(text))));
const seat = (text: string) => skeleton(sized(text), { createAttempt });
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
