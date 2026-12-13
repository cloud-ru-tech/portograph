# CODING_STANDARDS.md

Implementers read this file before they write code. Reviewers check each diff against it.
Each rule comes from a defect that reviewers found more than once. A reviewer cites a rule by id: "breaks R1".
The rules outlived the previous engine; their evidence names its tickets, and their checks name the current code.

This file does not repeat other documents. Read them for their topics:
[`CONTEXT.md`](CONTEXT.md) (vocabulary, invariants), [`docs/adr/`](docs/adr/) (decisions),
[`docs/design/pipeline.md`](docs/design/pipeline.md) (stages),
[`docs/design/quality.md`](docs/design/quality.md) (checks, metrics, render checklist),
[`docs/gates.md`](docs/gates.md) (tests and measurement).
Use the `CONTEXT.md` terms exactly. TypeScript flags, ESLint and `.githooks/pre-commit` enforce style, imports and the denylist.

Gates, in order: `npm run typecheck`, `npm run lint`, the tests you touched, the golden, then `npm test`.
For corpus and sweep measurement, see [`docs/gates.md`](docs/gates.md).

## Rules

### R1. Decide once. Store the decision as data.

A stage writes each decision on its output, also when the decision is "none".
Replay, restore and export read that record. They never derive the decision again from later geometry.
Two readers of one predicate call one function: the renderer and the clearance check share `src/auto/strokes.ts`.
For an optional field, absent and empty can mean different things. State both meanings, and test both.

Evidence: previous engine, architecture-2 tickets 11, 13 and 16 (about 14 review rounds): a replay decided a chord again on widened boxes.
Check: ask "where is this decision stored?" A saved layout must replay to the same drawing with no search (`restoreAutoLayout`).

### R2. Measure before you place. Check every later change on a copy.

Every size (caption, port, title, card tile, label) is in the network before an engine places anything (`makeNetwork`).
No router or revision may find a size later.
A revision or refinement works on a copy, and the caller checks the whole drawing again before it keeps the copy (`refine`, `improvePlacement`).
A rejected change leaves the candidate exactly as it was. Each iterative step states its stop condition, and a test replays it.

Evidence: previous engine, architecture-2 tickets 12, 13 and 16 (a later stage undid a move); m1-example-diagram ticket 35 (two steps undid each other).
Check: name the full check that runs after the change, and the test where a rejected change leaves the input unchanged.

### R3. Keep output independent of incidental input order.

Keep an order that the document or the domain makes meaningful (port occurrence order, `primaryPath`). Otherwise rank by geometry and content.
Decide conflicting choices together. Do not let the first one win. Write the last tie-break key in a comment.
Workers merge in proposal order; a tie never depends on completion order. Every `.sort(` needs a total order.

Evidence: previous engine, architecture-2 tickets 13 (greedy exit choice) and 15 (movers took link order).
Check: lay the sheet out with `links` reversed and with `nodes` reversed (`npm run r3`, [`docs/gates.md`](docs/gates.md)); `autoLayout` and `autoLayoutParallel` give the same drawing.

### R4. Bound work by count, never by time.

Read the clock only to end the whole command, with a named error. A time-based guard that changes the drawing gives a different drawing on a slow machine.
Give each loop a named bound and state its scope (`Budget` in `src/auto/search.ts` counts complete proposals and refinements per family).
When a bound cuts work, the result says so (`work.budget`, a refusal or a diagnostic). Finite traversals need no cap.

Evidence: previous engine, ranked-groups tickets 112 and 141.
Check: grep `Date.now|performance.now` in `src/auto`; a hit outside the CLI timing and deadline code needs a reason.

### R5. A check trusts geometry, not a claim.

A diagnostic, a ranking entry, a refusal text or a digest in a saved file can be stale or forged. Do not excuse a defect because a record names it.
A digest proves that the file is intact, not that the drawing is valid: restore checks both digests and then evaluates the whole drawing.
Limit every exemption to the owner that proves it, and bind its facts to geometry that the check measures again.

Evidence: previous engine, m1-example-diagram ticket 19 (a forged diagnostic bypassed an invariant); field-2026-12 tickets 26, 27 and 30 (stored proofs checked for shape only).
Check: give restore a saved layout with a matching digest and invalid geometry; it refuses. Test an exempt item beside a non-exempt item.

### R6. A guard that cannot read its input refuses. A skipped item gets a named reason.

No silent `catch {}`. No `return true` on missing data. A proposal that throws becomes a refusal with the error text (`search.ts`); it does not disappear.
A `catch` that expects a failure states it in a comment and keeps the cause where a later reader needs it.

Evidence: previous engine, architecture-2 ticket 16 (fail-open gap guard); m1-example-diagram ticket 27 (skipped links).
Check: grep `catch {`, early `return true` and `continue` in checks. Ask what the user sees when the guard skips.

### R7. Measure the full set with the shared counters.

Report before and after, on every sheet: the check results, crossings, bends, length, canvas and refusals.
Read the counts from `evaluate` (`Metrics` in `src/auto/evaluate.ts`), never from a private copy. A report that names one metric is not accepted.
No sheet may get worse on the recorded metrics without explicit acceptance by the owner.

Evidence: previous engine, ranked-groups ticket 110 (merged on one metric and reverted); tickets 100 to 102 (passed the golden, failed two sweep inputs).
Check: the ticket comment shows both corpus files compared (`npm run gate:compare`).

### R8. Change the comment, doc and fixture header with the rule.

Search `src/`, `docs/`, `CONTEXT.md` and the fixtures for the old rule text and numbers.
Evidence: m1-example-diagram ticket 27 (stale text in two rounds); architecture-2 ticket 15.
Check: grep for the old rule words.

### R9. A rule is universal. The repository holds no real site data.

Do not add code for one sheet. Name the general principle and the other sheets it helps, or offer a per-sheet setting, or drop the change.
Fixtures, tests, docs and commit messages use invented names and documentation address ranges. The denylist hook checks staged lines.
Check: ask which other sheet the rule changes.

### R10. A tolerance has a named owner, a unit and an edge.

Compare at a name, never at a raw small literal (`1e-6`, `Number.EPSILON`). State the unit (px, px squared, a ratio).
Two numbers that are equal answer two questions: do not merge them, and do not borrow a distance for a product.
Count turns and crossings with the shared predicates (R7), not with a private threshold.

Evidence: audit 2026-11 P-08 (62 unowned literals; a 1e-3 fraction dropped a crossing 5 px inside a segment).
Check: each `eps` constant has a comment with its unit and the question it answers (for example `EPSILON` in `src/auto/render.ts`).

### R11. Match a stored record by its id, never by its position.

A restore reader finds each record by the id of its owner. Where array order carries identity (links, ports), keep it; elsewhere do not depend on key order.
It rejects a missing, a duplicate and an unexpected id by name. A saved layout whose JSON keys are sorted restores to the same drawing; the digest sorts object keys.

Evidence: field-2026-12 tickets 12 (frozen decisions matched by array index; `score` failed on a sorted file) and 22.
Check: a test that sorts the keys of a saved layout and restores it; one test each for a missing, a duplicate and an unexpected record.

## Tests

A rule-level change adds a fixture sheet whose file name states the rule, and a test that loads it ([CONTRIBUTING.md](CONTRIBUTING.md#a-rule-change-adds-a-fixture)).
Never change the golden to make a test pass. The maintainer approves a new golden by hand, after a render review.
Tests of the packaged files run with `node --test tests/smoke/` after a build.

## Checklist (rule ids)

R1 R2 R3 R4 R5 R6 R7 R8 R9 R10 R11

When a review finds a defect class a second time, add it here as a new R-id.
