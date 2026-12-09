# Gates: tests and measurements

Four checks tell you what a change does: the test suite, `corpus`, `sweep` and `gate:branch`. This page says how to run each one.

## Tests: `npm test`

Tests run only through `scripts/test-runner.mjs`. Use `npm test`, `npm run test:full`, or `npm test -- <vitest args>` to run named files:

```sh
npm test -- test/pipeline/turn-order.test.ts
```

Never call `vitest run` raw. `npm run lint` fails on a raw `vitest run` in `scripts/` or `package.json`, and `vite.config.ts` refuses a vitest load that does not hold the lock.

`npm test` runs three timeout groups in order: default (30 s), heavy (180 s), and slow (600 s).
The default and heavy groups run files in parallel. The slow group runs one file at a time.
`heavyFiles` and `slowFiles` in `vite.config.ts` list the files of the last two groups.
A failed group does not stop the next group. A test can set a longer limit.
`npm run lint` rejects a per-test limit below the heavy or slow group limit.

Each group has a project that reuses modules and a project that isolates files.
The isolated projects are `isolated`, `heavy-isolated` and `slow-isolated`.
Select a whole timeout group with `npm test -- --project slow` (or `default` or `heavy`).
The config sends module mocks, spies and global stubs to the isolated projects.
Add `// @isolated-test` if a file changes shared state through a helper.
Restore layout hooks, taps and traces after each test that sets them.
Each reusable fork keeps one warm ELK worker and one warm libavoid worker.
The worker setup closes both after a failed test. The fork closes them on exit.

Use `layoutGolden` for a read-only test of unmodified golden YAML with the standard solver options.
The runner creates a private cache for one `npm test` run. The key includes the run, build, standard
solver setup, sheet path, YAML and collation settings. The cache rejects a fallback or cut layout.
It gives each reader a separate, frozen deep copy.
Use `structuredClone` before you edit that copy. The helper uses a live layout when a caller supplies
options, or when a hook, tap, trace or read-cache check is active. Tests of independent solver runs call `layout` directly.

The runner starts vitest in its own process group, with `--maxWorkers=$PORTOGRAPH_TEST_WORKERS` (default 2) and a wall-clock limit (`PORTOGRAPH_TEST_TIMEOUT_MS`, default 90 min). On exit, failure, Ctrl-C or timeout, it stops the whole group and checks that no member remains before it frees the lock.

## One heavy job at a time

Tests, `corpus`, `sweep`, `r3` and `gate:branch` take one lock (`/tmp/portograph-test.lock`), so only one heavy job runs on a machine. The lock is a kernel flock, held through `lockf` on macOS and BSD and through `flock` (util-linux) on Linux. A line `waiting for the test lock (pid N, job)` is normal: another job holds the lock, and yours starts when it ends. Run each command in the foreground with a command timeout of 60 min or more.

Before a heavy job starts, the runner reads free memory and the load. If free memory is below `PORTOGRAPH_MIN_FREE_PCT` (default 20) or the load is above `PORTOGRAPH_MAX_LOAD` (default 2 x CPU count), the job waits and prints `waiting for the host`. After 15 min (`PORTOGRAPH_ADMIT_WAIT_MS`) it fails. On macOS, the runner also warns at the start when `pmset -g batt` reports `Battery Power`, and prints any `Sleep`, `Wake` or `DarkWake` events from `pmset -g log` between job start and end so sleep stalls are not mistaken for code faults (`PORTOGRAPH_PMSET` overrides the binary path or disables the check when empty).

Stuck lock: a message says that the processes of the previous job will not die. Read `/tmp/portograph-test.lock` (JSON), run `kill -9 -- -<pgid>` for its group, and run the job again. You never need to delete the lock file.

## Measure every sheet

`corpus` and `sweep` build `dist/` first and lay out the sheets the way `portograph render` does. A sheet that takes more than 120 s (`PORTOGRAPH_GATE_DEADLINE`, in seconds) becomes a `TIMEOUT after <n> s` row, and the run goes on.

| Command | What it does |
|---|---|
| `npm run corpus -- <out.tsv>` | Lays out, scores and exports every `goldens/**/*.yaml` to draw.io (`goldens/synthetic/stage-inputs.yaml` is test data and is skipped). One TSV line per sheet. An export error fails the run and names its sheet. |
| `npm run sweep -- <out.txt> [--only a,b]` | Lays out every `test/fixtures/sweep/*.yaml`. One line per sheet with the removed links. Prints `N removed of M`. |
| `npm run gate:compare -- <base.tsv> <head.tsv>` | Reads two corpus files. Prints the changed cells side by side and flags every sheet that is worse. |
| `npm run gate:pairs -- <base.tsv> <head.tsv> --base-bin <bin> --head-bin <bin>` | Renders the sheets that the two files judge most worse and most better, before and after, into one `index.html`. |
| `npm run r3 -- <sheet.yaml>...` | The R3 check (see `CODING_STANDARDS.md`): lays each sheet out as written, with `links` reversed and with `nodes` reversed. Prints `SAME` or the first differing JSON path. An order that falls back to the option-off run of `layout.moveBeforeGrow` prints `FALLBACK <code>` unless `FALLBACK_SHEETS` lists the sheet (dense-16x9 tickets 45 and 56). |

`corpus` and `r3` each use two workers by default. Set `PORTOGRAPH_CORPUS_WORKERS` or
`PORTOGRAPH_R3_WORKERS` to an integer from 1 to 4 to change its pool size. The lane lock covers every
worker. Workers take the longest sheets first, using successful times from
`PORTOGRAPH_GATE_TIMINGS` when set. `corpus` otherwise uses the previous `<out.tsv>.timings.tsv`.
Sheets without a time follow in order of decreasing file size. The corpus TSV stays sorted by
file. R3 lines stay in argument order.

`gate:branch` uses the base timings if there are no earlier timings for the head output.
Its R3 phase reuses written layouts that succeeded without fallback in that gate's corpus. It still
runs both reversals and checks the written layout for fallback. It runs the written layout if
the current corpus run has no entry for the sheet path, YAML, build, deadline and collation locale.
To measure this reuse by hand, set `PORTOGRAPH_R3_CACHE_DIR` to a new private scratch directory for both commands.
Pass the new corpus timings to R3 as `PORTOGRAPH_GATE_TIMINGS`, then remove the directory.

The corpus file has a header line and these columns: `file Q X Xf W gates warn routed fb edge ob bends side removed labelBorder track fallback choice hash linkPill linkName pillName pillPill nodeFrame`. Every number is the scorer's. `Q` is the score; it is printed and never judged. `gates` lists the error gates with a violation, or `-`. `bends` counts the real bends of every kept link. `removed` counts the links that stage 8 removed. `fallback` is 1 when a sheet that writes no `layout.moveBeforeGrow` ran with the default on and published the option-off run (dense-16x9 ticket 56), else 0; the corpus script also prints the count. A base written before the column is reused, and its missing column reads as 0. `choice` is 1 when such a sheet completed both runs and the growth choice kept the option-off run (dense-16x9 ticket 60), else 0; a choice is no fallback, `gate:compare` prints a changed `choice` cell and judges it by nothing, and the sheet is judged on its geometry columns as any other. A base written before `choice` is reused too: the compare reads only the columns both files have. `hash` is 12 hex digits of the sha256 of the layout JSON without runtime stages or the file-only `declarationOrder` and `document.savedOrder` records. A geometry change moves it. The five trailing columns are the scene-defect counters (field-2026-12 ticket 08): `linkPill` (`linkOverForeignPill`), `linkName` (`linkOverForeignName`), `pillName` (`pillOverNodeName`), `pillPill` (`pillOverPill`) and `nodeFrame` (`nodeOutsideFrame`). When a base is measured by a scorer that lacks these fields, `corpus.mjs` writes `-` (unavailable) instead of `0`. `gate:compare` prints any change in them side by side and judges them by nothing; against an unavailable base (either a warm legacy TSV without the columns or a cold base with `-`), a non-zero head value prints as `- -> N` without judgement, and a `0` stays quiet so cold and warm base caches give identical output.

The branch gate checks the synthetic frame-chord sweep on the layouts of the head corpus.
The same check compares each published end leg with its bound and checks each chord against other tier bands.
It refuses a missing or failed sheet. The corpus reports how many sheets, legs and chords it checked.
The branch gate omits only the duplicate sweep in its test step. Plain `npm test`, including CI, runs it.
To check the sweep by hand, run `npm run corpus -- <out.tsv> --check-frame-chords`.

A sheet that fails to lay out gets `<file>\tERROR <message>`.

`gate:compare` marks `WORSE` a cell that judges a sheet worse, in this order: `error`, `bends`, `removed`, `gates`, `crossings`, `canvas`, `labelBorder`, `track`, `fallback`. A `fallback` is worse whatever the base when `FALLBACK_SHEETS` (`scripts/gate-lib.mjs`, empty today) does not list the sheet (`unlistedFallback`, on a changed row and on a row that recovers from a base error); a sweep row with `fallback=<code>` on an unlisted sheet fails `gate:branch` like a new removed link; a sweep row with `choice=off` (the growth choice) fails nothing. A sheet that only the head has is judged on its own: an `ERROR` or `TIMEOUT` row, a `gates` cell that is not `-`, `removed` above 0, or an unlisted `fallback` marks it `NEW-FAIL`.

## Show a change in pictures: `gate:pairs`

A change of a default goes to the owner with before and after pictures, not with counts alone: a count can hide a defect that one picture shows.

```sh
npm run gate:pairs -- <base.tsv> <head.tsv> [--top 6] [--out <dir>] [--base-bin <bin>] [--head-bin <bin>] [--width 1600]
```

It reads the two corpus files with the reader of `gate:compare` (old and new column formats) and ranks the sheets with its judgement: a sheet is worse when `gate:compare` flags it, better when it flags the base against the head. Each list is ordered by error, then the steps of `bends`, `removed`, new `gates`, `crossings`, then the relative growth of the canvas area, then the file name. It takes the top `--top` (default 6) of each list. A sheet in one file only, or that fails in both, is left out.

A bin is `bin/portograph.mjs` of a checkout with a built `dist/` (`npm run build` there). The base bin renders `<name>.before.svg` and the head bin `<name>.after.svg`, each from the sheet file of its own checkout; `scripts/png.mjs` makes the PNGs. `--base-bin` and `--head-bin` default to `PORTOGRAPH_PAIRS_BASE_BIN` and `PORTOGRAPH_PAIRS_HEAD_BIN`. With one bin, only that side renders; run again with the other bin and the same `--out` to add the other side. `index.html` shows the pairs side by side with one caption each from the TSV cells (bends, crossings, canvas, gates). `--out` defaults to `$XDG_CACHE_HOME/portograph/gate-pairs/<base>--<head>` (`~/.cache` when XDG_CACHE_HOME is not set).

The rows are sheet paths relative to the checkout, so a TSV that names a sweep input (`test/fixtures/sweep/<name>.yaml`) works too; the text output of `npm run sweep` is not read. The command takes the test lock, like `corpus`.

## Before a merge request: `gate:branch`

From the branch worktree, one command does the whole check:

```sh
npm run gate:branch -- [--skip-tests] [--allow-canvas] [--strict]
```

It refuses a dirty tree and merges `main` into the branch (a conflict stops it). Then it writes `<git-dir>/gate.lock` with its PID (removed on exit; `.githooks/pre-merge-commit` refuses merges into the worktree while that PID lives), checks that `CHANGELOG.md` `## [Unreleased]` changed when `src/` differs from `main`, and runs typecheck, lint and `npm test`. It measures `main` and the branch with `corpus` and `sweep`, prints the `gate:compare` result and the sweep difference, and runs R3 on the sheets whose hash changed. It ends with exactly `GATE PASS` or `GATE FAIL: <reasons>`.

The branch gate takes its lane lock first, then takes `/tmp/portograph-gate-base.lock` for the base.
This second lock protects the cache check and the shared `.claude/worktrees/gate-main` worktree across all lanes.
The base measurements run under the base lock and never wait for a lane lock.
Once the first gate finishes the base build, the next gate can reuse it.
The gate rebuilds the corpus cache if its header is invalid or a sheet from the base commit is missing.
It writes the corpus, its timings and the sweep to temporary files in the output directory.
It renames each file after its measurement completes.

It fails on any `WORSE` row (a row that only changes the canvas passes unless `--strict`), on any link that the sweep removes and `main` keeps, on an R3 `links` difference, on an R3 `FALLBACK` line of any order, and on a typecheck, lint or test failure. Use `--skip-tests` for a change that touches only documents.

## Measure a branch by hand

Lay out `main` from a second worktree, so the branch stays in place:

```sh
git worktree add --detach .claude/worktrees/gate-manual main
(cd .claude/worktrees/gate-manual && npm run corpus -- /tmp/pg-main.tsv && npm run sweep -- /tmp/pg-main-sweep.txt)
npm run corpus -- /tmp/pg-head.tsv
npm run sweep -- /tmp/pg-head-sweep.txt
npm run gate:compare -- /tmp/pg-main.tsv /tmp/pg-head.tsv
diff /tmp/pg-main-sweep.txt /tmp/pg-head-sweep.txt
git worktree remove .claude/worktrees/gate-manual
```

Merge `main` into the branch first, so the two differ by the branch alone. Keep the base worktree inside the repository checkout: it finds `node_modules` by walking up. Never symlink or commit `node_modules`.

## GitHub workflows

- `ci.yml` runs on a push to `main`, on each pull request and by hand (`workflow_dispatch`), on Node 26 only: typecheck, lint, `npm test`, the build, and a render of `goldens/m1-sip-edge.yaml` that it uploads as an artifact. The runners get Verdana from `ttf-mscorefonts-installer`.
- `gate.yml` runs `npm run gate:branch` on a branch that you pick, by hand only (Actions, gate, Run workflow). It compares the branch with `origin/main` and uploads the log and the corpus and sweep files.
- `release.yml` runs on a push to `main` and on a push of a tag `v*`. A tag must equal `v<package.json version>`, or the run fails. Both paths read the version and ask npm. If npm has the version, the run stops with a notice and publishes nothing, so a push that does not change the version is safe, and a tag push after the `main` run (or the reverse) does not publish twice. Otherwise it runs the `ci.yml` checks and publishes to npm with trusted publishing (no token, `--provenance`). Then the release job pushes the annotated tag `v<version>` (only on the `main` path; the tag path has it) and creates a GitHub release with generated notes if none exists. The tag that the workflow pushes uses `GITHUB_TOKEN`, and GitHub starts no workflow run for an event that `GITHUB_TOKEN` creates, so the workflow does not start itself. One concurrency group per version covers both triggers. `id-token: write` is only on the publish job; `contents: write` is only on the release job. The checks of a release have their own concurrency group per commit, so a later push never cancels them. One commit is published, tagged and released: the plan job fails before the publish if the tag `v<version>` already points to another commit, and only the run that published makes the tag and the release (it fails, and changes nothing, if the tag points to another commit). The publish job reads npm and the tag again on each try, so a re-run is safe: it fails if a conflicting tag appeared, and if npm has the version with a `gitHead` equal to this commit (an earlier try uploaded and then failed), it skips the publish and lets the release job make the missing tag and release. A version on npm from another commit, or without `gitHead`, makes no tag and no release. If a job fails after the publish, re-run the failed jobs (a full re-run stops in the plan job, because npm has the version).

Rehearse a release before you push `main`, because the push of `main` is the release. Push the release branch only, run
`gh workflow run ci.yml --ref <branch>`, and push `main` only when that run is green. CI runs about 2.2 times slower than one local
worker, so a test near its limit passes locally and fails there. `node scripts/ci-headroom.mjs --run <run id>` (or a log file of
`gh run view <id> --log`) lists each test of the run above half of its limit: file and line, test, duration, limit. Give such a test
a limit of 3 times its CI duration or more before the release. The script exits non-zero when more than half of the listed rows have no limit, so a broken log parse cannot pass silently.

A version bump must add its `## [<version>] - <date>` section to `CHANGELOG.md` in the same commit. The plan job runs `.github/scripts/changelog-section.sh <version>` before the checks and the publish, and fails when the section is missing or has no text, so a bump without notes publishes nothing. A push that does not change the version is not checked. The release job uses the same script: the GitHub release body is that section, followed by the generated list of changes (`--notes-file` with `--generate-notes`). `ci.yml` runs `.github/scripts/changelog-section.test.sh`, which also checks that `CHANGELOG.md` has a section for the `package.json` version.

There are two ways to release. (1) Bump `version` in `package.json` in a pull request or in a commit on `main`; the merge publishes. (2) Push a tag `v<version>` on the commit with that version. The npm trusted publisher names this repository and the file `release.yml`; keep the file name, or set the publisher again on npmjs.com. The publisher must allow direct `npm publish`: a new trusted publisher allows only staged publish by default.
