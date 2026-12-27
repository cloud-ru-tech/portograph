# Quality — checks, metrics, and how to read a render

Three things decide quality, in this order:

1. **Objective checks.** A drawing with one defect is never a candidate.
2. **Metrics and ranking.** The engine ranks the valid drawings by measured cost.
3. **The owner's eye.** The metrics do not see everything. Read every render as a PNG against the
   checklist below.

Terms are from [`CONTEXT.md`](../../CONTEXT.md). The stages are in [`pipeline.md`](pipeline.md).

## Objective checks

`evaluate` (`src/auto/evaluate.ts`) checks every proposal and every revision in full. The error
texts name the object:

| Group | Errors |
|---|---|
| Identity | wrong number of distinct nodes or groups, links or ports; changed sheet title; invalid canvas |
| Boxes | invalid label box; missing or invalid body; broken nesting; overlapping bodies; a node name that does not fit its place in the title block |
| Ports | missing or invalid port; detached port; invalid bus joint; port obscures name; port outside frame; port overlaps unrelated frame; a port name that does not fit its painted box; lines of a port name that leave its box |
| Links | missing or misattached link; zero-length link; link crosses a body; collision; overlapping cable strokes or segments; self-crossing cable; ambiguous cable junction; label covers a bend; an outer end that does not leave the outer edge of its name, turns back within its lead or enters its painted name; an outer end on a dot or a shared port; an end on a frame that leaves to the wrong side; a link that crosses the frame of its own end elsewhere |
| Placement relations | `PLACEMENT_VIOLATION`: a required `sameRow` or `above` that does not hold; a duplicate body, a duplicate port or an unexpected port on an item that a relation compares ([design](relative-placement.md)) |
| Metrics | invalid layout metrics (a cost that is not finite) |

The two name checks (`nodeNameFits`, `portNameFits`, `src/auto/name-box.ts`) measure the text again from its
font: advance and line height, along the turn of the text, against the box that the exports paint. They
ask for no padding. They do not trust the network, so a reservation that is too small for its text is an error.
One style is exempt from the port name check, for the drawings of 0.7.3: the default 9 px regular label
([text measurement](text-measurement.md)). The painted lines of every port name are checked (`portLinesFit`).

An end on the frame of group G leaves inward when the owner of the other end is G or is in G at any depth, else
outward (`leavesInward`, `src/attachment.ts`). The check reads the whole route: an inward link never leaves G, and an
outward link never enters G. It reads only the frame of the end, so a link can cross other frames. A link between two
ends on one frame stays inside. A link from a nested frame to its parent runs between the two frames. The tolerance is
`eps` (0.00001 px), one time, on each side of the frame line.

- **Departure.** Walk the visible path of the link (`visiblePath`, the path that the exports draw) from the end. The first
  straight run must end on the side of the end, more than `eps` from the frame line. The distance is from the side of the
  frame, not from the stored start. A run along the line leaves to no side. What the name box hides does not count, in either
  direction. A dot has no box, so its visible path is the stored path.
- **Crossing.** The whole stored route counts, also under a name box. More than `eps` over the line is a crossing.

A restored layout is
not refused for this at an unnamed group end ([stage 8](pipeline.md#stage-8--save-and-replay)). A named group port is always checked.

Before an export, `drawingProblems` (`src/auto/render.ts`) checks the contract of the drawing
(unique ids, group parents, port faces, attachments, tolerance 0.5 px). A saved layout is checked
again on restore; a digest proves integrity, not validity (R5).

Hand layouts have their own six checks (`portograph check`; [`docs/hand-layout.md`](../hand-layout.md)).

## Metrics

`Metrics` are measured on the complete routed drawing. A size unit is the root of the mean node
and port area, so a bloated node does not make the routes look short.

| Metric | Meaning |
|---|---|
| `crossings`, `maxCrossingsPerLink`, `shallowCrossings` | proper crossings; the worst link; crossings at a small angle |
| `bends`, `crowdedBends`, `traceTurns` | turns; bends too near (within `clearance`) a segment of another link, except the first bend of a link beside its node (within `clearance` of the node box) near the end segment of another link of that node (links of one node converge where they leave it); turns weighted by the crossings of their link |
| `length` | wire length, the primary path weighted 1.5 |
| `area`, `aspect` | canvas area and ratio; the aspect is compared with `sheet.aspect`, or 1.5 at a low weight |
| `againstFlow` | links whose `to` end is not ahead of `from` in `sheet.flow` |
| `peerDistance` | the distance between peers, in size units |
| `placementCost` | `missWeight` for each preferred placement relation that the drawing misses; absent without a preference that can hold |
| `refinementCost`, `cost` | the sum of the terms above, most of them as logarithms of counts per link, and `placementCost` as it is; `cost` adds the worst link |

Count with these values. Never recount crossings or bends in a private copy (R7).

## Complete solid blocks

Only compare the winning placement with its own revised copy.
Prefer a straight chord for each protected member. Block counts have no
effect on the search, cost ranking, display fit or stability. Count every crossing
at full weight in the score. The [block chords revision](pipeline.md#stage-6--revise)
can accept more crossings and a higher cost when it straightens members.
The crossing charge below applies to optional detours and changes to link
ends. It does not apply to this structural revision.

Find blocks in the network, independent of placement. Each side must have
at least two nodes. Every node on one side must have one solid link to each
node on the other side. Ignore self-links, frame endpoints, mesh taps and
intervening groups. Exclude a block with parallel members, shared terminals,
labels, broken strokes or the classes `signal`, `flow`, `sync`, `dashed` or
`dotted`.

Require the same direction across the cut unless the two sides are
whole groups of direct child nodes. A split followed by a merge does
not by itself make a block. Outside the whole-group case, all node
neighbours of one side must be in the block. Find common destinations before
checking link styles. Do not select arbitrary subsets of a damaged
block. Test each complete group pair separately. Only an eligible
larger block can replace an eligible smaller one. Count a member of
several blocks once.
A chord has no measured turn and its length exceeds the direct distance
by at most 0.00001 px.

Keep an ordered routing family intact. Skip this revision when the
winning proposal uses a fabric, paired placement, shared hubs or a matrix
revision. Include a fabric that a regional revision places on part of the
sheet. A regional fan or branch alone does not qualify.
These families use bends to keep related runs together. Use
the selected proposal's metadata, independent of the number of hosts.

## Direct lines

The [final wiring pass](pipeline.md#stage-6--revise) prefers chords on the
chosen placement. A direct wire runs from terminal centre to terminal
centre. Moving unnamed ends, and the named end of a link with one route
(at the size of its port on the new face), can make room for it. A route with
fewer bends still has a turn and is no chord; a link that stays bent then takes
its shortest bent route once (the bent retry, pipeline.md). This pass trades
crossings and the peak per link for a chord, never a shallow crossing, a
crowded bend, a frame pass, a rounded turn or a long close run. Between
equally straight copies the cost decides, so fewer crossings win. A complete
solid block and a set of parallel links change as one: all their bent
members become chords, or none, and two parallel links never cross. A
group title stands away from the links: when a chord would pass through
it, the title takes the side of its frame (top or bottom) with fewer link
passes, the top on a tie: the content of the frame changes places with the
title strip, or, where that fails a check, the frame moves round the
content, keeping the sibling gap, label and terminal rules of placement,
and the canvas grows. Each group takes its own form. If no side is clear, or the moved copy fails a check, a
crossing may sit on the title, with the halo; between equally straight
copies the one with fewer crossings on title text (one title line around
it) wins before the cost. A chord keeps the clearance band from bodies it
does not end on.
The earlier detour price and block guards still govern their own revisions.
A group title may stand over a chord with a halo: its frame shows which
group the text names. A link label never stands over another link, because
only its place shows its owner. A turn, a sheet title, a link label, a port
or a node remains an obstacle. Check that the wire can be followed across the text
and through any new crossings, especially on ordered runs and dense sheets.

A link with an end on a frame gets its line from the [port lines revision](pipeline.md#straight-lines-at-the-ends-on-a-frame)
and not from this pass. There the cost of the whole drawing decides, so a crossing is not free, and a line of a shared port never passes a title.

## Severe detours

The [detour revision](pipeline.md#stage-6--revise) checks each shorter route
on a copy of the complete drawing. All objective checks must pass. The link and
its two endpoint IDs must stay the same. Compare the result with the drawing
before the move and with the drawing at the start of the pass.

If the change adds no crossings, use the usual revision comparison.
If it adds `k` crossings, apply all these conditions.

- Remove at least `k` bends. Keep every crossing on the changed wires at 20° or more.
- Do not increase peak crossings, shallow crossings, crowded bends, trace turns,
  canvas area or links against the flow. Reduce the cost of the whole drawing.
- Save at least `(L + N*u) * (1 - ((N + X)/(N + X + k))^5)` weighted pixels.

`L` is the weighted length of all wires before the change. `N` is the link count,
`X` is the crossing count and `u` is the size unit. The saving offsets the increase
in the crossing term of the score. The prototype uses a multiplier of 1.0 and
an angle of 20°, twice the shallow crossing threshold. Both values are in
`src/auto/detour-price.ts`. If a condition fails, keep the previous drawing.

## Link ends

The shape revision uses these prototype measures. Read each wire from both
ends. Omit the parts hidden by the terminals. Use the line between the two
visible ends to measure progress.

- A **hairpin** starts away from the far end and turns more than 120°
  after less than 80 px.
- A **hook** starts with nonnegative progress and turns at least 60° after
  less than 80 px. Along the face, it goes away from the far end by at
  least 16 px and by at least twice the distance normal to the face.
- A **long close run** has less than 3 px of clear space between two
  strokes for at least 64 px along the longer segment. The segments
  stay on the same side of each other and within 10° of parallel.
  For equal segment lengths, measure on both axes of projection and
  keep the longer close span for each measure.
  Exclude wires that share an endpoint owner. For each pair, also track
  the longest such run with at least 16 px of overlapping ink.

Remove at least one hairpin or hook. Do not add either defect at either
end. Do not add or extend a long close run in either measure for any pair.
The [detour admission rule](#severe-detours) still applies. These measures
do not change the stage 4 prices. Stage 5 uses the short lead and the reversal angle
only for an outer end (see [End correction](pipeline.md#end-correction)). The 80 px lead and the
120° reversal are in `src/auto/terminal.ts`; the other thresholds are in `src/auto/end-shape.ts`. The 64 px span uses the
clearance scale in `src/auto/clearance.ts`. Each pass has its own starting
drawing. The 20° limit applies only when a comparison adds crossings.

## Ranking

`rankCandidates` (`src/auto/ranking.ts`) sorts by cost, then:

- clearer bends are a tie-break, at most 0.125, and never trade more crossings or bends;
- a candidate with fewer crossings gains, less when it avoids them by a detour outside a shared frame;
- with a previous drawing, candidates within 0.10 of the winner sort by stability cost.

When the full search recommends a portrait drawing and neither flow nor aspect was specified,
the engine can compare extra placements after completing ordinary revisions. The original
winner sets the limit for total, peak and shallow crossings, bends, crowded bends and the
space needed on a 16:9 screen. A 10% increase in cable length requires at least a 10% gain
in display scale. Among candidates within those limits, a closer fit to 3:2
gets extra weight. The reported drawing metrics stay unchanged.

The ranking is a guide, not a referee. In blind comparisons different placements won on different
networks, so the engine keeps the alternatives (`--alternatives DIR` writes each one with
`ranking.json`).

## Stability

With `--previous`, `stabilityCost` (`src/auto/stability.ts`) measures how far a candidate moves the
unaffected groups (scale- and translation-free displacement and order discordance) and the
surviving ports. It decides only close calls. An unaffected group keeps a recognizable arrangement
after an edit. On a sheet with `placement` a previous drawing also adds candidates, so the result can
differ from a search without it by more than 0.10 ([relative placement](relative-placement.md#slim-nodes)).

## Look at the render

Convert each render to PNG and read it:

```sh
npm run png -- /tmp/example.svg
```

Go through the points in order. Stop at the first point where one drawing is clearly better.

1. **Roles and hierarchy.** Roles appear in one direction (external, core, aggregation, access, or
   the reverse). A node that links to many others sits between them. One level split to both sides
   of another is a fault.
2. **Links.** Short, straight links are best. Ports leave their face at a right angle. A link that
   goes straight between its nodes beats a detour around the outside. Many long links across an
   empty gap are a clear fault.
3. **Compactness.** Short distances between linked nodes and little empty space. Not a small or a
   square canvas.
4. **Regularity.** Sibling groups of equal content have equal width. Ports and nodes sit on an even
   pitch.
5. **Shape.** A landscape look, or the `sheet.aspect`, is a tie-break only.

Always check also:

- Every link of the input is drawn. Each label is readable, beside its own wire and on no bend.
- Peers stand side by side. The primary path reads first.
- Group frames nest as in the input, and each title is readable.
- Colour encodes class or role, and the drawing survives the removal of colour.
- SVG, PNG and draw.io show the same geometry.

Do not prefer a drawing because it is busy, larger, left or right. For a very large drawing,
compare the blocks, the role order and the long links, not unreadable details.

## Test design

- A rule-level change adds a fixture sheet whose file name states the rule, with a first line
  `# Expected: …` ([CONTRIBUTING.md](../../CONTRIBUTING.md#a-rule-change-adds-a-fixture)).
- A test checks the drawing (objective checks, the counts it changes, deterministic replay, binding
  identity), not a historical score or a solver detail (ADR-0030).
- A change of a default goes to the owner with before and after pairs, not with counts alone.
