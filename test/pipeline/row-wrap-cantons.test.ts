import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from '../../src/parse/index.js';
import { layout } from '../../src/pipeline/index.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { pathBends } from '../../src/layout/objective.js';
import { refused } from '../../src/layout/course-measure.js';
import { hintRefusal } from '../../src/layout/side-hints.js';
import { farEndOwner } from '../../src/layout/far-end-order.js';
import { laneFaceOrder } from '../../src/layout/turn-order.js';
import { skeletonBandFaults } from '../../src/layout/skeleton-geometry.js';
import { gapBandDemand } from '../../src/layout/gap-band.js';
import { comparable, firstDifference, reversed } from '../../scripts/r3-lib.mjs';
import { resolve, restoreLayoutModel, serializeLayoutModel } from '../../src/internal.js';
import { bottom, right } from '../../src/geometry/planar.js';
import type { LayoutModel, Rect } from '../../src/model/index.js';
import { score } from '../../src/score/index.js';

const fixture = (name: string) => readFileSync(new URL('../../goldens/synthetic/' + name + '.yaml', import.meta.url), 'utf8');
const twins = (name: string) => [fixture(name), fixture(name + '-reversed')];
const lay = (yaml: string, extra: Parameters<typeof layout>[1] = {}) =>
  layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt, ...extra });
const oneLine = (yaml: string) => yaml.replace(/lines: [23]/, 'lines: 1');
const comparableModel = (model: LayoutModel) => comparable({ serializeLayoutModel }, model);
const frameBox = (model: LayoutModel, id: string): Rect => model.frames!.find(frame => frame.id === id)!.box;
const inside = (outer: Rect, inner: Rect) => inner.x >= outer.x && inner.y >= outer.y && right(inner) <= right(outer) && bottom(inner) <= bottom(outer);
const band = (model: LayoutModel, tier: number) => model.tierBands.find(item => item.tier === tier)!.bounds!;

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, sorted(item)]));
}

/** The numbers pinned against the one-line control (R7): bends, crossings and overlay track shares. */
function shape(model: LayoutModel) {
  const snapshot = score(model).snapshot;
  return {
    bends: model.links.reduce((sum, link) => sum + (pathBends(link) ?? 0), 0),
    crossings: snapshot.metrics.crossings.count,
    overlayCrossings: snapshot.counts.overlay.crossings.pairs,
    trackShares: snapshot.counters.overlayTrackShares ?? 0,
    removed: snapshot.counters.removedLinks,
  };
}

it('a member of a canton is selected: ticket 30 removed unbuilt-canton', () => {
  for (const yaml of twins('a-wrap-in-a-canton')) {
    const model = resolve(parse(yaml));
    expect(model.wrapRequests).toEqual([expect.objectContaining({ source: 'row', cells: ['row#0'], state: 'wrap', group: 'row#0', lines: 2 })]);
    expect(model.diagnostics.some(note => note.code === 'ROW_WRAP_DECLINED')).toBe(false);
  }
});

it('a-wrapped-member-of-a-canton places its lines, keeps its drops straight and grows the canton frame', async () => {
  const control = shape(await lay(oneLine(fixture('a-wrapped-member-of-a-canton'))));
  // The bar ports have no authored order: the stage-4 order of the leaves follows their declaration, and the bar follows the leaves.
  const orders = [['leaf0', 'leaf1', 'leaf2', 'leaf3'], ['leaf3', 'leaf2', 'leaf1', 'leaf0']];
  for (const [at, yaml] of twins('a-wrapped-member-of-a-canton').entries()) {
    const model = await lay(yaml);
    expect(model.wrapRequests).toEqual([expect.objectContaining({ source: 'shelf', cells: ['shelf#0'], state: 'wrap', lines: 2 })]);
    const wrap = model.rowWraps![0]!;
    expect(wrap).toMatchObject({ group: 'shelf#0', lines: 2, tops: [0, 81.5], offsets: [0, 29, 143, 172] });
    const order = orders[at]!;
    expect(wrap.units.flat()).toEqual(order);
    expect(wrap.held).toHaveLength(4);
    // The far line is the lower one: its two leaves take a stem through the near line.
    expect(wrap.stems.map(stem => stem.node).sort()).toEqual([order[1], order[3]].sort());
    for (const link of model.links) {
      expect(pathBends(link), link.id).toBe(0);
      expect(link.path?.fixed, link.id).toBe(true);
    }
    expect(score(model).snapshot.passed).toBe(true);
    // Band, containment and separation: none fails for the taller member (the measure of the first step).
    expect(skeletonBandFaults(model)).toEqual([]);
    const zone = frameBox(model, 'zone'), shelf = frameBox(model, 'shelf'), foot = frameBox(model, 'foot');
    expect(inside(zone, shelf) && inside(zone, foot)).toBe(true);
    expect(shelf.height).toBe(205);
    expect(foot.y - bottom(shelf)).toBe(60);
    expect(shape(model)).toEqual(control);
    // Ticket 43, 45 and 46 in the spec terms: no course, no side hint and no far-end or lane order on a wrapped member.
    for (const stem of wrap.stems) {
      const link = model.links.find(item => item.id === stem.link)!;
      const end = link.attachments!.from.node === stem.node ? link.attachments!.from : link.attachments!.to;
      expect(refused(model, link)).toBe(true);
      // The author route override is the first refusal here; either way the end takes no hint.
      expect(hintRefusal(model, end)).toBeDefined();
      expect(farEndOwner(model, stem.node, stem.side)).toBe('wrap');
      expect(laneFaceOrder(model, stem.node, stem.side)).toBeUndefined();
    }
    const members = new Set(wrap.units.flat());
    expect(model.courses?.some(course => model.links.some(link => link.id === course.link
      && (members.has(link.attachments!.from.node) || members.has(link.attachments!.to.node)))) ?? false).toBe(false);
    expect([...members].some(id => model.nodes[id]!.ports.some(port => port.sideHint || port.courseHint))).toBe(false);
    expect(restoreLayoutModel(JSON.stringify(sorted(JSON.parse(serializeLayoutModel(model))))).rowWraps).toEqual(model.rowWraps);
  }
});

it('a-wrapped-member-of-a-canton keeps its result when the links are reversed', async () => {
  const yaml = fixture('a-wrapped-member-of-a-canton');
  const a = await lay(yaml), b = await lay(reversed(yaml, 'links'));
  expect(a.rowWraps).toHaveLength(1);
  expect(firstDifference(comparableModel(a), comparableModel(b))).toBeUndefined();
});

it('a-wrapped-member-of-a-canton-with-overlay-links places the overlay wrap and keeps the one-line shape', async () => {
  const name = 'a-wrapped-member-of-a-canton-with-overlay-links';
  const control = shape(await lay(oneLine(fixture(name))));
  // Unlinked by routed links, the members keep their declared order (ruling of ticket 23): the twin reverses the row.
  const orders = [['tarn', 'vale', 'wold', 'yarn'], ['yarn', 'wold', 'vale', 'tarn']];
  for (const [at, yaml] of twins(name).entries()) {
    const model = await lay(yaml);
    expect(model.rowWraps).toEqual([expect.objectContaining({ group: 'shelf#0', lines: 2, tops: [0, 65.5], held: [], stems: [] })]);
    expect(model.rowWraps![0]!.units.flat()).toEqual(orders[at]);
    expect(score(model).snapshot.passed).toBe(true);
    expect(model.courses).toBeUndefined();
    // Ticket 43 (course round) and stage 2 (side hint) in the spec terms: the member end of each overlay link is refused by the wrap.
    for (const link of model.links) {
      expect(refused(model, link), link.id).toBe(true);
      expect(hintRefusal(model, link.attachments!.to), link.id).toMatch(/wrap/);
    }
    expect(shape(model)).toEqual(control);
    const bent = model.diagnostics.filter(note => note.code === 'ROW_WRAP_CHORD_BENT').length;
    expect(score(model).snapshot.counters.rowWraps).toEqual({ rows: 1, lines: 2, farLineEnds: 0, bentOverlay: bent });
    expect(inside(frameBox(model, 'zone'), frameBox(model, 'shelf'))).toBe(true);
  }
  const yaml = fixture(name);
  expect(firstDifference(comparableModel(await lay(yaml)), comparableModel(await lay(reversed(yaml, 'links'))))).toBeUndefined();
});

it('a-canton-holds-a-taller-member: lower bands move and the bottom title keeps its gap', async () => {
  const control = await lay(oneLine(fixture('a-canton-holds-a-taller-member')));
  expect(control.rowWraps).toBeUndefined();
  expect(band(control, 1).height).toBe(123);
  for (const yaml of twins('a-canton-holds-a-taller-member')) {
    const model = await lay(yaml);
    expect(model.rowWraps).toEqual([expect.objectContaining({ group: 'shelf#0', lines: 3, tops: [0, 65.5, 147] })]);
    expect(score(model).snapshot.passed).toBe(true);
    expect(skeletonBandFaults(model)).toEqual([]);
    expect(model.diagnostics.some(note => note.code === 'ROW_WRAP_REFUSED')).toBe(false);
    expect(band(model, 1)).toEqual({ x: 52, y: 179, width: 261.5, height: 254 });
    // Stage 6 seats every band at the bottom of the band above plus the gap or its band demand (`reseatBands`).
    expect(band(model, 2).y - bottom(band(model, 1))).toBe(60);
    const titleGap = band(model, 3).y - bottom(band(model, 2));
    expect(titleGap).toBe(63);
    expect(titleGap).toBe(gapBandDemand(model, 2, 3));
    const zone = frameBox(model, 'zone');
    for (const member of ['head', 'shelf', 'foot']) expect(inside(zone, frameBox(model, member)), member).toBe(true);
    expect(zone).toEqual({ x: 12, y: -8, width: 553.75, height: 651 });
    expect(band(model, 3).y).toBeGreaterThan(bottom(zone));
  }
});

it('restore rejects a stored canton-seat refusal: no stage raises it', async () => {
  const model = await lay(fixture('a-wrap-in-a-canton'), { testWrapRefusals: [{ group: 'row', at: 1 }] });
  expect(model.wrapInput?.refused).toEqual([expect.objectContaining({ source: 'row', refusal: 'test' })]);
  const raw = JSON.parse(serializeLayoutModel(model));
  raw.wrapInput.refused = [{ source: 'row', refusal: 'canton-seat', text: 'the band of row#0' }];
  expect(() => restoreLayoutModel(JSON.stringify(raw))).toThrow(/canton-seat/);
});

it('the score counts the wraps for ticket 08 only on a keyed sheet', async () => {
  const yaml = fixture('a-wrapped-member-of-a-canton');
  expect(score(await lay(yaml)).snapshot.counters.rowWraps).toEqual({ rows: 1, lines: 2, farLineEnds: 2, bentOverlay: 0 });
  expect(score(await lay(oneLine(yaml))).snapshot.counters.rowWraps).toEqual({ rows: 0, lines: 0, farLineEnds: 0, bentOverlay: 0 });
  expect(score(await lay(yaml.replace(', lines: 2', ''))).snapshot.counters).not.toHaveProperty('rowWraps');
});
