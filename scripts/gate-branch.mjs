/**
 * The one command before a merge request: run from a branch worktree, `npm run gate:branch` merges
 * main in, runs typecheck, lint and the tests, measures the branch against main (corpus and sweep)
 * and prints a verdict. The last line is exactly `GATE PASS` or `GATE FAIL: <reasons>`.
 *
 * Usage: npm run gate:branch -- [--skip-tests] [--allow-canvas] [--strict]
 *   --skip-tests    skip `npm test` (docs-only changes)
 *   --allow-canvas  a larger canvas does not fail the gate (the default)
 *   --strict        a larger canvas fails the gate too
 *
 * Fails on: a dirty tree or a merge conflict, a `src/` change without a `CHANGELOG.md` `## [Unreleased]`
 * update, a typecheck, lint or test failure, any WORSE row of `gate:compare` (canvas aside, unless --strict),
 * any NEW-FAIL row (a sheet only the head has that fails), and any link the sweep removes that main keeps.
 * While running after the `main` merge, it holds `<git-dir>/gate.lock` (checked by `.githooks/pre-merge-commit`). It also runs the R3 check (`npm run r3`) on the sheets
 * whose hash changed: a `links` line that is not SAME or SKIP fails the gate (link order is never input, ticket DR-04), and so does a
 * `nodes` line that refuses the sheet (decision review D-Q1); another `nodes` difference is a report only.
 * The base files `/tmp/pg-main-<sha>.tsv` and `/tmp/pg-main-<sha>-sweep.txt` are reused when
 * complete. The base lock protects the detached worktree `.claude/worktrees/gate-main`
 * and the base files across lanes. See docs/gates.md.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { CORPUS_HEADERS, ensureBase, measure, startBaseBuild } from './gate-base.mjs';
import { acquireWorktreeGateLock, checkChangelogRequirement } from './gate-guards.mjs';
import { isCorpusSheet, ROOT, withGateLock } from './gate-lib.mjs';
import { changedSheets, newRemovals, worseRows } from './gate-rows.mjs';

/** At most this many changed sheets get the R3 report; each uses the written layout and two reversals. */
const R3_MAX = 40;
const USAGE = 'npm run gate:branch -- [--skip-tests] [--allow-canvas] [--strict]';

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
  const options = { skipTests: false, strict: false };
  for (const argument of argv) {
    if (argument === '--skip-tests') options.skipTests = true;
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

// A base written before the fallback, choice or scene-counter columns is reused: `gate:compare` treats missing and `-` scene cells identically as unavailable.
export const hasHeader = (path) => existsSync(path) && CORPUS_HEADERS.includes(readFileSync(path, 'utf8').split('\n')[0]);

function writeMeasurement(cwd, script, partial, target, { cache, priorTimings, checkFrameChords = false } = {}) {
  say(`gate:branch: ${script} in ${cwd} -> ${target}`);
  const env = { ...process.env };
  if (script === 'corpus') {
    const earlier = target + '.timings.tsv';
    env.PORTOGRAPH_GATE_TIMINGS ??= existsSync(earlier) ? earlier : priorTimings ?? earlier;
    if (cache === undefined) delete env.PORTOGRAPH_R3_CACHE_DIR;
    else env.PORTOGRAPH_R3_CACHE_DIR = cache;
  }
  const args = ['run', script, '--silent', '--', partial];
  if (script === 'corpus' && checkFrameChords) args.push('--check-frame-chords');
  const result = run('npm', args, cwd, env);
  if (!result.ok) throw new Stop(`${script} failed in ${cwd}\n${tail(result.out)}`);
  if (script === 'corpus' && checkFrameChords) {
    if (!result.stdout.startsWith('corpus: frame chord sweep checked ')) throw new Stop('head corpus did not run the frame chord sweep');
    say(result.stdout.trimEnd());
  }
}

function prepareBase(sha) {
  const common = resolve(ROOT, git('rev-parse', '--git-common-dir').stdout.trim());
  const worktree = join(dirname(common), '.claude', 'worktrees', 'gate-main');
  const prepared = existsSync(worktree)
    ? run('git', ['checkout', '--detach', '--force', sha], worktree)
    : run('git', ['worktree', 'add', '--detach', worktree, sha]);
  if (!prepared.ok) throw new Stop(`cannot prepare the base worktree ${worktree}\n${tail(prepared.out)}`);
  // The base is measured with this branch's gate scripts, so both sides write the same columns even when main's scripts are older.
  for (const file of ['corpus.mjs', 'frame-chord-sweep.ts', 'sweep.mjs', 'gate-lib.mjs', 'ensure-build.mjs', 'sheet-pool.mjs', 'r3-cache.mjs', 'r3-lib.mjs', 'power-lib.mjs', 'test-runner-lib.mjs', 'test-watchdog.mjs', 'with-lock.mjs']) cpSync(join(ROOT, 'scripts', file), join(worktree, 'scripts', file));
  return worktree;
}

async function buildBase(sha, tsv, sweep) {
  const tree = git('ls-tree', '-r', '-z', '--name-only', sha, '--', 'goldens');
  if (!tree.ok) throw new Stop(`cannot list the base corpus sheets\n${tail(tree.out)}`);
  const expectedSheets = tree.stdout.split('\0').filter(isCorpusSheet);
  const reused = await ensureBase({ tsv, sweep, expectedSheets, prepare: () => prepareBase(sha), write: writeMeasurement });
  if (reused) say(`gate:branch: base reused (${tsv})`);
}

/**
 * The R3 check: `npm run r3` on `files` through `node scripts/r3.mjs`, which runs inside this job's lock; at most R3_MAX sheets. Returns
 * the reasons it fails the gate: a `links` reversal that differs or fails (link order is never input, ticket DR-04), and a `nodes`
 * reversal that refuses the sheet (decision review D-Q1: the order of `nodes` is author input, but never a refusal), and an order of
 * any kind that falls back to the option-off run of `layout.moveBeforeGrow` on a sheet `FALLBACK_SHEETS` does not list (dense-16x9
 * tickets 45 and 56). A `nodes` reversal that only differs is reported.
 */
function checkR3(files, timings, cache) {
  if (files.length === 0) { say('r3: no sheet with a new hash'); return []; }
  const checked = files.slice(0, R3_MAX);
  say(`r3: ${checked.length} of ${files.length} changed sheets (a links difference or a refusal fails the gate; a nodes difference is a report)${files.length > checked.length ? `; the rest: npm run r3 -- <sheet>...` : ''}`);
  const result = run('node', [join(ROOT, 'scripts', 'r3.mjs'), ...checked], ROOT, {
    ...process.env, PORTOGRAPH_GATE_TIMINGS: timings, PORTOGRAPH_R3_CACHE_DIR: cache,
  });
  const lines = result.stdout.trimEnd().split('\n').filter(Boolean);
  const different = lines.filter((line) => !/\t(SAME( .*)?|SKIP .*)$/.test(line));
  if (different.length > 0) say(`r3: ${different.length} of ${lines.length} reversals differ or failed:\n${different.join('\n')}`);
  else if (result.ok) say(`r3: ${lines.length} reversals, all SAME or SKIP`);
  // Exit 1 means a difference or an ERROR line (shown above); anything else is a crash of the script.
  if (result.status !== 0 && result.status !== 1) {
    say(`r3: the script failed (exit ${result.status})\n${tail(result.out)}`);
    return [`r3 script failed (exit ${result.status})`];
  }
  return different.filter((line) => {
    const [, kind = '', text = ''] = line.split('\t');
    return kind === 'links' || kind === 'written' || /^(ERROR|TIMEOUT|FALLBACK)/.test(text);
  }).map((line) => { const [sheet, kind] = line.split('\t'); return `r3 ${kind} ${sheet}`; });
}


const CANARY_SHEETS = [
  'goldens/real/avd-dual-dc-l3ls.yaml',
  'goldens/synthetic/drawio-bus-marks-stay-on-face.yaml',
  'goldens/synthetic/a-seated-column-leaves-a-corridor-open.yaml',
  // Hits the row reading memo of the row-room guards (`rowRoomReading`, dense-16x9 ticket 21).
  'goldens/synthetic/a-centre-replay-keeps-a-cross-group-label-window.yaml',
];

function checkCachesCanary() {
  const built = run('node', [join(ROOT, 'scripts', 'ensure-build.mjs')]);
  if (!built.ok) throw new Stop(`ensure-build failed before cache canary\n${tail(built.out)}`);
  const script = `
    import { readFileSync } from 'node:fs';
    import { openPipeline } from './scripts/gate-lib.mjs';
    const sheets = ${JSON.stringify(CANARY_SHEETS)};
    const pipeline = await openPipeline();
    try {
      pipeline.api.resetReadCacheCounts();
      for (const file of sheets) {
        await pipeline.layout(pipeline.api.parse(readFileSync(file, 'utf8')));
      }
      const counts = pipeline.api.readCacheCounts();
      const missed = Object.entries(counts)
        .filter(([, tally]) => tally.hits === 0 || tally.checked === 0)
        .map(([name, tally]) => \`\${name}(hits=\${tally.hits},checked=\${tally.checked})\`);
      if (missed.length > 0) {
        throw new Error(\`cache canary missed caches: \${missed.join(', ')}\`);
      }
      process.stdout.write(\`cache canary ok (\${Object.keys(counts).length} caches across \${sheets.length} sheets)\\n\`);
    } finally {
      pipeline.close();
    }
  `;
  const result = run('node', ['--input-type=module', '-e', script], ROOT, { ...process.env, PORTOGRAPH_CHECK_CACHES: '1' });
  if (!result.ok) throw new Stop(`cache canary failed\n${tail(result.out)}`);
  say(`gate:branch: ${result.stdout.trim()}`);
}

async function main(argv) {
  const { skipTests, strict } = parseArguments(argv);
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
    if (skipTests) say('gate:branch: tests skipped');
    else {
      const result = run('npm', ['test', '--silent', '--', '--frame-chords-in-corpus']);
      if (!result.ok) throw new Stop(`tests failed\n${failingTests(result.out)}`);
      say('gate:branch: tests ok');
    }
    checkCachesCanary();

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
        writeMeasurement(cwd, script, partial, target, { cache, priorTimings: baseTsv + '.timings.tsv', checkFrameChords: true }));

      const compared = run('node', [join(ROOT, 'scripts', 'gate-compare.mjs'), baseTsv, headTsv]);
      if (!compared.ok) throw new Stop(`gate:compare failed\n${compared.out}`);
      say(compared.stdout.trimEnd());
      const rows = worseRows(compared.stdout);
      for (const row of rows) {
        // A head-only sheet that fails on a gate or on removed links says so in its own row; the sheet row alone adds nothing.
        if (row.flag === 'NEW-FAIL' && row.head === 'only in head' && rows.some((other) => other.file === row.file && other !== row)) continue;
        if (row.flag === 'NEW-FAIL') reasons.push(`NEW-FAIL ${row.file} ${row.column} ${row.head}`);
        else if (strict || row.column !== 'W') reasons.push(`WORSE ${row.file} ${row.column} ${row.base} -> ${row.head}`);
      }
      reasons.push(...checkR3(changedSheets(compared.stdout), headTsv + '.timings.tsv', cache));
    } finally {
      rmSync(cache, { force: true, recursive: true });
    }

    const diff = run('diff', [baseSweep, headSweep]);
    say(diff.stdout.trim() === '' ? 'sweep: no change' : `sweep diff:\n${diff.stdout.trimEnd()}`);
    for (const removal of newRemovals(readFileSync(baseSweep, 'utf8'), readFileSync(headSweep, 'utf8'))) reasons.push(removal.includes(':fallback=') ? `unlisted fallback ${removal}` : `new removed link ${removal}`);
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
