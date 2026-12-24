# Relative placement

Implementation contract for [ADR-0031](../adr/0031-relative-placement.md), tickets 07–10.
The examples describe the new behaviour. Source references identify where it belongs
in the [pipeline](pipeline.md).

```yaml
portograph: 3
groups:
  west: {}
  east: {}
  rack: {parent: west}
nodes:
  a: {group: west}
  b: {group: east}
  c: {group: rack}
  d: {group: east}
links: [[a, c], [b, d]]
placement:
  - {sameRow: [a, b]}
  - {above: [a, west]}
  - {above: [b, east], strength: preferred}
```

Here the centres of `a` and `b` must line up. The bottom of `a`, including its ports,
must clear the top of `rack`, including its frame ports. A new node in `west` joins
the comparison automatically. Putting `b` above `d` is worth trying even if the
first two statements already hold.

## 07 · Read the statements once

Add optional `placement` to `InputDocument`. Accept it wherever `parseDocument`
reads native input (v3, headerless automatic input and the v1 alias). Absence and
`[]` mean the same thing. Omit the field for both. Reject null. Each entry is a map
with exactly one operator and optionally `strength: required | preferred`. Omission
means required. No weights, relation IDs, lists inside operands or port-side rules.

- `sameRow` takes two or more distinct node IDs, including across parents.
- `above` takes exactly two different IDs in order, each a node or group.
- Resolve through the authored node and group maps after validating ancestry
  (`parse.ts`, `validation.ts`). Use exact IDs, never labels, roles, peer sets,
  duo IDs, links or generated items. An ID that also names a link still selects
  the node or group. A repeated member or self comparison is malformed at either strength.
- Sort row IDs by code unit. Use the tuple (operator, ID sequence) in lexical order
  as key, preserving the direction of `above`. Reject repeated keys even across
  strengths. Overlapping rows with different keys are legal. Sort statements by
  key and omit explicit default strength in the canonical document. Use the same
  normalization for programmatic input, serialization, migration and digesting (R1, R3).
  Keep original zero-based YAML paths separately until diagnostics are emitted.
  Never sort ports, links or `primaryPath` for this purpose.

Compile the authored tree and statements to plain data on the measured network
(`buildNetwork` for both `makeNetwork` and `snapshotNetwork`). Keep original
keys on every derived comparison. Rebuild on every topology edit. Validate direct
library input too. No new fields on a drawing, or on results without relations.

### What the drawing must show

All heights are world y in px, increasing downwards. Neither a container's origin,
the fitted display scale nor the export legend participates. Use one pure measurement
function on the compiled relations and a whole `Scene` (`items` and `pins`).
Index the expected bodies and terminals by ID and owner. Missing, duplicate, unexpected,
wrong-owner or non-finite geometry is an error even for a preference (R5, R6, R11).

**Row.** Use `body.y + body.h / 2`. A row holds when maximum minus minimum centre
is at most `rowTolerance = 0.5` px, inclusive. This is the rendering allowance for
one common height (R10). Solve exact equality. Merge intersecting required rows
transitively and test the range of the entire component once. Pairwise drift cannot
accumulate. A preferred row tests the listed nodes alone and never joins two required
components for validation. Report a required statement's component range, with
the two extreme node IDs (lowest ID first on ties). Unequal tops, bottom ports
and title positions are allowed.

**Above.** Take the minimum top and maximum bottom (`y + h`) over the body and
all terminals it owns. Use the actual reserved terminal rectangles after seating
and turning, including idle, unnamed and frame terminals. The painted name can be
smaller. Exclude placement margins, wire ink, bends, label chips, halos and shadows.
A group uses its whole frame with its own terminals, even when empty. Containment
separately keeps descendants and their terminals inside. A comparison holds when
`gap = top(second) - bottom(first) >= 0` px. Touching passes. Any negative gap fails,
even with disjoint x ranges. There is no row allowance on an edge. Normal overlap,
title and routing checks still apply.

**Member and ancestor.** For a strict descendant `a` of `G`, walk the authored
path from `G` to `a`. At each step collect every child except the next one on the
path. For `above: [a, G]` compare `a` above each collected subtree. For
`above: [G, a]` compare each subtree above `a`. A subtree contributes its root
node or its whole group extent, which covers all deeper members. Exclude the
containing frames on the path, including their titles and terminals. If `a` is
itself a subgroup, it stands as a unit with all its contents. Never compare it
with its own children. No other members means zero comparisons and success.
Unrelated operands use one ordinary comparison.

For example, let `G` contain `H` and `x`, with `a` and `J` inside `H` and
`y` inside `J`. Compare `a` with `x` and `J`, including `y`. A new sibling
of `a` joins, an empty `J` still counts and neither `H` nor `G` gets compared
with `a`. The two directions reverse these same pairs.

Expand before `network.ts` wraps same-parent duos or `mesh.ts` projects overlay
links. Both duo members remain addressable even when a generated frame holds them.
A mesh bar and generated duo frame occupy space and obey containment during packing.
Neither adds an authored sibling or hides one. A tap terminal on an authored node
contributes to that node's extent. A group enclosing generated items still uses
its actual frame. Never alter nesting, `from`, `to` or pin identity to meet a relation.

### Prove a contradiction before search

Use a directed graph of lower bounds. An edge `u → v (d)` means `v >= u + d`.
Give each node one centre `C`, and each group independent frame edges `T, B`.
For a node, write its occupied interval as `[C - up, C + down]`. For a group use
`[T - up, B + down]`, where the two offsets are only frame terminal overhang.
Write these endpoints as `top(i)` and `bottom(i)`.

| Fact | Bounds |
|---|---|
| Positive group height | `B >= T + minHeight` |
| Containment of each direct child i in g | `top(i) >= T(g)`, `B(g) >= bottom(i)` |
| One row | Introduce one vertex R for the statement. Add both zero edges between R and each listed C. |
| Each expanded pair (i,j) | `top(j) >= bottom(i)` |

Move offsets to the right of each bound. For example node above node needs
`C(j) >= C(i) + down(i) + up(j)`. Node above unrelated group needs
`T(j) >= C(i) + down(i) + up(j)`. All lengths are nonnegative.

For the input proof use the authored tree alone. Only signs matter. Use one
positive unit per node half and per group minimum, zero group overhang. Omit
packing choices, sibling order, pads, flow, routes and preferences. Run an
iterative strongly connected component search. A positive edge within a component
proves an impossible positive cycle. Equality cycles alone are harmless. Otherwise
contract zero cycles and take longest distances from a zero source to every vertex
in topological order. These satisfy every bound. Real node halves and frame minima
are positive too. A zero containment edge into a subgroup top or out of its bottom
cannot return without traversing positive height somewhere. Increasing spacing
and measured overhangs therefore needs more room but cannot invalidate this proof.
Siblings can always separate in x. This proves only height feasibility.

**Smallest witness.** Keep the uncontracted graph. Charge one statement on
entry to R, zero on exit, one on an expanded `above` edge and zero for structure.
For each positive edge in a failing component find the cheapest return path
there, including the starting edge in the cycle cost. Use Dijkstra with the pair
(statement count, edge count) as distance. Try starts in (source, target, key)
order, vertices by kind then ID, outgoing edges by target then key. Use a stable
queue and keep the first equal minimum at each step. A shortest cycle is simple.
It visits each row vertex at most once and uses at most one pair of any one ancestor statement
(all pairs share one end). Thus this counts distinct authored statements and
finds a minimum-cardinality conflict, even with multi-node rows. Run this extra
search only on failure. No enumeration of subsets.

Print each contributing source path and statement once, the pair used for each
expansion or row hop and the parent chains needed to explain containment. Name
the participating authored IDs. Elide unrelated siblings and internal vertices.
Point the diagnostic at the first key in canonical order. For the opening example,
adding required `above: [west, east]` conflicts with `sameRow: [a, b]` alone.
Containment puts `a` in `west` and `b` in `east`. No placement of `rack` can help.

Run the proof in the automatic reader and before search on direct library input,
never once per proposal. Check required statements together. Then test **each**
preference alone with all requirements. A positive cycle now gives a warning
with that preference and the
smallest required witness. Retain the preference for scoring and reporting, omit
it from solving. Two preferences that conflict only with each other remain eligible.
They can compete. Never promote a failed preference to an input error.

### Gate every proposal

Before routing a complete placement, run the common measurement after port seating,
growth, boundary swaps, group reflections and `clearExits` (which can move a subtree
for a bottom title). Refuse a required miss by key, IDs and measured range or gap.
Keep engine, strategy, variant and port orientation. Record the attempt even when
it never spends a route. A preference miss always permits routing.

- In `search.ts` cover free, grid, mesh rows, paired, fan, branches, dense, boundary,
  oriented, general and landscape starts. Check before deduplication and charging
  a route. In `routeProposal` check a changed scene again before the channel or
  spread retry. A refused retry cannot erase a good draft. Retain its reason even
  when another router wins.
- Fabric builds a scene in `arrange` before making wires. Check there, including
  matrix rebuilds. Shared hubs currently build paths while seating terminals.
  Split this into seats and deferred connections, check after `frameScene` and
  before materializing paths. Its outer channels widen frames in x. Check the
  finished drawing too. Charge either specialist's route only after admission.
- Partial models (paired containers, regional patches) cannot certify a whole
  relation. Check the expanded scene, including the join before routing bridges.
  Keep local measurement separate from whole-network acceptance.

In `evaluate.ts` call the same function in `inspect` on actual boxes. This covers
`scoreRoutes`, `finishDrawing`, `evaluate` and `evaluateSnapshot`, including
drafts, repairs and legacy replay. Keep the existing identity and geometry checks.
One broken requirement refuses the whole copy. A proposal never enters ranking on
placement score. Protect the incumbent at every adoption, including alternatives.

## 08 · Give grid a feasible start

A local row in `grid/layout.ts` is centred within its own container. Two first
rows in unequal frames can land at different world heights. Add a separate grid
strategy `relations` in the established family. Keep the existing engines available.
Do not rotate the constraint axis. Support `TB`, `BT`, `LR` and `RL`. Flow can
guide the seed order, port faces and `againstFlow`, even when it opposes `above`.

### Solve in the pack step

1. Use `buildModel` and `initialSlots` for hierarchy and a deterministic order.
   Seed horizontal rows with the stated strategy, reversing the layer order for
   BT. With no flow use horizontal rows in forward order. For LR and RL seed
   columns instead, reversing their order for RL. Flatten each container in
   seed order. Treat a column's top-to-bottom order and row breaks from
   `wrap` as suggestions.
2. Start with the required graph. For a preference attempt, scan eligible
   preferences in the indicated canonical order. Add each whole statement only
   if the graph remains feasible. Reconsider from scratch in the reverse attempt.
   This chooses a seed, never a winner or a permanent waiver. Use the resulting
   equality components across the **whole sheet**, including disconnected nodes.
3. At each pack, replace the ordinary local y calculation with the global height
   solve **before** returning boxes to `orderPorts`. Include actual containment
   through duo frames, mesh boxes as leaves and measured minimum heights.
   Reserve the title ledge (`title.h + 16`) on the authored side, top by
   default. Keep the opposite
   padding. Inset each frame edge by `PAD` from `grid/layout.ts`, plus the
   ledge on its side and the inward frame terminal depth on that side. Constrain
   the child's body inside these limits with a margin on each side equal to
   the larger of its grid margin and its terminal overhang there. Apply the
   measured frame minimum even to an empty group.
   For node and mesh offsets use half the current body height plus the outward
   terminal depth on that side. For the first pack bound each side by half
   the largest possible terminal dimension normal to that edge, over all
   pins and permitted turns (`sizeOnFace`). With no pins the depth is zero.
   Reserve x overhangs likewise. Use the most recent orders on later packs.
4. Add `GAP` to the variant's `above` bounds for routing room. This extra
   space belongs only to packing. For consecutive seed rows try separating
   the bottom extents of the first row from the top extents of the next by
   `GAP` and the grid gutter allowance (label gap and track room from the
   ordinary layout of those slots at the current sizes, before solving).
   In column seeds try successive members of each column instead.
   Process containers in stable postorder,
   then cuts in seed order. Admit a cut as a unit only if still feasible.
   Otherwise leave the cut out and allow horizontal separation. No forced
   equality between unrelated items in a local row. A failed cut, wrap or
   order is never an input contradiction.
5. Solve by longest distances as above. The two frame edges can move apart
   to fit the deepest child and a title. Preserve the solved world centres
   and edges, including half pixels. Bypass independent `Math.round` on y
   in `grid.ts`. Pack x bottom-up in seed order. For each pair of siblings
   whose margin boxes have less than `GAP` vertical clearance, separate
   their margin boxes in x by `GAP` plus direct label room. Use the largest
   such lower bound, starting at zero. Use the same side margins as for
   containment and the direct label allowance from `grid/layout.ts`.
   Centre this content horizontally in the smallest frame that fits it,
   padding, terminals, title and measured minimum width. Translate x down
   the tree. Never recenter y per frame.
   Extending an ancestor in y requires another whole solve.
6. Freeze the seed order through resizes. Bypass ordinary grid perturbations,
   `candidateRows` swaps, local rewrapping and post-pack reflections on this
   path. Reuse `placeScene`'s measured growth loop (`place.ts`, passes 0–2).
   Repack after every growth. For the final assembly freeze the chosen orders
   including idle pins, recompute actual insets and solve once more even when
   no body grew. No further face change after that solve. Keep mesh extension
   horizontal, seat the terminals, apply `clearExits` and check. If a changed
   order needs more space than reserved, keep the last order that fits, as
   `placeScene` does on pass 2. If no order fits, refuse the attempt by name.
   Never route the old boxes with the new sizes.

Each suggested cut gets one feasibility test per pack. Each preference gets
at most one test per attempt. At most five packs run per slot (initial, three
growth passes, final). These are finite traversals. Cache only within a
request, keyed by statement set, seed, order, dimensions and insets, or bypass
the ordinary grid cache. Longest distances and x packing may yield a wide sheet.
No packing choice is a promise of routability.

### Count attempts independently of the ordinary shortlist

Only with nonempty placement and grid enabled, run the following slots once
in order before ordinary established starts, including on a preferred-only
sheet. The first two are the fast budget, all four the full
budget. The two port policies are the `variant` argument of `placeScene`. Outward
requests turn eligible names, subject to each pin's own policy.

| Grid variant | Seed | Add preferences | Port policy | Outward |
|---|---|---|---|---|
| 200 | hub | canonical | 0 | no |
| 201 | flow | none | 1 | yes |
| 202 | flow | reverse | 0 | yes |
| 203 | hub | none | 1 | no |

For preferred-only input, “none” still uses the new packer. With required input
the second slot always offers a start independent of preferences. For a failed
fast shortlist repeat the full four alongside the ordinary full retry (six slots
total). Never rerun them for the extra landscape comparison or inside an outward
loop. Use `strategy: relations` and the slot number even for a channel draft.
These are additional slots, independent of ordinary `Budget.limit`, route counts,
seen sets and refinement shortlists. Never wait for an ordinary winner to fail.

Count a slot on entry. A failed solve, invalid placement or duplicate within this
batch consumes it. Record the reason or the earlier slot for a duplicate. Route
every distinct admitted scene once with `routeProposal` (`retry: 'full'`, no
comparison), including in fast mode. A route attempt can yield several drafts.
Use `finishCandidates` on them, without extra refinement passes. Keep them for
the family's normal full `revise` and `fitFrames`. Include their route attempts
in `work.routes` without using up the ordinary budget. Add `work.placement` with
ordered slot outcomes (variant, fast/full, refused before route, duplicate,
route failed, refused after route or candidates), total attempted and routed, and ordinary pre-route
refusal count. Retain refusals from both budgets. No timer changes this list (R4).

- `prepare` in `auto/index.ts` validates before launching jobs. Default and
  `--engine grid` include the variant. Required input with `free` or `general`
  alone is an input error, including library options. With only preferences
  honour either filter, warn that the grid attempts are excluded, and still
  score and report. Use the same jobs and `searchFamily` for serial and
  `autoLayoutParallel`. Merge in job then proposal order, including failures.
  Retry all families only if **every** fast batch is empty, in the same execution
  mode. Preserve the existing `work.budget` and limited revision policy.
- `--previous` stays read-only. Check its geometry digest and shape as a
  reference. Its topology can differ. The existing 0.10 stability band in
  `ranking.ts` compares valid candidates only. The general family's
  `survivingRoutes` may be inapplicable (for example after adding a link).
  Once it constructs a proposal, a failed `finishDrawing` must return its
  errors as a refusal (`general/-1`, `surviving-routes`), including stale
  port sizes or a newly required row. Never repair the reference.
- If no candidate remains after retries, throw `NoValidLayout` with the full
  refusal records. For required input print the attempted and routed counts,
  one line per canonical requirement and the first failure in proposal order per phase
  (including routing if reached). A requirement can have passed placement
  even if every route failed. No dump of repeated refusals, silent downgrade,
  invalid fallback or output publication. Without requirements use the
  ordinary no-valid-layout failure. A command deadline remains a separate error.

## 09 · Rank preferences and explain the result

Measure once per authored preference. A row miss costs one miss regardless of
member count. An `above` miss costs one even if many other members precede the
provider. Use the minimum expanded gap and the first limiting pair in canonical
ID order. A vacuous success has no limiting pair or gap.

Let `P` be the number of authored preferences and `M` the number missed.
For `P > 0` add `placementCost = W × (M / P)` once to `refinementCost` in
`inspect`, so `cost` inherits it. Expose it in `Metrics` and `rankedTerms`.
Omit the field for zero preferences and use zero in arithmetic. No charge for
required relations. Count impossible preferences too, a constant across valid
drawings. The total is in `[0,W]` even for distant nodes or a growing group.
A valid drawing can win with a miss. Keep the existing ranking adjustments,
including stability. No charge on a partial placement.

**W is pending owner review.** For ticket 09 compare complete paired drawings
on the same input with and without a satisfied preference. Show the drawings,
all shared metrics, cost before this term, miss fractions and the weight at
which the order changes. For a pure cost comparison divide the cost disadvantage
by the decrease in miss fraction. Also replay the actual ranking and late passes.
Include a cheap win and a costly trade. Set the positive finite weight from
owner-reviewed pairs and record it in `CONTEXT.md`. No provisional constant
ships. Never calibrate by comparing costs across font sizes.

Use a pure `placementReport(document, drawing)` exported by Node and the browser.
Return one record per canonical statement with operator, IDs, strength, `held`,
row range or signed minimum gap in px, limiting IDs and any proven conflict.
Use the same measurement as `inspect`. Read the **final recommended drawing**
in `select.finish` after placement trial, final labels, free alignment and end
correction. Expose the records as optional `placement` on `LayoutSearch` and
`score(model)`, including the score sidecar and replay. In `ranking.json`
measure each alternative on its own drawing. Emit one CLI diagnostic per
statement on layout, render and score, including stdout-only runs. Keep warnings
on stderr. Emit a proven conflict once, including its measured outcome when
available. Never claim why a preference lost from a cost or refusal alone.

## 10 · Preserve useful revisions

Correctness belongs to 07. Guards save a good move or a later probe when an
early choice breaks a relation. On a disposable copy check the complete changed
scene as soon as the relevant boxes are final, before rerouting where possible.
Reject only the offending move, continue within the original bound and retain the
incumbent unchanged (R2). A failed proposal or submitted revision records a
refusal with its stage and IDs. Count a screened probe under its pass with the
same reason. Never refund a probe or introduce a retry loop.

| Pass in `src/auto/` | What to check on the copy |
|---|---|
| `boundary`, `orient`, `direct`, `angular` | A boundary swap, vertical group reflection or bottom title shift can move one branch. Check after each complete change. Recheck `openChannel` and `spread` with current frame edges and centres. |
| `refine`, `local`, `banks` | Face changes can extend a terminal. Shifts, swaps, half turns and bank growth can move a centre or grow the parent. Try the next move if the equality component would split. |
| `regional`, `joint` | A joined patch, exchanged subtrees, obstacle slide or endpoint pull needs the full parent and peer geometry. A patch alone cannot check a cross-parent row. |
| `crossing`, `port-order`, `detour`, `shape` | Inspect terminal extents after exchanges, opposite-face returns and anonymous reseating. A body can stay fixed while its lowest port changes. |
| `matrix`, `compact` in `compact.ts`, `fitFrames` | Fabric rebuilds, compression and fitted edges can close a gap. Check every frame resize, including fitting after an adaptive revision. Keep a valid unfitted result if fitting fails. |
| `clearance`, `shortcuts`, `frame-routes`, `centerTitles`, `orientPipeline` | Wire-only changes, title centring and final horizontal reflection preserve y. Still check the whole drawing, including any associated frame fit. |
| `block-chords`, `foreign-turn`, `near-slot` | Check anonymous seats, repacked branches, moved leaves and trimmed frames. A named end fixed by block chords can move in direct lines. |
| `direct-lines`, `trialPlacements` | Test changed faces, title turns moving descendants, shifted or enlarged frames and every challenger on its own geometry. Retain the checked leader if a trial fails. |
| Final labels, `freeAlign`, `correctEndExits` | Labels and wire ends alone preserve relations. A rigid slide, changed pitch or title turn can break them. Check the combined copy before adoption. |

Where a revision wins through the ordinary ranking, let the bounded cost compete.
Where a pass can replace a leader without paying the ranking cost (including
frame fitting, block chords, paid crossings, direct lines and special overrides
in `adaptive.wins`), require no increase in the aggregate preference cost for
that shortcut. Keep it among checked alternatives if that pass already does so.
Keep this term out of `freeTerms` in `placement-trial.ts`. The no-worse checks
there and in `free-align.ts` read `rankedTerms`. Preserve the existing inspection
bounds by using the scene measurement for early guards, without extra calls
to `inspect`. No guard replaces the full check or locks a preferred relation.

## Entry points and replay

- Hand layouts use the strict reader (`parseInput`). Check syntax, IDs and
  duplicates. Leave solving, ranking and automatic contradiction checks to
  automatic layout. Report one `placement-not-applied` warning at `$.placement`
  through `checkLayout` and every hand command, including import and preview.
  Forward it explicitly where only defects or edit reports are returned today
  (`checkSheet`, `import-drawio`). Keep it separate from defects and edits
  requiring acceptance.
  Do not move cells, choose faces or judge hand geometry by automatic relations.
- For v2 keep conversion unchanged on old inputs. Reject a root `placement` in
  `convertV2Root` before the generic dropped-field walk, including conversion
  through `parseTopology`. Direct the author to migrate first. Otherwise a
  required statement could disappear in a reader that returns only a document.
  Never infer placement from older tiers or alignment fields.
- Write canonical authored statements through `stringifyInput` and in the
  embedded document of a saved layout. Include them in the topology digest,
  with the same projection everywhere (exclude `sheet.viewport` and
  `minScreenPx`). Changing an operator, operand or strength invalidates replay.
  Give the first differing input path and tell the author to regenerate.
  Keep the geometry digest and layout version unchanged. No derived pairs,
  work counters or reports in the saved drawing.
- `saveAutoLayout` and `restoreAutoLayout` validate against the supplied
  topology. `restoreFinalLayout` reparses the embedded document through
  `stringifyInput` and `parseTopology` (`api.ts`). Verify both digests on
  restore, then check the drawing even if a matching digest or a report claims
  success. Recompute the report on score and replay. No placement or routing
  during replay. Cover both the saved JSON branch of `render/cli.ts` and
  `auto/cli.ts`. Old files without placement continue to replay and re-save.
- Node ESM, CommonJS and the browser builds share the parser, height solve,
  measurement and report. Use plain TypeScript, no solver dependency, DOM,
  file access or new worker in the core. Keep parallel layout and PNG in
  Node. SVG, PNG and draw.io consume the same checked geometry. No export
  transformation gets to repair a required miss.

## Diagnostics

Use the existing diagnostic path and source location where available. Print IDs
and world px, keeping the sign of a miss even near a boundary. Preserve specific
codes through the CLI catch in `auto/cli.ts`. In that entry point input errors
exit 2, exhausted search and invalid saved geometry exit 3. Preserve the hand
command exit conventions. Warnings alone permit success.
For string-only refusal errors prefix the message with the code.

| Code | Example message |
|---|---|
| `INVALID_TYPE` | `$.placement[0] needs exactly one of sameRow or above` |
| `UNKNOWN_KEY` | `$.placement[0].portSide is unknown` |
| `BAD_IDENTIFIER` | `$.placement[0].above[0] needs an ID, without a port suffix` |
| `UNKNOWN_REFERENCE` | `sameRow needs nodes. west is a group` |
| `DUPLICATE_MEMBER` | `above compares a with itself` |
| `DUPLICATE_RELATION` | `sameRow [a, b] is repeated` |
| `PLACEMENT_CONTRADICTION` | `$.placement[0] sameRow [a, b] conflicts with $.placement[3] above [west, east]. west contains a and east contains b.` |
| `PLACEMENT_ENGINE` | `Required placement needs grid. Remove --engine free or use --engine grid.` |
| `PLACEMENT_VERSION` | `Migrate v2 to portograph 3 before adding placement.` |
| `PLACEMENT_VIOLATION` | `above [a, west] failed against rack. Gap −3 px at the south port of a.` |
| `PLACEMENT_EXHAUSTED` | `No valid drawing found. Tried 4 relation slots and routed 3. Routing failed on link line1.` Append a line such as `Required above [a, west] passed placement in 3 routed slots.` |
| `PLACEMENT_MISMATCH` | `Saved topology differs at $.placement[0].strength. Run portograph layout again.` |
| `PLACEMENT_CONFLICT` (warning) | `Preferred above [b, a] contradicts required sameRow [a, b].` Include witness paths. |
| `PLACEMENT_FILTERED` (warning) | `--engine general excludes grid attempts. Preferences still count.` |
| `PLACEMENT_MISSED` (warning) | `Preferred sameRow [a, b] missed. Centre range 18 px.` |
| `PLACEMENT_HELD` (info) | `Required above [a, west] holds. Minimum gap 36 px to rack.` |
| `placement-not-applied` (hand warning) | `Hand layout uses the supplied cells. Automatic placement was not applied.` |

Use `INVALID_TYPE` also for bad strength, arity or nested lists. Missing geometry
keeps the existing identity errors with the missing ID. A failed replay includes
the specific violation and regeneration advice. Distinguish a proven preference
conflict from an ordinary miss. Emit the conflict in parser diagnostics and
deduplicate it when the CLI also prints the final outcome.

## Tests by ticket

Use invented rule fixtures under `goldens/synthetic` and independent assertions
on final boxes and ordered endpoints. Check reversals of statements and row
members explicitly in addition to the ordinary R3 runs. Keep no-placement controls
for byte-identical saved layouts and absent optional fields on corpus and sweep.

### 07 · Reader, proof and common check

- Round-trip all native forms, default strength, empty list, permutations and
  migration. Reject wrong kind, bad arity, null, self, duplicates, unknown IDs,
  duo and mesh targets, mixed operators, list operands and v2 placement.
  Check diagnostic path, location, CLI status, hand warning and unchanged cells.
- Prove a direct cycle, a transitive row against an order, a containment conflict
  across parents and an expanded ancestor conflict. Supply disjoint two- and
  three-statement conflicts and assert the two-statement witness under reversal.
  Check a multi-node row is charged once. Pure equalities and an empty expansion pass.
- Exercise both ancestor directions through two containing groups, a compared
  subgroup, a new nested sibling, an empty frame, both kinds of duo membership
  and a mesh tap. Check touching, a negative gap, unequal heights and row ranges
  at 0.5 px and just above. A chain of 0.4 px steps spanning 0.8 px must fail.
- Horizontally disjoint bodies clear each other but an idle
  south terminal extends 1 px below the other top. Require refusal before any
  router call and again in a saved layout with recomputed digests. Repeat with
  a frame terminal, an anonymous terminal and a turned name. Test missing and
  duplicate geometry, sorted-key replay, changed strength and an old snapshot.
- Count router calls on ordinary, fabric, shared-hub and changed retry scenes.
  Exercise a checked surviving proposal with stale boxes. Verify the refusal,
  unchanged previous file, engine errors and exhausted search without output.

### 08 · Grid and budgets

- Put both nodes first in unequal nested frames, one with a
  bottom title. Force port growth and odd/even body heights. Assert world
  centres after the last repack, both frames' containment and at least one
  routed `relations` proposal. Local row numbers cannot pass this assertion.
- Force a wrap and a vertical order contrary to a requirement. Include an
  isolated node, a nested duo and an empty frame. Exercise every flow and
  grid-only search. Assert the solved boxes survive growth, title room and
  mesh extension. A discarded seed cut must never trigger a contradiction.
- Assert 2, 4 and 6 attempted slots for successful fast, full and forced
  fallback. Include duplicates, an ordinary fast winner, landscape eligibility,
  preference-only input and conflicting preferences. Compare serial, parallel
  and browser drawings, ordered refusals and counts where available.
- On both synthetic hub variants at 9 and 16 px, add one provider port and link
  to one hub. Require successful full and fast layouts before and after the
  edit, with and without a previous drawing for the edit. Reverse nodes, groups,
  links, rows and statements. Check every candidate's requirements, all endpoint
  identities and replay. Record crossings, peak, bends, canvas, fitted px and
  provider faces. Faces and the expanded fixture's 10 px target are observations.

### 09 · Ranking and report

- Check zero, one and several misses, two equally ranked drawings separated
  by a preference, a miss that wins on readability, the stability band and a
  conflicting preference. Reverse mutually incompatible preferences. Verify
  the owner-reviewed weight, bounded total and one charge per statement.
- Add ten descendants under the same limiting subgroup.
  A miss still costs one share. A much larger gap deficit cannot cost more.
- Make the final leader differ from the initial ranking. Compare actual centre
  ranges and limiting gaps with CLI text and JSON, score, individual alternatives,
  saved replay and browser output. Check one warning per conflict, no invented
  gap on an empty expansion and filter warnings on preferred-only searches.

### 10 · Guards

- Exercise each moving pass in the table with a forbidden copy and a legal
  control. Assert the pass ran, the named guard or refusal, unchanged incumbent
  bytes and a later legal move surviving within the same count. Include a joined
  patch, vertical reflection, bottom title, bank resize, fitted frame, trial
  challenger and free alignment. A no-op pass cannot establish protection.
- A direct-line seat keeps endpoints and node boxes and saves
  a bend, but a newly turned south terminal crosses the required top. Refuse it.
  Also test a title turn splitting a cross-parent row and an x-only move that
  should still win. Check preference regressions on a shortcut and a legal
  paid trade through ranking. Verify final reports after end correction.
