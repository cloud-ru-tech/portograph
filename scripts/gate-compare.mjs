/**
 * Compare two corpus TSVs (`corpus.mjs` output): the changed cells, side by side, a `WORSE` flag on each cell that judges a sheet worse than
 * its base, and a `FAIL` flag on each head sheet that fails on its own.
 *
 * Usage: npm run gate:compare -- <base.tsv> <head.tsv>
 *
 * Only like metrics compare: both files must have the columns of this gate (`gate-lib.mjs` COLUMNS), or the base must be a measurement that
 * says it is not comparable (`# not comparable: <reason>`, written by `gate:branch` for a base that builds another engine). Then every head
 * sheet is judged on its own, and the first line says so. A file in any other format is refused (exit 2): measure it again.
 *
 * FAIL (whatever the base, so no sheet is exempt): the head sheet does not lay out (`ERROR`, `TIMEOUT`), or it fails a check (`checks` not `-`).
 * WORSE (base and head both lay out): a check the base passed (`checks`), more `crossings`, `maxPerLink`, `shallow`, `crowded` or `bends`, a
 * longer `length` or a larger `canvas` area. `gate:branch` fails on every FAIL and WORSE row; on `length` and `canvas` only with `--strict`.
 * A changed `hash`, `nodes` or `links` is printed and judged by nothing; the last line counts the sheets whose hash changed.
 *
 * The exit code is non-zero (2) only when a file cannot be read as a corpus TSV.
 */
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { COLUMNS, COUNT_COLUMNS, CorpusTsvError, SIZE_COLUMNS, ownFailures, readCorpusTsv, worseFlags } from './gate-lib.mjs';

const JUDGED = ['checks', ...COUNT_COLUMNS, ...SIZE_COLUMNS];
/** The columns in print order: the judged ones first, in judgement order, then the rest. */
const PRINT_ORDER = [...JUDGED, ...COLUMNS.filter((column) => column !== 'file' && !JUDGED.includes(column))];

/** The compared rows `[file, column, base, head, flag]` and the counts of one pair of read TSVs. */
export function compare(base, head) {
  const files = [...new Set([...base.rows.keys(), ...head.rows.keys()])].sort();
  const lines = [];
  const worse = Object.fromEntries(JUDGED.map((flag) => [flag, 0]));
  let changed = 0;
  let geometry = 0;
  let failing = 0;
  for (const file of files) {
    const b = base.rows.get(file);
    const h = head.rows.get(file);
    const rows = [];
    if (h === undefined) rows.push(['(sheet)', 'present', 'only in base', '']);
    else {
      const failures = ownFailures(h);
      if (failures.length > 0) failing++;
      if (b === undefined) {
        rows.push(['(sheet)', '-', h.error ?? 'only in head', h.error === undefined ? '' : 'FAIL']);
        for (const [column, value] of failures) if (column !== '(sheet)') rows.push([column, '-', value, 'FAIL']);
      } else if (b.error !== undefined || h.error !== undefined) {
        if (b.error !== h.error) rows.push(['(sheet)', b.error ?? 'ok', h.error ?? 'ok', h.error === undefined ? '' : 'FAIL']);
        else if (h.error !== undefined) rows.push(['(sheet)', b.error, h.error, 'FAIL']);
        if (h.error === undefined && h.cells.checks !== '-') rows.push(['checks', '-', h.cells.checks, 'FAIL']);
      } else {
        const flags = worseFlags(b.cells, h.cells);
        for (const flag of flags) worse[flag]++;
        for (const column of PRINT_ORDER) {
          const own = column === 'checks' && h.cells.checks !== '-';
          if (b.cells[column] === h.cells[column] && !own) continue;
          rows.push([column, b.cells[column], h.cells[column], own ? 'FAIL' : flags.includes(column) ? 'WORSE' : '']);
        }
        if (b.cells.hash !== h.cells.hash) geometry++;
      }
    }
    if (rows.length === 0) continue;
    changed++;
    for (const row of rows) lines.push([file, ...row]);
  }
  return { lines, changed, worse, failing, total: files.length, geometry, incomparable: base.incomparable };
}

/** The printed report of `compare`. */
export function format({ lines, changed, worse, failing, total, geometry, incomparable }) {
  const out = [];
  if (incomparable !== undefined) out.push(`base not comparable: ${incomparable}; every head sheet is judged on its own`);
  if (lines.length > 0) {
    const table = [['file', 'column', 'base', 'head', ''], ...lines];
    const widths = [0, 1, 2, 3].map((position) => Math.max(...table.map((row) => row[position].length)));
    out.push(...table.map((row) => row.map((cell, position) => (position < 4 ? cell.padEnd(widths[position]) : cell)).join('  ').trimEnd()), '');
  }
  const flagged = JUDGED.filter((flag) => worse[flag] > 0).map((flag) => `${flag} ${worse[flag]}`).join(', ');
  out.push(`${changed} of ${total} sheets changed or failing; worse: ${flagged || 'none'}; failing on their own: ${failing}`);
  out.push(`${geometry} sheets with a geometry change (hash)`);
  return `${out.join('\n')}\n`;
}

function main(argv) {
  const [basePath, headPath, ...rest] = argv;
  if (basePath === undefined || headPath === undefined || rest.length > 0) throw new CorpusTsvError('usage: npm run gate:compare -- <base.tsv> <head.tsv>');
  const head = readCorpusTsv(headPath);
  if (head.incomparable !== undefined) throw new CorpusTsvError(`${headPath}: the head is not comparable (${head.incomparable}); the head must be measured by this gate`);
  process.stdout.write(format(compare(readCorpusTsv(basePath), head)));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof CorpusTsvError)) throw error;
    process.stderr.write(`gate:compare: ${error.message}\n`);
    process.exitCode = 2;
  }
}
