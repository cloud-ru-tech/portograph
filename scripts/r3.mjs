/**
 * The R3 check (CODING_STANDARDS.md): is the drawing independent of the order of the input, and of the run?
 *
 * Usage: npm run r3 -- <sheet.yaml>...      (builds dist/ first; see docs/gates.md)
 *
 * Group, node and link declaration order has no geometric meaning (docs/schema-input.md); port occurrence order and `primaryPath` order do,
 * so they are never reversed. For each sheet it prints one line per check, `<sheet>\t<kind>\t<text>` (`checkSheet` in `r3-lib.mjs`):
 * - `repeat`: the sheet as written, laid out again, saves to the same bytes as the corpus run of the same build (`r3-cache.mjs`, when
 *   `PORTOGRAPH_R3_CACHE_DIR` holds that run) or as a first run in this process;
 * - `links`, `nodes`, `groups`: the block in the reverse order gives the same canonical drawing (`canonicalDrawing`). When the reversed
 *   source is another topology (a v2 wildcard or a repeated port name takes its port in declaration order), the block is reversed in the
 *   migrated v3 document (`migrate`) instead, and the line says so; the drawing is compared with the same written drawing.
 * The text is `SAME`, `SKIP <reason>`, the first differing JSON path with the two values, or the failure. A sheet that cannot be read or
 * laid out as written prints one `written` line.
 *
 * Exit code: 0 when every line is SAME or SKIP, 1 when one differs or fails, 2 for a usage error, 3 when `dist/` builds another engine.
 */
import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { INCOMPATIBLE_EXIT, ROOT, deadlineMs, elapsed, failure, openPipeline, withGateLock } from './gate-lib.mjs';
import { checkSheet, topologyKey } from './r3-lib.mjs';
import { openWrittenCache } from './r3-cache.mjs';
import { isSheetWorker, runSheetWorker, sheetPool, sheetWorkers } from './sheet-pool.mjs';

const writtenCache = isSheetWorker ? openWrittenCache() : undefined;

/** Lay out one text: the saved layout and the drawing it holds. */
export function layText(api, text) {
  const doc = api.parse(text);
  const drawing = api.autoLayout(doc)?.recommended?.drawing;
  if (drawing === undefined) throw new Error('autoLayout returned no recommended drawing');
  return { saved: api.saveAutoLayout(doc, drawing), drawing };
}

async function verifySheet(pipeline, sheet, index, count) {
  process.stderr.write('r3: ' + (index + 1) + '/' + count + ' ' + sheet + '\n');
  const path = resolve(sheet);
  let reused = false;
  const checked = await checkSheet({
    read: () => readFileSync(path, 'utf8'),
    readWritten: (source) => {
      const entry = writtenCache?.read(relative(ROOT, path), source);
      reused = entry !== undefined;
      return entry;
    },
    lay: (text) => layText(pipeline.api, text),
    topology: (text) => topologyKey(pipeline.api.parse(text)),
    migrate: (text) => pipeline.api.migrate(text),
    describe: failure,
  });
  return { ...checked, reused };
}

async function main(sheets) {
  if (sheets.length === 0 || sheets.some((sheet) => sheet.startsWith('-'))) throw new Error('usage: npm run r3 -- <sheet.yaml>...');
  await openPipeline();
  const start = performance.now();
  const results = await sheetPool(new URL(import.meta.url), sheets, {
    directory: process.cwd(),
    timingsPath: process.env.PORTOGRAPH_GATE_TIMINGS,
    count: sheetWorkers('PORTOGRAPH_R3_WORKERS'),
    // A sheet lays out up to five times here; the deadline is per sheet, so it is five times that of one layout.
    deadline: 5 * deadlineMs(),
    onTimeout: (_file, ms) => ({ lines: [['written', `TIMEOUT after ${ms / 1000} s`]], bad: 1, reused: false }),
    onCrash: (_file, reason) => ({ lines: [['written', `ERROR ${reason}`]], bad: 1, reused: false }),
  });
  for (const [index, result] of results.entries()) {
    for (const [kind, text] of result.lines) process.stdout.write(sheets[index] + '\t' + kind + '\t' + text + '\n');
  }
  const reused = results.filter((result) => result.reused).length;
  process.stderr.write('r3: ' + sheets.length + ' sheets in ' + elapsed(start) + ', reused ' + reused + ' corpus layouts\n');
  return results.some((result) => result.bad > 0) ? 1 : 0;
}

if (isSheetWorker) {
  await runSheetWorker(verifySheet);
} else if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  withGateLock(() => main(process.argv.slice(2))).then(
    (code) => { process.exitCode = code; },
    (error) => {
      process.stderr.write('r3: ' + (error instanceof Error ? error.message : String(error)) + '\n');
      process.exitCode = error instanceof Error && error.name === 'IncompatibleEngineError' ? INCOMPATIBLE_EXIT : 2;
    },
  );
}
