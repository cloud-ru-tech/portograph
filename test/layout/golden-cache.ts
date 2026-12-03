import { createHash, randomUUID } from 'node:crypto';
import { linkSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deserialize, serialize } from 'node:v8';
import { inject } from 'vitest';
import type { LayoutModel, LayoutOptions } from '../../src/index.js';
import { layout, parse } from '../../src/index.js';
import { targetTap } from '../../src/layout/alignment-targets.js';
import { attemptCounters } from '../../src/layout/attempt-counters.js';
import { attemptTimings } from '../../src/layout/attempt-timings.js';
import { centreCheckTrace, farEndHoldTrace } from '../../src/layout/centre.js';
import { verdictTap } from '../../src/layout/objective.js';
import { CHORD_ROOM_TRIAL_SKIPPED, roomChoiceTest } from '../../src/layout/read/chord-room.js';
import { growthChoiceTest, MOVE_BEFORE_GROW_TRIAL_SKIPPED, moveBeforeGrowDefaultTest } from '../../src/layout/read/move-before-grow.js';
import { postconditionSink } from '../../src/layout/postconditions.js';
import { chordTrace } from '../../src/layout/side-chords.js';
import { laneTrace } from '../../src/layout/side-lanes.js';
import { moveTrace } from '../../src/layout/skeleton-geometry.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { createAttempt } from './phase-two-fixture.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
const options = { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt };
const incomplete = new Set([CHORD_ROOM_TRIAL_SKIPPED, MOVE_BEFORE_GROW_TRIAL_SKIPPED, 'ROUTE_CELL_RETRY_CUT']);
const observers = [
  targetTap, verdictTap, centreCheckTrace, farEndHoldTrace, postconditionSink, chordTrace, laneTrace, moveTrace,
  growthChoiceTest, moveBeforeGrowDefaultTest, roomChoiceTest,
];

function hasObserver(): boolean {
  return attemptTimings.on || attemptCounters.ledger || observers.some(observer => Object.values(observer).some(value => value !== undefined));
}

function load(file: string): LayoutModel | undefined {
  try {
    return deserialize(readFileSync(file)) as LayoutModel;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Publish a complete result once. Two workers can compute a miss, but both use the first result. */
function storeResult(file: string, model: LayoutModel): LayoutModel {
  const temp = file + '.' + randomUUID();
  try {
    writeFileSync(temp, serialize(model), { flag: 'wx' });
    try {
      linkSync(temp, file);
      return model;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const winner = load(file);
      if (winner === undefined) throw new Error('The shared golden result disappeared: ' + file, { cause: error });
      return winner;
    }
  } finally {
    rmSync(temp, { force: true });
  }
}

/** The layout model has plain records and arrays. Do not silently leave a non-record writable. */
function freezeCopy(value: unknown): void {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return;
  const proto = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) throw new Error('The shared golden result contains a non-record value');
  Object.freeze(value);
  for (const child of Object.values(value)) freezeCopy(child);
}

/** For unmodified golden YAML and the two standard warm factories only. Copy again before edits. */
export async function layoutGolden(sheet: string, custom?: LayoutOptions): Promise<LayoutModel> {
  const path = resolve(root, sheet);
  const name = relative(root, path);
  if (!name.startsWith('goldens' + sep) || !name.endsWith('.yaml')) throw new Error('Expected a golden YAML path: ' + sheet);
  const source = readFileSync(path, 'utf8');
  const dir = process.env.PORTOGRAPH_TEST_GOLDEN_DIR;
  if (dir === undefined || inject('reuseTestSolvers') !== true || custom !== undefined || hasObserver()) {
    return layout(parse(source), { ...options, ...custom });
  }

  // The runner gives each run its own empty directory. Paths and locale can differ within one run.
  // A custom option or factory always bypasses the cache, so there is only one cacheable option set.
  const key = createHash('sha256').update(JSON.stringify([name, source, new Intl.Collator().resolvedOptions()])).digest('hex');
  const file = join(dir, key);
  let model = load(file);
  if (model === undefined) {
    model = await layout(parse(source), options);
    // Do not share a layout after a failed or cut attempt. The next test must run the full layout.
    if (model.deadlineHit || model.moveBeforeGrowRun?.failure !== undefined || model.diagnostics.some(note => incomplete.has(note.code))) return model;
    model = storeResult(file, model);
  }
  const copy = structuredClone(model);
  freezeCopy(copy);
  return copy;
}
