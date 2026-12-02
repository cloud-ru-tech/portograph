import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layout, parse, render, restoreFinalLayout, serializeLayoutModel } from '../../src/index.js';
import { restoreLayoutModel } from '../../src/layout/mutation.js';
import type { LayoutModel } from '../../src/model/layout.js';
import { resolve } from '../../src/resolve/index.js';
import { wrapUnits } from '../../src/resolve/wrap-requests.js';
import { reversed } from '../../scripts/r3-lib.mjs';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const duo = 'duos: {ridge-pair: {nodes: [elm, yew]}}\n';
const rack = `portograph: 2
groups: {ridge: {tier: 0, shape: row}}
nodes: {elm: {group: ridge}, yew: {group: ridge}, ash: {group: ridge}}
`;
const ranks = `portograph: 2
groups: {top: {tier: 0}, ridge: {tier: 1}}
nodes: {hub: {group: top}, elm: {group: ridge}, yew: {group: ridge}}
`;
const ports = (left: string, right: string) => rack.replace('elm: {group: ridge}', 'elm: {group: ridge, ports: ' + left + '}')
  .replace('yew: {group: ridge}', 'yew: {group: ridge, ports: ' + right + '}');
const fixture = (name: string) => readFileSync(new URL(`../../goldens/synthetic/${name}.yaml`, import.meta.url), 'utf8');
const read = (yaml: string) => resolve(parse(yaml));
const record = (model: LayoutModel, id = 'ridge-pair') => model.duos?.byId[id];
const options = { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt };

function expectDecline(yaml: string, reason: string): void {
  const model = read(yaml);
  expect(record(model)).toMatchObject({ state: 'declined', reason, left: 'elm', right: 'yew' });
  expect(model.diagnostics.filter(note => note.code === 'DUO_DECLINED')).toEqual([
    expect.objectContaining({ severity: 'warning', message: expect.stringMatching(new RegExp(`ridge-pair.*${reason}`)) }),
  ]);
}

describe('stage 1 duo declines', () => {
  it('declines by rank after the group splits into cells', () => {
    expectDecline(ranks + duo + 'links: [[hub, elm], [elm, yew]]\n', 'rank');
  });

  it.each(['bundle', 'merge'])('declines an authored %s but keeps the bundle', route => {
    const yaml = rack + duo + `links: [[elm, yew, {route: ${route}}], [elm, yew]]\n`;
    expectDecline(yaml, 'route');
    expect(read(yaml).bundles[0]?.members).toHaveLength(2);
  });

  it('declines a duo link with an authored outer face', () => {
    expectDecline(fixture('duo-declined'), 'side');
  });

  it('declines a foreign link with an authored facing face, even when it is an overlay', () => {
    expectDecline(ports('[{name: east, side: right}]', '[]') + duo
      + 'links: [[ash, elm.east, {route: overlay}]]\n', 'inner-face');
  });

  it('declines when the two facing faces disagree on the order', () => {
    expectDecline(ports('[{name: a, order: 1}, {name: b, order: 2}]', '[{name: a, order: 2}, {name: b, order: 1}]')
      + duo + 'links: [[elm.a, yew.a], [yew.b, elm.b]]\n', 'order');
  });

  it('declines a duo link that shares its port with a foreign link', () => {
    const text = ports('[peer]', '[peer]') + duo + 'links: [[elm.peer, yew.peer], [elm.peer, ash]]\n';
    expectDecline(text, 'shared-port');
    const model = read(text), restored = restoreLayoutModel(serializeLayoutModel(model));
    expect(record(restored)).toEqual(record(model));
    Object.assign(model.duos!.byId['ridge-pair']!, { state: 'kept', stack: { kind: 'free' } });
    expect(() => restoreLayoutModel(serializeLayoutModel(model))).toThrow(/ridge-pair.*shared-port premise/);
  });

  it('declines two duo links that share one concrete port', () => {
    expectDecline(ports('[peer]', '[one, two]') + duo + 'links: [[elm.peer, yew.one], [elm.peer, yew.two]]\n', 'shared-port');
  });

  it('chooses inner-face before shared-port', () => {
    expectDecline(ports('[{name: peer, side: right}]', '[peer]') + duo
      + 'links: [[elm.peer, yew.peer], [elm.peer, ash]]\n', 'inner-face');
  });

  it('chooses rank before route when both hold', () => {
    expectDecline(ranks + duo + 'links: [[hub, elm], [elm, yew, {route: bundle}]]\n', 'rank');
  });
});

describe('stage 1 duo membership and stack', () => {
  it('records three links but gives them no bundle and no fixed stack order', () => {
    const yaml = fixture('duo-three-links');
    const model = read(yaml);
    expect(record(model)).toEqual({ left: 'elm', right: 'yew', links: model.links.map(link => link.id),
      state: 'kept', stack: { kind: 'free' } });
    expect(model.bundles).toEqual([]);
    expect(model.links.every(link => link.bundle === undefined)).toBe(true);
    expect(read(yaml.replace(/^duos:\n {2}ridge-pair: [^\n]+\n/m, '')).bundles[0]?.members).toHaveLength(3);
  });

  it('finds expanded members and overlays but excludes the self-link', () => {
    const model = read(rack + duo + 'links: [[ridge, elm], [yew, elm, {route: overlay}], [elm, elm]]\n');
    const between = model.links.filter(link => link.attachments?.from.node === 'yew' && link.attachments?.to.node === 'elm');
    expect(between).toHaveLength(2);
    expect(record(model)?.links).toEqual(between.map(link => link.id).sort());
  });

  it('merges both authored orders and uses link id for ties regardless of weight', () => {
    const yaml = ports('[{name: a, order: 2}, {name: b, order: 1}, {name: c, order: 1}, d]',
      '[{name: a, order: 2}, b, {name: c, order: 1}, {name: d, order: 3}]') + duo
      + `links:
  - [elm.a, yew.a, {id: a, route: overlay}]
  - [elm.b, yew.b, {id: z, weight: 5}]
  - [elm.c, yew.c, {id: y, weight: 1}]
  - [yew.d, elm.d, {id: b, weight: 9}]
`;
    for (const text of [yaml, reversed(yaml, 'links'), yaml.replace('weight: 5', 'weight: 0.5')]) {
      const model = read(text), held = record(model);
      const stack = held?.state === 'kept' ? held.stack : undefined;
      expect(stack?.kind).toBe('authored');
      if (stack?.kind !== 'authored') throw new Error('Expected an authored stack');
      expect(stack.links.map(id => model.document.links[model.links.find(link => link.id === id)!.sourceIndex]!.id))
        .toEqual(['y', 'z', 'a', 'b']);
    }
  });

  it('counts the kept duo as one unit and declines placement until D6', () => {
    const model = read(rack.replace('shape: row', 'shape: row, lines: 2') + duo + 'links: [[yew, elm]]\n');
    expect(wrapUnits(model, model.groups.ridge!)).toEqual([['ash'], ['elm', 'yew']]);
    expect(model.wrapRequests).toEqual([expect.objectContaining({ state: 'declined', reason: 'duo' })]);
  });

  it('does not count a declined duo as a unit or exempt its links from link-inside', () => {
    const yaml = fixture('duo-declined').replace('shape: row', 'shape: row, lines: 2');
    const model = read(yaml);
    expect(wrapUnits(model, model.groups.ridge!)).toEqual([['elm'], ['yew']]);
    expect(model.wrapRequests).toEqual([expect.objectContaining({ state: 'declined', reason: 'link-inside' })]);
  });

  it.each(['duo-declined', 'duo-three-links'])('loads the %s fixture and reverses the nodes and links', name => {
    const yaml = fixture(name), twin = fixture(name + '-reversed');
    for (const text of [twin, reversed(yaml, 'links'), reversed(yaml, 'nodes')]) {
      expect(read(text).duos).toEqual(read(yaml).duos);
    }
  });

  it('lays out a declined duo like the same sheet without the duo key', async () => {
    const yaml = fixture('duo-declined');
    const plain = yaml.replace(/^duos:\n {2}ridge-pair: [^\n]+\n/m, '');
    expect(render(await layout(parse(yaml), options))).toBe(render(await layout(parse(plain), options)));
  });
});

const restoreSheet = `portograph: 2
groups: {ridge: {tier: 0, shape: row}}
nodes:
  elm: {group: ridge, ports: [{name: east, side: left}]}
  yew: {group: ridge}
  ash: {group: ridge}
  fir: {group: ridge}
duos:
  z: {nodes: [ash, fir], label: Upper Pair, titleSide: bottom}
  a: {nodes: [elm, yew]}
links: [[elm.east, yew]]
`;

function sortedKeys(json: string): string {
  return JSON.stringify(JSON.parse(json), (_key, value: unknown) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value);
}

let final: Promise<string> | undefined;
type Duos = NonNullable<LayoutModel['duos']>;
describe.each([
  ['stage 1', async () => serializeLayoutModel(read(restoreSheet)), restoreLayoutModel],
  ['final', () => final ??= layout(parse(restoreSheet), options).then(serializeLayoutModel), restoreFinalLayout],
] as const)('restore stage 1 duo records at %s', (_name, saved, restore) => {
  it('restores both states in authored order after sorting the JSON keys', async () => {
    const restored = restore(sortedKeys(await saved()));
    expect(restored.duos?.order).toEqual(['z', 'a']);
    expect(restored.duos).toEqual(read(restoreSheet).duos);
    expect(record(restored, 'z')).toMatchObject({ state: 'kept', label: 'Upper Pair', titleSide: 'bottom' });
    expect(record(restored, 'a')).toMatchObject({ state: 'declined', reason: 'side' });
  });

  it.each<[string, (duos: Duos) => void, RegExp]>([
    ['missing', value => { delete value.byId.z; value.order.shift(); }, /model\.duos.*missing.*z/i],
    ['duplicate', value => { value.order[1] = 'z'; }, /model\.duos.*(repeat|duplicate).*z/i],
    ['unexpected', value => { value.byId.ghost = value.byId.z!; value.order.push('ghost'); }, /model\.duos.*unexpected.*ghost/i],
  ])('refuses the %s duo id by name', async (_case, forge, fault) => {
    const model = JSON.parse(await saved()) as LayoutModel;
    forge(model.duos!);
    expect(() => restore(JSON.stringify(model))).toThrow(fault);
  });

  it('refuses a forged kept state even when its diagnostic says the duo was declined', async () => {
    const model = JSON.parse(await saved()) as LayoutModel;
    Object.assign(model.duos!.byId.a!, { state: 'kept', stack: { kind: 'free' } });
    expect(() => restore(JSON.stringify(model))).toThrow(/model\.duos record a.*side premise/);
  });
});
