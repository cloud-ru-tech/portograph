import { GROUP_EDGE_LINK_CLEARANCE, DEFAULT_STROKE_WIDTHS } from '../../src/theme/geometry.js';
import { findPort } from '../../src/layout/row-paths.js';
import { laneRunKind } from '../../src/layout/lane-kind.js';
import { reservePlainWrapPaths } from '../../src/layout/wrap-gap-paths.js';
import { WrapPlacementRefusal } from '../../src/layout/placement-refusal.js';
import type { measureOverlayCourses } from '../../src/layout/course-measure.js';
import type { LayoutModel } from '../../src/model/layout.js';
import { portId } from '../../src/layout/skeleton-graph.js';
import { pathBends } from '../../src/layout/objective.js';
import { routedChordCandidate, spanCandidate } from '../../src/layout/frame-paths.js';
import { proposeFarEndOrder } from '../../src/layout/far-end-order.js';
import { faceSequence } from '../../src/layout/turn-order.js';
import { wrapRefusalText } from '../../src/layout/wrap-refusal-proof.js';
import { comparable, firstDifference, reversed } from '../../scripts/r3-lib.mjs';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from '../../src/parse/index.js';
import { layout } from '../../src/pipeline/index.js';
import { bands, bars, bundles, centre, flanks, lanes, rows, resolve, restoreLayoutModel, serializeLayoutModel } from '../../src/internal.js';
import { score } from '../../src/score/index.js';
import { keepsWrapFarSlots, stemOf } from '../../src/layout/read/lines.js';
import { tierGapPlans } from '../../src/layout/gap-plan.js';
import { planRoute } from '../../src/route/plan.js';
import { createAttempt, placed } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { hintRefusal } from '../../src/layout/side-hints.js';
import { nodeTier } from '../../src/layout/read/tier.js';
import { near } from '../../src/geometry/planar.js';

const sheet = (name: string) => readFileSync(new URL('../../goldens/synthetic/' + name + '.yaml', import.meta.url), 'utf8');
const lay = (yaml: string, extra: Parameters<typeof layout>[1] = {}) =>
  layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt, ...extra });
const sortedSave = (model: Awaited<ReturnType<typeof lay>>) => JSON.stringify(JSON.parse(serializeLayoutModel(model)), (_key, value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value);

it.each([true, false])('fixes the far stems without growing the hub (moveBeforeGrow=%s)', async mode => {
  for (const suffix of ['', '-reversed']) {
    const yaml = sheet('a-far-line-node-under-a-plain-hub-takes-a-stepped-part' + suffix).replace('moveBeforeGrow: true', 'moveBeforeGrow: ' + mode);
    const model = await lay(yaml);
    expect(model.rowWraps?.[0]?.lines, JSON.stringify(model.wrapRequests)).toBe(2);
    expect(model.nodes.hub!.bounds!.width).toBe(110);
    expect(model.parentSpreads?.hub).toBeUndefined();
    const [wrap] = model.rowWraps!;
    expect(wrap!.stems).toHaveLength(2);
    const stage = bands(bundles(bars(centre(flanks(lanes(rows(await placed(yaml))))))));
    const plans = tierGapPlans(stage);
    const { gap, plan } = plans[0]!;
    expect(plan.crossings).toEqual([]);
    // Floor or the highest packed row plus its lower need, Section 3 of tier-gap-rows.md.
    // These parts meet no foreign leg. Their only lower obstacle is the rack edge.
    const edge = GROUP_EDGE_LINK_CLEARANCE + DEFAULT_STROKE_WIDTHS.path / 2;
    const required = Math.max(60, ...plan.parts.filter(part => part.shape === 'stepped').map(part => part.rows[0]! - gap.low + Math.max(edge, part.depth)));
    expect(plan.height).toBeCloseTo(required, 6);
    expect(gap.high - gap.low).toBeGreaterThanOrEqual(required);
    expect(plan.growth).toBe(0);
    const asks = planRoute(stage, plans);
    for (const stem of wrap!.stems) {
      const link = model.links.find(item => item.id === stem.link)!;
      const interval = stemOf(model, link, 'from') ?? stemOf(model, link, 'to');
      expect(interval).toBeDefined();
      const p = plans.flatMap(({ plan }) => plan.parts).find(part => part.link === link.id);
      expect(p?.shape, link.id).toBe('stepped');
      expect(asks.links.find(item => item.link === link.id)?.connectors ?? []).toEqual([]);
      expect(link.path?.segments.some(run => near(run.from.x, interval!.from.x) && near(run.to.x, interval!.to.x)
        && Math.min(run.from.y, run.to.y) <= Math.min(interval!.from.y, interval!.to.y)
        && Math.max(run.from.y, run.to.y) >= Math.max(interval!.from.y, interval!.to.y))).toBe(true);
      const ref = link.attachments!.from.node === stem.node ? link.attachments!.from : link.attachments!.to;
      expect(nodeTier(model, stem.node)).toBe(1);
      expect(hintRefusal(model, ref, stem.side)).toBeDefined();
    }
    expect(model.courses?.filter(course => model.links.some(link => link.id === course.link && [link.attachments!.from.node, link.attachments!.to.node].some(node => model.document.nodes[node]!.group === 'rack'))) ?? []).toEqual([]);
    expect(Object.entries(score(model).snapshot.gates).filter(([, gate]) => !gate.passed)).toEqual([]);
    expect(restoreLayoutModel(sortedSave(model)).rowWraps).toEqual(model.rowWraps);
  }
});


const starter = 'a-far-line-node-under-a-plain-hub-takes-a-stepped-part';
const tally = (model: LayoutModel) => {
  const { counts, counters } = score(model).snapshot;
  return [counts.routed.turns, counts.overlay.turns, counts.routed.crossings, counts.overlay.crossings.pairs,
    counters.overlayTrackShares ?? 0, counters.removedLinks];
};
const control = (yaml: string) => yaml.replace('lines: 2', 'lines: 1');
const twins = (name: string) => [sheet(name), sheet(name + '-reversed')];
const stage7e = async (yaml: string) => bundles(bars(centre(flanks(lanes(rows(await placed(yaml)))))));
const pass = (model: LayoutModel) => expect(Object.entries(score(model).snapshot.gates).filter(([, gate]) => !gate.passed)).toEqual([]);

it.each([
  ['a-far-line-node-under-a-plain-hub-takes-a-stepped-part', 6, 0, 0, 0],
  ['a-hub-that-feeds-a-wrapped-and-an-unwrapped-row', 8, 4, 0, 0],
  ['a-row-between-a-plain-hub-and-a-bar', 6, 0, 0, 0],
  ['a-wrapped-row-that-is-a-parent', 8, 0, 0, 0],
  ['a-wrapped-row-widens-no-hub', 6, 0, 0, 0],
  ['a-complete-block-into-a-wrapped-row-is-declined', 6, 0, 1, 1],
] as const)('%s keeps both lines and pins the route against one line', async (name, turns, flatTurns, x, flatX) => {
  for (const yaml of twins(name)) {
    const model = await lay(yaml), flat = await lay(control(yaml));
    expect(model.rowWraps?.[0]?.lines, JSON.stringify(model.wrapRequests)).toBe(2);
    expect(model.freeze?.wrapGapPaths?.length).toBeGreaterThan(0);
    pass(model);
    pass(flat);
    expect(tally(model)).toEqual([turns, 0, x, 0, 0, 0]);
    expect(tally(flat)).toEqual([flatTurns, 0, flatX, 0, 0, 0]);
  }
});

it.each([true, false])('does not spread a below-anchor hub for a wrap in mode %s', async mode => {
  const yaml = sheet('a-wrapped-row-widens-no-hub').replace('moveBeforeGrow: true', 'moveBeforeGrow: ' + mode);
  const model = await lay(yaml);
  const one = await lay(control(yaml));
  expect(model.rowWraps?.[0]?.lines).toBe(2);
  expect(model.anchorTier).toBe(0);
  expect(model.nodes.hub!.bounds!.width).toBe(110);
  expect(model.parentSpreads?.hub).toBeUndefined();
  expect(one.parentSpreads?.hub?.width).toBeGreaterThan(110);
});

it('declines the complete block and both direct families before routing', async () => {
  const yaml = sheet('a-complete-block-into-a-wrapped-row-is-declined');
  const resolved = resolve(parse(yaml));
  expect(resolved.wrapRequests?.[0]?.state).toBe('wrap');
  expect(resolved.fanFamilies).toBeUndefined();
  expect(resolved.diagnostics).toContainEqual(expect.objectContaining({ code: 'SOLID_BLOCK_DECLINED',
    message: expect.stringContaining('wrapped-row'), owners: resolved.links.map(link => link.owner) }));
  expect(resolve(parse(control(yaml))).fanFamilies?.some(family => family.kind === 'solid')).toBe(true);
  const model = await lay(yaml);
  expect(model.rowWraps?.[0]?.lines).toBe(2);
  expect(model.directFamilies).toBeUndefined();
  expect(model.diagnostics.filter(note => note.code === 'DIRECT_FAMILY_DECLINED')).toHaveLength(2);
  for (const link of model.links) {
    expect(routedChordCandidate(model, link)).toBe(false);
    expect(spanCandidate(model, link)).toBe(false);
  }
});

it('seats only the two unwrapped feeds and keeps G5 on a mixed hub face', async () => {
  for (const yaml of twins('a-hub-that-feeds-a-wrapped-and-an-unwrapped-row')) {
    const model = await lay(yaml);
    expect(model.rowWraps?.[0]?.lines).toBe(2);
    const ports = model.nodes.hub!.ports.filter(port => port.ref.name === 'h4' || port.ref.name === 'h5').map(port => portId(port.ref)).sort();
    expect([...(model.alignmentSeats?.hub?.ports ?? [])].sort()).toEqual(ports);
    expect(score(model).snapshot.gates.G5.passed).toBe(true);
    expect(proposeFarEndOrder(model).faces).toEqual([]);
    const current = faceSequence(model, 'hub', 'bottom', 'engine')!;
    expect(keepsWrapFarSlots(model, current, current)).toBe(true);
    expect(keepsWrapFarSlots(model, current, [...current].reverse())).toBe(false);
  }
});

it('keeps the bar drops fixed and protects a wrapped parent', async () => {
  for (const yaml of twins('a-row-between-a-plain-hub-and-a-bar')) {
    const model = await lay(yaml);
    expect(model.rowWraps?.[0]?.lines).toBe(2);
    for (const link of model.links.filter(item => item.attachments?.to.node === 'rail')) {
      expect(link.path?.fixed).toBe(true);
      expect(pathBends(link)).toBe(0);
    }
    expect(model.rowWraps?.[0]?.held.some(face => face.side === 'bottom')).toBe(true);
  }
  for (const yaml of twins('a-wrapped-row-that-is-a-parent')) {
    const model = await lay(yaml);
    expect(model.rowWraps?.[0]?.lines).toBe(2);
    expect(model.nodes.flax!.bounds!.width).toBe(110);
    expect(model.parentSpreads?.flax).toBeUndefined();
    expect(model.alignmentSeats?.flax).toBeUndefined();
  }
});

it.each([
  ['a-wrap-stem-that-needs-a-transit-lane', 'transit', 'lanes'],
  ['a-jogged-drop-refuses-a-wrap-even-outside-the-row', 'jog', 'bands'],
] as const)('%s returns a typed refusal and retries on one line', async (name, shape, stage) => {
  for (const yaml of twins(name)) {
    const write = async () => bands(await stage7e(yaml));
    await expect(write()).rejects.toMatchObject({ stage, refused: [expect.objectContaining({ refusal: 'stem-shape' })] });
    const model = await lay(yaml), flat = await lay(control(yaml));
    expect(model.rowWraps).toBeUndefined();
    expect(model.wrapRequests?.[0]).toMatchObject({ state: 'refused', refusal: 'stem-shape' });
    const proof = model.wrapInput!.refused![0]!.proof!;
    expect(proof).toMatchObject({ kind: 'stem-shape', witness: { shape } });
    expect(tally(model)).toEqual(tally(flat));
    expect(model.links.map(link => link.path)).toEqual(flat.links.map(link => link.path));
    pass(model);
    const early = resolve(parse(yaml), { wraps: model.wrapInput! });
    for (const saved of [early, model]) {
      expect(restoreLayoutModel(sortedSave(saved)).wrapInput).toEqual(model.wrapInput);
      const bad: LayoutModel = JSON.parse(sortedSave(saved));
      const entry = bad.wrapInput!.refused![0]!;
      if (entry.proof?.kind !== 'stem-shape') throw new Error('Missing refusal witness');
      entry.proof.own = portId({ node: 'hub', name: 'h0', ordinal: 1 });
      entry.text = wrapRefusalText(entry.proof);
      if (bad.freeze) bad.freeze.wrapInput = structuredClone(bad.wrapInput!);
      expect(() => restoreLayoutModel(JSON.stringify(bad))).toThrow(/wrapInput.*stem-shape/);
    }
  }
});

it('restores every returned stage and checks each saved gap path by link id', async () => {
  const yaml = sheet(starter), first = await placed(yaml);
  const m6 = rows(first), m7a = lanes(m6), m7b = flanks(m7a), m7c = centre(m7b), m7d = bars(m7c), m7e = bundles(m7d), m7f = bands(m7e);
  for (const model of [resolve(parse(yaml)), first, m6, m7a, m7b, m7c, m7d, m7e, m7f, await lay(yaml)]) {
    const restored = restoreLayoutModel(sortedSave(model));
    expect(restored.rowWraps).toEqual(model.rowWraps);
    expect(restored.freeze?.wrapGapPaths).toEqual(model.freeze?.wrapGapPaths);
  }
  const available = m7f.freeze!.wrapGapPaths!;
  const restore = (mutate: (copy: typeof available) => void) => {
    const copy: LayoutModel = JSON.parse(sortedSave(m7f));
    mutate(copy.freeze!.wrapGapPaths!);
    return restoreLayoutModel(JSON.stringify(copy));
  };
  expect(restore(copy => copy.reverse()).freeze?.wrapGapPaths).toEqual(available);
  expect(() => restore(copy => { copy.pop(); })).toThrow(/does not hold/);
  expect(() => restore(copy => copy.push(copy[0]!))).toThrow(/duplicate/);
  expect(() => restore(copy => { copy[0]!.link = 'foreign'; })).toThrow(/foreign/);
  expect(() => restore(copy => { copy[0]!.points[1]!.y = copy[0]!.points.at(-1)!.y - 10; })).toThrow(/does not hold/);
});

it('keeps geometry under incidental node and link reversals', async () => {
  const yaml = sheet(starter), original = await lay(yaml);
  expect(original.rowWraps?.[0]?.lines).toBe(2);
  // Keep the declaration ties within the rack. Moving the hub's declaration across the rack is incidental.
  const hub = yaml.match(/^ {2}hub:.*\n/m)![0];
  const moveHub = yaml.replace(hub, '').replace('links:\n', hub + 'links:\n');
  for (const source of [moveHub, reversed(yaml, 'links')]) {
    expect(source).not.toBe(yaml);
    expect(firstDifference(comparable({ serializeLayoutModel }, original), comparable({ serializeLayoutModel }, await lay(source)))).toBeUndefined();
  }
});

it('refuses a residual made by a foreign through-lane before routing', async () => {
  const yaml = sheet('a-residual-refuses-the-row');
  const ready = await stage7e(yaml), draft = structuredClone(ready);
  expect(ready.rowWraps?.[0]?.lines).toBe(2);
  const stem = [...ready.rowWraps![0]!.stems].sort((a, b) => a.port.localeCompare(b.port))[0]!;
  const link = ready.links.find(item => item.id === stem.link)!;
  const lane = draft.lanes.find(item => laneRunKind(item) === 'transit')!;
  expect(lane.owner.kind).toBe('link');
  const above = ready.tierBands.find(band => band.tier === 0)!.bounds!;
  const below = ready.tierBands.find(band => band.tier === 1)!.bounds!;
  const low = above.y + above.height, high = below.y;
  const ends = Object.values(link.attachments!).map(ref => findPort(ready, ref)!.anchor!.x);
  const x = (ends[0]! + ends[1]!) / 2;
  // Stage a real lane owner over the full gap. The normal lane ends at its band.
  lane.x = x;
  lane.bounds = { x: x - 1, y: low - 1, width: 2, height: high - low + 2 };
  delete draft.freeze!.wrapGapPaths;
  expect(tierGapPlans(draft).flatMap(({ plan }) => plan.residual)).toContainEqual(expect.objectContaining({ link: link.id, reason: 'crosses-lane' }));
  const connectors = planRoute(draft).links.find(item => item.link === link.id)?.connectors;
  expect(connectors?.length).toBeGreaterThan(0);
  let input: LayoutModel['wrapInput'];
  try { reservePlainWrapPaths(draft); } catch (error) {
    if (!(error instanceof WrapPlacementRefusal)) throw error;
    expect(error.stage).toBe('bands');
    expect(error.refused[0]?.proof).toMatchObject({ kind: 'stem-shape', witness: { shape: 'foreign-lane', link: 'id' in lane.owner ? lane.owner.id : '', tier: lane.tier } });
    input = { refused: error.refused };
  }
  expect(input?.refused).toHaveLength(1);
  expect(restoreLayoutModel(sortedSave(resolve(parse(yaml), { wraps: input! }))).wrapInput).toEqual(input);
});

it('keeps wrapped overlay ends free of courses and side hints in either room run', async () => {
  const yaml = sheet(starter).replace('layout: {', 'layout: {overlayOverBodies: true,')
    + '  - [hub, reed, {class: flow}]\n';
  let measured = false;
  const model = await lay(yaml, { testSideTrace(event) {
    if (event.ev !== 'overlay-courses') return;
    measured = true;
    expect((event.offer as ReturnType<typeof measureOverlayCourses>).courses).toEqual([]);
  } });
  expect(measured).toBe(true);
  const noRoom = await lay(yaml, { testRoomOff: true });
  for (const result of [model, noRoom]) {
    expect(result.rowWraps?.[0]?.lines).toBe(2);
    const overlay = result.links.find(link => link.layer === 'overlay')!;
    expect(result.courses?.some(course => course.link === overlay.id) ?? false).toBe(false);
    expect(hintRefusal(result, overlay.attachments!.to)).toMatch(/wrap/);
    expect(result.reservations?.some(entry => entry.producer === 'faceOrder'
      && entry.kind === 'farEndOrder' && result.groups.rack!.nodes.includes(entry.payload.node)) ?? false).toBe(false);
    expect(tally(result)).toEqual([6, 0, 0, 0, 0, 0]);
  }
});

it('retries when a heavy far stem reaches its own node name', async () => {
  const yaml = sheet('a-row-cycle-with-no-free-middle-is-left-to-the-router')
    .replace('lower: { tier: 1', 'lower: { lines: 2, tier: 1')
    .replace('v: { group: lower,', 'v: { size: {width: 100, height: 55}, group: lower,')
    .replace('weight: 12', 'weight: 20');
  const model = await lay(yaml), flat = await lay(control(yaml));
  expect(model.rowWraps).toBeUndefined();
  expect(model.wrapRequests?.[0]).toMatchObject({ state: 'refused', refusal: 'stem-blocked' });
  expect(model.wrapInput?.refused?.[0]?.proof).toMatchObject({ kind: 'stem-blocked', blocker: { kind: 'node-label', id: 'h2', role: 'node' } });
  expect(tally(model)).toEqual(tally(flat));
  expect(model.links.map(link => link.path)).toEqual(flat.links.map(link => link.path));
  expect(restoreLayoutModel(sortedSave(model)).wrapInput).toEqual(model.wrapInput);
});
