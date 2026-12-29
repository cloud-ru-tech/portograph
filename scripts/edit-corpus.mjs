/**
 * The edit corpus: what the incremental layout does with small edits of the corpus sheets. It is a measuring tool and no gate.
 *
 * Usage: npm run edit-corpus -- <out.tsv> [--all | --sheets N] [--part I/N] [--only text] [--no-full]      (builds dist/ first; see docs/gates.md)
 *
 * Each sheet is laid out, saved, and changed by each seeded edit (`edit-lib.mjs`). The edited sheet is laid out with `incremental` on the
 * saved layout, and again in full for the comparison. The default is a fixed sample of 60 sheets, about a minute; `--all` takes every sheet, and
 * `--part 1/4` one of four equal parts of the sheets, for a run in each lane.
 * Columns (`COLUMNS` below): `result` is `level 0`, `level 1`, `level 2`, `none` (no incremental drawing, `reason` says why) or `ERROR`. `checks` are the
 * failed checks of the corpus on the incremental drawing (save, replay, both exports) and the broken rules of an incremental layout
 * (`edit-checks.mjs`), or `-`. `moved` counts the old nodes with another
 * centre and `way` is the longest move in px, `resized` the old boxes with another size, `ports` the old ports with another place, and `edited`, `obstructed` and `relaxed` the old
 * links with another route. `gain` is the clear gain (crossings + severe detours), `warned` says whether the report has a warning. `worse` marks a
 * joined edit without a drawing at level 1 whose single edits each have one. That is information and no fault: the edits can meet in one place. The summary on standard output has the share of each result and the reasons with their counts.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { ROOT, corpusSheets, elapsed, oneLine, openPipeline, withGateLock } from './gate-lib.mjs';
import { editProblems } from './edit-checks.mjs';
import { EDITS, JOINS, edited } from './edit-lib.mjs';
import { measureLayout } from './sheet-check.mjs';
import { isSheetWorker, runSheetWorker, sheetPool, sheetWorkers } from './sheet-pool.mjs';

const USAGE = 'npm run edit-corpus -- <out.tsv> [--all | --sheets N] [--part I/N] [--only text] [--no-full]';
const SAMPLE = 60;
const COLUMNS = ['file', 'edit', 'target', 'result', 'checks', 'moved', 'way', 'resized', 'ports', 'edited', 'obstructed', 'relaxed', 'gain', 'warned', 'worse', 'crossingsBefore', 'crossings', 'crossingsFull', 'bends', 'bendsFull', 'lengthRatio', 'areaRatio', 'proposals', 'ms', 'msFull', 'reason'];

function parseArguments(argv) {
  const options = { out: undefined, count: SAMPLE, only: undefined, full: true, part: [1, 1] };
  for (let i = 0; i < argv.length; i++) {
    const argument = argv[i];
    if (argument === '--all') options.count = Infinity;
    else if (argument === '--no-full') options.full = false;
    else if (argument === '--sheets' && Number.isInteger(Number(argv[i + 1])) && Number(argv[i + 1]) > 0) options.count = Number(argv[++i]);
    else if (argument === '--part' && /^[1-9]\d*\/[1-9]\d*$/.test(argv[i + 1] ?? '')) options.part = argv[++i].split('/').map(Number);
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

/** The measuring entries of the incremental layout. They are in the build and not in the public library. */
async function openInner() {
  const at = (path) => import(pathToFileURL(join(ROOT, 'dist', 'auto', path)).href), [{ levelOne }, { linkContent, orderForSearch }] = await Promise.all([at('incremental/index.js'), at('order.js')]);
  return { levelOne, linkContent, orderForSearch };
}
const inner = isSheetWorker ? await openInner() : undefined;

/** The broken rules of one result (`editProblems`), in the form of the problems of `measureLayout`. */
function brokenRules(api, doc, next, saved, ids, origin, search) {
  const old = api.restoreAutoLayout(doc, saved), nextIds = api.linkIds(next), written = (d, names) => new Map(d.links.map((link, i) => [names[i], JSON.stringify(inner.linkContent(link))]));
  const levelOne = (more, firm, order, beside) => inner.levelOne(inner.orderForSearch(api.makeNetwork(next)), old, { now: written(next, nextIds), was: written(doc, ids) }, more, firm, order, beside);
  return editProblems(api, { doc, next, ids, nextIds, origin, report: search.incremental, old, drawing: search.recommended.drawing }, levelOne);
}

/** The rows of one sheet, one for each edit. */
export function measureEdits(api, file, text, full = true) {
  const doc = api.parse(text), { drawing } = api.autoLayout(doc).recommended, saved = api.saveAutoLayout(doc, drawing), ids = api.linkIds(doc);
  const rows = EDITS.flatMap((kind) => {
    // An exception that no step expects is one ERROR row: it hides no other edit of the sheet.
    try { return measureEdit(api, file, doc, { drawing, saved, ids }, kind, full); }
    catch (error) { return [{ file, edit: kind, target: '-', result: 'ERROR', reason: String(error?.stack ?? error) }]; }
  });
  // A joined edit has the single edits of the same sheet, so their rows have the answer for each part.
  const inPlace = new Set(rows.filter((row) => ['level 0', 'level 1'].includes(row.result) || row.gain?.includes('+')).map((row) => row.edit));
  return rows.map(({ parts, ...row }) => (parts?.every((kind) => inPlace.has(kind)) && !inPlace.has(row.edit) && row.result !== 'ERROR' ? { ...row, worse: 'yes' } : row));
}

function measureEdit(api, file, doc, { drawing, saved, ids }, kind, full) {
  const change = edited(doc, kind, file, ids, drawing);
  if (change === undefined) return [];
  // Through the text form, as a person would give it.
  const next = api.parse(api.stringifyInput(change.doc)), row = { file, edit: kind, target: change.target, parts: change.parts, reason: '-' };
  const ordinary = full ? clock(() => api.autoLayout(next).recommended) : undefined;
  const compared = ordinary ? { crossingsFull: ordinary.value.metrics.crossings, msFull: ordinary.ms } : {};
  const start = performance.now();
  try {
    const { value: search, ms } = clock(() => api.autoLayout(next, { previous: saved, incremental: true }));
    const report = search.incremental, { metrics } = search.recommended, measured = measureLayout(api, next, search);
    // A larger sheet can need a larger screen than it declares. That is no fault here when the ordinary layout needs it too.
    if (measured.problems.viewport && api.viewportWarnings((ordinary?.value ?? api.autoLayout(next).recommended).drawing, next).length > 0) delete measured.problems.viewport;
    const problems = { ...measured.problems, ...brokenRules(api, doc, next, saved, ids, change.origin, search) }, names = Object.keys(problems);
    const cause = (name) => report.reroutedLinks.filter((link) => link.cause === name).length;
    return [{ ...row, ...compared, result: `level ${report.level}`, checks: names.join(',') || '-', moved: report.movedNodes.length, way: report.movedNodes.reduce((n, node) => Math.max(n, node.distance), 0),
      resized: report.resized.length, ports: report.movedPorts.length, edited: cause('edited'), obstructed: cause('obstructed'), relaxed: cause('relaxed'),
      gain: report.gain ? `${report.gain.crossings}+${report.gain.detours}` : '-', warned: report.warning ? 'yes' : '-',
      crossingsBefore: report.crossings.before, crossings: metrics.crossings, bends: metrics.bends, ms, proposals: report.work.proposals,
      reason: Object.entries(problems).map(([check, list]) => `${check}: ${list[0]}`).join('; ') || '-',
      ...(ordinary ? { bendsFull: ordinary.value.metrics.bends, lengthRatio: metrics.length / ordinary.value.metrics.length, areaRatio: metrics.area / ordinary.value.metrics.area } : {}) }];
  } catch (error) {
    if (!(error instanceof Error && error.name === 'IncrementalLayoutError')) throw error;
    return [{ ...row, ...compared, result: 'none', ms: performance.now() - start, reason: error.reasons.join('; ') }];
  }
}

const cell = (value) => (value === undefined ? '-' : typeof value === 'number' ? String(Math.round(value * 100) / 100) : oneLine(value, 400));

/** A reason without the names in it, so equal causes count together. */
const cause = (reason) => reason.split('; ')[0].replace(/\b(node|group|mesh|port|link|cable|Port|Link|for|between|of|crosses|and|holds) (?!no\b|free\b|the\b|group\b|node\b|port\b|link\b|cannot\b)\S+/g, '$1 *').replace(/-?\d+(\.\d+)?/g, 'N').slice(0, 150);

function summary(rows) {
  const lines = [], share = (n, all) => `${n} (${((100 * n) / Math.max(1, all)).toFixed(1)} %)`, sum = (list, key) => list.reduce((n, row) => n + (row[key] ?? 0), 0);
  for (const kind of [...EDITS, 'all']) {
    const list = kind === 'all' ? rows : rows.filter((row) => row.edit === kind), done = list.filter((row) => row.result.startsWith('level')), compared = done.filter((row) => row.crossingsFull !== undefined);
    const of = (result) => share(list.filter((row) => row.result === result).length, list.length);
    lines.push(`${kind}: ${list.length} edits, level 0 ${of('level 0')}, level 1 ${of('level 1')}, level 2 ${of('level 2')}, none ${of('none')}, ERROR ${of('ERROR')}, failed checks ${done.filter((row) => row.checks !== '-').length}, clear gain ${done.filter((row) => row.gain !== '-').length}, warned ${done.filter((row) => row.warned !== '-').length}`,
      `  moved nodes ${sum(done, 'moved')}, resized ${sum(done, 'resized')}, moved ports ${sum(done, 'ports')}, old links rerouted ${sum(done, 'edited')} edited, ${sum(done, 'obstructed')} obstructed and ${sum(done, 'relaxed')} relaxed`,
      `  crossings ${sum(compared, 'crossings')} against ${sum(compared, 'crossingsFull')} in full, bends ${sum(compared, 'bends')} against ${sum(compared, 'bendsFull')}, time ${(sum(list, 'ms') / 1000).toFixed(1)} s against ${(sum(list, 'msFull') / 1000).toFixed(1)} s`);
  }
  const worse = rows.filter((row) => row.worse);
  lines.push(`joined edits without a drawing at level 1, while each single edit has one: ${share(worse.length, rows.filter((row) => row.edit in JOINS).length)}`, ...EDITS.flatMap((kind) => { const n = worse.filter((row) => row.target.split(' + ').some((part) => part.startsWith(`${kind} `))).length; return n > 0 ? [`  ${n}  with ${kind}`] : []; }));
  const reasons = new Map();
  for (const row of rows) if (!row.result.startsWith('level') || row.checks !== '-') reasons.set(cause(row.reason), (reasons.get(cause(row.reason)) ?? 0) + 1);
  lines.push('reasons:', ...[...reasons].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([text, n]) => `  ${n}  ${text}`));
  return lines.join('\n') + '\n';
}

async function main(argv) {
  const { out, count, only, full, part: [part, parts] } = parseArguments(argv), start = performance.now();
  const files = sampleOf(corpusSheets().filter((file) => only === undefined || file.includes(only)), count).filter((_, i) => i % parts === part - 1);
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
