import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { sheetOrder, sheetPool } from '../../scripts/sheet-pool.mjs';

const pool = pathToFileURL(resolve(__dirname, '../../scripts/sheet-pool.mjs')).href;
let dir: string;
let worker: URL;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pg-sheet-pool-'));
  // A worker that answers with the sheet name, hangs on `hang`, and dies on `die`. It opens no library.
  const file = join(dir, 'worker.mjs');
  writeFileSync(file, `
    import { isSheetWorker, runSheetWorker } from ${JSON.stringify(pool)};
    if (isSheetWorker) await runSheetWorker((_pipeline, sheet) => {
      if (sheet === 'hang') for (;;) {}
      if (sheet === 'die') process.exit(7);
      return { sheet, pid: process.pid };
    }, async () => ({}));
  `);
  worker = pathToFileURL(file);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('keeps each result at its input position', async () => {
  const results = await sheetPool<{ sheet: string }>(worker, ['a', 'b', 'c'], { directory: dir, count: 2, deadline: 30_000 });
  expect(results.map((result: { sheet: string }) => result.sheet)).toEqual(['a', 'b', 'c']);
});

it('kills a sheet past the deadline, gives it the timeout result, and runs the rest in a new process', async () => {
  const results = await sheetPool(worker, ['a', 'hang', 'b'], {
    directory: dir, count: 1, deadline: 1500,
    onTimeout: (file: string, ms: number) => ({ sheet: file, timeout: ms }),
  });
  expect(results.map((result: { sheet: string; timeout?: number }) => [result.sheet, result.timeout])).toEqual([['a', undefined], ['hang', 1500], ['b', undefined]]);
}, 30_000);

it('gives a sheet whose process died the crash result, or refuses without one', async () => {
  const results = await sheetPool(worker, ['die', 'a'], { directory: dir, count: 1, deadline: 30_000, onCrash: (file: string, reason: string) => ({ sheet: file, reason }) });
  expect(results).toEqual([{ sheet: 'die', reason: 'sheet worker exited: 7' }, { sheet: 'a', pid: expect.any(Number) }]);
  await expect(sheetPool(worker, ['die'], { directory: dir, count: 1, deadline: 30_000 })).rejects.toThrow(/sheet worker exited: 7 during die/);
});

it('dispatches known slow sheets first, then larger files', () => {
  writeFileSync(join(dir, 'small.yaml'), 'x');
  writeFileSync(join(dir, 'large.yaml'), 'x'.repeat(100));
  writeFileSync(join(dir, 'times.tsv'), 'file\ttotalMs\tstatus\nslow.yaml\t900\tok\nfailed.yaml\t9999\tERROR\n');
  expect(sheetOrder(['small.yaml', 'large.yaml', 'slow.yaml', 'failed.yaml'], dir, join(dir, 'times.tsv')).map((job: { file: string }) => job.file))
    .toEqual(['slow.yaml', 'large.yaml', 'small.yaml', 'failed.yaml']);
});
