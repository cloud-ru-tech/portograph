# Gates: tests and measurements

Four checks tell you what a change does: the test suite, `corpus`, `sweep` and `gate:branch`. This page says how to run each one.

## Tests: `npm test`

Tests run only through `scripts/test-runner.mjs`. Use `npm test`, `npm run test:full`, or `npm test -- <vitest args>` to run named files:

```sh
npm test -- test/auto-order.test.ts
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
Before the tests start, the runner builds `dist/` when its inputs changed (`scripts/ensure-build.mjs`).

The runner starts vitest in its own process group, with `--maxWorkers=$PORTOGRAPH_TEST_WORKERS` (default 2) and a wall-clock limit (`PORTOGRAPH_TEST_TIMEOUT_MS`, default 90 min). On exit, failure, Ctrl-C or timeout, it stops the whole group and checks that no member remains before it frees the lock.

## One heavy job at a time

Tests, `corpus`, `sweep`, `r3` and `gate:branch` take one lock (`/tmp/portograph-test.lock`), so only one heavy job runs on a machine. The lock is a kernel flock, held through `lockf` on macOS and BSD and through `flock` (util-linux) on Linux. A line `waiting for the test lock (pid N, job)` is normal: another job holds the lock, and yours starts when it ends. Run each command in the foreground with a command timeout of 60 min or more.

Before a heavy job starts, the runner reads free memory and the load. If free memory is below `PORTOGRAPH_MIN_FREE_PCT` (default 20) or the load is above `PORTOGRAPH_MAX_LOAD` (default 2 x CPU count), the job waits and prints `waiting for the host`. After 15 min (`PORTOGRAPH_ADMIT_WAIT_MS`) it fails. On macOS, the runner also warns at the start when `pmset -g batt` reports `Battery Power`, and prints any `Sleep`, `Wake` or `DarkWake` events from `pmset -g log` between job start and end so sleep stalls are not mistaken for code faults (`PORTOGRAPH_PMSET` overrides the binary path or disables the check when empty).

Stuck lock: a message says that the processes of the previous job will not die. Read `/tmp/portograph-test.lock` (JSON), run `kill -9 -- -<pgid>` for its group, and run the job again. You never need to delete the lock file.

## Measure every sheet

`corpus`, `sweep` and `r3` build `dist/` first (`scripts/ensure-build.mjs` runs `npm run build` when an input changed) and use the built library `dist/index.js`, the code that `portograph render` runs. A build without the exports of the gate (`REQUIRED_EXPORTS` in `scripts/gate-lib.mjs`) is another engine: the command stops with exit code 3. A sheet that takes more than 120 s (`PORTOGRAPH_GATE_DEADLINE`, in seconds) is stopped with its worker process, it becomes a `TIMEOUT after <n> s` row, and the run goes on in a new worker.

| Command | What it does |
|---|---|
| `npm run corpus -- <out.tsv>` | Measures every corpus sheet: each `*.yaml` under `goldens/`, `examples/` and `docs/assets/` (`goldens/synthetic/stage-inputs.yaml` is test data and is not a sheet). One TSV line per sheet, and `<out.tsv>.diagnostics.tsv` with one line per problem. |
| `npm run sweep -- <out.txt> [--only a,b]` | Measures every `test/fixtures/sweep/*.yaml` the same way. One line per sheet: `ok`, `FAIL <checks>`, `ERROR` or `TIMEOUT`. Prints `N failed of M`. |
| `npm run gate:compare -- <base.tsv> <head.tsv>` | Reads two corpus files. Prints the changed cells side by side, flags every cell that is worse (`WORSE`) and every head sheet that fails on its own (`FAIL`). |
| `npm run gate:pairs -- <base.tsv> <head.tsv> --base-bin <bin> --head-bin <bin>` | Renders the sheets that the two files judge most worse and most better, before and after, into one `index.html`. |
| `npm run edit-corpus -- <out.tsv> [--all \| --sheets N] [--part I/N] [--only text] [--no-full]` | What an [incremental layout](incremental-layout.md) does with small seeded edits of the sheets. Each result also passes the rules of `scripts/edit-checks.mjs`: a removal moves nothing, level 2 has a reason (no valid drawing at level 1, also not when the nodes grow in another order, or less motion than that, and nothing moved that the edit did not change, or only by a short shift while no level 1 drawing exists beside the neighbours), the report agrees with the edit and with the two drawings, and a level 2 keeps the preferred relations of the drawing at level 1. The kind `replace-related` exchanges a node for one with a required relation that the old place meets. `rename-pair` gives longer names to two nodes with a required relation, and `rename-three` has a third node on the other side of them; in the kinds `-wide` one of the names has a longer first line too. The `join` kinds put 2 to 4 of the single edits of a sheet in one edit. The column `worse` marks a joined edit without a drawing at level 1 whose single edits each have one: information, no failed check. One TSV line per edit, and a summary: the levels, the failure reasons, the moved nodes, and the crossings and the time against a full layout. A measuring tool, no gate. The default is a sample of about a minute; `--part 1/4` takes one of four parts, for one lane each; `--no-full` skips the full layouts, which take most of the time. |
| `npm run r3 -- <sheet.yaml>...` | The R3 check (see `CODING_STANDARDS.md`): lays each sheet out again, and with `links`, `nodes`, `groups` and `placement` reversed. Prints `SAME` or the first difference. |

### The measure of one sheet

`scripts/sheet-check.mjs` does the same steps for `corpus` and `sweep`: `parse`, `autoLayout`, `saveAutoLayout`, both exports, the replay, then the checks. The checks read the parsed input, the restored drawing and the exported files. They do not use the code of the engine to decide, except `evaluate`, which is one check of its own. A sheet that fails a check fails every gate, whatever the base. No sheet is exempt.

| Check | Fails when |
|---|---|
| `evaluate` | The engine's own geometry check (`evaluate`) of the restored drawing reports an error. |
| `metrics` | The metrics that `autoLayout` reported differ from those of the restored drawing, or the bends and crossings counted again from the polylines differ from `evaluate`. |
| `wiring` | The drawing does not hold each authored node and group once with its parent, each declared port once on its owner, and each link once with its two ends. A link can also be a member of one mesh bus: the members must be a complete graph of one overlay class on three or more nodes, with one tap from each member node. Nothing else is drawn. |
| `geometry` | A box is not finite, a box or a point is outside the canvas, a body is outside its frame, a terminal is off the face of its owner, or a cable does not end on the centre of its terminal (an outer end, `outerEnds`: on the centre line of its named port, on the side to which its link leaves). |
| `placement` | A required [placement relation](schema-input.md#placement-relations) does not hold in the drawing: the node centres of a row differ by more than 0.5 px, or an item of an `above`, its terminals included, stands too low. The check expands a member against its own frame itself. |
| `viewport` | A sheet that declares `minScreenPx` gets a [screen size](schema-input.md#screen-size) warning for the restored drawing: a name is below the size, or the sheet has no `sheet.viewport`. A build without `viewportWarnings` skips this check. |
| `replay` | The saved layout does not restore to the same drawing, with the input (`restoreAutoLayout`) and on its own (`restoreFinalLayout`, to the same topology). Or the restored drawing saves to other bytes, or exports another SVG or draw.io file. Or a damaged copy restores: one moved cable point, or a wider canvas when the drawing has no cable. |
| `svg` | The SVG export fails, or it lacks one well-formed schema 1 `<svg>` with a finite `viewBox` and the drawn ports and link ends. |
| `drawio` | The draw.io export fails, or it breaks the [binding contract](drawio-binding-contract.md): the root cell, one bound cell for each node, group and declared port (child of its node or group, with `pg-side` equal to the face in the drawing), one connector or a valid legacy split for each link that is not a mesh bus member, `pg-from` and `pg-to`, `source` and `target` on the cells of the authored ends (through a joint is permitted), `pg-class` equal to the authored class, plain scalar metadata of group ports, and every edge end on a cell that exists. |

### The corpus columns

`file nodes links crossings maxPerLink shallow crowded bends length canvas checks hash`, after a header line. The numbers are those of `evaluate` on the restored drawing.

- `nodes`, `links`: the authored nodes and links.
- `crossings`: proper crossings of two different cables. `maxPerLink`: the crossings on the busiest cable. `shallow`: crossings at less than 10 degrees. `crowded`: bends within three pixels of another cable. `bends`: the direction changes of all cables.
- `length`: the drawn length in pixels; a primary cable counts 1.5 times. `canvas`: `<width>x<height>` in whole pixels.
- `checks`: the failed checks, comma-separated, or `-`.
- `hash`: 12 hex digits of the sha256 of the saved layout. A change of the geometry or of the input moves it.

A sheet that does not parse or lay out gets `<file>\tERROR <name>: <message>`. The full message is in the diagnostics file. Beside the TSV, `<out.tsv>.timings.tsv` has the time of each sheet.

`corpus` and `r3` each use two workers by default. Set `PORTOGRAPH_CORPUS_WORKERS` (also for `sweep`) or `PORTOGRAPH_R3_WORKERS` to an integer from 1 to 4 to change the pool size. The lane lock covers every worker. Workers take the longest sheets first, by the successful times in `PORTOGRAPH_GATE_TIMINGS` when it is set, else by the previous `<out.tsv>.timings.tsv`. Sheets without a time follow in order of decreasing file size. The corpus TSV stays sorted by file. R3 lines stay in argument order.

### Compare two corpus files

Only like metrics compare. `gate:compare` reads files with the columns above only. It refuses a file of another column format with exit code 2; measure that base again with these scripts. `gate:branch` writes `# not comparable: <reason>` as the base file when the base checkout builds another engine. Then the first line of `gate:compare` says so, and every head sheet is judged on its own.

`FAIL` marks a head sheet that does not lay out (`ERROR`, `TIMEOUT`) or that fails a check. It does not depend on the base: a sheet that failed in the base and fails in the head is still `FAIL`. `WORSE` marks, for a sheet that lays out in both files, a check that the base passed, a higher count (`crossings`, `maxPerLink`, `shallow`, `crowded`, `bends`), a longer `length` or a larger `canvas` area. A changed `hash`, `nodes` or `links` is printed and not judged. The last line counts the sheets with a geometry change (hash).

### The R3 check

`npm run r3 -- <sheet.yaml>...` prints, for each sheet, one line per check: `<sheet>\t<kind>\t<text>`.

- `repeat`: the sheet as written is laid out again and must save to the same bytes as the corpus run of the same build (through `PORTOGRAPH_R3_CACHE_DIR`), or as a first run in the same worker.
- `placement`: only on a sheet that has it. The statements and the members of each `sameRow` are reversed. The order of an `above` has meaning and stays.
- `links`, `nodes`, `groups`: the block is reversed (a record that spans lines moves whole, a flow list is reversed through the YAML document) and must give the same drawing. Group, node and link declaration order has no geometric meaning ([schema](schema-input.md)). Port occurrence order and `primaryPath` order have meaning, so R3 does not reverse them.

The comparison ignores only the names that follow input order: the `@k` of a derived link id, the id of an unnamed or frame terminal (it is named by its owner and its centre), and the id of a mesh bus (it is named by its class and its members). The lists are sorted, so two parallel links that only exchange their index are the same. An authored id stays: a binding must find the same cable.

In a v2 sheet, a wildcard or a repeated port name takes its port in declaration order. When the reversed source is another topology (`topologyKey` of the parsed text), R3 reverses the same block in the migrated v3 document (`migrate`), requires the original topology, and compares with the same written drawing. The line then says `SAME (reversed in the migrated v3 document: ...)`. A reversal that changes the topology in both forms is an error. A block with fewer than two entries, or with an anchor that the reversal would put after its alias, prints `SKIP <reason>`.

The exit code is 0 when each line is `SAME` or `SKIP`, and 1 when a line differs or fails.

## Show a change in pictures: `gate:pairs`

A change of a default goes to the owner with before and after pictures, not with counts alone: a count can hide a defect that one picture shows.

```sh
npm run gate:pairs -- <base.tsv> <head.tsv> [--top 6] [--out <dir>] [--base-bin <bin>] [--head-bin <bin>] [--width 1600]
```

It reads the two corpus files with the reader of `gate:compare` and ranks the sheets with its judgement: a sheet is worse when `gate:compare` flags it, better when it flags the base against the head. Each list is ordered by error, then new failed checks, then the steps of `crossings`, `maxPerLink`, `shallow`, `crowded` and `bends`, then the relative growth of `length` and of the canvas area, then the file name. It takes the top `--top` (default 6) of each list. A sheet in one file only, or that fails in both, is left out. Against a base that is not comparable, the head sheets are ranked by themselves (no layout, failed checks, crossings, bends, canvas area), and both engines are still rendered.

A bin is `bin/portograph.mjs` of a checkout with a built `dist/` (`npm run build` there). The base bin renders `<name>.before.svg` and the head bin `<name>.after.svg` with `render <sheet> --output <svg>`, each from the sheet file of its own checkout; `scripts/png.mjs` makes the PNGs. `--base-bin` and `--head-bin` default to `PORTOGRAPH_PAIRS_BASE_BIN` and `PORTOGRAPH_PAIRS_HEAD_BIN`. With one bin, only that side renders; run again with the other bin and the same `--out` to add the other side. `index.html` shows the pairs side by side with one caption each from the TSV cells (checks, crossings, bends, length, canvas). `--out` defaults to `$XDG_CACHE_HOME/portograph/gate-pairs/<base>--<head>` (`~/.cache` when XDG_CACHE_HOME is not set).

The rows are sheet paths relative to the checkout, so a TSV that names a sweep input (`test/fixtures/sweep/<name>.yaml`) works too; the text output of `npm run sweep` is not read. The command takes the test lock, like `corpus`.

## Before a merge request: `gate:branch`

From the branch worktree, one command does the whole check:

```sh
npm run gate:branch -- [--skip-tests] [--allow-canvas] [--strict] [--r3-all]
```

It refuses a dirty tree and merges `main` into the branch (a conflict stops it). Then it writes `<git-dir>/gate.lock` with its PID (removed on exit; `.githooks/pre-merge-commit` refuses merges into the worktree while that PID lives), checks that `CHANGELOG.md` `## [Unreleased]` changed when `src/` differs from `main`, and runs typecheck, lint, the package smoke suite and `npm test`. It measures `main` and the branch with `corpus` and `sweep`, prints the `gate:compare` result and the sweep difference, and runs R3 on the sheets whose hash changed and on the sheets that only the branch has (at most 40, sorted; `--r3-all` takes all of them). It ends with exactly `GATE PASS` or `GATE FAIL: <reasons>`.

The package smoke suite (`npm run test:package`, `tests/smoke/`) checks the built entries: the same exports and drawings in each one, the workers and the types. It takes a few seconds with the build, which the later steps use again, so it also runs with `--skip-tests`.

The gate measures the base with the branch scripts so both sides write the same columns. It recognizes the retired engine by the presence of `src/pipeline` and `src/score` without `src/auto` and skips building that obsolete toolchain. In that case or when measurement reports an incompatible engine (exit 3), both base files record `# not comparable: <reason>`. Every head sheet still has to pass its own checks and enters the R3 selection. Other build failures stop the gate.

The branch gate takes its lane lock first, then takes `/tmp/portograph-gate-base.lock` for the base.
This second lock protects the cache check and the shared `.claude/worktrees/gate-main` worktree across all lanes.
The base measurements run under the base lock and never wait for a lane lock.
Once the first gate finishes the base build, the next gate can reuse it.
The gate measures the base again if its header is not that of this gate or a sheet of the base commit is missing.
It writes the corpus, its timings and the sweep to temporary files in the output directory.
It renames each file after its measurement completes.

It fails on each `FAIL` row, on each `WORSE` row (a `length` or `canvas` row passes unless `--strict`), on each sweep line that is not `ok`, on each R3 line that is not `SAME` or `SKIP`, and on a typecheck, lint, package smoke suite or test failure. Use `--skip-tests` for a change that touches only documents.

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

Merge `main` into the branch first, so the two differ by the branch alone. Keep the base worktree inside the repository checkout: it finds `node_modules` by walking up. Never symlink or commit `node_modules`. The base must be measured by the same gate scripts: copy `scripts/` of the branch into the base worktree first, as `gate:branch` does, or `gate:compare` refuses a file of another format.

## GitHub workflows

- `ci.yml` runs on a push to `main`, on each pull request and by hand (`workflow_dispatch`), on Node 26 only: typecheck, lint, `npm test`, the build, the package smoke suite, and a render of `goldens/m1-sip-edge.yaml` that it uploads as an artifact. The runners get Verdana from `ttf-mscorefonts-installer`.
- `gate.yml` runs `npm run gate:branch` on a branch that you pick, by hand only (Actions, gate, Run workflow). It compares the branch with `origin/main` and uploads the log, the corpus, sweep, timings and diagnostics files.
- `release.yml` runs on a push to `main` and on a push of a tag `v*`. A tag must equal `v<package.json version>`, or the run fails. Both paths read the version and ask npm. If npm has the version, the run stops with a notice and publishes nothing, so a push that does not change the version is safe, and a tag push after the `main` run (or the reverse) does not publish twice. Otherwise it runs the `ci.yml` checks and publishes to npm with trusted publishing (no token, `--provenance`). Then the release job pushes the annotated tag `v<version>` (only on the `main` path; the tag path has it) and creates a GitHub release with generated notes if none exists. The tag that the workflow pushes uses `GITHUB_TOKEN`, and GitHub starts no workflow run for an event that `GITHUB_TOKEN` creates, so the workflow does not start itself. One concurrency group per version covers both triggers. `id-token: write` is only on the publish job; `contents: write` is only on the release job. The checks of a release have their own concurrency group per commit, so a later push never cancels them. One commit is published, tagged and released: the plan job fails before the publish if the tag `v<version>` already points to another commit, and only the run that published makes the tag and the release (it fails, and changes nothing, if the tag points to another commit). The publish job reads npm and the tag again on each try, so a re-run is safe: it fails if a conflicting tag appeared, and if npm has the version with a `gitHead` equal to this commit (an earlier try uploaded and then failed), it skips the publish and lets the release job make the missing tag and release. A version on npm from another commit, or without `gitHead`, makes no tag and no release. If a job fails after the publish, re-run the failed jobs (a full re-run stops in the plan job, because npm has the version).

Rehearse a release before you push `main`, because the push of `main` is the release. Push the release branch only, run
`gh workflow run ci.yml --ref <branch>`, and push `main` only when that run is green. CI runs about 2.2 times slower than one local
worker, so a test near its limit passes locally and fails there. `node scripts/ci-headroom.mjs --run <run id>` (or a log file of
`gh run view <id> --log`) lists each test of the run above half of its limit: file and line, test, duration, limit. Give such a test
a limit of 3 times its CI duration or more before the release. The script exits non-zero when more than half of the listed rows have no limit, so a broken log parse cannot pass silently.

A version bump must add its `## [<version>] - <date>` section to `CHANGELOG.md` in the same commit. The plan job runs `.github/scripts/changelog-section.sh <version>` before the checks and the publish, and fails when the section is missing or has no text, so a bump without notes publishes nothing. A push that does not change the version is not checked. The release job uses the same script: the GitHub release body is that section, followed by the generated list of changes (`--notes-file` with `--generate-notes`). `ci.yml` runs `.github/scripts/changelog-section.test.sh`, which also checks that `CHANGELOG.md` has a section for the `package.json` version.

There are two ways to release. (1) Bump `version` in `package.json` in a pull request or in a commit on `main`; the merge publishes. (2) Push a tag `v<version>` on the commit with that version. The npm trusted publisher names this repository and the file `release.yml`; keep the file name, or set the publisher again on npmjs.com. The publisher must allow direct `npm publish`: a new trusted publisher allows only staged publish by default.
