import { createHash, randomUUID } from 'node:crypto';
import { linkSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deserialize, serialize } from 'node:v8';
import { inject } from 'vitest';
import { computeBuildDigest } from '../../scripts/ensure-build.mjs';
import type { LayoutModel, LayoutOptions } from '../../src/index.js';
import { layout, parse } from '../../src/index.js';
import { targetTap } from '../../src/layout/alignment-targets.js';
import { attemptCounters } from '../../src/layout/attempt-counters.js';
import { attemptTimings } from '../../src/layout/attempt-timings.js';
import { centreCheckTrace, farEndHoldTrace } from '../../src/layout/centre.js';
import { verdictTap } from '../../src/layout/objective.js';
import { roomChoiceTest } from '../../src/layout/read/chord-room.js';
import { growthChoiceTest, moveBeforeGrowDefaultTest } from '../../src/layout/read/move-before-grow.js';
import { postconditionSink } from '../../src/layout/postconditions.js';
import { chordTrace } from '../../src/layout/side-chords.js';
import { laneTrace } from '../../src/layout/side-lanes.js';
import { moveTrace } from '../../src/layout/skeleton-geometry.js';
import { readCacheCheckActive } from '../../src/model/read-cache.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { createAttempt } from './phase-two-fixture.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
const options = { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt };
const fixedInputs = [
  './golden-cache.ts', './phase-two-fixture.ts', '../route/fixture.ts', '../solver-lifetime.ts',
];
const observers = [
  targetTap, verdictTap, centreCheckTrace, farEndHoldTrace, postconditionSink, chordTrace, laneTrace, moveTrace,
  growthChoiceTest, moveBeforeGrowDefaultTest, roomChoiceTest,
];
let build: string | undefined;
type CacheEntry = { key: string; model: LayoutModel };

/** A rejection, cut, or fallback can have a complete drawing. Do not give it to the next test. */
function complete(model: LayoutModel | undefined): boolean {
  return model?.stage === 'link-labels' && !!model.canvas && !!model.document && !!model.nodes && !!model.groups &&
    Array.isArray(model.links) && Array.isArray(model.runtime?.stages) && Array.isArray(model.diagnostics) &&
    model.fallbackUsed !== true && model.deadlineHit !== true && model.moveBeforeGrowRun?.failure === undefined &&
    !model.diagnostics.some(note => note.severity === 'error' || /_(CUT|FALLBACK|TRIAL_SKIPPED)$/.test(note.code));
}

function buildKey(): string {
  return build ??= createHash('sha256')
    .update(JSON.stringify([computeBuildDigest(root), ...fixedInputs.map(file => readFileSync(new URL(file, import.meta.url), 'utf8'))]))
    .digest('hex');
}

function hasObserver(): boolean {
  return readCacheCheckActive() || attemptTimings.on || attemptCounters.ledger || observers.some(observer => Object.values(observer).some(value => value !== undefined));
}

function load(file: string, key: string): LayoutModel | undefined {
  let entry: CacheEntry | undefined;
  try {
    entry = deserialize(readFileSync(file)) as CacheEntry | undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error('Cannot read the shared golden result: ' + file, { cause: error });
  }
  if (entry?.key !== key || !complete(entry.model)) throw new Error('Invalid shared golden result: ' + file);
  return entry.model;
}

/** Publish a complete result once. Two workers can compute a miss, but both use the first result. */
function storeResult(file: string, key: string, model: LayoutModel): LayoutModel {
  const temp = file + '.' + randomUUID();
  try {
    writeFileSync(temp, serialize({ key, model }), { flag: 'wx' });
    try {
      linkSync(temp, file);
      return model;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const winner = load(file, key);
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

  // The private directory identifies the run. The build key fixes the code and standard solver options.
  const inputs = [resolve(dir), buildKey(), path, source, new Intl.Collator().resolvedOptions()];
  const key = createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
  const file = join(dir, key);
  let model = load(file, key);
  if (model === undefined) {
    model = await layout(parse(source), options);
    // Do not share a layout after a failed or cut attempt. The next test must run the full layout.
    if (!complete(model)) return model;
    model = storeResult(file, key, model);
  }
  const copy = structuredClone(model);
  freezeCopy(copy);
  return copy;
}
