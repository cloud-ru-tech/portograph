/**
 * What the gate scripts (`corpus.mjs`, `sweep.mjs`, `r3.mjs`, `gate-compare.mjs`, `gate-pairs.mjs`) share.
 *
 * The scripts load the built library `dist/index.js`, so a gate measures what `portograph render` produces.
 * `npm run corpus`, `sweep` and `r3` build `dist/` first (`ensure-build.mjs`), so a measurement is never of a stale build.
 * This module imports no part of `dist/` itself: a script that only reads TSV files runs without a build.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { heldLock } from './test-runner-lib.mjs';

/** The repository root, as a path. */
export const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** The directories whose `*.yaml` files are corpus sheets: the goldens and the public examples. */
export const CORPUS_ROOTS = ['goldens', 'examples', 'docs/assets'];

/** The one file under the corpus roots that is test data, not a sheet: a collection of stage inputs (goldens/README.md). */
export const NOT_SHEETS = new Set(['goldens/synthetic/stage-inputs.yaml']);

/** True for a corpus sheet path (relative to the root, `/` separators). */
export function isCorpusSheet(file) {
  return /\.ya?ml$/.test(file) && !NOT_SHEETS.has(file) && CORPUS_ROOTS.some((root) => file.startsWith(`${root}/`));
}

/** Every `*.yaml` and `*.yml` under `directory` (recursive), as paths relative to `root` with `/` separators, sorted. */
export function sheets(directory, root = ROOT) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => relative(root, join(directory, name)).split(sep).join('/'))
    .sort();
}

/** The corpus sheets of the checkout at `root`, sorted. */
export function corpusSheets(root = ROOT) {
  return CORPUS_ROOTS.flatMap((directory) => sheets(join(root, directory), root)).filter(isCorpusSheet).sort();
}

/**
 * The columns of a corpus TSV, in order. `corpus.mjs` writes them; `gate-compare.mjs` and `gate-pairs.mjs` read them. Every number is
 * a measure of the final drawing after a save and a restore (see `sheet-check.mjs`):
 *   nodes, links   the authored nodes and links (`parse`)
 *   crossings      proper crossings of two different cables (`evaluate`), equal to the independent count or the sheet fails `metrics`
 *   maxPerLink     the crossings on the busiest cable
 *   shallow        crossings at less than 10 degrees
 *   crowded        bends within three pixels of another cable
 *   bends          direction changes of all cables, equal to the independent count or the sheet fails `metrics`
 *   length         drawn length in pixels, primary cables 1.5 times
 *   canvas         `<width>x<height>` in whole pixels
 *   checks         the failed check ids (`CHECKS`), comma-separated, or `-`
 *   hash           12 hex digits of the sha256 of the saved layout
 */
export const COLUMNS = ['file', 'nodes', 'links', 'crossings', 'maxPerLink', 'shallow', 'crowded', 'bends', 'length', 'canvas', 'checks', 'hash'];

/** The count columns. A rise of one judges the sheet worse; `gate-compare` prints them in this order. */
export const COUNT_COLUMNS = ['crossings', 'maxPerLink', 'shallow', 'crowded', 'bends'];

/** The size columns. A rise judges the sheet worse; `gate:branch` fails on it only with `--strict`. */
export const SIZE_COLUMNS = ['length', 'canvas'];

/**
 * The checks of one sheet, in report order. A sheet that fails one of them fails every gate, whatever the base (no sheet is exempt).
 *   evaluate   the engine's own geometry check of the final drawing (`evaluate`) reports an error
 *   metrics    the reported metrics differ from those of the restored drawing, or from the independent counts
 *   wiring     the drawing does not carry every authored node, group, port and link once, with the right ends (a mesh bus included)
 *   geometry   a body outside its frame, a port off its owner's face, a cable end off its port, a point off the canvas
 *   placement  the drawing misses a required placement relation of the input
 *   viewport   `viewportWarnings` of the restored drawing is not empty: a name below its `minScreenPx`, or no `sheet.viewport`
 *   replay     the saved layout does not restore to the same drawing, the same bytes and the same exports, or a damaged one restores
 *   svg        the SVG export fails or is not one well-formed `<svg>` document
 *   drawio     the draw.io export fails or breaks the binding contract (docs/drawio-binding-contract.md)
 */
export const CHECKS = ['evaluate', 'metrics', 'wiring', 'geometry', 'placement', 'viewport', 'replay', 'svg', 'drawio'];

/** The exports of `dist/index.js` that the gate uses. A build without one of them is another engine. */
export const REQUIRED_EXPORTS = ['parse', 'migrate', 'autoLayout', 'makeNetwork', 'evaluate', 'renderAutoSvg', 'renderAutoDrawio', 'saveAutoLayout', 'restoreAutoLayout', 'restoreFinalLayout'];

/** The exit code of a measurement whose `dist/` is another engine: `gate:branch` records the base as not comparable. */
export const INCOMPATIBLE_EXIT = 3;

/** A `dist/` without the exports of this gate: the checkout predates the engine (ADR-0030), so its numbers mean other things. */
export class IncompatibleEngineError extends Error {
  constructor(missing) {
    super(`dist/index.js has no ${missing.join(', ')}: this checkout builds another layout engine (ADR-0030), so this gate cannot measure it`);
    this.name = 'IncompatibleEngineError';
  }
}

/** The library of the checkout at `root`, or an `IncompatibleEngineError`. */
export async function openPipeline(root = ROOT) {
  const entry = join(root, 'dist', 'index.js');
  if (!existsSync(entry)) throw new Error('dist/ is missing; run `npm run build` first');
  const api = await import(pathToFileURL(entry).href);
  const missing = REQUIRED_EXPORTS.filter((name) => typeof api[name] !== 'function');
  if (missing.length > 0) throw new IncompatibleEngineError(missing);
  return { api, close() {} };
}

/** The per-sheet deadline in milliseconds: `PORTOGRAPH_GATE_DEADLINE` seconds, default 120. */
export function deadlineMs() {
  const seconds = Number(process.env.PORTOGRAPH_GATE_DEADLINE ?? 120);
  if (!(seconds > 0)) throw new Error('PORTOGRAPH_GATE_DEADLINE must be a positive number of seconds');
  return seconds * 1000;
}

/** The text of an error on one line, at most `limit` characters. */
export function oneLine(text, limit = 160) {
  const line = String(text).replace(/\s+/g, ' ').trim();
  return line.length > limit ? `${line.slice(0, limit - 3)}...` : line;
}

/**
 * The row text of a sheet that did not lay out: `TIMEOUT after N s` for a deadline, else `ERROR <name>: <message>` on one line. The full
 * message goes to the diagnostics file.
 */
export function failure(error) {
  if (error instanceof Error && error.name === 'TimeoutError') return error.message;
  const name = error instanceof Error && error.name !== 'Error' ? `${error.name}: ` : '';
  return `ERROR ${oneLine(name + (error instanceof Error ? error.message : String(error)))}`;
}

/** The one output path argument of a gate script, or a usage error. */
export function outputArgument(argv, usage) {
  const [out, ...rest] = argv;
  if (out === undefined || out.startsWith('-') || rest.length > 0) throw new Error(`usage: ${usage}`);
  return out;
}

/** Seconds elapsed since `start` (a `performance.now()` value), to one decimal. */
export function elapsed(start) {
  return `${((performance.now() - start) / 1000).toFixed(1)} s`;
}

/**
 * Run `work` inside a job that holds the host-wide lock (`scripts/with-lock.mjs`, set up by the npm
 * scripts `corpus`, `sweep`, `r3`, `gate:pairs` and `gate:branch`). Without the lock it refuses, so no heavy run
 * bypasses the one-heavy-job rule.
 */
export async function withGateLock(work) {
  if (heldLock() === undefined) throw new Error('run this through its npm script (npm run corpus, sweep, r3 or gate:branch); it takes the host-wide lock');
  return work();
}

/** A corpus TSV that cannot be read: `gate:compare` and `gate:pairs` print it and exit 2. */
export class CorpusTsvError extends Error {}

/** The first line of a measurement whose checkout builds another engine: `# not comparable: <reason>`. */
export const INCOMPARABLE = '# not comparable: ';

/**
 * `{ columns, rows: Map<file, { cells } | { error }>, incomparable? }` from one corpus TSV, or a `CorpusTsvError`.
 * A file in another column format is refused: two engines measure different things, and only like metrics compare.
 * A file whose first line is `INCOMPARABLE` has no rows and gives its reason in `incomparable`.
 */
export function readCorpusTsv(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new CorpusTsvError(`${path}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (text.startsWith(INCOMPARABLE)) return { columns: [], rows: new Map(), incomparable: text.slice(INCOMPARABLE.length).split('\n')[0] };
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const columns = (lines[0] ?? '').split('\t');
  if (columns.join('\t') !== COLUMNS.join('\t')) {
    throw new CorpusTsvError(`${path}:1: not a corpus header of this gate (expected ${COLUMNS.join(', ')}); measure it again with these scripts`);
  }
  const rows = new Map();
  for (const [index, line] of lines.slice(1).entries()) {
    const where = `${path}:${index + 2}`;
    const fields = line.split('\t');
    const file = fields[0];
    if (file === undefined || file === '') throw new CorpusTsvError(`${where}: no file`);
    if (rows.has(file)) throw new CorpusTsvError(`${where}: ${file} appears twice`);
    if (/^(ERROR|TIMEOUT)/.test(fields[1] ?? '')) {
      rows.set(file, { error: fields.slice(1).join(' ') });
      continue;
    }
    if (fields.length !== columns.length) throw new CorpusTsvError(`${where}: ${fields.length} fields, header has ${columns.length}`);
    const cells = Object.fromEntries(columns.map((column, position) => [column, fields[position]]));
    for (const column of ['nodes', 'links', ...COUNT_COLUMNS]) {
      if (!/^\d+$/.test(cells[column])) throw new CorpusTsvError(`${where}: ${column} is not a count: ${cells[column]}`);
    }
    if (!/^\d+(\.\d+)?$/.test(cells.length)) throw new CorpusTsvError(`${where}: length is not a number: ${cells.length}`);
    if (!/^\d+x\d+$/.test(cells.canvas)) throw new CorpusTsvError(`${where}: canvas is not <width>x<height>: ${cells.canvas}`);
    if (cells.checks !== '-' && cells.checks.split(',').some((id) => !CHECKS.includes(id))) throw new CorpusTsvError(`${where}: checks names an unknown check: ${cells.checks}`);
    if (!/^[0-9a-f]{12}$/.test(cells.hash)) throw new CorpusTsvError(`${where}: hash is not 12 hex digits: ${cells.hash}`);
    rows.set(file, { cells });
  }
  return { columns, rows };
}

/** The check ids of a `checks` cell, and the area of a `canvas` cell (`<width>x<height>`). */
export const checkSet = (text) => new Set(text === '-' ? [] : text.split(','));
export const area = (text) => text.split('x').reduce((product, side) => product * Number(side), 1);

/** A rise of a size column by more than float noise. */
const grew = (base, head) => head > base * (1 + 1e-9) + 1e-9;

/**
 * The worse flags of one sheet whose base and head both lay out, in judgement order: `checks` (a check the base passed), then each count
 * column, then `length` and `canvas`. The one judgement of `gate:compare` and `gate:pairs`.
 */
export function worseFlags(base, head) {
  const worse = [];
  if ([...checkSet(head.checks)].some((id) => !checkSet(base.checks).has(id))) worse.push('checks');
  for (const column of COUNT_COLUMNS) if (Number(head[column]) > Number(base[column])) worse.push(column);
  if (grew(Number(base.length), Number(head.length))) worse.push('length');
  if (grew(area(base.canvas), area(head.canvas))) worse.push('canvas');
  return worse;
}

/** Why a head row fails on its own, whatever the base: `[column, value]` pairs, empty when it passes every check. */
export function ownFailures(row) {
  if (row.error !== undefined) return [['(sheet)', row.error]];
  return row.cells.checks === '-' ? [] : [['checks', row.cells.checks]];
}
