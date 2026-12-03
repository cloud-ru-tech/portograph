import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { bars, bundles, centre, flanks, lanes, resolve, restoreLayoutModel, rows, serializeLayoutModel, sidesOne } from "../../src/internal.js";
import { layout, parse } from '../../src/index.js';
import { createAttempt, placed } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { findPort } from '../../src/layout/row-paths.js';
import { pathBends } from '../../src/layout/objective.js';
import { score } from '../../src/score/index.js';
import { comparable, firstDifference, reversed } from '../../scripts/r3-lib.mjs';
import { hintRefusal } from '../../src/layout/side-hints.js';
import { refused } from '../../src/layout/course-measure.js';
import { farEndOwner } from '../../src/layout/far-end-order.js';
import { laneFaceOrder } from '../../src/layout/turn-order.js';
import { planRoute } from '../../src/route/plan.js';
import { stemOf } from '../../src/layout/read/lines.js';
import { WrapPlacementRefusal } from '../../src/layout/placement-refusal.js';
import { portId } from '../../src/layout/skeleton-graph.js';
import type { LayoutModel } from '../../src/model/layout.js';

const fixture = (name: string) => readFileSync(new URL('../../goldens/synthetic/' + name + '.yaml', import.meta.url), 'utf8');
const lay = (yaml: string, extra: Parameters<typeof layout>[1] = {}) =>
  layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt, ...extra });

it.each([
  ['a-leaf-with-two-links-to-one-bar-wraps', 2, undefined, 17.5],
  ['a-bundle-and-a-single-link-on-one-face', 3, undefined, 17.5],
  ['a-bundle-over-a-bar-rises-no-jog', 2, undefined, 17.5],
  ['a-weighted-bundle-keeps-its-member-gap', 2, undefined, 19],
  ['two-bundles-on-one-face-stand-side-by-side', 4, [0, 82.75, 185.5, 268.25], 17.5],
] as const)('%s places its bundle blocks on both lines', async (name, slots, offsets, pitch) => {
  for (const suffix of ['', '-reversed']) {
    const model = await lay(fixture(name + suffix)), wrap = model.rowWraps?.[0];
    expect(model.wrapRequests?.[0], JSON.stringify(model.wrapRequests)).toMatchObject({ state: 'wrap' });
    expect(wrap?.lines).toBe(2);
    expect(wrap?.widths).toEqual([110, 110, 110, 110]);
    if (offsets) expect(wrap?.offsets).toEqual(offsets);
    expect(wrap?.stems).toHaveLength(2 * slots);
    for (const face of wrap!.held) {
      expect(face.ports).toHaveLength(slots);
      expect(face.x.slice(1).map((x, i) => x - face.x[i]!)).toEqual(Array<number>(slots - 1).fill(pitch));
    }
    const stage5 = await placed(fixture(name + suffix));
    expect(stage5.rowWraps?.[0]?.held).toEqual(wrap!.held);
    const byId = new Map(wrap!.held.map(face => [face.node, face]));
    for (const bundle of model.bundles) {
      expect(bundle.lead).toMatch(/^leaf/);
      const block = byId.get(bundle.lead!)!;
      const indices: number[] = [];
      for (const id of bundle.members) {
        const link = model.links.find(item => item.id === id)!;
        const { from, to } = link.attachments!;
        const leaf = from.node === bundle.lead ? from : to;
        indices.push(block.ports.indexOf(portId(leaf)));
        const member = findPort(model, leaf)!;
        expect(member.sideHint).toBeUndefined();
        expect(member.courseHint).toBeUndefined();
        expect(refused(model, link)).toBe(true);
        expect(hintRefusal(model, leaf)).toMatch(/bundle|wrap/);
        expect(farEndOwner(model, leaf.node, block.side)).toBe('wrap');
        expect(laneFaceOrder(model, leaf.node, block.side)).toBeUndefined();
        expect(model.courses?.some(course => course.link === id) ?? false).toBe(false);
        expect(planRoute(model).links.find(item => item.link === id)?.connectors ?? []).toEqual([]);
        const stem = stemOf(model, link, from === leaf ? 'from' : 'to');
        const segment = link.path!.segments[0]!;
        if (stem) {
          expect(Math.min(segment.from.y, segment.to.y)).toBeLessThanOrEqual(Math.min(stem.from.y, stem.to.y));
          expect(Math.max(segment.from.y, segment.to.y)).toBeGreaterThanOrEqual(Math.max(stem.from.y, stem.to.y));
        }
        expect(findPort(model, from)?.anchor?.x).toBe(findPort(model, to)?.anchor?.x);
        expect(link.path?.fixed).toBe(true);
        expect(pathBends(link)).toBe(0);
      }
      expect(Math.max(...indices) - Math.min(...indices)).toBe(bundle.members.length - 1);
    }
    const flat = await lay(fixture(name + suffix).replace('lines: 2', 'lines: 1'));
    const control = score(flat).snapshot;
    const { gates, metrics } = score(model).snapshot;
    expect([metrics.bends.total, metrics.crossings.count]).toEqual([control.metrics.bends.total, control.metrics.crossings.count]);
    expect([metrics.bends.total, metrics.crossings.count]).toEqual([0, 0]);
    if (name === 'two-bundles-on-one-face-stand-side-by-side') {
      expect(model.barDrops.filter(drop => drop.barCross.length)).toHaveLength(8);
      expect(gates.G3.passed).toBe(true);
    }
    expect(Object.entries(gates).filter(([, gate]) => !gate.passed), JSON.stringify(gates)).toEqual([]);
  }
});

it.each([
  ['authored-order-interleaves-bundle-blocks', 16, 8],
  ['authored-single-port-splits-a-bundle', 12, 4],
] as const)('%s declines by its face ports and responsible bundles', (name, ports, bundles) => {
  const original = resolve(parse(fixture(name)));
  const twin = resolve(parse(fixture(name + '-reversed')));
  const request = original.wrapRequests?.[0];
  expect(request).toMatchObject({ state: 'declined', reason: 'bundle-order' });
  expect(twin.wrapRequests).toEqual(original.wrapRequests);
  if (request?.state !== 'declined') throw new Error('Missing decline');
  expect(request.owners.filter(owner => owner.kind === 'port')).toHaveLength(ports);
  expect(request.owners.filter(owner => owner.kind === 'bundle')).toHaveLength(bundles);
  expect(restoreLayoutModel(JSON.stringify(original)).wrapRequests).toEqual(original.wrapRequests);
});

it('a bundle to a plain hub stays on one line until the plain-hub ticket', async () => {
  for (const suffix of ['', '-reversed']) {
    const model = await lay(fixture('a-bundle-to-a-plain-hub-keeps-one-line' + suffix));
    expect(model.wrapRequests?.[0]).toMatchObject({ state: 'declined', reason: 'unbuilt-plain-hub', owners: Array(8).fill(expect.objectContaining({ kind: 'link' })) });
    expect(model.rowWraps).toBeUndefined();
  }
});

const comparableModel = (model: LayoutModel) => comparable({ serializeLayoutModel }, model);
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, sorted(item)]));
}
const sortedSave = (model: LayoutModel) => JSON.stringify(sorted(JSON.parse(serializeLayoutModel(model))));

it('restores every returned bundle-wrap stage after sorting JSON keys', async () => {
  const yaml = fixture('a-leaf-with-two-links-to-one-bar-wraps');
  const stages = [resolve(parse(yaml)), await placed(yaml)];
  for (const stage of [rows, lanes, flanks, centre, bars, bundles]) stages.push(stage(stages.at(-1)!));
  stages.push(await lay(yaml));
  expect(stages.at(-1)?.rowWraps?.[0]?.lines).toBe(2);
  for (const model of stages) {
    const restored = restoreLayoutModel(sortedSave(model));
    expect(restored.rowWraps, model.stage).toEqual(model.rowWraps);
    expect(restored.bundles, model.stage).toEqual(model.bundles);
  }
  for (const model of stages.filter(item => item.rowWraps !== undefined)) {
    const draft = structuredClone(model), face = draft.rowWraps![0]!.held[0]!;
    face.slots.splice(0, 1);
    expect(() => restoreLayoutModel(sortedSave(draft)), model.stage).toThrow(/held face|held port|wrap/i);
  }
});

it('keeps acceptance, paths and slot identities under incidental reversal', async () => {
  const name = 'a-leaf-with-two-links-to-one-bar-wraps', yaml = fixture(name);
  const a = await lay(yaml);
  const same = async (text: string) => {
    const b = await lay(text);
    expect(b.rowWraps?.[0]?.lines).toBe(2);
    expect(firstDifference(comparableModel(a), comparableModel(b))).toBeUndefined();
  };
  await same(reversed(yaml, 'links'));
  // Interleave the tiers in nodes without reversing the authored order inside the row.
  const interleaved = yaml.replace(/^ {2}amber:.*\n/m, '').replace(/(^ {2}leaf0:.*\n)/m, '$1' + yaml.match(/^ {2}amber:.*\n/m)![0]);
  expect(interleaved).not.toBe(yaml);
  await same(interleaved);
  const reversedTie = await lay(fixture(name + '-reversed'));
  expect(reversedTie.rowWraps?.[0]?.units).toEqual([...a.rowWraps![0]!.units].reverse());
});

it.each([
  ['a-wrapped-bundle-clears-the-intervening-bar-name', 'stem-blocked', /name on bar/],
  ['a-counted-merge-keeps-the-row-on-one-line', 'bundle-bent', /bundle-.*amber/],
] as const)('%s keeps the one-line drawing and names its refusal', async (name, reason, text) => {
  for (const suffix of ['', '-reversed']) {
    const yaml = fixture(name + suffix);
    const model = await lay(yaml), control = await lay(yaml.replace('lines: 2', 'lines: 1'));
    expect(model.rowWraps).toBeUndefined();
    expect(model.wrapRequests?.[0]).toMatchObject({ state: 'refused', refusal: reason, text: expect.stringMatching(text) });
    expect(model.links.map(link => link.path)).toEqual(control.links.map(link => link.path));
    expect(score(model).snapshot.gates.G3.passed).toBe(true);
    expect(score(model).snapshot.metrics.crossings.count).toBe(score(control).snapshot.metrics.crossings.count);
    expect(score(model).snapshot.metrics.bends.total).toBe(score(control).snapshot.metrics.bends.total);
    expect(restoreLayoutModel(sortedSave(model)).wrapRequests).toEqual(model.wrapRequests);
    // The saved document holds the run's effective growth setting; a stem refusal's checkpoint is checked against it.
    expect(restoreLayoutModel(sortedSave(resolve(model.document, { wraps: model.wrapInput! }))).wrapRequests).toEqual(model.wrapRequests);
  }
});

it('the room choice improves overlay links and keeps the held bundle faces', async () => {
  const name = 'a-bundle-wrap-keeps-its-ports-in-the-room-choice';
  for (const suffix of ['', '-reversed']) {
    const yaml = fixture(name + suffix);
    const before = await lay(yaml, { testRoomOff: true }), after = await lay(yaml);
    expect(before.rowWraps?.[0]?.lines).toBe(2);
    expect(after.rowWraps?.[0]?.lines).toBe(2);
    expect(after.rowWraps?.[0]?.held).toEqual(before.rowWraps?.[0]?.held);
    expect(after.links.filter(link => link.bundle !== undefined).map(pathBends)).toEqual([0, 0, 0, 0]);
    const choice = after.chordRoom?.choice;
    if (suffix === '') expect(choice?.groups).toContain('access');
    if (choice) expect(choice.with.overlay.bent).toBeLessThan(choice.without.overlay.bent);
    expect(Object.values(score(after).snapshot.gates).every(gate => gate.passed)).toBe(true);
  }
});

it.each(['explicit', 'implicit'] as const)('an %s idle port splits the bundle on its held face', async mode => {
  for (const suffix of ['', '-reversed']) {
    const yaml = fixture('an-' + mode + '-idle-port-splits-a-bundle' + suffix);
    const resolved = resolve(parse(yaml));
    if (mode === 'explicit') {
      expect(resolved.wrapRequests?.[0]).toMatchObject({ state: 'declined', reason: 'bundle-order' });
    } else {
      expect(resolved.wrapRequests?.[0]).toMatchObject({ state: 'wrap' });
      expect(() => sidesOne(structuredClone(resolved))).toThrow(WrapPlacementRefusal);
      expect(() => sidesOne(structuredClone(resolved))).toThrow(expect.objectContaining({ stage: 'sides-one' }));
    }
    const model = await lay(yaml);
    expect(model.rowWraps).toBeUndefined();
    expect(model.wrapRequests?.[0]).toMatchObject(mode === 'explicit' ? { state: 'declined', reason: 'bundle-order' }
      : { state: 'refused', refusal: 'bundle-order', text: expect.stringMatching(/leaf[01]\.top.*idle/) });
    if (mode === 'implicit') {
      const record = model.wrapInput?.refused?.[0];
      expect(record?.proof).toMatchObject({ kind: 'bundle-order', ports: expect.arrayContaining([expect.stringContaining('idle')]) });
      const invalid = structuredClone(model);
      const proof = invalid.wrapInput!.refused![0]!.proof!;
      if (proof.kind !== 'bundle-order') throw new Error('Missing order proof');
      proof.ports[0] = 'not-a-port';
      expect(() => resolve(parse(yaml), { wraps: invalid.wrapInput! })).toThrow(/bundle-order.*owners/);
    }
    expect(restoreLayoutModel(sortedSave(model)).wrapRequests).toEqual(model.wrapRequests);
  }
});
