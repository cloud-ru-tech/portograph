# Row wrap (design)

Status: ruled, 2026-12-01 (field-2026-12 ticket 10; owner rulings of 2026-12-01 are in Section 12).
No code yet. Section 11 lists the tickets, Section 13 the questions that the rulings open. Ticket 13
(the pair) builds on Section 6.

## Problem

A tier of many nodes stands on one line. A sheet with 72 nodes in one tier is a ribbon. The author
has three tools today, and none of them wraps a tier.

**The stagger gives two lines and no more, and only for a narrow case.**

- A stagger row has a near line and a far line. `lineOf` returns `'near' | 'far'`
  (`src/layout/read/stagger.ts:4-6`), and `StaggerRow` stores one list, `far`, and one `step`
  (`src/model/layout.ts:1078-1086`). `docs/design/schema.md:67` says it: "A row never takes more
  than two lines."
- A far-line member has exactly one link (`decideFar`, `src/layout/stagger.ts:484-493`). A row
  whose members all have several links is refused: "every member has several links: no member
  stands on the far line" (`stagger.ts:447`, `stagger.ts:823`). A leaf with two to four uplinks is
  that case.
- A member needs a plain routed link out of the row (`memberLinks` reads `layer === 'routed'`,
  `stagger.ts:53-56`; `exitSide` returns nothing for a member with no such link, `stagger.ts:75`).
  A sheet whose links are all overlay links has no stagger candidate.
- Every link of the row leaves through one horizontal face (`stagger.ts:80-81`). A leaf with links
  up and down fails. A link inside the row fails (`stagger.ts:78`). A pair with a peer link is that
  case.
- A group with an authored shape, a flank, a row of fewer than three members and a hub that feeds
  fewer than three members are declined (`rowReason`, `stagger.ts:801-830`).

**The two lines are the geometric limit of straight drops.** A drop is a vertical from a port on a
horizontal face to the tier gap. The ports of a node stand centred on its face. A member of line 3
must drop past a body of line 1 and a body of line 2. The body of line 2 stands centred on its own
drops, which stand in a gap of line 1. So the body of line 2 covers that gap of line 1, and line 3
has no x that is free on both lines, unless each gap is wider than a body. A gap wider than a body
saves no width. A third line therefore needs a bend.

**The grid stacks rows, but not rows that link out one way.** A column of a grid is the corridor of
its nodes, so a column holds at most one node that exits upward and one that exits downward
(`gridColumnFloor`, `src/layout/grid.ts:398-403`): the column count is at least
`max(up, down)`, and the node count where a node exits both ways. A tier whose nodes all link to
the tier above has as many columns as nodes. It is one row.

**The width budget only asks for more staggers.** `fitWidthBudget` runs the whole pipeline once,
then once more for each stagger candidate, widest first (`src/pipeline/width-budget.ts:48-71`). It
cannot bind on a row that cannot stagger, and it then reports `WIDTH_BUDGET_UNMET`
(`width-budget.ts:76-77`).

**The workaround costs time.** The field splits the tier into holder groups on consecutive tiers
(`leaves-0`, `leaves-1`, ...). Each holder is a tier: one more ELK layer, one more band, one more
region, and every link to a later holder crosses the holders before it. The field measured that
narrower rows made the run slower (report 0.4, section 1). Ticket 09 finds the cause in the code.
This design removes the workaround: a wrapped row is one group in one sub-tier.

The pipeline's one rule is: never let a route, size or spacing be discovered during routing that
could have been reserved during placement. This spec applies it to the lines of a row.

## The picture

One tier group of many nodes stands as several lines of nodes. The lines fit `layout.maxWidth`, or
the author gives the count. A unit of two nodes stays on one line. A link from the tier above
reaches a node on every line. To line 1 it comes as today, onto the top face. To a later line it
comes down a reserved corridor between the nodes of the lines before, and turns once into a
lateral face of its node.

```
        ================ S1 (bar) ================
        ================ S2 (bar) ================
          | |    | |    | |    | |    | |           tier gap: drops onto the bars
        +-----+  | |  +-----+  | |  +-----+
line 1  | L01 |  | |  | L02 |  | |  | L03 |         a wrap corridor between two columns
        +-----+  | |  +-----+  | |  +-----+
                 | |           | |
        +-----+  | |  +-----+  | |  +-----+         line gap: no link runs in it
line 2  | L04 |--' '--| L05 |--' '--| L06 |         one turn into the lateral face
        +-----+       +-----+       +-----+
```

The sketch is not to scale and shows one port on each lateral face.

## Vocabulary (to be added to `GLOSSARY.md` and `CONTEXT.md`)

`unit` alone is taken (`column unit`, `row unit`, the unit of the group lift). `wrap` alone is
taken by the `fan wrap` of `CONTEXT.md`, which is a stagger that stage 5 chose. `line` is the word
the stagger already uses for one level of nodes inside a row. `side run` and `mouth` exist and
keep their meaning.

| Term | Definition |
|---|---|
| **row wrap** | A reserved arrangement of one row in two or more lines, in row order, on shared columns. The author asks for it; stage 5 reserves it. _Avoid_: stagger (two lines, alternate members, straight drops), fan wrap, grid. |
| **line** | One level of the nodes of a wrapped or staggered row. Line 1 is the top line. |
| **wrap unit** | The smallest thing a line break cannot split: one node, or one pair (ticket 13). It stands in one column of one line. |
| **wrap column** | The vertical strip that holds one wrap unit of each line. Its width is the width of its widest unit. |
| **wrap corridor** | The reserved vertical strip between two wrap columns, or beside the first or the last. It holds the wrap tracks. |
| **wrap track** | One reserved vertical in a wrap corridor, for one link end, from the height of its port to the edge of the row. |
| **line gap** | The reserved space between two lines of one row. No link runs along it. |
| **facing end** | A link end on a node that has no line between it and the tier its link goes to. It keeps the horizontal face it has today. |
| **far-line end** | A link end on a node that has one or more lines between it and the tier its link goes to. Its port stands on a lateral face. |
| **wrap face** | The lateral face that stage 5 gives the port of a far-line end. |
| **wrap course** | The reserved path of a far-line end inside its row: a side run from the wrap face to a wrap track, and the track to the edge of the row. One bend. |
| **side run** | The existing word (GLOSSARY): the horizontal segment at a lateral port's height. Here it joins the wrap face and the wrap track. |
| **mouth** | The existing word (`gap-plan.ts:39-43`): the point where a lane meets a tier gap. The end of a wrap track at the edge of the row is a mouth. |

## Section 1: The author surface

One new group key, `lines`.

```yaml
layout: { maxWidth: 1600 }
groups:
  spines: { tier: 0, shape: bar }
  leaves: { tier: 1, lines: auto }     # as few lines as fit the width budget
  hosts:  { tier: 2, lines: 3 }        # three lines
```

| Value | Meaning |
|---|---|
| absent | Today's behaviour, byte for byte. The stagger rules stay as they are. |
| `auto` | The fewest lines whose row fits the width budget (`layout.maxWidth`). With no budget the row keeps one line, with the info note `ROW_WRAP_NO_BUDGET`. |
| integer `N`, 2 or more | `N` lines, or fewer when the row has fewer than `N` wrap units. The budget does not change `N`; an unmet budget is reported as today. |
| `1` | One line. The row is also no stagger candidate. |

Rules of the key:

- It is allowed on a tier group with `shape: row` or with no `shape` (the default `ranked`). It
  applies when the group stands as one row: one rank, no child group.
- `shape: bar` or `shape: grid` with `lines` is the error `LINES_SHAPE`. A flank (`align`) with
  `lines` is `LINES_FLANK`. A canton or a child group (`parent`) with `lines` is `LINES_GROUP`.
  A value that is not `auto` or a positive integer is `INVALID_TYPE`. The pattern is that of
  `CHILD_SHAPE` and `CHILD_FLANK` (`docs/design/schema.md:97-98`).
- A group that writes `lines` is authored: stage 5 chooses no stagger and no column for it, as for
  a group with an authored `shape` (`rowReason`, `stagger.ts:803`).
- `layout.autoArrange: false` does not switch the key off. The key is the author's own word.
- The unit of the wrap is a node (later a pair) of one row group. The groups of a tier do not
  wrap.

Relation to the shapes and to the stagger:

| | Lines | Who decides | Order | Links to the far lines |
|---|---|---|---|---|
| `row` | 1 | - | row order | - |
| stagger | 2 | stage 5 or the budget search | alternate members | straight drops |
| `grid` | many | the aspect aim | by exit rank | none: a column is a corridor |
| row wrap | many | the author (`lines`) | row order, line by line | wrap courses, one bend |

The row wrap is no new shape. The group stays a `row`, so every rule that reads `groupShape` reads
it as before. The lines are a reservation on a row, like the stagger. The stagger stays the
automatic two-line arrangement, and its rules do not change.

## Section 2: The width floor

Every drawn link to a far line needs its own wrap track where it passes line 1. So

`width(row) >= (drawn far-line ends toward one side) x (track pitch)`.

No arrangement of lines goes below that. The line count trades columns for corridor width. The
owner accepts the floor; `WIDTH_BUDGET_UNMET` reports a budget below it.

| 72 leaves, 4 uplinks each | 1 line | 2 lines | 4 lines | 6 lines | 8 lines |
|---|---|---|---|---|---|
| routed, track pitch 10 px | 9340 | 6200 | 4550 | 3990 | 3720 |
| overlay with corridors, track pitch 5.5 px | 9340 | 5550 | 3570 | 2910 | 2580 |
| overlay under `overlayOverBodies: true` (no corridor) | 9340 | 4660 | 2320 | 1540 | 1150 |

The numbers come from the formulas of Section 3: a unit 110 px wide, a row gap of 20 px, a body
clearance of 10 px (7.75 px for an overlay), a lateral pill that stands 6 px out of its face, two
ends on each lateral face. The routed pitch of 10 px and the pill reach of 6 px are assumptions;
RW-02 computes the table again from the real constants. Nothing here is measured.

Consequences:

- A budget of 1600 px is not reachable for 72 x 4 drawn links with corridors. With overlay links
  under `overlayOverBodies: true` the row alone is 1540 px at 6 lines.
- A link that is not drawn as its own line asks for no track: a member of a group-link, a stub, a
  mesh-bus member.

## Section 3: The geometry

Inputs, all known at stage 5: the wrap units of the row in row order (`rowOrder`, stage 4), the
box of each unit, the ports with the sides and the face order that stage 5 has given them so far,
and the drawn links.

**3.1 The fill.** With `N` lines and `n` units, `K = ceil(n / N)` units stand on each line, in row
order. Only the last line may be shorter. A short last line with `m` units stands centred on whole
columns: it starts at column `floor((K - m) / 2)`. A break falls only between two wrap units.

**3.2 Facing ends and far-line ends.** Take a link end on a node of the row whose link goes to a
node outside the row.

- It goes **up** when the far node stands in a tier above, **down** when it stands below.
- An end that goes up from line 1, or down from the last line, is a **facing end**. It keeps the
  horizontal face and the path that it has today. This spec gives it nothing.
- Any other end is a **far-line end**. An end that goes up from line `k > 1` passes lines
  `k - 1 .. 1`. An end that goes down from line `k < N` passes lines `k + 1 .. N`.
- An overlay end in a sheet with `layout.overlayOverBodies: true` is treated as a facing end on
  every line (Section 5).

**3.3 The wrap face.** One function, `wrapFace(end)`, decides the lateral face of each far-line
end. It reads the **free faces** of the node, which the wrap unit gives (Section 6): a node that
is its own unit has two free faces; a node of a pair has one, the outer one.

1. A node with one free face: every far-line end of it takes that face.
2. A node with two free faces, in a row whose far-line ends all go one way: take the far-line ends
   of the node in the order that stage 5 gave their ports on the horizontal face, left to right.
   With `k` ends, the first `ceil(k / 2)` take the left face and the others the right face.
3. A node with two free faces, in a row that has far-line ends up and far-line ends down: every
   end that goes up takes the left face, and every end that goes down takes the right face. The
   rule is for the whole row, so a node that has ends one way only still follows it.

**3.4 The order on a wrap face.** The order keeps the horizontal face order, read round the node.

- Ends that go up: on a left face, the horizontal order left to right becomes bottom to top. On a
  right face it becomes top to bottom.
- Ends that go down: on a right face, the horizontal order left to right becomes bottom to top. On
  a left face it becomes top to bottom.
- A face that holds ends both ways (only rule 1, a pair node): the ends that go up stand above the
  ends that go down.

**3.5 The wrap tracks.** A wrap corridor has two halves. The left half holds the tracks of the
right faces of the column on its left; the right half holds the tracks of the left faces of the
column on its right. In one half, for one direction:

- the tracks of the line nearest the mouth stand nearest their column, and the tracks of each
  later line stand next, toward the middle of the corridor;
- within one node, an end that goes up takes a track nearer the column the higher its port stands;
  an end that goes down takes a track nearer the column the lower its port stands.

The side run of an end goes from its wrap face, at the height of its port, to its track. The track
goes from there to the edge of the row, where it ends in a mouth.

**3.6 Zero crossings.** Claim: under 3.3 rule 2 or rule 3, no two wrap courses of one row cross.

Proof. Two courses can only cross where a side run meets a track, and a side run stays in its own
half of its corridor. Take the side run of an end `E` that goes up from line `k`, at height `y`,
and each other track `F` of that half:

- `F` belongs to a later line: by 3.5 it stands beyond the track of `E`. The run stops before it.
- `F` belongs to the node of `E`, from a lower port: it stands beyond the track of `E` (3.5).
- `F` belongs to the node of `E`, from a higher port: it stands nearer, but it starts at its own
  port, above `y`, and goes up. It is not at height `y`.
- `F` belongs to a line nearer the mouth: it starts above line `k`. It is not at height `y`.
- `F` goes down: under rule 2 no such track exists. Under rule 3 it stands in the other half of a
  corridor, because an end that goes down takes the right face and an end that goes up the left.

The case of an end that goes down is the mirror. The order of the mouths of one node along the row
edge is the horizontal face order of 3.4, so the hub sees the ends in the order it saw them on the
horizontal face.

A node with one free face in a row with ends both ways (rule 1 with both directions) is outside
the claim: Section 6 counts its crossings.

**3.7 The height of a far-line node.** A lateral face with `k` ports needs the height
`portSideCapacity(node, side, k)` (`src/layout/port-insets.ts:54`: `k` times the face pitch, the
two end paddings and the stored corner clearances). So

`height = max(own height, need(left face), need(right face))`.

`own height` is the height that stage 3 gave the node for its content. The width of the node does
not change: it keeps the width of stage 3, also when its horizontal face has lost ports, so the
columns of all lines agree.

The owner's rule is "no stretched nodes". A stretch is a growth for an alignment. This growth is
what the ports of the node need, as stage 3 gives a node the width that its top ports need. The
limit: the height is at most `WRAP_HEIGHT_CAP` times the own height (proposed 3, Section 13, N1).
Past the limit the row is declined by name (`ROW_WRAP_DECLINED`, reason `face-height`, with the
node) and stands on one line. No port moves to another face to stay under the limit.

**3.8 The sizes.** `p` is the pitch of two parallel tracks (the lane pitch of a routed link; the
overlay track pitch, 5.5 px at the default stroke, for an overlay link). `c` is the clearance of a
track from a body or a pill. `e(face)` is how far the pills of a lateral face stand out of the
body (`lateralPillInset` and the pill box; 0 for a face with no pill).

- Corridor width, with `T` tracks in its two halves together:
  `max(rowGap, e(left) + c + (T - 1) p + c + e(right))`, and `rowGap` when `T = 0`. `e(left)` is
  the largest pill reach of the right faces of the column on its left, `e(right)` that of the left
  faces of the column on its right. The two innermost tracks of the two halves stand one pitch
  apart. An outer corridor of the row has a column on one side only, so one `e` term.
- Column width: the width of its widest unit.
- Row width: `W(N) = sum(columns) + sum(corridors)`, the two outer corridors included when they
  hold a track.
- Line height: the tallest unit of the line, after 3.7.
- Line gap height: `nodeGap + reach(k) + reach(k + 1)`, with `reach` how far the pills of the
  facing horizontal faces of the two lines stand out. Only line 1 (top) and the last line (bottom)
  have such pills, and they do not look into a line gap, so in practice the line gap is the node
  gap of the row. The line gap reserves a clear band between two lines of bodies: wrap tracks cross
  it inside the corridors, and nothing runs along it.
- Row height: the sum of the line heights and the line gaps.

Every size is a sum over the row. Nothing is measured on a probe.

**3.9 The line count for `auto`.** `W(N)` is not monotone, because a corridor grows with `N`.
Stage 5 computes `W(N)` for `N = 1 .. n` (each in `O(n)`) and takes the least `N` whose width is
within the **row allowance**; if none is, the `N` with the least width, ties to the fewer lines.
The row allowance is a number the command gives the placement run (Section 4); stage 5 never reads
the canvas. A candidate `N` that breaks the height limit of 3.7 is no candidate.

## Section 4: The stages

**Who decides the face.** Stage 5 (sides, phase two) decides the wrap face, once, with the lines
(R1). It is the stage that already changes a side from the placed sheet and sizes the node again
(`docs/design/side-faces.md`, Sections 7 and 8). The decision is data: `rowWraps[].faces`. Stage 5
writes `port.side` from it. No later stage decides the face of such a port again: the side round,
the turn round and the far-end round skip a port that `rowWraps` owns, and the validator refuses a
port whose side differs from the record (R2, R5). Stage 2 still gives the natural side, which the
row keeps on one line and which a declined wrap falls back to.

An authored `side` on a far-line end: when it equals the wrap face, nothing changes. When it
differs, the row is declined (`authored-side`). The author's side wins over the wrap, as it wins
over a hint.

| Stage | Change | Read for this spec |
|---|---|---|
| 0 parse | The key, its errors, `NormalisedDocument.groups[id].lines`. The group key list is `src/parse/index.ts:60`. | code |
| 1 resolve | `wrapUnits(model, group)`: today one unit for each node. The decline reasons that are topology (Section 8) are decided here, once. | code |
| 2 sides, 3 size | No change. | - |
| 4 skeleton | No change. The row is one line for ELK, and stage 4 gives the row order. The ELK graph has no new node, edge or layer. | doc |
| 5 sides two, resize, repack | **Decides and reserves the wrap**, at the place where the stagger is seated today (`seatStaggerRows`, `stagger.ts:439`): the line count (given, or 3.9), the fill, the wrap faces and their order, the heights, the columns, the corridors, the tracks, the line gaps. It moves the nodes, fits the group, and `stackBands` grows the band. It records `rowWraps` and one `Course` of the new kind `wrap` for each link with a far-line end. | code (stagger seat); doc (side round) |
| 6 rows | A wrapped row is not repacked. Its members are stage-5 seats, like stagger members (`centre.ts:397-398`, `centre.ts:1000`); that test becomes one reader for both. | code, those lines only |
| 7a lanes | A link from a tier further away ends its last transit lane in the tier gap beside the row and continues to its mouth as any link continues to a port. No side lane is built for a wrap face: the wrap track is its lane. | doc only |
| 7c child under parents | The feed of a far-line end is its mouth. A hub stands its port over the mouth. The wrapped row moves only as one box. No member of it grows for alignment, as a chain node today (`alignmentAllowance`, `src/layout/size.ts:202`). | doc only |
| 7d bars | The far end of a bar link is the mouth, so the bar spans the mouths and the facing ports, and each bar link is a drop in the tier gap (`barLink`, `bars.ts:48-57`). | code, those lines only |
| 7e bundles | A bundle with an end on a far line: the row is declined (Section 8). | - |
| 7f bands, tier gaps | The tier-gap plan takes a mouth as the end of a part, as it takes a lane mouth (`gap-plan.ts:39-43`). The line gaps are inside the band; the plan does not see them. A group title stands clear of the tracks as of any leg (`placeGroupTitles`). | doc only |
| 8 route | A routed far-line link has its wrap course as fixed segments and its tier-gap part from the plan. It goes to the router only when the plan leaves a residual part, as today. An overlay link: Section 5. | doc; `route/plan.ts:383-386` |
| 9 labels | The label of a far-line link rides its tier-gap part or its chord, not the wrap course. | doc only |
| 10 validate | `validateRowWraps` at publication and restore: the lines, the columns, the faces, the heights against 3.7, the corridor widths, each course on its track, no foreign shape in a corridor or a line gap. A diagnostic grants no exception (R5). | - |
| 11 emit | No change. draw.io gets the node boxes, the port sides and the link points as for any link. | - |

The third column says what this spec rests on. "doc only" marks a stage whose code was not read
for this spec; Section 11 gives the reading to the ticket that needs it.

**The record** (`LayoutModel.rowWraps`, absent when no group writes `lines`, so every sheet of
today keeps its bytes):

```ts
interface RowWrap {
  group: string;
  requested: 'auto' | number;
  units: string[][];        // row order; the node ids of each wrap unit
  lines: number[];          // the number of units on each line (the fill)
  columns: number[];        // x of each column, relative to the group
  faces: Record<string, 'left' | 'right'>;                       // port id of each far-line end
  heights: Record<string, number>;                               // nodes that 3.7 made taller
  corridors: { x: number; width: number; left: string[]; right: string[] }[];  // tracks of each half, from its column outward
  gaps: number[];           // the height of each line gap
  declined?: string;        // the reason; then no other field is filled
}
```

The first stage 5 that seats the row decides it; every later placement run reads it and seats the
same lines (R1), as `staggerRows` (`src/pipeline/place.ts:45-48`).

**One reader for a link end** (`feedPoint(model, link, end)`): the mouth for a far-line end, the
port anchor otherwise. 7c, 7d, 7a, the far-end order of the hub face, the tier-gap plan and the
overlay rule read it. No stage reads `rowWraps` for that question on its own (R1).

**The width budget** (command level, `src/pipeline/width-budget.ts`):

1. The first run has no budget, as today. A row with `lines: auto` stands on one line in it. When
   its canvas fits the budget, that run is published. A sheet that fits is not wrapped.
2. Else the command computes the row allowance of each `auto` row from that run:
   `budget - (canvas width - the width of the row's tier) - (the width of the row's tier - the width of the row)`.
   Two `auto` rows of one tier share the allowance in proportion to their one-line widths. One run
   places the sheet with those allowances.
3. If the canvas is still over the budget, the command lowers each allowance by the overshoot and
   runs once more. That is the last wrap run (`WRAP_FITS = 2`, R4).
4. The stagger search then runs as today for the rows that are left.

A row with an integer `N` is decided in stage 5 of the first run and adds no run.

## Section 5: Routed links and overlay links

| | Facing end | Far-line end |
|---|---|---|
| Routed, hub is a bar | drop (today) | wrap course, then a drop from the mouth: 1 bend |
| Routed, hub is a node | today's rules | wrap course, then a part of the tier gap from the mouth: a drop when the hub port stands over the mouth, else a stepped part |
| Overlay, `overlayOverBodies` off | straight chord (today) | wrap course at the overlay track pitch, then one straight segment from the mouth to the face of the far port |
| Overlay, `overlayOverBodies: true` | today's rule | today's rule: the end keeps its horizontal face, and nothing is reserved |

Routed:

- A link with a wrap course is no chord candidate, as a link that owns a lane is none
  (`docs/design/pipeline.md`, Stage 6, "A link inside one frame is a chord"). A direct family, a
  fan family and a complete solid block whose row is wrapped are declined whole, by name.
- The stepped parts of a non-bar hub take rows in the tier gap, by the formula of
  `tier-gap-rows.md`, Section 3. A complete fabric on ordinary hubs therefore gets a tall gap. The
  bar is the shape for a hub that feeds a whole row.

Overlay, option off:

- The course is a `Course` in the overlay layer. It is a path that cannot move, so it holds its
  tracks first (`overlayTracks`, `docs/design/pipeline.md`, Stage 8, "Two overlay detours never
  share a track") and takes no part in the eight-way derivation.
- The segment from the mouth lies in the tier gap, where no body stands. It may cross a group
  title or a link label (ruling of 2026-10-31).

Overlay, option on (ruling Q3):

- The author has said that an overlay chord may pass a body. Every overlay end of the wrapped row
  is a facing end: top or bottom face, no wrap face, no track, no corridor width. The row wraps at
  the cost of the bodies alone.
- The path is today's overlay rule on the placed sheet: one straight segment when it meets bodies
  only; a foreign pill on the segment keeps the link bent, by the derived detour, with nothing
  reserved for it.
- **Where the chord meets the hub is not decided here.** A hand sketch needed the bar ports 48 px
  apart for every chord to clear every foreign pill of the lines it passes. A rule that spreads the
  ports of a hub, or that stands the far lines so that the chords clear the pills, is a lane or a
  clearance reserved at placement for a chord. That is the question of ticket 15. Until ticket 15
  rules, RW-07 changes no hub: it keeps today's port pitch and today's far-end order, publishes
  each path by today's rule, and counts what the rule gives. The counter (for ticket 08) is the
  number of overlay ends of a wrapped row whose link is published bent; each such link gets the
  info note `ROW_WRAP_CHORD_BENT` with the pill it meets. The count is the base level that ticket
  15 must lower.

A mesh bus on a wrapped row is declined (`MESH_BUS_DECLINED`, new reason `wrapped-row`): a bus bar
runs along one row. An overlay link inside the row (both ends in it) keeps today's rule and
reserves nothing.

## Section 6: The wrap unit (the contract for ticket 13)

A wrap unit is what the fill counts and what a corridor never enters. Ticket 13 can use the term
if its pair keeps these six rules:

1. **Adjacent.** The nodes of a unit are adjacent in the row order that stage 4 gives. The owner
   of the unit makes that true in stage 4; the wrap refuses a unit that is not one run.
2. **One box.** A unit has one box at stage 5: its nodes on one line, and whatever it reserves
   between them (the strip of a pair). The wrap reads the width and the height of the box and
   moves it as one. It never looks inside.
3. **Free faces.** The unit names the lateral faces of each of its nodes that look out of the
   box: `freeFaces(node)`. A node that is its own unit has two. The left node of a pair has the
   left face, the right node the right face; their inner faces belong to the strip. `wrapFace`
   (3.3) gives a far-line end only a free face.
4. **Inner links are the unit's.** A link between two nodes of one unit is drawn inside the box by
   the unit's own rule. It is no "link inside the row" for the wrap (Section 8).
5. **Height.** The wrap may make a node of the unit taller (3.7). The unit keeps its nodes on one
   line and its strip valid at the new height, or it refuses the row by name.
6. **Decided at stage 1.** `wrapUnits(model, group)` is the one function that lists the units of a
   row and their free faces. Today it returns each node with two free faces. Ticket 13 adds the
   pair there, and nowhere else.

The wrap gives a unit two promises: no line break and no corridor inside it; and the corridors on
its two sides are the only places where a foreign line passes its line.

**A pair with links on both nodes.** Let the left node `A` have `a` far-line ends and the right
node `B` have `b`.

- All `a` ends stand on the left face of `A` and take `a` tracks in the right half of the corridor
  on the left of the unit. All `b` ends stand on the right face of `B` and take `b` tracks in the
  left half of the corridor on the right. No track and no side run enters the box.
- Heights: `A` needs `portSideCapacity(A, left, a)` and `B` needs `portSideCapacity(B, right, b)`.
  A single node with the same `a` ends needs the height of `ceil(a / 2)` ports. So a pair node
  reaches the limit of 3.7 at half the link count of a single node. With the proposed limit and 4
  uplinks, the leaf of a pair is about 4 port pitches tall.
- Corridor width: a corridor between two pair columns holds, for each far line, the `b` ends of
  the pair on its left and the `a` ends of the pair on its right. That is the same count as for
  two columns of single nodes, on half as many corridors.
- One-way row: 3.6 holds as it is, with one face in place of two.
- A row with ends both ways: `A` holds its ends up and its ends down on one face, so rule 3 of 3.3
  cannot separate them. One half-corridor then holds tracks up and tracks down. A track down of
  line `j` and a track up of a later line `k`, in one half, cross once: one of them stands between
  the other and its column where the other's side run passes. The count for one half is
  `sum over j < k of down(j) x up(k)`. The crossings are right angles between a side run and a
  track. They are counted, and stage 5 places the tracks up nearest the column so that the count
  is that sum and no more. Whether a pair in such a row is accepted with that count or declined is
  ticket 13's question (Section 13, N2).

A frame and a title of a pair are inside the box (rule 2). Ticket 13 decides them without a change
here.

## Section 7: Interactions

- **Ranked groups.** The key applies to a group with one rank and no child group. A group with
  two or more ranks, or with a child group, is declined (`ranks`). A wrap of one rank cell is a
  later ticket.
- **Cantons.** A member of a canton may write `lines`: the wrap changes only the inside and the
  height of the member, and the canton rules read the member box. A fixture proves it (Section
  10). If the canton band seat of stage 6 cannot hold the taller member, the row is refused by
  name and stands on one line.
- **The tier-gap row plan.** Unchanged. It gets more mouths in a gap, of the kind it already
  orders. The gap height stays its formula.
- **`moveBeforeGrow`.** A member of a wrapped row takes no seat and grows by nothing for
  alignment, in both modes. A hub above takes its seat over the mouths as over ports. The
  default-on fallback and the growth choice run the whole sheet again; each run decides the wrap
  on its own stage 5, as each decides its staggers.
- **Side hints, the side round.** A port that `rowWraps` owns takes no hint. A facing end of a
  wrapped row keeps its horizontal face: the side round proposes no lateral side for a node of a
  wrapped row, because its lateral faces look into wrap corridors.
- **Stagger, column, group lift.** A group with `lines` is no candidate of any of them. The lift
  declines its component with the reason `wrapped`.
- **Feed order.** The wrap reads the row order and never changes it. The far-end order of a hub
  face reads the mouths.
- **Flanks.** A flank beside a wrapped group stands beside the whole box, as beside a grid. A
  lateral link from a member to a flank of its own group declines the row (`flank-link`).
- **Ticket 16 (holder groups).** A wrapped row needs no holder group. Ask the field after the
  first slices.

## Section 8: Failure and diagnostics

Three levels, each by name. No wrap is dropped in silence (R6).

| When | Code | Severity | Result |
|---|---|---|---|
| parse | `LINES_SHAPE`, `LINES_FLANK`, `LINES_GROUP`, `INVALID_TYPE` | error | no layout |
| stage 1 or 5, a rule keeps the row on one line | `ROW_WRAP_DECLINED`, with the reason | warning | one line, no stagger |
| stage 5 to 7f, the reserved wrap cannot stand | `ROW_WRAP_REFUSED`, with the refusal | warning | the next attempt places the row on one line, as a refused stagger (`src/pipeline/initial.ts:70-72`) |
| `auto` with no budget | `ROW_WRAP_NO_BUDGET` | info | one line |
| the budget is not met | `WIDTH_BUDGET_UNMET` (today's code) | warning | the narrowest result |
| an overlay chord of a wrapped row is bent (option on) | `ROW_WRAP_CHORD_BENT` | info | today's detour |

Reasons of `ROW_WRAP_DECLINED` (an enumerated field, not only text):

- `ranks`: the group has two or more ranks, or a child group.
- `one-unit`: fewer than two wrap units.
- `link-inside`: a routed link joins two units of the row. (A link inside one unit is the unit's.)
  A level link between two neighbours would have to cross a corridor that holds lateral pills and
  side runs, so no in-row link is kept in the first version.
- `authored-side`: an authored `side` of a far-line end differs from its wrap face.
- `lateral-link`: a node of the row has a lateral port with a link that is no far-line end (a
  link to a flank: `flank-link`).
- `face-height`: a node passes the height limit of 3.7.
- `bundle`: a bundle has an end on a far line.

A declined authored key is a warning and a drawing, not an error. The record `rowWraps` holds the
declined row with its reason, as `groupArrangements` does for a stagger.

Counters for ticket 08: wrapped rows, lines, far-line ends, tracks, bent chords of wrapped rows.

## Section 9: The cost model

The field's concern: more lines must not cost more time.

**What grows with the line count `N`** (all inside one stage-5 seat and one validator pass):

- the far-line ends, at most the drawn link ends of the row: one face, one track and one course
  each, `O(1)` to build;
- the corridor widths and the heights: sums, `O(ends)`;
- the `auto` choice: `n` evaluations of `W(N)`, `O(n^2)` additions for a row of `n` units;
- the clearance checks of the validator: one rectangle query for each course segment.

**What must not grow with `N`**, and how the design holds it:

| Quantity | Why it stays |
|---|---|
| whole placement runs | An integer `N` adds none. `auto` adds at most 2 (`WRAP_FITS`), for any number of rows and lines. The line count is a formula, never a search over runs. |
| tiers, sub-tiers, bands, regions | A wrapped row is one group in one sub-tier. The lines are inside its band. |
| the ELK graph | Stage 4 sees one row. |
| lanes of 7a | A link to line 5 crosses no tier. It needs no transit lane and no side lane. |
| links sent to the router | A wrap course is fixed segments. Only a residual part of the tier gap is routed, as today. |
| overlay derivations | With the option off, a far-line overlay link reads its course: no blocker test, no eight-way search. With the option on, each link runs today's derivation once, as on one line. |
| side-round trials | A port that `rowWraps` owns is no candidate. |
| stagger gate trials, lift trials | The row is no candidate. |

**The acceptance test of the cost** (RW-09): one generated sheet at `N = 2` and at `N = 6`. The
number of placement runs (`attempt-counters.ts`), of ELK runs and of links in the route plan must
be equal, and the wall time of the `N = 6` run must not be more than 1.25 times that of `N = 2` on
the test runner. The ratio is a guard against a wrong order of growth, not a benchmark.

**What this design does not fix.** The cost of a sheet with 400 overlay links and nodes of 24 to 46
ports is ticket 09's question. If ticket 09 finds a cause that is per link or per port, it stays
after the wrap. The wrap removes only the costs that come from holder tiers.

## Section 10: Synthetic fixtures (`goldens/synthetic/`)

One fixture for each rule, named by the rule.

| # | Fixture | Proves |
|---|---|---|
| 1 | `a-row-of-unlinked-nodes-wraps-into-three-lines` | the fill, the shared columns, a corridor with no track is the row gap, the line gap, the band height |
| 2 | `a-short-last-line-stands-centred-on-whole-columns` | 3.1 |
| 3 | `a-row-without-the-key-keeps-its-bytes` | absent key: the layout JSON equals the one before the ticket (also a test on three existing goldens) |
| 4 | `a-far-line-node-under-a-bar-takes-a-lateral-face` | wrap face, side run, track, mouth; one bend; the bar spans the mouths; each tier-gap part is a drop |
| 5 | `a-node-splits-its-ends-to-both-lateral-faces` | 3.3 rule 2 with an odd count; the order round the node (3.4); the mouths keep the horizontal order |
| 6 | `a-far-line-node-grows-to-the-height-its-ports-need` | 3.7: one link and six links in one row; the width stays; the line height is the tallest unit |
| 7 | `a-node-past-the-height-limit-keeps-the-row-on-one-line` | `face-height` |
| 8 | `a-wrap-corridor-holds-the-lateral-pills-and-the-tracks` | 3.8: named ports with pills on the wrap face; three lines; later lines toward the middle; no crossing (3.6) |
| 9 | `a-row-with-links-up-and-down-takes-one-face-for-each-way` | 3.3 rule 3; a middle line with ends both ways; no crossing |
| 10 | `an-authored-side-that-differs-keeps-the-row-on-one-line` | `authored-side`; and the same side as the wrap face is kept |
| 11 | `a-wrap-face-takes-no-side-hint` | Section 4: the side round and the far-end round leave the port |
| 12 | `a-far-line-node-under-a-plain-hub-takes-a-stepped-part` | Section 5: mouth to the plan; the gap height by the formula |
| 13 | `a-complete-block-into-a-wrapped-row-is-declined` | Section 5 |
| 14 | `a-hub-face-takes-the-order-of-the-mouths` | Section 7, feed order |
| 15 | `an-overlay-link-to-a-far-line-takes-the-corridor` | option off: overlay course at the overlay pitch, the segment from the mouth, no body or pill under the line |
| 16 | `an-overlay-link-over-bodies-reserves-no-corridor` | option on: horizontal faces, corridors are row gaps, the path is today's rule |
| 17 | `an-overlay-chord-that-meets-a-pill-is-bent-and-counted` | option on: `ROW_WRAP_CHORD_BENT`, the counter |
| 18 | `a-wrapped-row-with-overlay-links-only` | no routed link in the sheet; no run goes to the router |
| 19 | `a-row-wraps-to-the-width-budget` | `auto`: the least `N` in the allowance; at most two wrap runs |
| 20 | `a-sheet-inside-its-budget-is-not-wrapped` | `auto`: the first run is published |
| 21 | `a-budget-below-the-track-floor-is-unmet` | the width floor: the least width, `WIDTH_BUDGET_UNMET` |
| 22 | `a-wrapped-row-with-no-budget-keeps-one-line` | `ROW_WRAP_NO_BUDGET` |
| 23 | `a-row-with-a-link-inside-is-not-wrapped` | `link-inside` |
| 24 | `a-ranked-group-with-two-ranks-is-not-wrapped` | `ranks` |
| 25 | `a-lines-key-on-a-bar-is-an-error` | parse errors (a test, no golden) |
| 26 | `a-wrapped-member-of-a-canton` | Section 7, cantons |
| 27 | `a-wrapped-row-grows-no-member-for-alignment` | `moveBeforeGrow` on and off |
| 28 | `a-group-with-one-line-does-not-stagger` | `lines: 1` |
| 29 | `a-title-stands-clear-of-the-wrap-tracks` | 7f |
| 30 | `a-pair-stays-on-one-line` | ticket 13 adds it; one free face for each node (Section 6) |

## Section 11: The tickets

Each is one review step. Each keeps every sheet without the key byte-identical; the gate proves it.

"Rests on" says what part of this spec the ticket depends on. **Read** is what the code of this
spec was read for; **unread** is a stage this spec knows from `pipeline.md` only. A ticket with an
unread part starts with that reading and reports any conflict with this spec before it builds.

1. **RW-01: the key and the words.** Parser, errors, `NormalisedDocument`, `schema.md`,
   `GLOSSARY.md`, `CONTEXT.md`. No stage reads the key. Rests on: read (parser). Accept: fixture
   25; `gate:branch` with zero changed rows.
2. **RW-02: the wrap plan as a pure function.** `src/layout/row-wrap.ts`: `wrapUnits` with
   `freeFaces`, the fill, `wrapFace`, the face order, the tracks, the heights and the limit, the
   sizes, `W(N)`, the `auto` choice. Input: unit boxes, free faces, end lists, constants. No model
   write. Rests on: read (`port-insets.ts`). Accept: unit tests for 3.1 to 3.9; the zero-crossing
   claim of 3.6 on random rows; the crossing count of Section 6 for one free face; the table of
   Section 2 from the real constants.
3. **RW-03: stage 5 seats a wrapped row that has no far-line end.** Integer `N` only. `rowWraps`,
   the seat, `stackBands`, `validateRowWraps`, `ROW_WRAP_DECLINED` with its reasons (a row with a
   far-line end is declined with a reason that RW-04 removes), `ROW_WRAP_REFUSED` and the one-line
   retry, the exclusions (stagger, column, lift, seats). Rests on: read (`stagger.ts` seat,
   `centre.ts:397-398`, `place.ts`, `initial.ts:70-72`). Accept: fixtures 1 to 3, 23, 24, 28;
   adversarial review.
4. **RW-04: the wrap face and the wrap course of a routed link under a bar.** Stage 5 moves the
   port to its wrap face, sizes the node (3.7), writes the course of kind `wrap`; `feedPoint`; 7d
   reads the mouth; stage 8 takes the fixed segments; the side round, the turn round and the
   far-end round skip the port; the validator checks face, height and course. Rests on: **unread**:
   the side round and the lateral resize of stage 5 (`side-faces.md` Sections 7, 8 and 10,
   `sides-two.ts`, `side-judge.ts`, `side-lanes.ts`), the body of 7d (`bars.ts`), how stage 8
   takes fixed segments (`route/plan.ts`). First step: that reading, and a note on how a side run
   of a side lane is stored, so the wrap course uses the same pieces. Accept: fixtures 4 to 8, 10,
   11, 29; no link of them goes to the router; zero crossings inside the row; one bend for each
   far-line link.
5. **RW-05: a plain hub.** 7c seats a hub over the mouths, the tier-gap plan takes the mouths, the
   far-end order reads them, the chord families decline. Rests on: **unread**: 7c (`centre.ts`
   beyond the two lines named, `seat-set.ts`), 7f (`gap-plan.ts`, `gap-room.ts`), the family
   admission (`direct-families.ts`, `fan-admission.ts`, `solid-blocks.ts`). First step: that
   reading. Accept: fixtures 12 to 14, 27.
6. **RW-06: links both ways.** 3.3 rule 3; a middle line with ends up and down. Rests on: RW-04.
   Accept: fixture 9.
7. **RW-07: overlay links.** Option off: the overlay course, the segment from the mouth, the track
   nest holds the course. Option on: the ends are facing ends, nothing is reserved, the bent
   chords are counted and noted. The mesh-bus decline. Rests on: **unread**: `overlay-paths.ts`
   (`overlayCoursePoints`, `overlayTracks`), `overlay-nest.ts`, the mesh-bus decline in stage 1.
   First step: that reading. No change of a hub's ports (ticket 15). Accept: fixtures 15 to 18.
8. **RW-08: `lines: auto` and the budget.** The row allowance, `WRAP_FITS`, the order with the
   stagger search, `ROW_WRAP_NO_BUDGET`. Rests on: read (`width-budget.ts`). Accept: fixtures 19
   to 22.
9. **RW-09: cantons and the cost guard.** Fixture 26; the cost test of Section 9; the counters
   for ticket 08. Rests on: **unread**: the canton band seat of stage 6 (`canton-groups.md`).
10. **RW-10: the generator and the owner's renders.** `scripts/gen-fabric.mjs` gets `--bars`,
    `--lines` and `--overlay`; before and after pairs (`npm run gate:pairs`) for 4 x 24 and
    4 x 72, routed, overlay with the option off and overlay with the option on; `pipeline.md`
    Stage 5; ADR-0028 "A row wraps into lines on shared columns". Rests on: read (generator).
    Accept: the owner reads the pairs.

Order: 01, 02, 03, then 04, then 05, 06 and 07 in any order, then 08, 09, 10. Ticket 13 can start
after RW-04: it needs `freeFaces` (RW-02) and the wrap face in stage 5 (RW-04).

Not dependent on any unread stage: RW-01, RW-02, RW-03, RW-08, RW-10.

## Section 12: Rulings, and what was rejected (owner, 2026-12-01)

| # | Ruling | Rejected, and why |
|---|---|---|
| Q1 | The key is `lines: auto \| N`. | `wrap: N` (four of what; `fan wrap` is another thing); `rowMax: K` (needs a second key for `auto`). |
| Q2 | A far-line end has its port on the lateral face next to its corridor and makes one turn into its track. | The top face with a jog in the line gap (the spec's first recommendation): two bends, and link rows in every line gap. Also rejected by geometry, before the ruling: a stagger of N lines with straight drops (Problem section). |
| Q3 | Overlay links under `overlayOverBodies: true` are chords over bodies; no corridor is reserved. | A corridor for every overlay link under the option: one rule, but the widths of the second row of the table. |
| Q4 | `auto` with no `maxWidth`: one line and an info note. | The line count nearest the aspect aim. |
| Q5 | A declined authored key is a warning and one line. | An error. |
| Q6 | A chord family or a complete solid block into a wrapped row is declined whole. | Chords to line 1 and bends beyond. |
| Q7 | A short last line stands centred on whole columns. | At the start of the line. |
| Q8 | The unit is a node (later a pair) in one row group. No wrap of the groups of a tier in 0.5.0. | A tier wrap now. |
| Q9 | The width floor is accepted; `WIDTH_BUDGET_UNMET` reports it. | A new note that names the floor. |
| Q10 | `lines: 1` is allowed and keeps the group off the stagger. | Refusing the value. |
| Q11 | The stagger is unchanged. No straight last line inside a wrap. | The stagger's geometry for the last line of a wrap. |

Also not a design of this ticket: the hub tier between the lines (bars in the middle, leaves above
and below). An author can write that today with two groups on two tiers.

## Section 13: Questions that the rulings open

- **N1. The height limit of a far-line node (3.7).** (a) `WRAP_HEIGHT_CAP = 3` times the own
  height, then the row is declined (recommended): a leaf with a few uplinks wraps, also as a
  pair node with all of them on one face; a node with 24 uplinks keeps its row on one line, by
  name. RW-02 lists, from the real constants, how many ports a face holds under the limit. (b) No limit: every row wraps, and a node with 24 uplinks is a column 12 ports tall beside
  nodes of one line height. (c) A limit in ports for each face: plain to explain, but it does not
  follow the node's own size. The value is a number that is a decision; it goes into `CONTEXT.md`.
- **N2. A pair in a row with links up and down (Section 6).** For ticket 13. (a) Accepted, with
  the counted right-angle crossings `sum over j < k of down(j) x up(k)` in each half-corridor
  (recommended): the picture the field needs has leaves with uplinks and host links. (b) Declined
  (`ROW_WRAP_DECLINED`): no crossing, and no wrap for the most common leaf pair.
- **N3. A facing end and the side round.** Section 7 says that a node of a wrapped row takes no
  lateral side hint for a facing end, because its lateral faces look into corridors.
  (a) So (recommended). (b) Allow the hint on line 1 and widen the corridor for it: one more user
  of the corridor, for a case no report asks for.
- **N4. In-row links.** The first spec kept a level routed link between two neighbours of one
  line. Under the ruling the corridor between them holds lateral pills and side runs, so Section 8
  declines every routed link between two units (`link-inside`). (a) So (recommended); the pair of
  ticket 13 is the way to hold a peer link. (b) Keep the level link and count its crossings with
  the tracks.

## Renders

The ticket asks for before and after renders. None is in this spec.

- Sketches by hand of the two answers to Q2 and Q3 exist outside the repository (the coordinator's
  report names them). They are mock geometry, not output.
- Before: four input sheets are ready (4 hubs, 24 nodes). The render lane was held by another job
  for the whole design session, so no sheet was rendered. The ticket report gives the paths and
  the command.
- After: needs RW-04 (routed) and RW-07 (overlay). RW-10 makes the before and after pairs.
