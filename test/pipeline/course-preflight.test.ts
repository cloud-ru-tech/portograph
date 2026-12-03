// @isolated-test The bypass check replaces the shared course preflight hook.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse, score, serializeLayoutModel } from '../../src/index.js';
import type { LayoutModel } from '../../src/index.js';
import { attemptCounters, resetAttemptCounters } from '../../src/layout/attempt-counters.js';
import { PlacementRefusal } from '../../src/layout/placement-refusal.js';
import type { Env } from '../../src/pipeline/env.js';
import { layoutBeforeFaceOrderForTest } from '../../src/pipeline/index.js';
import { close, type Refusal, type Round } from '../../src/pipeline/round.js';
import { course } from '../../src/pipeline/rounds.js';
import type { State } from '../../src/pipeline/state.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { withMoveBeforeGrow, withTheOldDefault } from '../layout/move-before-grow.js';
// One run of the command (dense-16x9 tickets 45 and 60): the tests marked below count what one run does, and the growth choice of the default runs
// a sheet that leaves a seat short a second time, with the option off. They write the option, which is the first run of the default.

const threeCantonYaml = readFileSync(new URL('../../goldens/synthetic/three-canton-groups-close-up-to-a-band-gap.yaml', import.meta.url), 'utf8');
const spineLeafYaml = readFileSync(new URL('../../goldens/real/private-datacenter-spine-leaf.yaml', import.meta.url), 'utf8');
const options = { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt };

const layoutHash = (model: LayoutModel): string => {
  const json = `${JSON.stringify({ ...model, runtime: { stages: [] } }, null, 2)}\n`;
  return createHash('sha256').update(json).digest('hex').slice(0, 12);
};

describe('course 7e preflight', () => {
  it('resets coursePreflight counters in resetAttemptCounters', () => {
    attemptCounters.coursePreflight.checked = 3;
    attemptCounters.coursePreflight.refusedAt7e = 2;
    resetAttemptCounters();
    expect(attemptCounters.coursePreflight).toEqual({ checked: 0, refusedAt7e: 0 });
  });

  it('refuses at preflight before calling bands and handles tolerated preflight errors', async () => {
    const events: string[] = [];
    const model = { fallbackUsed: false } as LayoutModel;
    const makeRound = (preflight: NonNullable<Round<Record<string, never>>['preflight']>, tolerates = false): Round<Record<string, never>> => ({
      id: 'course',
      label: 'rerun-course',
      routed: true,
      children: [],
      budget: { protects: [], tie: 0, visits: 1, again: false, retries: [], reopens: false, floor: 0 },
      enabled: () => true,
      gain: () => [0, 0, 0],
      skip: () => undefined,
      tolerates: (_error, phase) => tolerates && phase === 'bands',
      measure: async () => ({}),
      reserve: () => [],
      holdsAt7e: () => undefined,
      preflight,
      judge: () => { events.push('judge'); return undefined; },
      commit: () => { events.push('commit'); },
      refuse: (_env, _s, _o, r) => { events.push(`refuse:${r.at}:${r.why}`); },
    });
    const env = {
      options: {},
      bands: async (m: LayoutModel) => { events.push('bands'); return { model: m, moved: false, unmoved: undefined }; },
      route: async (m: LayoutModel) => { events.push('route'); return m; },
    } as unknown as Env;
    const state = { kept7e: model, base: model, kept: [] } as unknown as State;

    const refused: Refusal = { at: 'verdict', why: 'demoted chord removed at 7e' };
    const r1 = await close(env, state, makeRound(async () => refused), {}, { ledger: [], trial7e: model });
    expect(r1).toEqual(refused);
    expect(events).toEqual(['refuse:verdict:demoted chord removed at 7e']);

    events.length = 0;
    const r2 = await close(env, state, makeRound(async () => { throw new PlacementRefusal('course', 'route timed out'); }, true), {}, { ledger: [], trial7e: model });
    expect(r2?.at).toBe('bands');
    expect(r2?.why).toBe('route timed out');
    expect(events).toEqual(['refuse:bands:route timed out']);
  });

  it('needs no course preflight when the first freeze removes every bend', async () => {
    resetAttemptCounters();
    // Keep the option-off control. On dev 12f5a149 it had four bent links, ten bends and a course that preflight refused.
    // Field ticket 56 freezes the chords together and leaves no course to offer. The canton fixture below still checks a doomed offer.
    const model = await layoutBeforeFaceOrderForTest(withTheOldDefault(parse(spineLeafYaml)), options);
    expect(attemptCounters.coursePreflight).toEqual({ checked: 0, refusedAt7e: 0 });
    expect(attemptCounters.attempts).toBe(1);
    const snapshot = score(model).snapshot;
    expect(snapshot.counts.routed.turns + snapshot.counts.overlay.turns).toBe(0);
    expect(snapshot.metrics.crossings.count).toBe(11);
    expect(snapshot.counters.overlayTrackShares ?? 0).toBe(0);
    expect(snapshot.counters.removedLinks).toBe(0);
    expect(Object.values(snapshot.gates).flatMap(gate => gate.violations)).toEqual([]);
    // Omit the opt-out echo from the layout hash (dense-16x9 ticket 45). Dev's old hash was 5d3e4b78ae7e.
    const document = { ...model.document };
    delete document.layout;
    expect(layoutHash({ ...model, document })).toBe('b0f81f642af0');
  }, 60000);

  it('refuses the doomed course trial at 7e on goldens/synthetic/three-canton-groups-close-up-to-a-band-gap.yaml identically to bypassing preflight', async () => {
    resetAttemptCounters();
    let referenceAttempts: number | undefined;
    const withPreflight = await layoutBeforeFaceOrderForTest(withMoveBeforeGrow(parse(threeCantonYaml)), {
      ...options,
      testSideTrace(event) { if (event.ev === 'overlay-reference') referenceAttempts = attemptCounters.attempts; },
    });
    expect(attemptCounters.coursePreflight.checked).toBeGreaterThanOrEqual(1);
    expect(attemptCounters.coursePreflight.refusedAt7e).toBe(1);
    expect(referenceAttempts).toBe(1);

    const savedPreflight = course.preflight;
    course.preflight = async () => undefined;
    let withoutPreflight: LayoutModel;
    try {
      withoutPreflight = await layoutBeforeFaceOrderForTest(withMoveBeforeGrow(parse(threeCantonYaml)), options);
    } finally {
      if (savedPreflight !== undefined) course.preflight = savedPreflight;
      else delete course.preflight;
    }
    expect(serializeLayoutModel({ ...withPreflight, runtime: { stages: [] } }))
      .toBe(serializeLayoutModel({ ...withoutPreflight, runtime: { stages: [] } }));
  }, 60000);
});
