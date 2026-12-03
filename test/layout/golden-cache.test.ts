import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deserialize, serialize } from 'node:v8';
import { describe, expect, it } from 'vitest';
import { checkReadCaches, readCacheCounts, resetReadCacheCounts } from '../../src/model/read-cache.js';
import { attemptTimings, resetAttemptTimings } from '../../src/layout/attempt-timings.js';
import { moveBeforeGrowDefaultTest } from '../../src/layout/read/move-before-grow.js';
import { layoutGolden } from './golden-cache.js';

const sheet = 'goldens/synthetic/a-chord-holds-clearance-along-a-neighbours-whole-leg.yaml';
const misses = () => Object.values(readCacheCounts()).reduce((sum, count) => sum + count.misses, 0);

async function withEmptyCache(check: (dir: string) => Promise<void>): Promise<void> {
  const prior = process.env.PORTOGRAPH_TEST_GOLDEN_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'pg-golden-check-'));
  process.env.PORTOGRAPH_TEST_GOLDEN_DIR = dir;
  try {
    await check(dir);
  } finally {
    if (prior === undefined) delete process.env.PORTOGRAPH_TEST_GOLDEN_DIR;
    else process.env.PORTOGRAPH_TEST_GOLDEN_DIR = prior;
    rmSync(dir, { force: true, recursive: true });
  }
}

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

  it.each(['all', 'sampled'] as const)('runs the pipeline inside an outer %s read-cache check', async mode => {
    const saved = await layoutGolden(sheet);
    resetReadCacheCounts();
    await checkReadCaches(() => layoutGolden(sheet), mode);
    const checked = Object.values(readCacheCounts()).reduce((sum, count) => sum + count.checked, 0);
    expect(checked).toBeGreaterThan(0);
    expect(await layoutGolden(sheet)).toEqual(saved);
  });

  it('refuses a cached result with the wrong input key', async () => {
    await withEmptyCache(async dir => {
      await layoutGolden(sheet);
      const file = join(dir, readdirSync(dir)[0]!);
      const entry = deserialize(readFileSync(file)) as object;
      writeFileSync(file, serialize({ ...entry, key: 'wrong key' }));
      await expect(layoutGolden(sheet)).rejects.toThrow(/Invalid shared golden result/);
    });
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
