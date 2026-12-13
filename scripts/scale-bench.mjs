/**
 * Full-pipeline scale benchmark: generated maps of 100, 300 and 1000 nodes (`scale-input.mjs`) through the measure of the corpus
 * (`sheet-check.mjs`): parse, layout, save, restore, both exports and every check. Nothing is stubbed and nothing sleeps.
 *
 * Each size runs in its own child process under the per-sheet deadline (`sheet-pool.mjs`), so a size that passes it is a `TIMEOUT` record,
 * not a hang, and the next size still runs. One JSON line per size goes to standard output.
 *
 * Run with: npm run build, then node scripts/with-lock.mjs scale -- node scripts/scale-bench.mjs [nodes...]
 * PORTOGRAPH_BENCH_OUT     append one JSON line per case to this path
 * PORTOGRAPH_GATE_DEADLINE seconds per size (default 120, the corpus deadline)
 * PORTOGRAPH_BENCH_SHAPE   `hub` (default) or `chain`; see `scale-input.mjs`
 */
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { deadlineMs, openPipeline, withGateLock } from './gate-lib.mjs';
import { generateScaleYaml } from './scale-input.mjs';
import { measureFile } from './sheet-check.mjs';
import { isSheetWorker, runSheetWorker, sheetPool } from './sheet-pool.mjs';

async function main(argv) {
  const sizes = argv.map(Number);
  if (sizes.some((size) => !Number.isInteger(size) || size < 12)) throw new Error('usage: scale-bench.mjs [nodes...] (each an integer of 12 or more)');
  const cases = sizes.length > 0 ? sizes : [100, 300, 1000];
  const shape = process.env.PORTOGRAPH_BENCH_SHAPE ?? 'hub';
  await openPipeline();
  const temp = mkdtempSync(join(tmpdir(), 'portograph-scale-'));
  try {
    const inputs = cases.map((nodes) => {
      const generated = generateScaleYaml({ nodes, shape });
      const file = join(temp, `scale-${nodes}.yaml`);
      writeFileSync(file, generated.yaml);
      return { file, generated };
    });
    const results = await sheetPool(new URL(import.meta.url), inputs.map(({ file }) => file), {
      directory: temp,
      count: 1,
      onTimeout: (file, ms) => ({ file, status: 'TIMEOUT', error: `TIMEOUT after ${ms / 1000} s`, ms }),
      onCrash: (file, reason) => ({ file, status: 'ERROR', error: `ERROR ${reason}`, ms: 0 }),
    });
    for (const [index, result] of results.entries()) {
      const { generated } = inputs[index];
      const record = {
        shape, nodes: generated.nodes, links: generated.links, deadlineMs: deadlineMs(), status: result.status, wallMs: Math.round(result.ms),
        ...(result.status === 'ok' ? { row: result.line.split('\t').slice(1).join(' '), failed: Object.keys(result.problems) } : { error: result.error }),
      };
      process.stdout.write(`${JSON.stringify(record)}\n`);
      if (process.env.PORTOGRAPH_BENCH_OUT) appendFileSync(process.env.PORTOGRAPH_BENCH_OUT, `${JSON.stringify(record)}\n`);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (isSheetWorker) {
  await runSheetWorker((pipeline, file) => measureFile(pipeline.api, file, '/'));
} else if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  withGateLock(() => main(process.argv.slice(2))).then(
    () => { process.exitCode = 0; },
    (error) => { process.stderr.write(`scale-bench: ${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 2; },
  );
}
