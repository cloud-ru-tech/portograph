# Relative placement

Implementation contract for [ADR-0031](../adr/0031-relative-placement.md) and
the [pipeline](pipeline.md), tickets 07a–10.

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

## 07a · Read and check relative placement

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
- Keep statement and member order in the document, migration, serialization and
  saved input. Use original indices for diagnostics. Only compilation and the
  topology digest projection sort row IDs by code unit, then statements by
  (operator, ID sequence), preserving `above` direction. Normalize omitted and
  explicit required strength alike. Reject duplicate keys even across strengths.
  Overlapping rows with different keys are legal. Leave all other lists intact.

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
separately keeps descendants and their terminals inside. Measure the signed gap
`top(second) - bottom(first)`. Touching holds. Accept `gap >= -eps` using the
stage 5 coordinate tolerance (`eps`, `box.ts`, 0.00001 px) for floating-point
noise (R10). A larger overlap fails even with disjoint x ranges.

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
never once per proposal. Check requirements together, then each preference
alone with the requirements. A proven conflict gives one warning identifying
the preference and the smallest required witness. Exclude it from solving and
cost. Preferences that conflict only with each other remain eligible.

### Check the whole drawing

In `evaluate.ts` measure actual boxes in `inspect`. This covers `scoreRoutes`,
`finishDrawing`, `evaluate` and `evaluateSnapshot`. Keep all identity and geometry
checks. A required miss rejects the copy, including on replay. Keep the incumbent
unchanged. A refusal records its `stage`, or the `revision` of a pass. Its error text starts
with `PLACEMENT_VIOLATION` and gives the statement, IDs and measured range or gap.
Report a merged row once, with the statements that form it.
Check complete drawings after partial work such as regional joins. Fabric and
shared hubs combine placement and routing. Their finished drawings go through
the same check without changes to either strategy.

`--previous` remains a read-only reference. Check its geometry digest and shape.
Its topology can differ. The 0.10 stability band compares valid candidates only.
On a sheet with `placement` a previous drawing also adds candidates ([Slim nodes](#slim-nodes)),
so the result can differ from a search without it by more than the band.

Validate engine options in `prepare` before launching jobs. With requirements,
reject `--engine free` or `general` alone, including library equivalents.
With preferences alone honour the filter, warn that it excludes grid attempts
and still score and report.

If retries leave no candidate, throw `NoValidLayout` with all refusals and
publish nothing. With requirements print attempted and routed counts, one
line per requirement and the first failure per phase in proposal order.
Placement may have passed even if every route failed. Without requirements
keep the ordinary failure. A command deadline remains a separate error.

## 07b · Refuse an ordinary placement before routing

In both `search` and `searchGeneral` in `search.ts`, finish seating, growth,
swaps, reflections and `clearExits`. Check the complete scene after the digest
duplicate test and `seen.add`, before `budget.routes++`. Use the 07a measurement.
A required miss records one refusal per distinct scene in that seen set with
engine, strategy, variant and port orientation. Preferences never bar routing.

Charge a distinct refused placement one ordinary proposal and zero routes.
Use ordinary routes plus these refusals for `Budget.exhausted`, including
across the outward pass. Preserve the existing family limits and specialist
charges. Within `routeProposal` recheck each new channel or spread scene once
before routing it. A refused retry keeps its reason and any good draft and
uses no extra proposal.

In the general family distinguish an inapplicable `survivingRoutes` (for example
after adding a link) from a constructed proposal that fails `finishDrawing`.
Record the latter as `general/-1`, `surviving-routes`, with its errors, including
stale port sizes or a newly required row. Never repair the reference.

## 08 · Give grid a feasible start

A local row in `grid/layout.ts` is centred within its own container. Two first
rows in unequal frames can land at different world heights. Add a separate grid
strategy `relations` to the `Proposal.strategy` union in `ranking.ts` and run
it in the established family. Keep the existing engines available.
Do not rotate the constraint axis. Support `TB`, `BT`, `LR` and `RL`. Flow can
guide the seed order, port faces and `againstFlow`, even when it opposes `above`.

### Solve in the pack step

1. Use `buildModel` and `seedSlots` (`grid/relation-seeds.ts`) for hierarchy and a
   deterministic order. See [The seed reads the relations](#the-seed-reads-the-relations).
   Flatten each container in seed order. Treat a column's top-to-bottom order and
   row breaks from `wrap` as suggestions.
2. Start with the required graph. For a preference attempt, scan eligible
   preferences in the indicated canonical order. Add each whole statement only
   if the graph remains feasible. Reconsider from scratch in the reverse attempt.
   This chooses a seed, never a winner or a permanent waiver. Use the resulting
   equality components across the **whole sheet**, including disconnected nodes.
3. At each pack, replace the ordinary local y calculation with the global height
   solve **before** returning boxes to `orderPorts`. Include actual containment
   through duo frames, mesh boxes as leaves and measured minimum heights.
   Reserve the title ledge (`title.h + 16`) on the authored side, top by default.
   Inset each frame edge by `PAD` from `grid/layout.ts`, plus the ledge on
   its side and the inward frame terminal depth on that side. Constrain
   the child's body inside these limits with its terminal overhang on each side.
   A side without a terminal gets no extra room, because the grid margin (half of
   the longest name, on all sides) left an empty band over each node with long
   names. Apply the
   measured frame minimum even to an empty group.
   For node and mesh offsets use half the current body height plus the outward
   terminal depth on that side. For the first pack bound each side by half
   the largest possible terminal dimension normal to that edge, over all
   pins and permitted turns (`sizeOnFace`). With no pins the depth is zero.
   Reserve the x overhangs in place of the grid margin likewise, left and right
   apart. Use the most recent orders on later packs.
4. Add `GAP` to the variant's `above` bounds for routing room. This extra
   space belongs only to packing. For consecutive seed rows try separating
   the bottom extents of the first row from the top extents of the next by
   `GAP` and the grid gutter allowance (label gap and track room from the
   ordinary layout of those slots at the current sizes, before solving).
   In column seeds try successive members of each column instead.
   In stable postorder, then seed order, try each cut as a unit. After the
   cuts try one equality of body centres per horizontal seed row in the same
   order. Keep each whole suggestion only if feasible. For a frame use its
   solved half-height on both bounds `T → R → B`, and fix its height with one more
   bound. A later suggestion that would lengthen the frame at one edge, and so move
   its centre, is then infeasible and drops out whole. This needs no recheck of the
   accepted rows. Only a suggestion can put a frame in a row, because `sameRow`
   refuses a group. Discarding a trial never proves an input contradiction.
5. Solve by longest distances. The least solution leaves a frame top where it is when
   a row or an order pushes the members down. Pull each top down to its members, inner
   frames first (`tighten`). It moves only as far as each bound permits. Preserve world y and half pixels through
   frame growth. Skip independent y rounding in `grid.ts`. Pack x bottom-up
   with the current child sizes and margins. Where all cuts held, reuse
   `arrange`'s `cx` unchanged (neighbour-aligned positions in rows, column
   centres for LR and RL). Only in containers with a discarded cut, separate
   siblings with less than `GAP` vertical clearance in seed order by the
   largest x lower bound from preceding margin boxes plus `GAP` and direct
   label room. Centre each kept row on the content width within these bounds,
   moving rows joined by a discarded cut together. Size frames for content, padding,
   terminals, title and minimum width. Translate x down the tree. Never
   recenter y per frame.
6. Freeze the seed order. Skip grid perturbations, `candidateRows` swaps,
   rewrapping, reflections and the ordinary grid cache. Give this variant
   its own sizing loop in `place.ts`. The current `Placer` lacks port orders
   and `placeScene` returns immediately without growth. Keep ordinary starts
   unchanged. After the initial pack, allow three growth repacks, each with
   current orders. Stop growth when sizes fit. Freeze the last fitting order
   per item including idle pins. One always fits: a body grows for each order, so the
   boxes of the next pack have room for the order before. No refusal is necessary. Solve once
   more with actual insets even without growth. Extend mesh bars horizontally,
   seat terminals, run `clearExits` and check before routing.

At most five packs per slot. Try each cut and row equality once per pack,
each eligible preference at most once per slot. Require zero hash changes
on the existing corpus and sweep.

### The seed reads the relations

The first version seeded without the relations and always as rows. Its hub starts
put a provider below its routers, against `above`, and lost the cut. Two groups that
a row crosses stood in different layers. On 210 larger random sheets the four slots
cost 1.8 more than the best known start, now 0.6. The rules:

- **Axis.** An authored flow gives one axis to the sheet: rows for TB and BT, columns
  for LR and RL. Without a flow no axis is authored, and neither is best for each sheet,
  so the slots cover both. `rows` and `columns` hold for every container. `relations`
  gives columns to a container that a row crosses (the nodes of a `sameRow` lie in
  different members of it) and rows to the others.
- **Layers of rows.** `above` between two members of a container replaces the direction
  of their links. In a hub start such a member goes up from the hub, not down. Members
  that a row crosses share a layer. A member stands under all that stand above it.
  Reverse the order for BT. Rows that share a member are one layer. That is not always
  possible: two rows can cross one frame at different heights, and `above` can order the
  nodes that they hold beside it. Before the layers settle, take the rows one by one:
  first the required ones, then the preferences that the start added, in the order in
  which it tried them (see the table below). Leave out each row that would close a cycle
  with the order, and count it in `dropped.layers`. Thus 200 and 201 can leave out
  different preferred rows. What is left has a solution, so the layers always settle.
- **Columns that a row crosses.** The members of the row stand side by side with one
  free column between two of them. More rows use the same columns, a shorter one on the
  middle. The other members follow in waves from their links. In each wave first a member
  with links to one column goes into that column. Then a member with links to more than
  one goes to the free column nearest to the weighted mean of its links. On a tie take
  the one with fewer members, whatever put them there, then the left one. A column
  follows `above` from top to bottom. Columns ask for no common height, so no row is
  left out here.
- **Order in a row.** After the ordinary ordering, exchange two members of a row or a
  column while that shortens the links by more than `LEAST_GAIN`; an equal length changes
  nothing. The ordinary ordering does not read links
  between members of one row, and the nodes of an authored row often have them.
- **Links that leave a frame.** The seed of a container knows only the links inside it. When all
  containers have their rows, lay them out once and order the members of each frame again
  (`orderByOutside`), with the same two steps. Now each link out of the frame counts too: it pulls its member
  toward the centre of the body at its other end, with the weight of the links inside. A link that ends on the
  frame itself, or that joins a member to a frame around it, moves no member. The root has no links out. A frame
  without such a link keeps its order.
  - One pass, outer frames first. Each frame sees the new order of the frames before it, so the order of the frames
    changes the result and must be fixed. Neither order measures better: on 988 random sheets
    outer first is better than no pass on 273 and worse on 89, inner first on 275 and 88.
  - The pass keeps peers together in a row. In a column the order of `above` comes last, and it can put a member between two peers.
  - The places are those of the seed layout, before the relations. A relation can move the other end later, and
    then the order can be wrong.
  - Limit: the rule does not read the peak. On the expanded core map the crossings fall by 8 to 10 % at each text size,
    but the busiest link gets up to 12 crossings more.
  - Limit: a far node beside the frame gives no order along the row, because it pulls all members to the same
    side. Such links still count: without them half of the gain is lost.

### Count attempts independently of the ordinary shortlist

Run these slots before ordinary established starts for nonempty placement
with grid enabled. Port policies follow `placeScene`'s variant argument.
Outward turns eligible names subject to each pin's policy.

| Grid variant | Layers | Axis without a flow | Add preferences | Port policy | Outward |
|---|---|---|---|---|---|
| 200 | flow | rows | canonical | 0 | yes |
| 201 | hub | relations | reverse | 1 | measured |
| 202 | hub | rows | none | 0 | no |
| 203 | flow | columns | none | 1 | no |

The table comes from routes of all 24 combinations of layers, axis, policy and outward
names (rows only with a flow) on the core maps, the rule sheets and about 800 random sheets.
The four starts that are best together differ in all factors. 200 and 201 are the pair for
a fast search: the best pair on the core maps, and near the best on the random sheets.

`measured` starts with upright names. After the first pack it compares the summed node area
with upright and with turned names, each port on its own best side. It turns the names once when
the area falls to `TURNED_AREA` (0.8) or less. Many upright names on top and bottom make a node
long, and turned ones take one text height each. 202 and 203 stay upright: there the
measured turn made more random sheets worse than better, and an author who prefers upright names
still gets such starts in a full search.

### Slim nodes

The box of a node is max(N, S) by max(W, E). `orderPorts` gives each port the side of the
smallest angle, so a node with many ports to several directions gets wide and high with an empty
middle. In the relation starts `slimSides` (`place.ts`) gathers the ports of such a node on one axis:

- Compare the box with all ports moved from left and right to top and bottom, and the reverse.
  A port moves only when each of its other ends lies completely beyond the new side. Without this
  condition the links go round the node: on the compact core map 298 bends instead of 166.
- Ports of the short sides stay there while the box does not grow for them, those with
  the strongest pull first. All four sides stay in use.
- Take the smaller box only when its area is at most `SLIM_AREA` (0.7) of the present one and its short
  side loses at least `SLIM_SAVING` (72 px, `2 * GAP`). Ties go to the axis with fewer moves.
- The first choice of the axis holds for the later packs. A node that changes back and forth does not settle.
  When no port can move in a later pack, the node takes its ordinary order again, with the size that this order needs.
- With a previous drawing, a start can give a second scene. There the old form of a node needs only a smaller box, and
  the other form at most `SLIM_CHANGE` (0.5) of the area. The start makes that scene only when one of these limits changes a
  decision. It goes through routing, scoring and all checks beside the scene of the start, and the ordinary ranking decides.
  The candidate can win by its cost alone. So the result can differ from a search without the previous drawing by more
  than the stability band.
  On the compact core map one more port turned a router from a column into a row, and every node moved. The second
  scene keeps the column and costs less.

Sizes are measured: the pitch of upright and turned names, the port text size, the title and the icon.
Idle ports follow after the rule and fill the free room. Ordinary starts (`placeScene`) do not use the rule,
so a sheet without `placement` keeps its drawing.

| Input | Fast | Full | Additional slots on fallback |
|---|---|---|---|
| Any requirement | 200, 201 | 200–203 | 202, 203 |
| Preferences only | 200, 201 | 200, 201 | none |

Add a **Relative placement attempts** row to the decisions table in `CONTEXT.md`
(2 fast, 4 full or including fallback, 2 in every mode for preferences alone).
The last search for labelled self-links repeats the full column ([pipeline](pipeline.md#solved-starts-for-placement-relations)).
Pass the remaining slots and prior scene digests through `retryJobs`. Never
repeat a slot for landscape or outward passes. Keep `strategy: relations` and
the slot number even for channel drafts.

Count on entry, including failed solves and duplicate scenes. Keep a separate
seen set and budget for these slots. Route each distinct admitted scene once
with `routeProposal` (`retry: 'full'`, no comparison) in both modes. Use
`finishCandidates` without extra refinements, then the family's usual
`revise` and `fitFrames` where applicable. Include routes in `work.routes`.
One proposal is an exception: the drawing that `previous` retains comes with its routes.
It counts as tried and routed in the general family, but not in `work.routes`.
In `work.placement` give ordered outcomes per slot (mode, pack count, dropped cuts,
rows and layers, refusal stage, earlier duplicate slot or candidate count), attempted and routed totals
and ordinary proposal, pre-route refusal and route counts by family and batch.
Retain both budgets' refusals. No timer changes this list (R4).

Default and grid-only searches include the variant. Serial and parallel runs
use the same jobs and `searchFamily`, merging in job then proposal order.
Retry all families in the same mode only if every fast batch is empty.
Keep `work.budget` and the limited revision policy.

## 09 · Rank preferences and explain the result

Let `E` count eligible preferences and `M` count those missed. Exclude proven
conflicts from both. Each missed statement costs a fixed `W`, independent of
distance, row size, expanded pair count and other preferences. Use the minimum
expanded gap and the first limiting pair in canonical ID order. A vacuous
success has no limiting pair or gap.

Add `placementCost = W × M` once to `refinementCost` in `inspect`, so `cost`
inherits it. Expose it in `Metrics` and `rankedTerms`. The bound is
`0 ≤ placementCost ≤ W × E`. With no eligible preferences omit the metric and
use zero in arithmetic. Keep all ranking adjustments including stability.
Only compare whole drawings. A drawing with a miss can win.

**Owner review.** Compare pairs on the same input showing a cheap win and a
costly trade in crossings. Show all shared metrics, cost before this term and
miss counts. For the cost break-even weight divide the extra cost by the
number of misses avoided. Replay the actual ranking and late passes. Never
compare costs across font sizes. The owner chose `W = 2` from these pairs on
2026-12-25, see [ADR-0031](../adr/0031-relative-placement.md). `CONTEXT.md` records it.

**Veto.** The owner confirmed it in the same review. A replacement outside cost ranking
must preserve every held eligible preference. Compare statement keys even
when the miss count stays equal. Apply this to frame fitting, block chords,
paid crossings, direct lines and overrides in `adaptive.wins` whenever they
bypass ranking. Keep `placementCost` out of `freeTerms` in `placement-trial.ts`.
That pass and `free-align.ts` already compare `rankedTerms`, but equal cost
alone cannot detect a swap.

Use a pure `placementReport(document, drawing)` exported by Node and the browser.
Return one record per canonical statement with operator, IDs, strength, `held`,
row range or signed minimum gap in px, limiting IDs and any proven conflict.
The statements and facts of a conflict stand in canonical order too.
Use the same measurement as `inspect`. Read the **final recommended drawing**
in `select.finish` after placement trial, final labels, free alignment and end
correction. Expose the records as optional `placement` on `LayoutSearch` and
`score(model)`. Include full records in the score JSON, `--diagnostics json`
and `ranking.json` (each drawing measured separately). In ordinary text mode
emit only misses and conflicts for statement outcomes on stderr. A proven
conflict gets just its warning, never an additional miss.

## 10 · Guard only passes with measured refusals

After 08 count required-relation refusals by pass on both synthetic hub
fixtures and the rule sheets, including failed copies screened inside a pass.
Use the stage recorded by 07a. The table identifies possible causes. Add an
early guard only where the count is positive. If all counts are zero, report
them and stop. Correctness already belongs to `inspect`.

On a disposable copy measure the changed scene before rerouting where possible.
Reject only the offending move, record the reason and continue within the
original bound. Preserve the incumbent and the full check. No extra inspections,
probe refunds or retry loops (R2, R4).

| Pass in `src/auto/` | Possible change |
|---|---|
| `boundary`, `orient`, `direct`, `angular` | Swaps, reflections, bottom title room, channel widening and spread can shift branches or frame edges. |
| `local`, `banks`, `regional`, `joint` | Slides, bank growth, patch joins and subtree swaps can split rows. |
| `refine`, `crossing`, `port-order`, `detour`, `shape`, `block-chords` | Reseating can extend a terminal on a fixed body. |
| `matrix`, `compact`, `fitFrames` | Rebuilding, compression and frame fitting can close gaps. Keep a valid unfitted copy if fitting fails. |
| `foreign-turn`, `near-slot` | Repacked branches, moved leaves and trimmed frames change extents. |
| `direct-lines`, `trialPlacements`, `freeAlign` | Face changes, title turns, new placements, slides and pitch changes can affect both relations. |
| `clearance`, `shortcuts`, `frame-routes`, `centerTitles`, `orientPipeline`, final labels, `correctEndExits` | Wires, captions and horizontal reflection alone preserve y. Watch associated frame fits. |

## 07a · Entry points and replay

- Hand layouts (`parseInput`) check syntax, IDs and duplicates only. Keep the
  supplied cells and faces. Forward one `placement-not-applied` warning at
  `$.placement` from `checkLayout` through every hand command, including
  preview, `checkSheet` and `import-drawio`. Keep it outside defects and edits
  requiring acceptance.
- Reject v2 `placement` in `convertV2Root` before dropping fields, including
  via `parseTopology`. Require migration first. Keep other v2 conversion intact.
- Preserve authored order in `stringifyInput` and the saved document. Compare
  and digest the sorted projection. Ticket 05 adds `sheet.viewport` and
  `minScreenPx` and excludes them there.
  Changing operator, operand or strength invalidates replay. Give the first
  differing path and regeneration advice. Keep the geometry digest and version.
  Leave derived pairs, counters and reports out of the drawing.
- Check the drawing against the supplied topology on save and restore.
  `restoreFinalLayout` reparses the embedded document via `stringifyInput`
  and `parseTopology`. Verify both digests, then check the whole drawing.
  Never place or route on replay. Recompute the 09 report on score and replay
  in both `render/cli.ts` and `auto/cli.ts`. Old files replay and re-save.
- Share pure TypeScript across Node ESM, CommonJS and browser builds. No new
  solver, DOM, file access or worker in the core. Parallel layout and PNG
  stay in Node. Every export consumes the same checked drawing.

## Diagnostics

Use the existing diagnostic path and source location where available. Print IDs
and world px, keeping the sign of a miss. Map CLI status by diagnostic code
in `auto/cli.ts`. Input errors including `PLACEMENT_ENGINE` from `prepare`
exit 2 even after the phase changes. Exhausted search and a saved drawing that
breaks a required relation (`PLACEMENT_VIOLATION`) exit 3. Other invalid saved
geometry keeps exit 2. Preserve hand command conventions. Warnings permit success.
For string-only refusal errors prefix the message with the code.

| Code | Example message |
|---|---|
| `INVALID_TYPE` | `$.placement[0] needs exactly one of sameRow or above` |
| `UNKNOWN_KEY` | `$.placement[0].portSide is unknown` |
| `BAD_IDENTIFIER` | `$.placement[0].above[0] needs an ID, without a port suffix` |
| `UNKNOWN_REFERENCE` | `sameRow needs nodes. west is a group` |
| `DUPLICATE_MEMBER` | `above compares a with itself` |
| `DUPLICATE_RELATION` | `sameRow [a, b] is repeated` |
| `PLACEMENT_CONTRADICTION` | `$.placement[0] sameRow [a, b] conflicts with $.placement[3] above [west, east]. west contains a. east contains b.` |
| `PLACEMENT_ENGINE` | `Required placement needs grid. Remove --engine free or use --engine grid.` |
| `PLACEMENT_VERSION` | `Migrate v2 to portograph 3 before adding placement.` |
| `PLACEMENT_VIOLATION` | `above [a, west] failed against rack. Gap −3 px at the south port of a.` |
| `PLACEMENT_EXHAUSTED` | `No valid drawing found. Relation scenes tried: 4, routed: 3. Other proposals tried: 14. Refused before routing: 9. Without a placement: 1. Routed, or placed with routes: 4.` Append the first failure of each stage and a line such as `Required above [a, west] held in 11 of 16 placements.` |
| `PLACEMENT_MISMATCH` | `Saved layout belongs to a different topology: $.placement[0].strength is required in the saved layout and preferred in the input. Run portograph layout again.` |
| `PLACEMENT_CONFLICT` (warning) | `Preferred above [b, a] contradicts required sameRow [a, b].` Include witness paths. |
| `PLACEMENT_FILTERED` (warning) | `--engine general excludes grid attempts. Preferences still count.` |
| `PLACEMENT_MISSED` (warning) | `Preferred sameRow [a, b] missed. Centre range 18 px.` |
| `PLACEMENT_HELD` (JSON info only) | `Required above [a, west] holds. Minimum gap 36 px to rack.` |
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

### 07a · Reader, proof, common check and replay

- Round-trip all native forms, default strength, empty list, permutations and
  migration. Reject wrong kind, bad arity, null, self, duplicates, unknown IDs,
  duo and mesh targets, mixed operators, list operands and v2 placement.
  Verify authored order survives serialization while permuting placement or
  row members preserves the digest and replay. Check diagnostic paths, CLI
  status including engine errors, exhaustion without output and hand warnings.
- Prove a direct cycle, a transitive row against an order, a containment conflict
  across parents and an expanded ancestor conflict. Supply disjoint two- and
  three-statement conflicts and assert the two-statement witness under reversal.
  Charge a multi-node row and an ancestor statement expanding to three pairs
  once each. Pure equalities and an empty expansion pass.
- Table-test trees of up to six items with both operators. On success solve
  heights and verify the resulting boxes by measurement. On failure check
  the witness alone fails and every proper subset passes.
- Exercise both ancestor directions at depth, subgroup operands, new siblings,
  empty frames, both kinds of duo membership and mesh taps. Let a mesh bar
  or generated duo frame stand higher than `a` under `above: [a, G]`.
- Check touching, `-eps`, just below it and roundoff after spread. Test unequal heights,
  row ranges at 0.5 px and just above, and two 0.4 px steps spanning 0.8 px.
- Horizontally disjoint bodies clear each other but an idle south terminal
  projects 1 px too far. Refuse in `inspect` and on replay with recomputed
  digests. Repeat for frame, unnamed and turned terminals. Test missing and
  duplicate geometry, sorted keys, changed strength and an old snapshot.

### 07b · Refusals and router calls

- Repeat the idle terminal miss on both ordinary search paths. Require zero
  router calls, one refusal even for duplicate scenes and no excess ordinary
  proposals in either fast family, including outward starts.
- Count calls on changed channel and spread scenes. Retain the valid draft
  and refused retry. Check finished fabric and shared-hub drawings still fail
  on a required miss. A constructed surviving proposal with stale boxes must
  leave a named refusal and an unchanged previous file.

### 08 · Grid and budgets

- Force growth with odd/even body heights in unequal nested frames, one with
  a bottom title. Check final world centres and containment. Require a valid
  `strategy: relations` candidate on a sheet where `work.placement` shows
  every ordinary proposal was refused before routing and at least one ran.
- Change face order on each growth repack. Assert five packs, ending with
  the last fitting order.
- On the expanded fixture put unequal-height peer routers in one seed row
  under a wide provider. Assert equal centre y and a pair centred under the
  provider within row slack (the provider centre lies between the two router
  centres in x). Compare x with `arrange` when all cuts hold.
- Assert the seed slots by ID: the axis for each container with and without a flow, a
  member over its hub, a link against `above`, a free column on a tie, two and more rows.
- Force a wrap and a vertical order contrary to a requirement. Include an
  isolated node, a nested duo and an empty frame. Exercise every flow and
  grid-only search. Assert the solved boxes survive growth, title room and
  mesh extension. A discarded seed cut must never trigger a contradiction.
- Require 2, 4 and 4 total slots for fast success, full and forced fallback
  with requirements. Preferences alone always get 200 and 201 with grid.
  Check exact IDs, duplicates, an ordinary fast winner, landscape, opposite
  preferences and all engine filters. Compare serial, parallel and browser
  drawings, ordered refusals and counts where available.
- On both synthetic hub variants at 9 and 16 px, add one provider port and link
  to one hub. Require successful full and fast layouts before and after the
  edit, with and without a previous drawing for the edit. Reverse nodes, groups,
  links, rows and statements. Check every candidate's requirements, all endpoint
  identities and replay. Record crossings, peak, bends, canvas, fitted px and
  provider faces. Faces and the expanded fixture's 10 px target are observations.

### 09 · Ranking and report

- Verify 0, W and 2W for zero, one and two eligible misses, the W × E bound,
  stability, a ranking tie decided by W and a miss that wins on readability.
  Reverse mutually incompatible preferences. Add a proven conflict and
  require the same costs and ordering for both drawings and one warning.
- Add ten descendants under the same limiting subgroup or increase the
  deficit. One missed statement still costs W. Adding a held preference
  must leave that price unchanged.
- Under proposal P refuse a shortcut that trades one held preference for
  another at equal cost. Allow a paid trade through ranking.
- Change the leader after ranking. Measure after end correction and compare
  score, JSON diagnostics, alternatives, replay and browser records. Check
  quiet text output for held statements, filter warnings and empty expansions.

### 10 · Guards

- For each pass with a positive count, reproduce a measured refusal and a
  legal control. Assert the guard ran, incumbent bytes survived and a later
  valid move could win within the same bound. Repeat the refusal counts.
- Include a visually plausible failure in the measurements, such as a new
  south seat that saves a bend but crosses the required top, or a title
  turn that splits a cross-parent row. Keep a legal x-only move as control.
