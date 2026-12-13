/**
 * The corpus gate: lay out, save, restore, export and check every corpus sheet (`gate-lib.mjs` CORPUS_ROOTS: `goldens/**`, `examples/**`
 * and `docs/assets/*.yaml`), one TSV line per sheet.
 *
 * Usage: npm run corpus -- <out.tsv>      (builds dist/ first; see docs/gates.md)
 *
 * The columns are `COLUMNS` in `gate-lib.mjs`; the measure of one sheet is `measureSheet` in `sheet-check.mjs`. Beside `<out.tsv>` it writes
 * `<out.tsv>.timings.tsv` (milliseconds per sheet) and `<out.tsv>.diagnostics.tsv` (`file`, `check`, `detail`: one line per problem, so every
 * failed check and every error says what failed). A sheet that fails to parse or lay out gets the line `<file>\tERROR <message>`; one that
 * passes the per-sheet deadline (`PORTOGRAPH_GATE_DEADLINE` seconds, default 120) gets `<file>\tTIMEOUT after <n> s`, and the run goes on.
 *
 * Exit code: 0 when every sheet is measured (failed checks are data for `gate:compare`), 2 for a usage or run error, 3 when `dist/` builds
 * another engine (`INCOMPATIBLE_EXIT`).
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { COLUMNS, INCOMPATIBLE_EXIT, ROOT, corpusSheets, elapsed, openPipeline, outputArgument, withGateLock } from './gate-lib.mjs';
import { openWrittenCache, startWrittenCache } from './r3-cache.mjs';
import { diagnosticLines, measureFile } from './sheet-check.mjs';
import { isSheetWorker, runSheetWorker, sheetPool, sheetWorkers } from './sheet-pool.mjs';

const TIMING_COLUMNS = ['file', 'totalMs', 'status'];
const DIAGNOSTIC_COLUMNS = ['file', 'check', 'detail'];

const writtenCache = isSheetWorker ? openWrittenCache(undefined, process.env.PORTOGRAPH_R3_CACHE_RUN) : undefined;

async function main(argv) {
  const out = outputArgument(argv, 'npm run corpus -- <out.tsv>');
  // Fail before the pool starts when dist/ is another engine: gate:branch records such a base as not comparable.
  await openPipeline();
  const files = corpusSheets();
  const start = performance.now();
  const run = startWrittenCache();
  const env = { ...process.env };
  if (run !== undefined) env.PORTOGRAPH_R3_CACHE_RUN = run;
  const results = await sheetPool(new URL(import.meta.url), files, {
    directory: ROOT,
    timingsPath: process.env.PORTOGRAPH_GATE_TIMINGS ?? `${out}.timings.tsv`,
    count: sheetWorkers('PORTOGRAPH_CORPUS_WORKERS'),
    env,
    onTimeout: (file, ms) => ({ file, status: 'TIMEOUT', error: `TIMEOUT after ${ms / 1000} s`, line: `${file}\tTIMEOUT after ${ms / 1000} s`, ms }),
    onCrash: (file, reason) => ({ file, status: 'ERROR', error: `ERROR ${reason}`, line: `${file}\tERROR ${reason}`, ms: 0 }),
  });
  writeFileSync(out, [COLUMNS.join('\t'), ...results.map((result) => result.line), ''].join('\n'));
  writeFileSync(`${out}.timings.tsv`, [TIMING_COLUMNS.join('\t'), ...results.map((result) => [result.file, result.ms.toFixed(1), result.status === 'ok' ? 'ok' : result.status].join('\t')), ''].join('\n'));
  writeFileSync(`${out}.diagnostics.tsv`, [DIAGNOSTIC_COLUMNS.join('\t'), ...results.flatMap((result) => diagnosticLines(result.file, result)), ''].join('\n'));
  const errors = results.filter((result) => result.status !== 'ok').length;
  const failing = results.filter((result) => result.status === 'ok' && Object.keys(result.problems).length > 0).length;
  process.stdout.write(`corpus: ${files.length} sheets, ${files.length - errors - failing} pass every check, ${failing} fail a check, ${errors} do not lay out\n`);
  process.stderr.write(`corpus: ${files.length} sheets in ${elapsed(start)} -> ${out} (diagnostics: ${out}.diagnostics.tsv)\n`);
  const slowest = [...results].sort((a, b) => b.ms - a.ms || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0)).slice(0, 5);
  if (slowest.length > 0) process.stderr.write(`slowest 5: ${slowest.map((entry) => `${entry.file} (${entry.ms.toFixed(0)} ms)`).join(', ')}\n`);
}

if (isSheetWorker) {
  await runSheetWorker((pipeline, file, index, count) => {
    process.stderr.write(`corpus: ${index + 1}/${count} ${file}\n`);
    return measureFile(pipeline.api, file, ROOT, writtenCache);
  });
} else if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  withGateLock(() => main(process.argv.slice(2))).then(
    () => { process.exitCode = 0; },
    (error) => {
      process.stderr.write(`corpus: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = error instanceof Error && error.name === 'IncompatibleEngineError' ? INCOMPATIBLE_EXIT : 2;
    },
  );
}
