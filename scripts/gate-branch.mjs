/**
 * The one command before a merge request: run from a branch worktree, `npm run gate:branch` merges
 * main in, runs typecheck, lint, the package smoke suite and the tests, measures the branch against main (corpus and sweep)
 * and prints a verdict. The last line is exactly `GATE PASS` or `GATE FAIL: <reasons>`.
 *
 * Usage: npm run gate:branch -- [--skip-tests] [--allow-canvas] [--strict] [--r3-all]
 *   --skip-tests    skip `npm test` (docs-only changes); the package smoke suite still runs
 *   --allow-canvas  a longer length or a larger canvas does not fail the gate (the default)
 *   --strict        a longer length or a larger canvas fails the gate too
 *   --r3-all        run R3 on every changed sheet, not on the first R3_MAX
 *
 * Fails on: a dirty tree or a merge conflict, a `src/` change without a `CHANGELOG.md` `## [Unreleased]`
 * update, a typecheck, lint, package smoke suite or test failure, any FAIL row of `gate:compare` (a head sheet that does not lay out or fails a check,
 * whatever the base), any WORSE row (length and canvas aside, unless --strict), any sweep sheet that is not `ok`, and any R3 line that
 * is not SAME or SKIP on the sheets whose hash changed. While running after the `main` merge, it holds `<git-dir>/gate.lock` (checked
 * by `.githooks/pre-merge-commit`). The base is measured with this branch's gate scripts; a base whose `dist/` builds another engine
 * (ADR-0030) is recorded as `# not comparable: <reason>`, and then every head sheet is judged on its own and goes to R3.
 * The base files `/tmp/pg-main-<sha>.tsv` and `/tmp/pg-main-<sha>-sweep.txt` are reused when
 * complete. The base lock protects the detached worktree `.claude/worktrees/gate-main`
 * and the base files across lanes. See docs/gates.md.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { CORPUS_HEADERS, ensureBase, measure, startBaseBuild } from './gate-base.mjs';
import { acquireWorktreeGateLock, checkChangelogRequirement } from './gate-guards.mjs';
import { CORPUS_ROOTS, INCOMPARABLE, INCOMPATIBLE_EXIT, isCorpusSheet, ROOT, SIZE_COLUMNS, withGateLock } from './gate-lib.mjs';
import { changedSheets, sweepFailures, worseRows } from './gate-rows.mjs';

/** At most this many changed sheets get the R3 report; each uses the written layout and up to three reversals. */
const R3_MAX = 40;
const USAGE = 'npm run gate:branch -- [--skip-tests] [--allow-canvas] [--strict] [--r3-all]';
/** The gate scripts the base worktree runs: this branch's, so both sides measure the same things. */
const GATE_SCRIPTS = ['corpus.mjs', 'sweep.mjs', 'sheet-check.mjs', 'sheet-pool.mjs', 'gate-lib.mjs', 'ensure-build.mjs', 'r3-cache.mjs', 'r3-lib.mjs', 'power-lib.mjs', 'test-runner-lib.mjs', 'test-watchdog.mjs', 'with-lock.mjs'];

/** A reason to stop: the first line is the verdict, the rest is detail for standard error. */
class Stop extends Error {}

/** Run a command and capture its output; `cwd` defaults to this checkout. */
function run(command, args, cwd = ROOT, env = process.env) {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', maxBuffer: 1 << 28 });
  return { ok: result.status === 0, status: result.status, out: `${result.stdout ?? ''}${result.stderr ?? ''}`, stdout: result.stdout ?? '' };
}

const git = (...args) => run('git', args);
const say = (text) => process.stdout.write(`${text}\n`);
const tail = (text, lines = 25) => text.trimEnd().split('\n').slice(-lines).join('\n');

function parseArguments(argv) {
  const options = { skipTests: false, strict: false, r3All: false };
  for (const argument of argv) {
    if (argument === '--skip-tests') options.skipTests = true;
    else if (argument === '--r3-all') options.r3All = true;
    else if (argument === '--strict') options.strict = true;
    else if (argument === '--allow-canvas') options.strict = false;
    else throw new Stop(`usage: ${USAGE}`);
  }
  return options;
}

/** The failing test names in vitest output, or its last lines. */
function failingTests(output) {
  const names = [...new Set(output.split('\n').filter((line) => /^\s*(FAIL|×|✗)\s/.test(line)).map((line) => line.trim()))];
  return names.length > 0 ? names.join('\n') : tail(output);
}

export const hasHeader = (path) => existsSync(path) && (CORPUS_HEADERS.includes(readFileSync(path, 'utf8').split('\n')[0]) || readFileSync(path, 'utf8').startsWith(INCOMPARABLE));

/**
 * Run one measurement (`corpus` or `sweep`) in `cwd` into `partial`. A base checkout that builds another engine exits with
 * `INCOMPATIBLE_EXIT`: when `allowIncomparable` is set, the partial file gets the line `# not comparable: <reason>` instead.
 */
function writeMeasurement(cwd, script, partial, target, { cache, priorTimings, allowIncomparable = false } = {}) {
  say(`gate:branch: ${script} in ${cwd} -> ${target}`);
  const env = { ...process.env };
  if (script === 'corpus') {
    const earlier = target + '.timings.tsv';
    env.PORTOGRAPH_GATE_TIMINGS ??= existsSync(earlier) ? earlier : priorTimings ?? earlier;
    if (cache === undefined) delete env.PORTOGRAPH_R3_CACHE_DIR;
    else env.PORTOGRAPH_R3_CACHE_DIR = cache;
  }
  const result = run('npm', ['run', script, '--silent', '--', partial], cwd, env);
  if (allowIncomparable && result.status === INCOMPATIBLE_EXIT) {
    const reason = result.out.trimEnd().split('\n').filter(Boolean).at(-1) ?? 'another engine';
    writeFileSync(partial, `${INCOMPARABLE}${reason.replace(/^\w+: /, '')}\n`);
    say(`gate:branch: the base is not comparable: ${reason}`);
    return;
  }
  if (!result.ok) throw new Stop(`${script} failed in ${cwd}\n${tail(result.out)}`);
  say(result.stdout.trimEnd());
}

function prepareBase(sha) {
  const common = resolve(ROOT, git('rev-parse', '--git-common-dir').stdout.trim());
  const worktree = join(dirname(common), '.claude', 'worktrees', 'gate-main');
  const prepared = existsSync(worktree)
    ? run('git', ['checkout', '--detach', '--force', sha], worktree)
    : run('git', ['worktree', 'add', '--detach', worktree, sha]);
  if (!prepared.ok) throw new Stop(`cannot prepare the base worktree ${worktree}\n${tail(prepared.out)}`);
  // The base is measured with this branch's gate scripts, so both sides write the same columns even when main's scripts are older.
  for (const file of GATE_SCRIPTS) cpSync(join(ROOT, 'scripts', file), join(worktree, 'scripts', file));
  return worktree;
}

// The pre-ADR-0030 checkout also requires a different build toolchain.
export function usesRetiredPipeline(tree) {
  const paths = new Set(tree.trim().split('\n'));
  return paths.has('src/pipeline') && paths.has('src/score') && !paths.has('src/auto');
}

async function buildBase(sha, tsv, sweep) {
  const model = git('ls-tree', '-d', '--name-only', sha, '--', 'src/pipeline', 'src/score', 'src/auto');
  if (!model.ok) throw new Stop('cannot inspect the base engine\n' + tail(model.out));
  if (usesRetiredPipeline(model.stdout)) {
    const reason = INCOMPARABLE + 'the base uses the retired layout and score pipeline (ADR-0030)\n';
    await measure(ROOT, tsv, sweep, (_cwd, _script, partial) => writeFileSync(partial, reason));
    say('gate:branch: ' + reason.trimEnd());
    return;
  }
  const tree = git('ls-tree', '-r', '-z', '--name-only', sha, '--', ...CORPUS_ROOTS);
  if (!tree.ok) throw new Stop(`cannot list the base corpus sheets\n${tail(tree.out)}`);
  const expectedSheets = tree.stdout.split('\0').filter(isCorpusSheet);
  const reused = await ensureBase({ tsv, sweep, expectedSheets, prepare: () => prepareBase(sha),
    write: (cwd, script, partial, target) => writeMeasurement(cwd, script, partial, target, { allowIncomparable: true }) });
  if (reused) say(`gate:branch: base reused (${tsv})`);
}

/**
 * The R3 check: `npm run r3` on `files` through `node scripts/r3.mjs`, which runs inside this job's lock; at most R3_MAX sheets unless `all`.
 * Returns the reasons it fails the gate: every line that is not SAME or SKIP (a `repeat` that saves other bytes, a reversal of `links`,
 * `nodes` or `groups` that changes the drawing, and every failure). Group, node and link order has no geometric meaning
 * (docs/schema-input.md), so no reversal is a report only.
 */
function checkR3(files, timings, cache, all) {
  if (files.length === 0) { say('r3: no sheet with a new hash'); return []; }
  const checked = all ? files : files.slice(0, R3_MAX);
  say(`r3: ${checked.length} of ${files.length} changed sheets (every line that is not SAME or SKIP fails the gate)${files.length > checked.length ? '; the rest: --r3-all, or npm run r3 -- <sheet>...' : ''}`);
  const result = run('node', [join(ROOT, 'scripts', 'r3.mjs'), ...checked], ROOT, {
    ...process.env, PORTOGRAPH_GATE_TIMINGS: timings, PORTOGRAPH_R3_CACHE_DIR: cache,
  });
  const lines = result.stdout.trimEnd().split('\n').filter(Boolean);
  const different = lines.filter((line) => !/\t(SAME( \(.*\))?|SKIP .*)$/.test(line));
  if (different.length > 0) say(`r3: ${different.length} of ${lines.length} lines differ or failed:\n${different.join('\n')}`);
  else if (result.ok) say(`r3: ${lines.length} lines, all SAME or SKIP`);
  // Exit 1 means a difference or a failure (shown above); anything else is a crash of the script.
  if (!result.ok && (result.status !== 1 || different.length === 0)) {
    say(`r3: the script failed (exit ${result.status})\n${tail(result.out)}`);
    return [`r3 script failed (exit ${result.status})`];
  }
  return different.map((line) => { const [sheet, kind] = line.split('\t'); return `r3 ${kind} ${sheet}`; });
}

async function main(argv) {
  const { skipTests, strict, r3All } = parseArguments(argv);
  const reasons = [];
  if (git('status', '--porcelain').stdout.trim() !== '') throw new Stop('the working tree is dirty; commit or discard first');
  const branch = git('branch', '--show-current').stdout.trim();
  if (branch === '') throw new Stop('detached HEAD; run gate:branch from a branch worktree');
  if (branch === 'main') throw new Stop('run gate:branch from a branch, not main');

  const merged = git('merge', 'main', '--no-edit');
  if (!merged.ok) {
    git('merge', '--abort');
    throw new Stop(`git merge main failed and was aborted; resolve the conflict by hand, then run again\n${tail(merged.out, 10)}`);
  }
  say(`gate:branch: merged main into ${branch}`);

  const gitDirResult = git('rev-parse', '--git-dir');
  if (!gitDirResult.ok) throw new Stop(`cannot find git directory\n${tail(gitDirResult.out)}`);
  let releaseGateLock;
  try {
    releaseGateLock = acquireWorktreeGateLock(resolve(ROOT, gitDirResult.stdout.trim()));
  } catch (error) {
    throw new Stop(error instanceof Error ? error.message : String(error), { cause: error });
  }
  try {
    const srcDiff = git('diff', '--name-only', 'main', 'HEAD', '--', 'src/');
    if (!srcDiff.ok) throw new Stop(`cannot diff src/ against main\n${tail(srcDiff.out)}`);
    const srcChangedFiles = srcDiff.stdout.split('\n').filter(Boolean);
    if (srcChangedFiles.length === 0) {
      say('gate:branch: changelog ok (no src/ changes)');
    } else {
      const baseChangelog = git('show', 'main:CHANGELOG.md');
      if (!baseChangelog.ok) throw new Stop(`cannot read main:CHANGELOG.md\n${tail(baseChangelog.out)}`);
      const headChangelog = existsSync(join(ROOT, 'CHANGELOG.md')) ? readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8') : '';
      const verdict = checkChangelogRequirement({ srcChangedFiles, baseChangelog: baseChangelog.stdout, headChangelog });
      if (!verdict.ok) throw new Stop(verdict.reason);
      say('gate:branch: changelog ok');
    }

    for (const script of ['typecheck', 'lint']) {
      if (!run('npm', ['run', script, '--silent']).ok) {
        const again = run('npm', ['run', script, '--silent']);
        throw new Stop(`${script} failed\n${tail(again.out)}`);
      }
      say(`gate:branch: ${script} ok`);
    }
    // The packaged entries (`tests/smoke/`) are not in `npm test`: they need `dist/`. The build stays for the tests and the corpus.
    const built = run('node', [join(ROOT, 'scripts', 'ensure-build.mjs')]);
    if (!built.ok) throw new Stop(`build failed\n${tail(built.out)}`);
    const smoke = run('npm', ['run', 'test:package', '--silent']);
    if (!smoke.ok) throw new Stop(`package smoke suite failed\n${tail(smoke.out, 40)}`);
    say('gate:branch: package smoke suite ok');
    if (skipTests) say('gate:branch: tests skipped');
    else {
      const result = run('npm', ['test', '--silent']);
      if (!result.ok) throw new Stop(`tests failed\n${failingTests(result.out)}`);
      say('gate:branch: tests ok');
    }

    const sha = git('rev-parse', '--short', 'main').stdout.trim();
    const baseTsv = `/tmp/pg-main-${sha}.tsv`;
    const baseSweep = `/tmp/pg-main-${sha}-sweep.txt`;
    const base = startBaseBuild([join(ROOT, 'scripts', 'gate-branch.mjs'), '--build-base', sha, baseTsv, baseSweep]);
    const baseStatus = await new Promise((resolve, reject) => {
      base.on('close', resolve);
      base.on('error', reject);
    });
    if (baseStatus !== 0) throw new Stop('base build failed');

    const head = git('rev-parse', '--short', 'HEAD').stdout.trim();
    const slug = branch.replace(/[^\w.-]+/g, '-');
    const headTsv = `/tmp/pg-${slug}-${head}.tsv`;
    const headSweep = `/tmp/pg-${slug}-${head}-sweep.txt`;
    const cache = mkdtempSync(join(tmpdir(), 'pg-r3-'));
    try {
      await measure(ROOT, headTsv, headSweep, (cwd, script, partial, target) =>
        writeMeasurement(cwd, script, partial, target, { cache, priorTimings: baseTsv + '.timings.tsv' }));

      const compared = run('node', [join(ROOT, 'scripts', 'gate-compare.mjs'), baseTsv, headTsv]);
      if (!compared.ok) throw new Stop(`gate:compare failed\n${compared.out}`);
      say(compared.stdout.trimEnd());
      for (const row of worseRows(compared.stdout)) {
        if (row.flag === 'FAIL') reasons.push(`FAIL ${row.file} ${row.column} ${row.head}`);
        else if (strict || !SIZE_COLUMNS.includes(row.column)) reasons.push(`WORSE ${row.file} ${row.column} ${row.base} -> ${row.head}`);
      }
      reasons.push(...checkR3(changedSheets(compared.stdout), headTsv + '.timings.tsv', cache, r3All));
    } finally {
      rmSync(cache, { force: true, recursive: true });
    }

    const baseSweepText = readFileSync(baseSweep, 'utf8');
    if (baseSweepText.startsWith(INCOMPARABLE)) say(`sweep: the base is not comparable (${baseSweepText.slice(INCOMPARABLE.length).trim()})`);
    else {
      const diff = run('diff', [baseSweep, headSweep]);
      say(diff.stdout.trim() === '' ? 'sweep: no change' : `sweep diff:\n${diff.stdout.trimEnd()}`);
    }
    for (const failed of sweepFailures(readFileSync(headSweep, 'utf8'))) reasons.push(`sweep ${failed}`);
    return reasons;
  } finally {
    releaseGateLock();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [mode, ...baseArgs] = process.argv.slice(2);
  try {
    if (mode === '--build-base') {
      await withGateLock(() => buildBase(...baseArgs));
    } else {
      const reasons = await main(process.argv.slice(2));
      say(reasons.length === 0 ? 'GATE PASS' : `GATE FAIL: ${reasons.join('; ')}`);
      process.exitCode = reasons.length === 0 ? 0 : 1;
    }
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    if (mode === '--build-base') process.stderr.write(`${error.message}\n`);
    else {
      const [verdict, ...detail] = error.message.split('\n');
      if (detail.length > 0) process.stderr.write(`${detail.join('\n')}\n`);
      say(`GATE FAIL: ${verdict}`);
    }
    process.exitCode = 1;
  }
}
