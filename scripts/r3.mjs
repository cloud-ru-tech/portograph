/**
 * The R3 check (CODING_STANDARDS.md): is the layout independent of the order of the input?
 *
 * Usage: npm run r3 -- <sheet.yaml>...      (builds dist/ first; see docs/gates.md)
 *
 * Each sheet is checked as written, with its `links` in the reverse order and with its `nodes` in the
 * reverse order, with the same built library as `portograph render`. R3 can reuse the written layout from corpus. For
 * each reversal one line is printed: `<sheet>\t<links|nodes>\tSAME`, or the first differing JSON path of
 * the layout without `runtime` and without `document` (the echoed input), with the two values. An order that fell back to the option-off
 * run of `layout.moveBeforeGrow` prints `FALLBACK <code>` (dense-16x9 tickets 45 and 56), unless `FALLBACK_SHEETS` lists the sheet.
 * The `nodes` reversal lists the members of a group in the reverse order; R3 allows that, so the path
 * skips `groups.*.nodes`, `groups.*.rowOrder` and `groups.*.rowOrderDecision`, and `SAME (group member order only)` says that was all.
 * A sheet that cannot be read or laid out prints `ERROR`; a block that cannot be reversed
 * (fewer than two entries, or an anchor inside it) prints `SKIP <reason>`.
 *
 * Exit code: 0 when every reversal is SAME (or SKIP), 1 when one differs or fails, 2 for a usage error.
 * A difference is a lead. On `links` it is a defect: the parser lists the links in one canonical order, and `link-<n>` is the
 * place of a link in it (ticket DR-04). On `nodes` it may be a change of the author's input order; a refusal is a defect (decision review D-Q1).
 */
import { readFileSync } from 'node:fs';
import { basename, relative, resolve } from 'node:path';
import process from 'node:process';
import { elapsed, failure, FALLBACK_SHEETS, ROOT, withGateLock } from './gate-lib.mjs';
import { checkSheet, comparable } from './r3-lib.mjs';
import { openWrittenCache } from './r3-cache.mjs';
import { isSheetWorker, runSheetWorker, sheetPool, sheetWorkers } from './sheet-pool.mjs';

const writtenCache = isSheetWorker ? openWrittenCache() : undefined;

async function verifySheet(pipeline, sheet, index, count) {
  process.stderr.write('r3: ' + (index + 1) + '/' + count + ' ' + sheet + '\n');
  const lay = async (text) => comparable(pipeline.api, await pipeline.layout(pipeline.api.parse(text)));
  const path = resolve(sheet);
  // A corpus sheet is listed by its path, a sweep sheet by its name (dense-16x9 ticket 56).
  const listed = FALLBACK_SHEETS.has(relative(ROOT, path)) || FALLBACK_SHEETS.has(basename(sheet, '.yaml'));
  let reused = false;
  const checked = await checkSheet({
    read: () => readFileSync(path, 'utf8'),
    readWritten: (source) => {
      const layout = writtenCache?.read(path, source);
      reused = layout !== undefined;
      return layout;
    },
    lay, describe: failure, listed,
  });
  return { ...checked, reused };
}

async function main(sheets) {
  if (sheets.length === 0 || sheets.some((sheet) => sheet.startsWith('-'))) throw new Error('usage: npm run r3 -- <sheet.yaml>...');
  const start = performance.now();
  const results = await sheetPool(new URL(import.meta.url), sheets, {
    directory: process.cwd(),
    timingsPath: process.env.PORTOGRAPH_GATE_TIMINGS,
    count: sheetWorkers('PORTOGRAPH_R3_WORKERS'),
  });
  for (const [index, result] of results.entries()) {
    for (const [kind, text] of result.lines) process.stdout.write(sheets[index] + '\t' + kind + '\t' + text + '\n');
  }
  const reused = results.filter((result) => result.reused).length;
  process.stderr.write('r3: ' + sheets.length + ' sheets in ' + elapsed(start) + ', reused ' + reused + ' written layouts\n');
  return results.some((result) => result.bad > 0) ? 1 : 0;
}

if (isSheetWorker) {
  await runSheetWorker(verifySheet);
} else {
  withGateLock(() => main(process.argv.slice(2))).then(
    (code) => { process.exitCode = code; },
    (error) => {
      process.stderr.write('r3: ' + (error instanceof Error ? error.message : String(error)) + '\n');
      process.exitCode = 2;
    },
  );
}
