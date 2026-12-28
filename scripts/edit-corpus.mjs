/**
 * The edit corpus: what the incremental layout does with small edits of the corpus sheets. It is a measuring tool and no gate.
 *
 * Usage: npm run edit-corpus -- <out.tsv> [--all | --sheets N] [--only text] [--no-full]      (builds dist/ first; see docs/gates.md)
 *
 * Each sheet is laid out, saved, and changed by each seeded edit (`edit-lib.mjs`). The edited sheet is laid out with `incremental` on the
 * saved layout, and again in full for the comparison. The default is a fixed sample of 60 sheets, about a minute; `--all` takes every sheet.
 * Columns (`COLUMNS` below): `result` is `level 0`, `level 1`, `none` (no incremental drawing, `reason` says why) or `ERROR`. `checks` are the
 * failed checks of the corpus on the incremental drawing (save, replay, both exports), or `-`. `moved` counts the old nodes with another
 * centre, `resized` the old boxes with another size, `ports` the old ports with another place, and `edited` and `obstructed` the old links
 * with another route. The summary on standard output has the share of each result and the reasons with their counts.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { ROOT, corpusSheets, elapsed, oneLine, openPipeline, withGateLock } from './gate-lib.mjs';
import { EDITS, edited } from './edit-lib.mjs';
import { measureLayout } from './sheet-check.mjs';
import { isSheetWorker, runSheetWorker, sheetPool, sheetWorkers } from './sheet-pool.mjs';

const USAGE = 'npm run edit-corpus -- <out.tsv> [--all | --sheets N] [--only text] [--no-full]';
const SAMPLE = 60;
const COLUMNS = ['file', 'edit', 'target', 'result', 'checks', 'moved', 'resized', 'ports', 'edited', 'obstructed', 'crossingsBefore', 'crossings', 'crossingsFull', 'bends', 'bendsFull', 'lengthRatio', 'areaRatio', 'proposals', 'ms', 'msFull', 'reason'];

function parseArguments(argv) {
  const options = { out: undefined, count: SAMPLE, only: undefined, full: true };
  for (let i = 0; i < argv.length; i++) {
    const argument = argv[i];
    if (argument === '--all') options.count = Infinity;
    else if (argument === '--no-full') options.full = false;
    else if (argument === '--sheets' && Number.isInteger(Number(argv[i + 1])) && Number(argv[i + 1]) > 0) options.count = Number(argv[++i]);
    else if (argument === '--only' && argv[i + 1]) options.only = argv[++i];
    else if (argument.startsWith('-') || options.out !== undefined) throw new Error(`usage: ${USAGE}`);
    else options.out = argument;
  }
  if (options.out === undefined) throw new Error(`usage: ${USAGE}`);
  return options;
}

/** A sample that does not follow the names of the files: the sheets with the least hashes. Another count only adds or removes sheets. */
function sampleOf(files, count) {
  const key = (file) => createHash('sha256').update(file).digest('hex');
  return files.map((file) => [key(file), file]).sort(([a], [b]) => (a < b ? -1 : 1)).slice(0, count).map(([, file]) => file).sort();
}

const clock = (work) => {
  const start = performance.now(), value = work();
  return { value, ms: performance.now() - start };
};

/** The rows of one sheet, one for each edit. */
export function measureEdits(api, file, text, full = true) {
  const doc = api.parse(text), saved = api.saveAutoLayout(doc, api.autoLayout(doc).recommended.drawing), ids = api.linkIds(doc);
  return EDITS.flatMap((kind) => {
    const change = edited(doc, kind, file, ids);
    if (change === undefined) return [];
    // Through the text form, as a person would give it.
    const next = api.parse(api.stringifyInput(change.doc)), row = { file, edit: kind, target: change.target, reason: '-' };
    const ordinary = full ? clock(() => api.autoLayout(next).recommended) : undefined;
    const start = performance.now();
    try {
      const { value: search, ms } = clock(() => api.autoLayout(next, { previous: saved, incremental: true }));
      const report = search.incremental, { metrics } = search.recommended, measured = measureLayout(api, next, search);
      const cause = (name) => report.reroutedLinks.filter((link) => link.cause === name).length;
      return [{ ...row, result: `level ${report.level}`, checks: measured.cells.checks, moved: report.movedNodes.length, resized: report.resized.length, ports: report.movedPorts.length,
        edited: cause('edited'), obstructed: cause('obstructed'), crossingsBefore: report.crossings.before, crossings: metrics.crossings, bends: metrics.bends, ms, proposals: report.work.proposals,
        reason: Object.entries(measured.problems).map(([check, list]) => `${check}: ${list[0]}`).join('; ') || '-',
        ...(ordinary ? { crossingsFull: ordinary.value.metrics.crossings, bendsFull: ordinary.value.metrics.bends, msFull: ordinary.ms, lengthRatio: metrics.length / ordinary.value.metrics.length, areaRatio: metrics.area / ordinary.value.metrics.area } : {}) }];
    } catch (error) {
      const named = error instanceof Error && error.name === 'IncrementalLayoutError';
      return [{ ...row, result: named ? 'none' : 'ERROR', ms: performance.now() - start, reason: named ? error.reasons.join('; ') : String(error?.stack ?? error), ...(ordinary ? { crossingsFull: ordinary.value.metrics.crossings, msFull: ordinary.ms } : {}) }];
    }
  });
}

const cell = (value) => (value === undefined ? '-' : typeof value === 'number' ? String(Math.round(value * 100) / 100) : oneLine(value, 400));

/** A reason without the names in it, so equal causes count together. */
const cause = (reason) => reason.split('; ')[0].replace(/\b(node|group|mesh|port|link|cable|Port|Link|for|between|of|crosses|and|holds) (?!no\b|free\b|the\b|group\b|node\b|port\b|link\b|cannot\b)\S+/g, '$1 *').replace(/-?\d+(\.\d+)?/g, 'N').slice(0, 150);

function summary(rows) {
  const lines = [], share = (n, all) => `${n} (${((100 * n) / Math.max(1, all)).toFixed(1)} %)`, sum = (list, key) => list.reduce((n, row) => n + (row[key] ?? 0), 0);
  for (const kind of [...EDITS, 'all']) {
    const list = kind === 'all' ? rows : rows.filter((row) => row.edit === kind), done = list.filter((row) => row.result.startsWith('level')), compared = done.filter((row) => row.crossingsFull !== undefined);
    const of = (result) => share(list.filter((row) => row.result === result).length, list.length);
    lines.push(`${kind}: ${list.length} edits, level 0 ${of('level 0')}, level 1 ${of('level 1')}, none ${of('none')}, ERROR ${of('ERROR')}, failed checks ${done.filter((row) => row.checks !== '-').length}`,
      `  moved nodes ${sum(done, 'moved')}, resized ${sum(done, 'resized')}, moved ports ${sum(done, 'ports')}, old links rerouted ${sum(done, 'edited')} edited and ${sum(done, 'obstructed')} obstructed`,
      `  crossings ${sum(compared, 'crossings')} against ${sum(compared, 'crossingsFull')} in full, bends ${sum(compared, 'bends')} against ${sum(compared, 'bendsFull')}, time ${(sum(list, 'ms') / 1000).toFixed(1)} s against ${(sum(list, 'msFull') / 1000).toFixed(1)} s`);
  }
  const reasons = new Map();
  for (const row of rows) if (!row.result.startsWith('level') || row.checks !== '-') reasons.set(cause(row.reason), (reasons.get(cause(row.reason)) ?? 0) + 1);
  lines.push('reasons:', ...[...reasons].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([text, n]) => `  ${n}  ${text}`));
  return lines.join('\n') + '\n';
}

async function main(argv) {
  const { out, count, only, full } = parseArguments(argv), start = performance.now();
  const files = sampleOf(corpusSheets().filter((file) => only === undefined || file.includes(only)), count);
  if (files.length === 0) throw new Error('no sheet selected');
  const failed = (file, error) => ({ rows: [{ file, edit: 'all', target: '-', result: 'ERROR', reason: error }] });
  const results = await sheetPool(new URL(import.meta.url), files, {
    directory: ROOT, count: sheetWorkers('PORTOGRAPH_CORPUS_WORKERS'), env: { ...process.env, PORTOGRAPH_EDIT_FULL: full ? '1' : '0' },
    onTimeout: (file, ms) => failed(file, `TIMEOUT after ${ms / 1000} s`), onCrash: failed,
  });
  const rows = results.flatMap((result) => result.rows);
  writeFileSync(out, [COLUMNS.join('\t'), ...rows.map((row) => COLUMNS.map((column) => cell(row[column])).join('\t')), ''].join('\n'));
  process.stdout.write(summary(rows));
  process.stderr.write(`edit-corpus: ${files.length} sheets, ${rows.length} edits in ${elapsed(start)} -> ${out}\n`);
}

if (isSheetWorker) {
  await runSheetWorker((pipeline, file) => {
    try { return { rows: measureEdits(pipeline.api, file, readFileSync(join(ROOT, file), 'utf8'), process.env.PORTOGRAPH_EDIT_FULL === '1') }; }
    catch (error) { return { rows: [{ file, edit: 'all', target: '-', result: 'ERROR', reason: String(error?.stack ?? error) }] }; }
  });
} else if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  withGateLock(async () => { await openPipeline(); await main(process.argv.slice(2)); }).then(
    () => { process.exitCode = 0; },
    (error) => { process.stderr.write(`edit-corpus: ${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 2; },
  );
}
