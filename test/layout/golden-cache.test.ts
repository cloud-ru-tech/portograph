import { describe, expect, it } from 'vitest';
import { readCacheCounts, resetReadCacheCounts } from '../../src/model/read-cache.js';
import { attemptTimings, resetAttemptTimings } from '../../src/layout/attempt-timings.js';
import { moveBeforeGrowDefaultTest } from '../../src/layout/read/move-before-grow.js';
import { layoutGolden } from './golden-cache.js';

const sheet = 'goldens/synthetic/a-chord-holds-clearance-along-a-neighbours-whole-leg.yaml';
const misses = () => Object.values(readCacheCounts()).reduce((sum, count) => sum + count.misses, 0);

describe('the golden layout cache', () => {
  it('returns a separate deep copy and rejects a write to it', async () => {
    const first = await layoutGolden(sheet);
    resetReadCacheCounts();
    const second = await layoutGolden(sheet);
    expect(misses()).toBe(0);
    expect(second).not.toBe(first);
    expect(second.links).not.toBe(first.links);
    const from = second.links[0]!.path!.segments[0]!.from;
    expect(from).not.toBe(first.links[0]!.path!.segments[0]!.from);
    expect(Number.isFinite(from.x)).toBe(true);
    expect(() => { from.x += 1; }).toThrow(TypeError);
    expect(second).toEqual(first);
    expect(await layoutGolden(sheet)).toEqual(first);
  });

  it('runs a new layout when a caller supplies even an empty option set', async () => {
    const standard = await layoutGolden(sheet);
    resetReadCacheCounts();
    const custom = await layoutGolden(sheet, {});
    expect(misses()).toBeGreaterThan(0);
    expect({ ...custom, runtime: undefined }).toEqual({ ...standard, runtime: undefined });
  });

  it('runs the pipeline for each progress callback', async () => {
    await layoutGolden(sheet);
    const stages: string[] = [];
    await layoutGolden(sheet, { onProgress: event => { stages.push(event.stage); } });
    expect(stages).toContain('skeleton');
    expect(stages).toContain('route');
  });

  it('reads a test override of the layout default even if the sheet is already cached', async () => {
    expect((await layoutGolden(sheet)).moveBeforeGrowRun?.requested).toBe('default');
    moveBeforeGrowDefaultTest.on = false;
    try {
      expect((await layoutGolden(sheet)).moveBeforeGrowRun).toBeUndefined();
    } finally {
      delete moveBeforeGrowDefaultTest.on;
    }
  });

  it('runs the pipeline when a module hook is set', async () => {
    await layoutGolden(sheet);
    let bases = 0;
    attemptTimings.on = true;
    attemptTimings.hooks = { base: () => { bases++; } };
    try {
      await layoutGolden(sheet);
      expect(bases).toBeGreaterThan(0);
    } finally {
      attemptTimings.on = false;
      resetAttemptTimings();
    }
  });
});
