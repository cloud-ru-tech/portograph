import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layout, parse, score } from '../../src/index.js';
import { restoreLayoutModel } from '../../src/internal.js';
import { layoutBeforeFaceOrderForTest } from '../../src/pipeline/index.js';
import { offerOverlayTrial, selectOverlayTrial } from '../../src/pipeline/publication-fit.js';
import type { Course, LayoutLink, LayoutModel } from '../../src/index.js';
import { overlayChordAdmitted } from '../../src/layout/frame-paths.js';
import { compareOverlayPublications, judgeOverlayTrial, measureOverlayCourses } from '../../src/layout/course-measure.js';
import { overlayEndpoint } from '../../src/layout/overlay-paths.js';
import { findPort } from '../../src/layout/row-paths.js';
import { laneWallsBeside } from '../../src/layout/lanes.js';
import { pathBends } from '../../src/layout/objective.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

/**
 * Architecture ticket 15, phase 7 (the user's ruling Q1): an overlay link is a straight chord only where a routed chord would be; every other overlay between two
 * sub-tiers gets a planned course on side faces, reserved in placement (a perimeter lane of the overlay layer, padding rows) and drawn from the lane.
 */
const source = (name: string): string => readFileSync(new URL(`../../goldens/synthetic/${name}.yaml`, import.meta.url), 'utf8');
const SHEETS = {
  chord: 'a-sync-chord-through-the-middle-tier-leaves-the-gateway-clear',
  rank: 'a-lower-rank-under-the-chord-takes-side-faces',
  straight: 'an-overlay-chord-that-a-routed-chord-would-take-stays-straight',
  port: 'a-port-with-two-peers-in-two-directions-takes-a-side-per-link',
  yields: 'an-overlay-course-lane-yields-to-routed-alignment',
  drops: 'an-overlay-course-that-bends-a-routed-link-is-dropped',
} as const;
const run = (name: string, extra: Parameters<typeof layout>[1] = {}): Promise<LayoutModel> =>
  layout(parse(source(name)), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt, ...extra });
/** The same sheet with the overlay round off: the layout that main made before the rule of Q1. */
const before = (name: string): Promise<LayoutModel> => run(name, { testOverlayCourses: false });
const link = (model: LayoutModel, n: number): LayoutLink => model.links.find(item => item.id === `link-${n}`)!;
const overlays = (model: LayoutModel): LayoutLink[] => model.links.filter(item => item.layer === 'overlay');
const routedTurns = (model: LayoutModel) => model.links.filter(item => item.layer === 'routed').map(pathBends);
const turnsOf = (item: LayoutLink): number => {
  const segments = item.path!.segments, horizontal = (s: { from: { y: number }; to: { y: number } }): boolean => Math.abs(s.from.y - s.to.y) < 1e-6;
  return segments.slice(1).filter((s, i) => horizontal(s) !== horizontal(segments[i]!)).length;
};
const pure = (model: LayoutModel): string => { const copy: Partial<LayoutModel> = { ...model }; delete copy.runtime; return JSON.stringify(copy); };

describe('the admission rule of Q1', () => {
  it('refuses the chords that cross a foreign frame or a rank cell, and admits the chord with nothing on it', async () => {
    const chord = await before(SHEETS.chord), rank = await before(SHEETS.rank), straight = await before(SHEETS.straight);
    expect(overlays(chord).map(item => overlayChordAdmitted(chord, item))).toEqual([false, false]);
    // 07: three of the four chords are straight on main, and each one crosses the load balancers' rank cell.
    expect(overlays(rank).filter(item => item.path!.segments.length === 1)).toHaveLength(3);
    expect(overlays(rank).map(item => overlayChordAdmitted(rank, item))).toEqual([false, false, false, false]);
    expect(overlays(straight).map(item => overlayChordAdmitted(straight, item))).toEqual([true]);
  }, 60000);

  it('leaves an admitted chord straight, with no course, no lane and no re-run for it', async () => {
    const model = await run(SHEETS.straight);
    expect(link(model, 2).path!.segments).toHaveLength(1);
    expect(model.courses).toBeUndefined();
    expect(model.lanes.filter(lane => lane.kind === 'perimeter')).toEqual([]);
    expect(pure(model)).toBe(pure(await before(SHEETS.straight)));
  }, 60000);
});

describe('the offer', () => {
  it('offers a course only to a refused overlay that the baseline bent and the course unbends', async () => {
    const base = await before(SHEETS.rank);
    const offer = measureOverlayCourses(base, base);
    // 07: link 7 has 4 turns on main and gains; links 8, 9 and 10 are straight, so no course can gain by the unified order and none is offered.
    expect([...offer.promised].map(([id, item]) => [id, item.turns, item.base])).toEqual([['link-5', 2, 4]]);
    expect(offer.courses).toMatchObject([{ link: 'link-5', kind: 'overlay', side: 'left', from: { face: 'left' }, to: { face: 'left' }, runs: ['perimeter'] }]);
    const chord = await before(SHEETS.chord);
    expect([...measureOverlayCourses(chord, chord).promised.values()]).toEqual([{ turns: 2, base: 4 }, { turns: 2, base: 4 }]);
  }, 60000);

  it('offers nothing for an overlay that no routed chord would refuse', async () => {
    const base = await before(SHEETS.straight);
    expect(measureOverlayCourses(base, base).courses).toEqual([]);
  }, 60000);
});

describe('the course, reserved and drawn', () => {
  it('02: a lane of the overlay layer stands in each margin, and the path is the lane\'s geometry from face to face', async () => {
    const model = await run(SHEETS.chord);
    const lanes = model.lanes.filter(lane => lane.kind === 'perimeter');
    expect(lanes.map(lane => [lane.id, lane.layer, lane.side, lane.ring])).toEqual([['perimeter:link-2', 'overlay', 'left', 0], ['perimeter:link-4', 'overlay', 'right', 0]]);
    for (const item of overlays(model)) {
      const lane = lanes.find(entry => entry.owner.kind === 'link' && entry.owner.id === item.id)!, segments = item.path!.segments;
      // The router never sees an overlay: it reserves no fixed segment, and the path is derived from the lane.
      expect(item.fixedSegments).toBeUndefined();
      expect(segments).toHaveLength(3);
      expect(segments[1]!.from.x).toBe(lane.x);
      for (const [ref, point] of [[item.attachments!.from, segments[0]!.from], [item.attachments!.to, segments.at(-1)!.to]] as const) {
        const end = overlayEndpoint(model.nodes[ref.node], findPort(model, ref));
        expect(point).toEqual(end);
      }
    }
    expect(model.courses!.every(course => course.kind === 'overlay')).toBe(true);
    expect(Object.values(score(model).snapshot.gates).every(gate => gate.passed)).toBe(true);
    expect(model.removedLinks ?? []).toEqual([]);
  }, 60000);

  // The user's decision keeps the three straight chords of 07, so the four brackets of the solve are forced here to test the nesting.
  it('07, forced: the brackets of one margin nest, the outer one leaves the upper slot of the face, and no run crosses another', async () => {
    const courses: Course[] = [
      { link: 'link-9', kind: 'overlay', side: 'right', from: { face: 'right' }, to: { face: 'top' }, runs: ['perimeter', 'tier-gap'] },
      { link: 'link-10', kind: 'overlay', side: 'right', from: { face: 'right' }, to: { face: 'right' }, runs: ['perimeter'] },
      { link: 'link-5', kind: 'overlay', side: 'left', from: { face: 'left' }, to: { face: 'left' }, runs: ['perimeter'] },
      { link: 'link-6', kind: 'overlay', side: 'left', from: { face: 'left' }, to: { face: 'bottom' }, runs: ['perimeter', 'padding'] },
    ];
    const model = await run(SHEETS.rank, { testCourses: courses });
    const ring = (id: string): number => model.lanes.find(lane => lane.id === `perimeter:${id}`)!.ring!;
    expect(ring('link-6')).toBeGreaterThan(ring('link-5'));
    const y = (n: number): number => link(model, n).path!.segments[0]!.from.y;
    expect(y(6)).toBeLessThan(y(5));
    expect(score(model).snapshot.counts.overlay.crossings.pairs).toBe(0);
  }, 60000);

  it('restores from its JSON with the overlay courses and the lanes of the overlay layer', async () => {
    const model = await run(SHEETS.chord);
    const restored = restoreLayoutModel(JSON.stringify(model));
    expect(restored.courses).toEqual(model.courses);
    expect(restored.lanes.filter(lane => lane.kind === 'perimeter').map(lane => [lane.id, lane.layer, lane.x])).toEqual(model.lanes.filter(lane => lane.kind === 'perimeter').map(lane => [lane.id, lane.layer, lane.x]));
    for (const item of overlays(restored)) expect(item.path!.segments).toEqual(link(model, Number(item.id.slice(5))).path!.segments);
  }, 60000);
});

describe('the round', () => {
  it('does not spend a reference start on the extra trial, and an admitted chord stays', async () => {
    let reference: LayoutModel | undefined;
    const none = await run(SHEETS.chord, {
      testMaxReruns: 0,
      testSideTrace(event) { if (event.ev === 'overlay-reference') reference = event.reference as LayoutModel; },
    });
    expect(turnsOf(link(reference!, 2))).toBe(4);
    expect(turnsOf(link(none, 2))).toBe(2);
    expect(turnsOf(link(await run(SHEETS.chord), 2))).toBe(2);
    const straight = await run(SHEETS.straight);
    expect(pure(straight)).toBe(pure(await before(SHEETS.straight)));
  }, 60000);

  it('lets a routed node grow past an aligned overlay lane', async () => {
    const model = await run(SHEETS.yields);
    const lane = model.lanes.find(item => item.id === 'perimeter:link-2');
    expect(lane).toMatchObject({ aligned: true, layer: 'overlay', span: { top: 0, bottom: 1 } });
    expect(laneWallsBeside(model, model.groups.middle!)).not.toContain(lane);
    expect(model.nodes.pool!.bounds!.width).toBeGreaterThan(model.nodes.pool!.contentSize!.width);
    expect(routedTurns(model)).toEqual([0, 0, 0, 0]);
    expect(model.courses?.map(course => course.link)).toEqual(['link-2', 'link-3']);
  }, 60000);

  it('drops the offer that bends routed links and keeps the other offer', async () => {
    const trials: LayoutModel[] = [];
    const model = await run(SHEETS.drops, {
      testSideTrace(event) {
        if (event.ev === 'overlay-trial' && event.phase === 'alternative') trials.push(event.routedTrial as LayoutModel);
      },
    });
    expect(trials[0]?.courses?.map(course => course.link)).toEqual(['link-2', 'link-4']);
    expect(routedTurns(trials[0]!)).toEqual([0, 2, 2, 0]);
    expect(trials[1]?.courses?.map(course => course.link)).toEqual(['link-4']);
    expect(routedTurns(trials[1]!)).toEqual([0, 0, 0, 0]);
    expect(routedTurns(model)).toEqual([0, 0, 0, 0]);
    expect(model.courses?.map(course => course.link)).toEqual(['link-4']);
    expect(pathBends(link(model, 4))).toBe(2);
    expect(model.diagnostics.filter(item => item.code === 'OVERLAY_COURSE_DROPPED')).toEqual([
      expect.objectContaining({ owners: [
        { kind: 'link', id: 'link-2' }, { kind: 'link', id: 'link-5' }, { kind: 'link', id: 'link-6' },
      ], message: expect.stringContaining('the routed layer is worse') }),
    ]);
  }, 60000);

  it('names each course it takes, and loses no promise', async () => {
    const model = await run(SHEETS.chord);
    expect(model.diagnostics.filter(item => item.code === 'COURSE_TAKEN').map(item => (item.owners![0] as { id: string }).id).sort()).toEqual(['link-2', 'link-4']);
    expect(model.diagnostics.filter(item => item.code === 'COURSE_SHAPE_LOST')).toEqual([]);
  }, 60000);
});

describe('the judge of the overlay trial', () => {
  it.each([
    ['basic-e-ebgp-multihop', 2],
    ['challenge-22-bgp-ha-protocol', 4],
    ['challenge-40-mpls-core', 2],
  ] as const)('compares placement canvas growth at the same stage on %s', async (sheet, turns) => {
    const yaml = readFileSync(new URL(`../../goldens/bgplab/${sheet}.yaml`, import.meta.url), 'utf8');
    const model = await layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
    expect(score(model).snapshot.counts.overlay.turns).toBe(turns);
    expect(model.courses?.some(course => course.kind === 'overlay')).toBe(true);
  }, 60000);

  it('keeps the trial that gives the promised turns and costs the routed layer nothing', async () => {
    const base = await before(SHEETS.chord), trial = await run(SHEETS.chord), offer = measureOverlayCourses(base, base);
    expect(judgeOverlayTrial(base, trial, offer)).toMatchObject({ kept: true });
  }, 60000);

  it('refuses a trial whose course publishes more turns than it promised', async () => {
    const base = await before(SHEETS.chord), trial = await run(SHEETS.chord), offer = measureOverlayCourses(base, base);
    const greedy = { ...offer, promised: new Map([...offer.promised].map(([id, item]) => [id, { ...item, turns: 1 }] as const)) };
    const verdict = judgeOverlayTrial(base, trial, greedy);
    expect(verdict.kept).toBe(false);
    expect(verdict.reason).toContain('more turns than it promised');
  }, 60000);

  it('refuses a trial that bends, or crosses, more routed links than the baseline, whatever the overlay layer gains', async () => {
    // Sheet 12: the baseline keeps the approach (2 turns); the trial is the same sheet with no course (3 turns).
    const kept = await run(SHEETS.port), plain = await run(SHEETS.port, { testCourses: [] });
    const verdict = judgeOverlayTrial(kept, plain, { courses: [], promised: new Map() });
    expect(verdict.kept).toBe(false);
    expect(verdict.reason).toContain('routed layer is worse');
  }, 60000);
});

describe('the overlay review inputs', () => {
  const review = (name: string, extra?: Parameters<typeof layout>[1], end = layout) => end(parse(readFileSync(
    new URL(`../fixtures/overlay-courses/${name}.yaml`, import.meta.url), 'utf8')),
  { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt, ...extra });

  it('keeps the conflicting natural end arms of ab-41 off one track', async () => {
    const model = await review('ab-41');
    const { counters, counts } = score(model).snapshot;
    expect(counters.overlayTrackShares ?? 0).toBe(0);
    expect(counts.overlay.turns).toBeLessThanOrEqual(12);
    expect(counts.overlay.crossings.pairs).toBeLessThanOrEqual(2);
  }, 60000);

  it('reserves separate rows and keeps both natural end arms when the courses improve the layout', async () => {
    const model = await review('case-40');
    const lanes = model.lanes.filter(lane => lane.kind === 'perimeter' && lane.overlayArmOffset !== undefined);
    expect(lanes.map(lane => lane.id).sort()).toEqual(['perimeter:link-2', 'perimeter:link-3']);
    expect(new Set(lanes.map(lane => lane.overlayArmOffset)).size).toBe(2);
    const restored = restoreLayoutModel(JSON.stringify(model));
    expect(restored.lanes).toEqual(model.lanes);
    const { counters, counts } = score(restored).snapshot;
    expect(counters.overlayTrackShares ?? 0).toBe(0);
    expect(counts.overlay).toMatchObject({ turns: 8, crossings: { pairs: 3, points: 3 } });
  }, 60000);

  it('refuses a published trial when two arms still share a track', async () => {
    const base = await review('case-40'), trial = structuredClone(base);
    const first = link(trial, 2).path!.segments, second = link(trial, 3).path!.segments;
    const y = first[2]!.from.y;
    second[1]!.to.y = second[2]!.from.y = second[2]!.to.y = second[3]!.from.y = y;
    expect(judgeOverlayTrial(base, trial, { courses: [], promised: new Map() })).toMatchObject({
      kept: false, reason: 'the overlay trial shares more tracks (0 to 1)',
    });
  }, 60000);

  it.each([
    ['case-18', 2, 4],
    ['case-38', 2, 4],
    ['case-40', 4, 10],
  ] as const)('does not lose the published reference for %s', async (sheet, bent, turns) => {
    let reference: LayoutModel | undefined;
    const model = await review(sheet, { testSideTrace(event) {
      if (event.ev === 'overlay-reference') reference = event.reference as LayoutModel;
    } }, layoutBeforeFaceOrderForTest);
    expect(reference).toBeDefined();
    expect(score(reference!).snapshot.counts.overlay).toMatchObject({ bent, turns });
    expect(compareOverlayPublications(model, reference!)).toBeLessThanOrEqual(0);
  }, 60000);

  it.each(['case-18', 'case-40'])('finishes the reference before the bounded no-wall trial for %s', async sheet => {
    const baselines = new Set<unknown>(), starts: unknown[] = [];
    let completed = false;
    await review(sheet, { testSideTrace(event) {
      if (event.ev === 'overlay-reference') completed = true;
      if (event.ev === 'overlay-trial' && event.phase === 'alternative') {
        expect(completed).toBe(true);
        baselines.add(event.routedBase);
      }
      if (event.ev === 'overlay-extra-starts') starts.push(event.starts);
    } }, layoutBeforeFaceOrderForTest);
    expect(baselines.size).toBe(1);
    expect(starts).toEqual([sheet === 'case-18' ? 1 : 2]);
  }, 60000);

  it('keeps the wrap policy when the selected reference runs its extra overlay trial', async () => {
    const input = readFileSync(new URL('../fixtures/overlay-courses/case-18.yaml', import.meta.url), 'utf8')
      .replace('groups:\n', 'groups:\n  shelf: {tier: 3, lines: 2}\n  spare: {tier: 4, lines: 2}\n')
      .replace('nodes:\n', 'nodes:\n  elm: {group: shelf}\n  fir: {group: shelf}\n  pine: {group: spare}\n  yew: {group: spare}\n');
    const order: string[] = [], starts: unknown[] = [];
    const model = await layout(parse(input), {
      createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt,
      testWrapRefusals: [{ at: 1, group: 'spare' }],
      testSideTrace(event) {
        if (event.ev === 'overlay-reference' || event.ev === 'overlay-published') order.push(event.ev);
        if (event.ev === 'overlay-extra-starts') { starts.push(event.starts); order.push(event.ev); }
      },
    });
    expect(order).toEqual(['overlay-reference', 'overlay-extra-starts', 'overlay-published']);
    expect(starts).toEqual([1]);
    expect(model.rowWraps?.map(item => item.group)).toEqual(['shelf']);
    expect(model.wrapInput?.refused).toEqual([expect.objectContaining({ source: 'spare', refusal: 'test' })]);
    // A discarded alternative still republishes its notes on the reference, not a JSON save.
    const note = { stage: 'placement', code: 'OVERLAY_COURSE_DROPPED', severity: 'info', message: 'A controlled omission.' } as const;
    offerOverlayTrial(model, async () => ({ notes: [note] }));
    const published = await selectOverlayTrial(model, {});
    expect(published).toEqual({ ...model, diagnostics: [...model.diagnostics, note] });
    expect(() => restoreLayoutModel(JSON.stringify(published))).toThrow(/wrapInput.*test/i);
  }, 60000);

  it('does not buy an omission with more overlay crossing pairs', async () => {
    const verdicts: unknown[] = [];
    const model = await review('ab-5', {
      testSideTrace(event) {
        if (event.ev === 'overlay-trial' && (event.routedTrial as LayoutModel).courses?.filter(course => course.kind === 'overlay').length === 2) {
          verdicts.push(event.verdict);
        }
      },
    });
    expect(verdicts).toContainEqual(expect.objectContaining({ kept: false, reason: 'the overlay trial increases overlay crossings or turns' }));
    const { counts, counters } = score(model).snapshot;
    expect(counts.overlay.crossings.pairs).toBeLessThanOrEqual(2);
    expect(counts.overlay.turns).toBeLessThanOrEqual(12);
    expect(counts.routed.bent).toBe(0);
    expect(counters.overlayTrackShares ?? 0).toBe(0);
  }, 60000);

  it('omits a course in a new crossing pair and keeps the remaining gain', async () => {
    const model = await review('ab-45');
    const { counts, counters } = score(model).snapshot;
    expect(model.courses?.map(course => course.link)).toEqual(['link-5', 'link-3']);
    expect(counts.overlay).toMatchObject({ turns: 7, crossings: { pairs: 2, points: 2 } });
    expect(counters.overlayTrackShares ?? 0).toBe(0);
  }, 60000);

  it('keeps the published no-course lift when an omission has a worse unified count', async () => {
    const baselines = new Set<LayoutModel>();
    const model = await review('ab-21', {
      testSideTrace(event) { if (event.ev === 'overlay-trial' && event.phase === 'alternative') baselines.add(event.routedBase as LayoutModel); },
    }, layoutBeforeFaceOrderForTest);
    expect(baselines.size).toBe(1);
    const [baseline] = baselines;
    expect(baseline!.stage).toBe('link-labels');
    expect(model.groupLifts?.find(entry => entry.offset > 0)?.units).toEqual(['terminal-a']);
    const { counts, counters } = score(model).snapshot;
    expect(counts.overlay).toMatchObject({ bent: 1, turns: 4, crossings: { pairs: 1, points: 2 } });
    expect(counts.routed.bent).toBe(0);
    expect(counters.overlayTrackShares ?? 0).toBe(0);
  }, 60000);

  it.each([
    [0, /perimeter:link-2.*perimeter:link-3|perimeter:link-3.*perimeter:link-2/],
    [10000, /perimeter:link-[23].*gap/],
  ] as const)('refuses invalid arm offsets of %s at the 7f checkpoint', async (offset, reason) => {
    const checkpoints: LayoutModel[] = [];
    await review('case-40', {
      testSideTrace(event) {
        if (event.ev === 'overlay-trial' && (event.verdict as { kept: boolean }).kept) checkpoints.push(event.trial as LayoutModel);
      },
    });
    const model = structuredClone(checkpoints.find(item => item.lanes.some(lane => lane.overlayArmOffset !== undefined))!);
    expect(model.stage).toBe('bands');
    expect(model.lanes.filter(lane => lane.overlayArmOffset !== undefined)).toHaveLength(2);
    expect(() => restoreLayoutModel(JSON.stringify(model))).not.toThrow();
    for (const lanes of [model.lanes, model.freeze!.placement!.lanes]) {
      for (const lane of lanes) if (lane.overlayArmOffset !== undefined) lane.overlayArmOffset = offset;
    }
    expect(() => restoreLayoutModel(JSON.stringify(model))).toThrow(reason);
  }, 60000);

  it('keeps the legal placement of a batch whose free placement loses a routed chord', async () => {
    const model = await review('ab-58');
    expect(model.courses?.map(course => course.link)).toEqual(['link-5', 'link-6']);
    expect(routedTurns(model)).toEqual([0, 0, 0, 0]);
    expect(score(model).snapshot.counts.overlay).toMatchObject({ turns: 5, crossings: { pairs: 0 } });
  }, 60000);

  it('names the refused 7e chord and drops the offer that harms it in a free trial', async () => {
    const failures: Record<string, unknown>[] = [];
    let candidate: LayoutModel | undefined;
    const model = await review('ab-58', {
      testSideTrace(event) {
        if (event.ev === 'overlay-refused' && event.phase === 'alternative') failures.push(event);
        if (event.ev === 'overlay-published') candidate = event.candidate as LayoutModel | undefined;
      },
    });
    expect(failures[0]).toMatchObject({ routedLinks: ['link-7'], why: expect.stringContaining('stage 7e') });
    expect(candidate?.courses?.map(course => course.link)).toEqual(['link-5']);
    expect(model.courses?.map(course => course.link)).toEqual(['link-5', 'link-6']);
    expect(model.diagnostics.find(item => item.code === 'OVERLAY_COURSE_DROPPED')).toMatchObject({
      owners: [{ kind: 'link', id: 'link-6' }, { kind: 'link', id: 'link-7' }],
    });
  }, 60000);

  it('tests an end on affected routed geometry before the smallest turn gain', async () => {
    const trials: LayoutModel[] = [];
    const selected = new Set(['link-2', 'link-3', 'link-5']);
    const model = await review('case-128', {
      testSideTrace(event) {
        if (event.ev === 'overlay-courses') {
          const offer = event.offer as ReturnType<typeof measureOverlayCourses>;
          offer.courses = offer.courses.filter(course => selected.has(course.link));
          for (const id of offer.promised.keys()) if (!selected.has(id)) offer.promised.delete(id);
        }
        if (event.ev === 'overlay-trial' && event.phase === 'alternative') trials.push(event.routedTrial as LayoutModel);
      },
    });
    expect(trials[0]?.courses?.map(course => course.link)).toEqual(['link-3', 'link-5', 'link-2']);
    expect(trials[1]?.courses?.map(course => course.link)).toEqual(['link-3', 'link-2']);
    expect(model.courses?.map(course => course.link)).toEqual(['link-3', 'link-2']);
    expect(routedTurns(model)).toEqual([0, 0, 0, 0, 0, 0]);
  }, 60000);

  it('drops the largest affected gain first and names its routed owners', async () => {
    const model = await review('case-157');
    expect(model.diagnostics.find(item => item.code === 'OVERLAY_COURSE_DROPPED')).toMatchObject({
      owners: ['link-7', 'link-8', 'link-9', 'link-12'].map(id => ({ kind: 'link', id })),
      message: expect.stringContaining('the routed layer is worse'),
    });
  }, 60000);

  it('names the owners when the alternative spends both starts', async () => {
    const model = await review('ab-5');
    expect(model.diagnostics.find(item => item.code === 'OVERLAY_COURSE_RETRY_BOUND')).toMatchObject({
      owners: ['link-2', 'link-3', 'link-4', 'link-8'].map(id => ({ kind: 'link', id })),
      message: expect.stringContaining('retry limit'),
    });
  }, 60000);

  it('keeps the card fixture at its lower overlay crossing count', async () => {
    const input = readFileSync(new URL('../../goldens/synthetic/a-refused-close-up-of-card-nodes-keeps-the-node-labels-in-order.yaml',
      import.meta.url), 'utf8');
    const model = await layout(parse(input), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
    const { counters, counts } = score(model).snapshot;
    expect(counts.routed).toMatchObject({ bent: 6, turns: 12, crossings: 3 });
    expect(counts.overlay).toMatchObject({ turns: 30, crossings: { pairs: 85, points: 90 } });
    expect(counters.overlayTrackShares ?? 0).toBe(0);
  }, 60000);
});
