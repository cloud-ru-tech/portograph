# Contributing to portograph

This page tells you how to build portograph, how to test a change, and what a pull request must
contain.

## Build

You need Node.js 26 or newer.

```sh
npm ci
npm run build
```

`npm run build` writes `dist/`: the Node ESM tree and declarations from `tsc`, then
`scripts/build-bundles.mjs` adds the CommonJS entry and the browser bundles. The CLI in
`bin/portograph.mjs` reads `dist/`, so build again after you change `src/`.

```sh
node bin/portograph.mjs render docs/assets/example.yaml --output /tmp/example.svg
```

## Test

Run the tests through the runner only:

```sh
npm test
npm test -- test/auto-render.test.ts
```

Do not run `vitest run` directly. The runner holds a lock, so only one heavy job runs on a
machine, and it stops all the vitest processes when it ends. `npm run lint` fails on a raw
`vitest run` in `scripts/` or `package.json`.

After a build, check the packaged files (ESM, CommonJS, browser and UMD parity, workers, types):

```sh
node --test tests/smoke/
```

Also run:

```sh
npm run typecheck
npm run lint
```

## Before a pull request: `gate:branch`

Run this command from your branch:

```sh
npm run gate:branch
```

It merges `main` into the branch, then runs the typecheck, the lint and the tests. It lays out
every corpus sheet on `main` and on your branch, and compares the two. It ends with `GATE PASS`
or `GATE FAIL: <reasons>`. A sheet that becomes worse, for example with more bends or more
crossings, fails the gate. For a change to documents only, add
`--skip-tests`.

[`docs/gates.md`](docs/gates.md) tells you how to run each part: `npm test`, `corpus`, `sweep`,
`gate:compare` and `r3`.

## Read in this order

1. [`CONTEXT.md`](CONTEXT.md) gives the vocabulary and the invariants. Use its terms exactly.
   [`GLOSSARY.md`](GLOSSARY.md) gives short definitions.
2. [`CODING_STANDARDS.md`](CODING_STANDARDS.md) gives the rules R1 to R11 from past reviews. A
   review cites them by id.
3. [`docs/adr/`](docs/adr/) has one decision per file. Read the ADR for the part that you change.
   [ADR-0030](docs/adr/0030-replace-the-layout-engine.md) replaced the engine; most earlier ADRs
   are history.
4. [`docs/design/pipeline.md`](docs/design/pipeline.md) gives the stages,
   [`docs/schema-input.md`](docs/schema-input.md) the YAML format,
   [`docs/schema-layout.md`](docs/schema-layout.md) the hand layout format and
   [`docs/design/quality.md`](docs/design/quality.md) the checks, the metrics and the checklist
   for a render.

The engine has one rule: compare whole drawings, and never accept one that fails a check.

## A rule change adds a fixture

A change to a layout or routing rule adds a sheet to `goldens/synthetic/`. An inline test is not
sufficient. The name of the file is a sentence that states the rule, for example
`a-redundant-pair-stands-side-by-side.yaml`. The first comment line starts with `# Expected:`
and tells what a correct drawing shows. `gate:branch` then measures the new sheet on every later
change.

## Look at the render

The checks and the metrics do not see everything. Convert each render to PNG and look at it:

```sh
npm run png -- /tmp/example.svg
```

Compare the PNG with the checklist in [`docs/design/quality.md`](docs/design/quality.md). Add
the PNG to the pull request when the drawing changes.

## Git hooks

The hooks are optional. To use them, run:

```sh
npm run hooks:install
```

The pre-commit hook runs the typecheck and the lint when you commit code files. It also checks
the added lines against your own list of terms that must not go into the repository. The hook
reads the list from `$PORTOGRAPH_DENYLIST`, or from `~/.config/portograph/denylist`. Without a
list, it skips that check. The `pre-merge-commit` hook refuses a merge into a worktree while
`gate:branch` is running in it (`<git-dir>/gate.lock` holds a live PID).

Each line of the list is one term. The hook ignores case. A line that starts with `re:` is an
extended regular expression, for example `re:(^|[^[:alnum:]])site[0-9]+([^[:alnum:]]|$)`. A line that
starts with `#` is a comment.

## Fixtures and personal data

Do not put real host names, IP addresses, site names or other personal data in a fixture, a test
or a document. Use the documentation ranges, for example `192.0.2.0/24`, `198.51.100.0/24`,
`203.0.113.0/24` and `2001:db8::/32`, and names such as `core-1` or `site-a`.

## Font metrics

`src/text/font-metrics.ts` holds the Verdana glyph widths as numbers only. It has no font files.
To make the table again from the macOS fonts, run `uv run scripts/font-metrics.py`.

## Changelog entries

Every user-visible change adds one entry under `## [Unreleased]` in [`CHANGELOG.md`](CHANGELOG.md), in the
same pull request. An entry says what a user sees or must do, in two sentences and 40 words at most.
Keep the exact names of options, fields, attributes and flags, a change of an export or saved-layout
format, and a guarantee that changed. Do not write acceptance conditions, guards, counters or corpus
numbers; they go to [`docs/`](docs/).

## Release

There are two ways to release:

1. Bump `version` in `package.json` in a pull request or in a commit on `main`. The merge publishes.
   The same commit must add the section `## [<version>] - <date>` to [`CHANGELOG.md`](CHANGELOG.md),
   with the entries under Added, Changed, Fixed or Removed. Write them for a user of the package. The
   section is the text of the GitHub release, and the workflow stops a version that has none.
2. Push a tag `v<version>` on the commit with that version. The tag must equal the `package.json` version.
   That commit needs the changelog section too.

`.github/workflows/release.yml` runs the checks, publishes to npm with trusted publishing (no
token), and creates a GitHub release. On the `main` path it also pushes the tag. A version that is
already on npm is never published again, so a push that does not change the version publishes
nothing. The npm trusted publisher names this repository and `release.yml`; keep the file name. It
must allow direct `npm publish`: a new publisher allows only staged publish by default. See
[`docs/gates.md`](docs/gates.md).

## License

When you contribute, you agree that your contribution is licensed under Apache-2.0, the license
of this project.
