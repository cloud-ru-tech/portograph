/**
 * The sweep gate: every sheet under `test/fixtures/sweep/` measured with the checks of the corpus (`sheet-check.mjs`), one line per sheet,
 * and the count `N failed of M` on standard output.
 *
 * Usage: npm run sweep -- <out.txt> [--only name,name]      (builds dist/ first; see docs/gates.md)
 *
 * Line format: `<name>\tok`, `<name>\tFAIL <check ids, comma-separated>`, `<name>\tERROR <message>` or `<name>\tTIMEOUT after <n> s`.
 * `<out.txt>.diagnostics.tsv` names every problem (`file`, `check`, `detail`), as the corpus does.
 *
 * Exit code: 0 when every sheet is measured, 2 for a usage or run error, 3 when `dist/` builds another engine (`INCOMPATIBLE_EXIT`).
 */
import { writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { INCOMPATIBLE_EXIT, ROOT, elapsed, openPipeline, sheets, withGateLock } from './gate-lib.mjs';
import { diagnosticLines, measureFile } from './sheet-check.mjs';
import { isSheetWorker, runSheetWorker, sheetPool, sheetWorkers } from './sheet-pool.mjs';

const USAGE = 'npm run sweep -- <out.txt> [--only name,name]';

function parseArguments(argv) {
  let out;
  let only;
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === '--only') {
      only = argv[++index]?.split(',').filter(Boolean);
      if (only === undefined || only.length === 0) throw new Error(`usage: ${USAGE}`);
    } else if (argument.startsWith('-') || out !== undefined) throw new Error(`usage: ${USAGE}`);
    else out = argument;
  }
  if (out === undefined) throw new Error(`usage: ${USAGE}`);
  return { out, only };
}

/** The sweep line of one measured sheet. */
export function sweepLine(result) {
  const name = basename(result.file).replace(/\.ya?ml$/, '');
  if (result.status !== 'ok') return `${name}\t${result.error}`;
  const failed = Object.keys(result.problems);
  return failed.length > 0 ? `${name}\tFAIL ${failed.join(',')}` : `${name}\tok`;
}

async function main(argv) {
  const { out, only } = parseArguments(argv);
  await openPipeline();
  const directory = join(ROOT, 'test', 'fixtures', 'sweep');
  const files = sheets(directory).filter((file) => only === undefined || only.includes(basename(file).replace(/\.ya?ml$/, '')));
  if (files.length === 0) throw new Error('no sweep sheet selected');
  if (only !== undefined && files.length !== only.length) throw new Error(`--only names a sheet that is not in ${directory}`);
  const start = performance.now();
  const results = await sheetPool(new URL(import.meta.url), files, {
    directory: ROOT,
    count: sheetWorkers('PORTOGRAPH_CORPUS_WORKERS'),
    onTimeout: (file, ms) => ({ file, status: 'TIMEOUT', error: `TIMEOUT after ${ms / 1000} s`, ms }),
    onCrash: (file, reason) => ({ file, status: 'ERROR', error: `ERROR ${reason}`, ms: 0 }),
  });
  writeFileSync(out, results.map((result) => `${sweepLine(result)}\n`).join(''));
  writeFileSync(`${out}.diagnostics.tsv`, ['file\tcheck\tdetail', ...results.flatMap((result) => diagnosticLines(result.file, result)), ''].join('\n'));
  const failed = results.filter((result) => result.status !== 'ok' || Object.keys(result.problems).length > 0).length;
  process.stderr.write(`sweep: ${files.length} sheets in ${elapsed(start)} -> ${out}\n`);
  process.stdout.write(`${failed} failed of ${files.length}\n`);
}

if (isSheetWorker) {
  await runSheetWorker((pipeline, file, index, count) => {
    process.stderr.write(`sweep: ${index + 1}/${count} ${file}\n`);
    return measureFile(pipeline.api, file);
  });
} else if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  withGateLock(() => main(process.argv.slice(2))).then(
    () => { process.exitCode = 0; },
    (error) => {
      process.stderr.write(`sweep: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = error instanceof Error && error.name === 'IncompatibleEngineError' ? INCOMPATIBLE_EXIT : 2;
    },
  );
}
