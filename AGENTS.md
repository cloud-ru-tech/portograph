# AGENTS.md

`portograph`: a YAML topology in, a laid-out drawing out (SVG, PNG, draw.io). Nodes carry ports;
links attach to ports, nodes or group frames; groups are optional. The engine makes many complete
drawings, checks each one and recommends one ([ADR-0030](docs/adr/0030-replace-the-layout-engine.md)).
A CLI, a Node library (ESM and CommonJS) and a browser bundle exist; see [`README.md`](README.md).

Compare whole drawings, and never accept one that fails a check. This is the engine's one
load-bearing rule: a placement score, a partial route or a diagnostic does not select a result.

## Read on demand

- [`CONTEXT.md`](CONTEXT.md): always, first. Vocabulary and invariants; use its terms exactly.
- [`CODING_STANDARDS.md`](CODING_STANDARDS.md): before you write code or review a diff. Rules R1 to R11 from review history; cite them by id.
- [`docs/design/pipeline.md`](docs/design/pipeline.md): when you change or reason about a stage. Read that stage's section only.
- [`docs/schema-input.md`](docs/schema-input.md): when you change the input format or the reader.
- [`docs/svg-binding-contract.md`](docs/svg-binding-contract.md) and [`docs/drawio-binding-contract.md`](docs/drawio-binding-contract.md): when you change an attribute or an ID that an export writes, or a tool that reads an export.
- [`docs/adr/`](docs/adr/): when a rule or decision is in question. Pick by file name; ADR-0030 supersedes the engine rules of most earlier ADRs.
- [`docs/design/quality.md`](docs/design/quality.md): when you judge a render.
- [`docs/gates.md`](docs/gates.md): when you run tests or measure a change.

## Gates

`npm run gate:branch` is the one command before a merge request; `corpus`, `sweep` and `gate:compare` are its parts. Tests run only through `scripts/test-runner.mjs` (`npm test`); never call `vitest run` raw. How to run each one: [`docs/gates.md`](docs/gates.md).

A user-visible change adds one `CHANGELOG.md` entry under Unreleased: what a user sees or must do, two sentences and 40 words at most. Rules: [`CONTRIBUTING.md`](CONTRIBUTING.md#changelog-entries).

## Privacy

Use invented names and documentation address ranges in fixtures, tests, docs and commit messages. Never commit a real host, subnet, site name or user path.
