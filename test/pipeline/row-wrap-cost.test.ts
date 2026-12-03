import { writeFileSync } from 'node:fs';
import process from 'node:process';
import { expect, it } from 'vitest';
import { parse } from '../../src/parse/index.js';
import { layout } from '../../src/pipeline/index.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { attemptCounters, resetAttemptCounters } from '../../src/layout/attempt-counters.js';
import { score } from '../../src/score/index.js';

/**
 * The cost test of row-wrap.md, Section 16 (field ticket 30). The sheet is made here, not by the fabric generator of ticket 31: a bar of
 * `count` bottom ports over one row of `count` leaves, each leaf fed by one routed drop. Only the line count changes between two sheets.
 */
function costSheet(lines: number, count = 12): string {
  const ports = Array.from({ length: count }, (_, at) => `{ name: p${at}, side: bottom }`).join(', ');
  const leaves = Array.from({ length: count }, (_, at) => `  leaf${at}: { group: shelf, size: { width: 110, height: 44 }, ports: [feed] }`).join('\n');
  const links = Array.from({ length: count }, (_, at) => `  - [spine.p${at}#1, leaf${at}.feed#1, { route: orthogonal }]`).join('\n');
  // Below the row, a yard whose links skip a tier and go to the router: work the wrap must not change.
  return `portograph: 2
groups:
  beams: { tier: 0, shape: bar }
  shelf: { tier: 1, shape: row, lines: ${lines} }
  yard: { tier: 2 }
  moat: { tier: 3 }
  keep: { tier: 4 }
nodes:
  spine: { group: beams, ports: [${ports}] }
${leaves}
  gate0: { group: yard, size: { width: 110, height: 44 }, ports: [{ name: east, side: right }] }
  gate1: { group: yard, size: { width: 110, height: 44 } }
  ditch: { group: moat, size: { width: 300, height: 44 } }
  tower: { group: keep, size: { width: 110, height: 44 }, ports: [{ name: west, side: left }] }
links:
${links}
  - [gate0.east, tower.west, { route: orthogonal }]
  - [gate1, tower]
  - [gate1, ditch]
`;
}

async function measure(lines: number) {
  resetAttemptCounters();
  const start = performance.now();
  let resolves = 0;
  const model = await layout(parse(costSheet(lines)), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt,
    onProgress: ({ stage }) => { if (stage === 'resolve') resolves++; } });
  const ms = performance.now() - start;
  const { wrapCost } = attemptCounters;
  return { model, ms, resolves, placeStarts: attemptCounters.placeStarts, ...wrapCost };
}

it('a wrap of six lines costs the same counted work as a wrap of two lines on one topology', async () => {
  const two = await measure(2), six = await measure(6);
  for (const [lines, run] of [[2, two], [6, six]] as const) {
    expect(run.model.rowWraps?.[0]?.lines, String(lines)).toBe(lines);
    expect(run.model.rowWraps?.[0]?.stems.length).toBe(12 - 12 / lines);
    expect(score(run.model).snapshot.passed).toBe(true);
    expect(score(run.model).snapshot.counters.rowWraps).toEqual({ rows: 1, lines, farLineEnds: 12 - 12 / lines, bentOverlay: 0 });
    // The pair tests of the plan and of the validator are counted, so the test reaches the new path.
    expect(run.planPairs).toBeGreaterThan(0);
    expect(run.validatorPairs).toBeGreaterThan(0);
  }
  const counted = (run: typeof two) => ({ runs: run.runs, placeStarts: run.placeStarts, probes: run.probes, starts: run.starts,
    elk: run.elk, batches: run.batches, connectors: run.connectors });
  expect(counted(six)).toEqual(counted(two));
  // The one-line control of the same topology does the same counted work: the wrap adds no run, start, ELK run or router request.
  const one = await measure(1);
  expect(one.model.rowWraps).toBeUndefined();
  expect(counted(one)).toEqual(counted(two));
  expect(two.runs).toBe(2);
  for (const run of [one, two, six]) expect(run.runs).toBe(run.resolves);
  expect(one.planPairs).toBe(0);
  expect(two.probes).toBe(0);
  // The router has work on this sheet, so the guard compares a count that could move.
  expect(two.batches).toBeGreaterThan(0);
  // Reported beside the guard, not asserted (Section 16): the pair tests and the wall time.
  const report = JSON.stringify({ two: { ...counted(two), planPairs: two.planPairs, validatorPairs: two.validatorPairs, ms: Math.round(two.ms) },
    six: { ...counted(six), planPairs: six.planPairs, validatorPairs: six.validatorPairs, ms: Math.round(six.ms) } });
  // The runner keeps the console quiet: a measurement names a file to receive the report.
  if (process.env.PORTOGRAPH_WRAP_COST_OUT) writeFileSync(process.env.PORTOGRAPH_WRAP_COST_OUT, report + '\n');
});

it('a refused row adds one counted probe and one placement start to each baseline search, and the score counts no wrap', async () => {
  const control = await measure(1);
  resetAttemptCounters();
  const model = await layout(parse(costSheet(2)), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt,
    testWrapRefusals: [{ group: 'shelf', at: 1 }] });
  expect(model.wrapRequests?.[0]).toMatchObject({ state: 'refused', refusal: 'test' });
  // Each complete run of the command with a placement (the first and the room trial of ticket 45) has its own baseline search
  // (Section 7): one probe there, and the probe is the only start the refusal adds.
  const { probes, starts, runs } = attemptCounters.wrapCost;
  expect({ runs, probes, starts }).toEqual({ runs: control.runs, probes: control.placeStarts, starts: control.placeStarts });
  expect(attemptCounters.placeStarts).toBe(control.placeStarts + probes);
  expect(score(model).snapshot.counters.rowWraps).toEqual({ rows: 0, lines: 0, farLineEnds: 0, bentOverlay: 0 });
});
