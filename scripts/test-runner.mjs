/**
 * The one entry point of every test run (`npm test`, `test:full`, the gate's test step, targeted runs).
 * It takes the host-wide test lock, runs vitest in its own process group with a wall-clock limit and a
 * worker cap, and kills the group on any exit. Usage:
 *   node scripts/test-runner.mjs [--full]                  all three timeout groups, one after another; a failing
 *                                                          project does not stop the next ones, and the exit code is the first failure's
 *   node scripts/test-runner.mjs [--full] <vitest args>    one `vitest run` with those arguments
 * Env: PORTOGRAPH_TEST_WORKERS (default 2), PORTOGRAPH_TEST_TIMEOUT_MS (default 90 min),
 * PORTOGRAPH_TEST_LOCK (default /tmp/portograph-test.lock).
 */
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { runJob } from './test-runner-lib.mjs';
import { expandTestProjectArgs, TEST_PROJECT_GROUPS } from './test-project-args.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const vitest = join(dirname(createRequire(join(root, 'package.json')).resolve('vitest/package.json')), 'vitest.mjs');
const workers = process.env.PORTOGRAPH_TEST_WORKERS ?? '2';
const limitMs = Number(process.env.PORTOGRAPH_TEST_TIMEOUT_MS ?? 90 * 60_000);

const args = process.argv.slice(2);
const full = args.includes('--full');
const frameChordsInCorpus = args.includes('--frame-chords-in-corpus');
const rest = args.filter(argument => argument !== '--full' && argument !== '--frame-chords-in-corpus');
const reporter = full ? ['--reporter=default'] : [];
const make = (extra, cap = workers) => ({ command: process.execPath, args: [vitest, 'run', `--maxWorkers=${cap}`, ...reporter, ...extra] });
const steps = rest.length > 0 ? [make(expandTestProjectArgs(rest))] : TEST_PROJECT_GROUPS.map(projects =>
  make(projects.flatMap(project => ['--project', project]), projects[0] === 'slow' ? '1' : workers));

// Build under the same lock as the tests that invoke the compiled CLI.
steps.unshift({ command: process.execPath, args: ['scripts/ensure-build.mjs'] });
const dir = mkdtempSync(join(tmpdir(), 'pg-test-goldens-'));
const env = { ...process.env, PORTOGRAPH_TEST_GOLDEN_DIR: dir, PORTOGRAPH_TEST_FRAME_CHORDS_IN_CORPUS: frameChordsInCorpus ? '1' : '0' };
try {
  const result = await runJob({ job: `${process.cwd()} vitest ${rest.join(' ') || 'all projects'}`, steps, limitMs, cwd: root, env, continueOnFailure: true });
  if (result.reason === 'timeout') process.stderr.write(`[test-runner] wall-clock limit of ${limitMs} ms passed; the job was killed\n`);
  if (result.survivors > 0) process.stderr.write('[test-runner] processes of the job survive; the lock stays so the next job kills them\n');
  process.exitCode = result.code;
} catch (error) {
  process.stderr.write(`[test-runner] ${error.message}\n`);
  process.exitCode = 1;
} finally {
  rmSync(dir, { force: true, recursive: true });
}
