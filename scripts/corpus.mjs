/**
 * The corpus gate: lay out, score and export every `goldens/**\/*.yaml`, one TSV line per sheet.
 *
 * Usage: npm run corpus -- <out.tsv>      (builds dist/ first; see docs/gates.md)
 *
 * Columns, after a header line:
 *   file     the sheet, relative to the repository root
 *   Q        the score (printed for the reader; `gate:compare` never judges it)
 *   X        routed crossings that are not faint (all of them on a sheet with no fan family)
 *   Xf       faint crossings: two members of one fan family cross (architecture-2 ticket 40); printed, never judged
 *   W        canvas, `<width>x<height>` in whole pixels
 *   gates    the error-severity gate ids with a violation, comma-separated, or `-`
 *   warn     the warning-severity gate ids with a violation, or `-` (printed, never judged)
 *   routed   routed links without a bend / routed links
 *   fb       FAN_BRANCH_THROUGH_GROUP diagnostics
 *   edge     STRAIGHT_LINK_EDGE diagnostics
 *   ob       overlay links with a bend / overlay links (mesh-bus members excluded)
 *   bends    the bends of every kept link, routed and overlay (`pathBends`: a turn or a reversal; a collinear piece is no bend)
 *   side     SIDE_HINT_TAKEN diagnostics
 *   removed  the links stage 8 removed
 *   labelBorder  the scorer's labelBorderCrossings counter (0 when absent)
 *   track    the scorer's overlayTrackShares counter: run pairs of two overlay paths on one track (0 when absent)
 *   fallback 1 when the sheet writes no `layout.moveBeforeGrow`, the default is on, and the option-on run failed, so the option-off run
 *            published (`moveBeforeGrowRun.failure`, dense-16x9 ticket 56); else 0
 *   choice   1 when the sheet writes no `layout.moveBeforeGrow`, the default is on, both runs completed and the option-off run published
 *            because it is better on the whole sheet (`moveBeforeGrowRun.choice`, the growth choice, dense-16x9 ticket 60); else 0. A choice is
 *            no fallback, and `gate:compare` does not judge it by itself.
 *   hash     12 hex of sha256 of the layout JSON without runtime stages or file-only replay order
 *   linkPill the scorer's linkOverForeignPill counter: visible drawn links/buses over a foreign node's port pill (`-` when unavailable)
 *   linkName the scorer's linkOverForeignName counter: visible drawn links/buses over a foreign node's name (`-` when unavailable)
 *   pillName the scorer's pillOverNodeName counter: port pills overlapping a node name, own or foreign (`-` when unavailable)
 *   pillPill the scorer's pillOverPill counter: overlapping pairs of distinct port pills (`-` when unavailable)
 *   nodeFrame the scorer's nodeOutsideFrame counter: nodes outside the drawn frame of their group (`-` when unavailable)
 *
 * Every geometry number is the scorer's (`score().snapshot`: `metrics`, `counts`, `counters`,
 * `canvas`, `gates`); this script counts nothing of its own. A sheet that fails to lay out gets the
 * line `<file>\tERROR <message>`; one that passes the per-sheet deadline (`PORTOGRAPH_GATE_DEADLINE`
 * seconds, default 120) gets `<file>\tTIMEOUT after <n> s` and the run goes on.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { COLUMNS, ROOT, elapsed, failure, isCorpusSheet, layoutHash, outputArgument, sheets, withGateLock } from './gate-lib.mjs';
import { openWrittenCache, startWrittenCache } from './r3-cache.mjs';
import { comparable } from './r3-lib.mjs';
import { checkFrameChordSheet, checkFrameChordTotals, frameChordSheets } from './frame-chord-sweep.ts';
import { isSheetWorker, runSheetWorker, sheetPool, sheetWorkers } from './sheet-pool.mjs';

const sceneCell = (value) => (value === undefined ? '-' : String(value));

/** One corpus row from a laid-out model and its score snapshot. */
export function row(file, model, snapshot, hash) {
  const diagnostics = (code) => model.diagnostics.filter((d) => d.code === code).length;
  const failed = (severity) => Object.keys(snapshot.gates).filter((id) => snapshot.gates[id].severity === severity && snapshot.gates[id].violations.length > 0).join(',') || '-';
  const { routed, overlay } = snapshot.counts;
  const canvas = snapshot.canvas ? `${Math.round(snapshot.canvas.width)}x${Math.round(snapshot.canvas.height)}` : '-';
  return [
    file,
    snapshot.Q.toFixed(4),
    String(snapshot.metrics.crossings.count - (snapshot.metrics.crossings.faint ?? 0)),
    String(snapshot.metrics.crossings.faint ?? 0),
    canvas,
    failed('error'),
    failed('warning'),
    `${routed.links - routed.bent}/${routed.links}`,
    String(diagnostics('FAN_BRANCH_THROUGH_GROUP')),
    String(diagnostics('STRAIGHT_LINK_EDGE')),
    `${overlay.bent}/${overlay.links}`,
    String(routed.turns + overlay.turns),
    String(diagnostics('SIDE_HINT_TAKEN')),
    String(snapshot.counters.removedLinks),
    String(snapshot.counters.labelBorderCrossings ?? 0),
    String(snapshot.counters.overlayTrackShares ?? 0),
    String(model.moveBeforeGrowRun?.failure !== undefined ? 1 : 0),
    String(model.moveBeforeGrowRun?.choice !== undefined ? 1 : 0),
    hash,
    sceneCell(snapshot.counters.linkOverForeignPill),
    sceneCell(snapshot.counters.linkOverForeignName),
    sceneCell(snapshot.counters.pillOverNodeName),
    sceneCell(snapshot.counters.pillOverPill),
    sceneCell(snapshot.counters.nodeOutsideFrame),
  ].join('\t');
}

const TIMING_COLUMNS = ['file', 'totalMs', 'parseMs', 'layoutMs', 'scoreMs', 'status'];

const checkFrameChordsInWorker = isSheetWorker && process.env.PORTOGRAPH_CORPUS_FRAME_CHORDS === '1';
const frameChordDirectory = new URL('../goldens/synthetic/', import.meta.url);
const writtenCache = isSheetWorker ? openWrittenCache(undefined, process.env.PORTOGRAPH_R3_CACHE_RUN) : undefined;

/** Measure one sheet. Only the parent writes the two TSV files. */
async function measureSheet(pipeline, file, index, count) {
  process.stderr.write('corpus: ' + (index + 1) + '/' + count + ' ' + file + '\n');
  let line;
  let parseMs = 0;
  let layoutMs = 0;
  let scoreMs = 0;
  let status = 'ok';
  let fallback = false;
  let choice = false;
  let source;
  let model;
  let frameChord;
  let frameChordError;
  let drawioError;
  const frameChordName = checkFrameChordsInWorker && /^goldens\/synthetic\/[^/]+\.yaml$/.test(file) ? basename(file) : undefined;
  const sheetStart = performance.now();
  try {
    source = readFileSync(join(ROOT, file), 'utf8');
    const parseStart = performance.now();
    let parsed;
    try {
      parsed = pipeline.api.parse(source);
    } finally {
      parseMs = performance.now() - parseStart;
    }
    const layoutStart = performance.now();
    try {
      model = await pipeline.layout(parsed);
    } finally {
      layoutMs = performance.now() - layoutStart;
    }
    if (frameChordName !== undefined) frameChord = checkFrameChordSheet(pipeline.api, model, frameChordName);
    const scoreStart = performance.now();
    let snapshot;
    try {
      snapshot = pipeline.api.score(model).snapshot;
    } finally {
      scoreMs = performance.now() - scoreStart;
    }
    line = row(file, model, snapshot, layoutHash(pipeline.api, model));
    fallback = model.moveBeforeGrowRun?.failure !== undefined;
    choice = model.moveBeforeGrowRun?.choice !== undefined;
    try {
      pipeline.api.drawio(model);
    } catch (error) {
      drawioError = file + ': ' + (error instanceof Error ? error.message : String(error));
    }
  } catch (error) {
    line = file + '\t' + failure(error);
    if (frameChordName !== undefined && frameChord === undefined) {
      frameChordError = file + ': ' + (error instanceof Error ? error.message : String(error));
    }
    status = error instanceof Error && error.name === 'TimeoutError' ? 'TIMEOUT' : 'ERROR';
  }
  if (status === 'ok' && !fallback && writtenCache !== undefined) writtenCache.write(file, source, comparable(pipeline.api, model));
  const totalMs = performance.now() - sheetStart;
  return { file, totalMs, line, status, fallback, choice, frameChord, drawioError,
    frameChordError,
    timing: [file, totalMs.toFixed(1), parseMs.toFixed(1), layoutMs.toFixed(1), scoreMs.toFixed(1), status].join('\t') };
}

async function main(argv) {
  const checkFrameChords = argv.at(-1) === '--check-frame-chords';
  const out = outputArgument(checkFrameChords ? argv.slice(0, -1) : argv, 'npm run corpus -- <out.tsv> [--check-frame-chords]');
  const timingsOut = out + '.timings.tsv';
  const files = sheets(join(ROOT, 'goldens')).filter(isCorpusSheet);
  const start = performance.now();
  const count = sheetWorkers('PORTOGRAPH_CORPUS_WORKERS');
  const run = startWrittenCache();
  const env = { ...process.env };
  if (run !== undefined) env.PORTOGRAPH_R3_CACHE_RUN = run;
  env.PORTOGRAPH_CORPUS_FRAME_CHORDS = checkFrameChords ? '1' : '0';
  const timings = await sheetPool(new URL(import.meta.url), files, {
    directory: ROOT,
    timingsPath: process.env.PORTOGRAPH_GATE_TIMINGS ?? timingsOut,
    count,
    env,
  });
  if (checkFrameChords) {
    const errors = timings.flatMap(item => item.frameChordError === undefined ? [] : [item.frameChordError]);
    if (errors.length > 0) throw new Error('frame chord sweep failed:\n' + errors.join('\n'));
    const names = frameChordSheets(frameChordDirectory);
    const checked = timings.flatMap(item => item.frameChord === undefined ? [] : [item.frameChord]);
    const { legs, chords } = checkFrameChordTotals(names, checked);
    process.stdout.write(`corpus: frame chord sweep checked ${names.length} sheets, ${legs} legs and ${chords} chords\n`);
  }
  writeFileSync(out, [COLUMNS.join('\t'), ...timings.map((item) => item.line), ''].join('\n'));
  writeFileSync(timingsOut, [TIMING_COLUMNS.join('\t'), ...timings.map((item) => item.timing), ''].join('\n'));
  const drawioErrors = timings.flatMap(item => item.drawioError === undefined ? [] : [item.drawioError]);
  if (drawioErrors.length > 0) throw new Error('draw.io export failed:\n' + drawioErrors.join('\n'));
  process.stdout.write(`corpus: draw.io exported ${timings.filter(item => item.status === 'ok').length} sheets\n`);
  const fallbacks = timings.filter((item) => item.fallback).length;
  const choices = timings.filter((item) => item.choice).length;
  process.stderr.write('corpus: ' + files.length + ' sheets in ' + elapsed(start) + ' -> ' + out +
    '; ' + fallbacks + ' fell back to the option-off run; ' + choices + ' kept it by the growth choice\n');
  const slowest = [...timings].sort((a, b) => b.totalMs - a.totalMs || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0)).slice(0, 5);
  if (slowest.length > 0) {
    process.stderr.write(`slowest 5: ${slowest.map((entry) => `${entry.file} (${entry.totalMs.toFixed(1)} ms)`).join(', ')}\n`);
  }
}

if (isSheetWorker) {
  await runSheetWorker(measureSheet);
} else if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  withGateLock(() => main(process.argv.slice(2))).then(
    () => { process.exitCode = 0; },
    (error) => {
      process.stderr.write(`corpus: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 2;
    },
  );
}
