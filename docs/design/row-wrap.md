# Row wrap (design)

Status: proposed, 2026-12-01 (field-2026-12 ticket 10). No code yet. Section 11 lists the tickets,
Section 12 the questions for the owner. Ticket 13 (the pair) builds on Section 6.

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

**The two lines are the geometric limit of straight drops.** This is the reason the stagger cannot
grow a third line. A drop is a vertical from a port to the tier gap. The ports of a node stand
centred on its face. A member of line 3 must drop past a body of line 1 and a body of line 2. The
body of line 2 stands centred on its own drops, which stand in a gap of line 1. So the body of
line 2 covers that gap of line 1, and line 3 has no x that is free on both lines, unless each gap
is wider than a body. A gap wider than a body saves no width. A third line therefore needs a bend.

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
reaches a node on every line: it comes down a reserved corridor between the nodes of the lines
before, turns once into the gap above its line, and turns once more into the top face of its node.

```
        ================ S1 (bar) ================
        ================ S2 (bar) ================
          | |   || ||   | |   || ||   | |           tier gap: drops onto the bars
        +-----+ || || +-----+ || || +-----+
line 1  | L01 | || || | L02 | || || | L03 |         a wrap corridor between two columns
        +-----+ || || +-----+ || || +-----+
          .----'|| |'----.  .-'|| |'---.            line gap: one row for each stem
          | .---'| '---. |  | .' '---. |
        +-----+        +-----+       +-----+
line 2  | L04 |        | L05 |       | L06 |
        +-----+        +-----+       +-----+
```

The sketch is not to scale and shows two of the four stems of each node.

## Vocabulary (to be added to `GLOSSARY.md` and `CONTEXT.md`)

`unit` alone is taken (`column unit`, `row unit`, the unit of the group lift). `wrap` alone is
taken by the `fan wrap` of `CONTEXT.md`, which is a stagger that stage 5 chose. The words below are
new. `line` is the word the stagger already uses for one level of nodes inside a row.

| Term | Definition |
|---|---|
| **row wrap** | A reserved arrangement of one row in two or more lines, in row order, on shared columns. The author asks for it; stage 5 reserves it. _Avoid_: stagger (two lines, alternate members, straight drops), fan wrap, grid. |
| **line** | One level of the nodes of a wrapped or staggered row. Line 1 is the top line. |
| **wrap unit** | The smallest thing a line break cannot split: one node, or one pair (ticket 13). It stands in one column of one line. |
| **wrap column** | The vertical strip that holds one wrap unit of each line. Its width is the width of its widest unit. |
| **wrap corridor** | The reserved vertical strip between two wrap columns, or beside the first or the last. It holds the tracks of the links that pass the lines between their node and the tier gap. |
| **line gap** | The reserved space between two lines of one row. It holds the rows on which a stem turns to its corridor. |
| **far-line end** | A link end on a node that has one or more lines between it and the tier its link goes to. |
| **wrap course** | The reserved path of a far-line end inside its row: a stem out of the port, a run on a row of the line gap, and a track in a wrap corridor to the edge of the row. |
| **mouth** | The existing word (`gap-plan.ts:39-43`): the point where a lane meets a tier gap. The end of a wrap course at the edge of the row is a mouth. |

## Section 1: The author surface

One new group key. The recommendation is `lines` (Section 12, Q1, gives the other names).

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
| `auto` | The fewest lines whose row fits the width budget (`layout.maxWidth`). With no budget the row keeps one line, with the info note `ROW_WRAP_NO_BUDGET` (Q4). |
| integer `N`, 2 or more | `N` lines, or fewer when the row has fewer than `N` wrap units. The budget does not change `N`; an unmet budget is reported as today. |
| `1` | One line. The row is also no stagger candidate (Q10). |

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

Relation to the shapes and to the stagger:

| | Lines | Who decides | Order | Links to the far lines |
|---|---|---|---|---|
| `row` | 1 | - | row order | - |
| stagger | 2 | stage 5 or the budget search | alternate members | straight drops |
| `grid` | many | the aspect aim | by exit rank | none: a column is a corridor |
| row wrap | many | the author (`lines`) | row order, line by line | wrap courses, two bends |

The row wrap is no new shape. The group stays a `row`, so every rule that reads `groupShape` reads
it as before. The lines are a reservation on a row, like the stagger.

## Section 2: Three designs for the far lines

**Design A: a stagger of N lines.** Member `i` stands on line `i mod N`, and every drop is
straight. The Problem section shows that it cannot hold for three lines. Rejected by geometry.

**Design B: lines with corridors and courses (recommended).** The units fill the lines in row
order, as text fills lines. All lines share the wrap columns. A far-line end takes a wrap course to
a mouth at the edge of the row. From the mouth, the link is an ordinary link of the tier gap.
A far-line link has two bends inside the row. A link of the facing line is as it is today.

**Design C: lateral entry.** As B, but the far-line end enters a lateral face of its node from the
corridor: one bend, and a line gap with no rows. The cost: the ports of one tier stand on the top
face on line 1 and on the lateral faces on the other lines; a node with many links grows taller;
and a pair has only one free lateral face for each node. The owner's drawing rules say that a side
entry is fine, so this is Q2. The recommendation is B: a side is decided in stage 2, before a line
exists, and a node reads the same on every line.

**Not a design of this ticket: the hub tier between the lines.** The field draws the bars in the
middle and the leaves above and below. An author can write that today with two groups on two
tiers. A key that splits one group round another tier is a different rule and is not proposed.

### The width floor

Every drawn link to a far line needs its own track where it crosses line 1. So

`width(row) >= (drawn far-line ends toward one side) x (track pitch)`.

No arrangement of lines goes below that. Line count trades columns for corridor width:

| 72 leaves, 4 uplinks each | 1 line | 2 lines | 4 lines | 6 lines | 8 lines | floor |
|---|---|---|---|---|---|---|
| routed, track pitch 10 px | 9340 | 5770 | 4330 | 3850 | 3610 | 2880 |
| overlay, track pitch 5.5 px | 9340 | 5120 | 3360 | 2770 | 2480 | 1580 |

The numbers are an estimate from the formulas of Section 3, with a unit 110 px wide, a row gap of
20 px and a body clearance of 10 px (7.75 px for an overlay). The routed pitch of 10 px is an
assumption; RW-02 computes the table again from the real constants. Nothing here is measured. The
table shows the shape of the trade: after about 6 lines, more lines give little.

Consequences, which the owner must know before the build:

- A budget of 1600 px is not reachable for 72 x 4 drawn links. The search reports the narrowest
  result, as today.
- A link that is not drawn as its own line asks for no track: a member of a group-link, a stub, a
  mesh-bus member. A complete fabric that is aggregated wraps at the cost of the bodies alone.
- Under `layout.overlayOverBodies: true` the author has already said that an overlay chord may
  pass a body. Q3 asks if such a sheet reserves corridors for overlay links at all.

## Section 3: The geometry

Inputs, all known at stage 5: the wrap units of the row in row order (`rowOrder`, stage 4), the
box of each unit at its final size, the ports and their final sides, and the drawn links.

**3.1 The fill.** With `N` lines and `n` units, `K = ceil(n / N)` units stand on each line, in row
order. Only the last line may be shorter. A short last line stands centred on whole columns: it
starts at column `floor((K - m) / 2)` (Q7). A break falls only between two wrap units.

**3.2 The side of a line.** A link end is a far-line end toward the top when its link leaves
through the top face to a node outside the row and its line is not line 1; toward the bottom when
it leaves through the bottom face and its line is not the last. A line-1 end toward the top, and a
last-line end toward the bottom, are **facing ends** and get nothing from this spec.

**3.3 The corridor of an end.** One function, `corridorOf(end)`, read by every stage (R1):

- In a row whose far-line ends all go one way (all to the top, or all to the bottom): a port left
  of the centre of its unit takes the corridor on the left of its column, any other port the
  corridor on the right.
- In a row with far-line ends both ways: every end toward the top takes the corridor on the left
  of its column, and every end toward the bottom the corridor on the right. A run toward the top
  and a run toward the bottom that share one side of one corridor must cross; two sides remove
  the crossing.

**3.4 The order of rows and tracks.** Take the ends of one unit that go to one corridor. The end
nearest the corridor takes the row nearest its unit, and each next end the next row. In the
corridor, the ends of the line nearest the mouth take the tracks nearest their own column, and the
ends of each later line take the next tracks toward the middle of the corridor. Within one unit the
end nearest the corridor takes the track farthest from its column. With this order no two wrap
courses of one row cross. Proof, for one run on its row: (1) a stem that it passes belongs to an
end of the same unit nearer the corridor, and that stem stops on a nearer row; (2) a track between
its own track and its column belongs to an end of the same unit farther from the corridor, whose
track starts on a farther row, or to a line nearer the mouth, whose track starts in a later gap
toward the mouth; (3) every other track of that side of the corridor stands beyond its own track.

**3.5 The sizes.** `p` is the pitch of two parallel runs of the links concerned (the lane pitch of
a routed link; the overlay track pitch, 5.5 px at the default stroke, for an overlay link). `c` is
the clearance of a run from a body or a pill.

- Corridor width: `max(rowGap, 2c + (T - 1) p)`, with `T` the tracks it holds; `rowGap` when
  `T = 0`. The first and the last corridor of the row hold the tracks of one column only.
- Column width: the width of its widest unit, pills included.
- Row width: `W(N) = sum(columns) + sum(corridors)`.
- Line gap height between lines `k` and `k + 1`:
  `reach(k) + c + (R - 1) p + c + reach(k + 1)`, with `R` the most rows that one side of one unit
  needs in that gap, counted for the ends toward the top of line `k + 1` and the ends toward the
  bottom of line `k`, each in its own half of the gap; `reach` is how far the pills of a line
  stand out of its bodies. With `R = 0` the gap is the node gap of the row.
- Row height: the sum of the line heights (the tallest unit of each line) and the line gaps.

Every size is a sum over the row. Nothing is measured on a probe.

**3.6 The line count for `auto`.** `W(N)` is not monotone, because a corridor grows with `N`.
Stage 5 computes `W(N)` for `N = 1 .. n` (each in `O(n)`) and takes the least `N` whose width is
within the **row allowance**; if none is, the `N` with the least width, ties to the fewer lines.
The row allowance is a number the command gives the placement run (Section 4, stage 5); stage 5
never reads the canvas.

## Section 4: The stages

| Stage | Change |
|---|---|
| 0 parse | The key, its errors, `NormalisedDocument.groups[id].lines`. The group key list is `src/parse/index.ts:60`. |
| 1 resolve | `wrapUnits(model, group)`: today one unit for each node. The reasons that keep a row one line that are topology (Section 8) are decided here, once. |
| 2 sides, 3 size | No change. A port's side comes from the tier of its far end, not from its line. |
| 4 skeleton | No change. The row is one line for ELK, and stage 4 gives the row order. The ELK graph has no new node, edge or layer. |
| 5 sides two, resize, repack | **Decides and reserves the wrap.** At the place where the stagger is seated today (`seatStaggerRows`, `stagger.ts:439`), after the sides and the sizes are final: the line count (given, or 3.6), the fill, the columns, the corridors, the line gaps, the rows and tracks of every far-line end. It moves the nodes, fits the group, and `stackBands` grows the band. It records `rowWraps` and one `Course` of the new kind `wrap` for each link with a far-line end. |
| 6 rows | A wrapped row is not repacked. Its members are stage-5 seats, like stagger members (`centre.ts:397-398`, `centre.ts:1000`); that test becomes one reader for both. |
| 7a lanes | A link from a tier further away ends its last transit lane in the tier gap beside the row and continues to its mouth as any link continues to a port. No new lane kind: the tracks are in `rowWraps`. |
| 7c child under parents | The feed of a far-line end is its mouth. A hub stands its port over the mouth. The wrapped row moves only as one box. No member of it grows for alignment (the owner's rule: no stretched nodes), as a chain node today (`alignmentAllowance`). |
| 7d bars | The far end of a bar link is the mouth, so the bar spans the mouths and the facing ports, and each bar link is a drop in the tier gap (`barLink`, `bars.ts:48-57`, reads the far end through the one reader). |
| 7e bundles | A bundle with an end on a far line: the row is declined (Section 8) in the first slices. |
| 7f bands, tier gaps | The tier-gap plan takes a mouth as the end of a part, as it takes a lane mouth (`gap-plan.ts:39-43`). The line gaps are inside the band; the plan does not see them. A group title stands clear of the tracks as of any leg (`placeGroupTitles`). |
| 8 route | A routed far-line link has its wrap course as fixed segments and its tier-gap part from the plan. It goes to the router only when the plan leaves a residual part, as today. An overlay link: Section 5. |
| 9 labels | The label of a far-line link rides its tier-gap part or its chord, not the wrap course. |
| 10 validate | `validateRowWraps` at publication and restore: the lines, the columns, the corridor widths, the gap heights, each course on its row and track, no foreign shape in a corridor or a line gap. A diagnostic grants no exception. |
| 11 emit | No change. draw.io gets the node boxes and the link points as for any link. |

**The record** (`LayoutModel.rowWraps`, absent when no group writes `lines`, so every sheet of
today keeps its bytes):

```ts
interface RowWrap {
  group: string;
  units: string[][];        // row order; the node ids of each wrap unit
  lines: number[];          // the number of units on each line (the fill)
  columns: number[];        // x of each column, relative to the group
  corridors: { x: number; width: number; tracks: string[] }[];   // `tracks`: link-end keys, left to right
  gaps: { height: number; rows: string[][] }[];                  // one for each pair of lines
  requested: 'auto' | number;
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
   runs once more. That is the last wrap run (`WRAP_FITS = 2`).
4. The stagger search then runs as today for the rows that are left.

A row with an integer `N` is decided in stage 5 of the first run and adds no run.

## Section 5: Routed links and overlay links

| | Facing end | Far-line end |
|---|---|---|
| Routed, hub is a bar | drop (today) | wrap course, then a drop from the mouth: 2 bends |
| Routed, hub is a node | today's rules | wrap course, then a part of the tier gap from the mouth: a drop when the hub port stands over the mouth, else a stepped part |
| Overlay | straight chord (today) | wrap course at the overlay track pitch, then one straight segment from the mouth to the face of the far port |

Routed:

- A link with a wrap course is no chord candidate, as a link that owns a lane is none
  (`docs/design/pipeline.md`, Stage 6, "A link inside one frame is a chord"). A direct family, a
  fan family and a complete solid block whose row is wrapped are declined whole, by name (Q6): a
  block that is straight to line 1 and bent to line 2 reads as two rules.
- The stepped parts of a non-bar hub take rows in the tier gap, by the formula of
  `tier-gap-rows.md`, Section 3. A complete fabric on ordinary hubs therefore gets a tall gap. That
  is the plan's honest answer; the bar is the shape for a hub that feeds a whole row.

Overlay:

- The course is a `Course` in the overlay layer. It is a path that cannot move, so it holds its
  tracks first (`overlayTracks`, `docs/design/pipeline.md`, Stage 8, "Two overlay detours never
  share a track") and takes no part in the eight-way derivation.
- The segment from the mouth lies in the tier gap, where no body stands. It may cross a group
  title or a link label (ruling of 2026-10-31). It crosses no node and no pill, which is the
  defect the owner named for ticket 15. Ticket 15 keeps the facing ends and every other chord.
- A mesh bus on a wrapped row: declined (`MESH_BUS_DECLINED`, new reason `wrapped-row`) in the
  first slices; a bus bar runs along one row.

An overlay link inside the row (both ends in it) keeps today's rule: a chord when it is clear, else
the derived detour. It reserves nothing, as today.

## Section 6: The wrap unit (the contract for ticket 13)

A wrap unit is what the fill counts and what a corridor never enters. Ticket 13 can use the term
if its pair keeps these five rules:

1. **Adjacent.** The nodes of a unit are adjacent in the row order that stage 4 gives. The owner
   of the unit makes that true in stage 4; the wrap refuses a unit that is not one run.
2. **One box.** A unit has one box at stage 5: its nodes on one line, and whatever it reserves
   between them (the strip of a pair). The wrap reads the width and the height of the box and moves
   it as one. It never looks inside.
3. **Ports on the outside.** The ports of a unit whose links leave the row are the top and bottom
   ports of its nodes. The wrap counts their stems by the centre of the unit box (3.3).
4. **Inner links are the unit's.** A link between two nodes of one unit is drawn inside the box by
   the unit's own rule. It is no "link inside the row" for the wrap (Section 8).
5. **Decided at stage 1.** `wrapUnits(model, group)` is the one function that lists the units of a
   row. Today it returns each node. Ticket 13 adds the pair there, and nowhere else.

The wrap gives a unit two promises: no line break and no corridor inside it; and the corridors on
its two sides are the only places where a foreign line passes its line.

A frame and a title of a pair are inside the box (rule 2). So ticket 13 decides them without a
change here.

## Section 7: Interactions

- **Ranked groups.** The key applies to a group with one rank and no child group. A group with
  two or more ranks, or with a child group, is declined (`ranks`). A wrap of one rank cell is a
  later ticket; the fan wrap shows that a rank cell can change inside its block.
- **Cantons.** A member of a canton may write `lines`: the wrap changes only the inside and the
  height of the member, and the canton rules read the member box. A fixture proves it (Section
  10). If the canton band seat of stage 6 cannot hold the taller member, the row is refused by
  name and stands on one line.
- **The tier-gap row plan.** Unchanged. It gets more mouths in a gap, of the kind it already
  orders. The gap height stays its formula.
- **`moveBeforeGrow`.** A member of a wrapped row takes no seat and grows by nothing, in both
  modes. A hub above takes its seat over the mouths as over ports. The default-on fallback and the
  growth choice run the whole sheet again; both runs read the same `rowWraps` request and decide
  the wrap on their own stage 5, as each decides its staggers.
- **Stagger, column, group lift.** A group with `lines` is no candidate of any of them. The lift
  declines its component with the reason `wrapped`.
- **Feed order.** The wrap reads the row order and never changes it. The far-end order of a hub
  face reads the mouths, so the ports of a hub stand in the order of the mouths and the tier gap
  has no crossing that the order could remove.
- **Flanks.** A flank beside a wrapped group stands beside the whole box, as beside a grid.
- **Ticket 16 (holder groups).** A wrapped row needs no holder group. Ask the field after the
  first slices.

## Section 8: Failure and diagnostics

Three levels, each by name. No wrap is dropped in silence.

| When | Code | Severity | Result |
|---|---|---|---|
| parse | `LINES_SHAPE`, `LINES_FLANK`, `LINES_GROUP`, `INVALID_TYPE` | error | no layout |
| stage 1 or 5, a rule keeps the row on one line | `ROW_WRAP_DECLINED`, with the reason | warning | one line, no stagger |
| stage 5 to 7f, the reserved wrap cannot stand | `ROW_WRAP_REFUSED`, with the refusal | warning | the next attempt places the row on one line, as a refused stagger (`src/pipeline/initial.ts:70-72`) |
| `auto` with no budget | `ROW_WRAP_NO_BUDGET` | info | one line |
| the budget is not met | `WIDTH_BUDGET_UNMET` (today's code) | warning | the narrowest result |

Reasons of `ROW_WRAP_DECLINED` (an enumerated field, not only text):

- `ranks`: the group has two or more ranks, or a child group.
- `one-unit`: fewer than two wrap units.
- `link-inside`: a routed link joins two units of the row and is not a level link between two
  neighbours of one line. (The level link of two neighbours stays: it crosses the tracks of the
  corridor between them at a right angle, and the crossings are counted.) The reason needs the
  fill, so stage 5 gives it.
- `lateral-port`: a far-line end stands on a lateral face (an authored `side`).
- `bundle`: a bundle has an end on a far line.
- `flank-link`: a member links to a flank of its own group.

An authored key that is declined is a warning and a drawing, not an error (Q5). The record
`rowWraps` holds the declined row with its reason, as `groupArrangements` does for a stagger.

Counters for ticket 08: wrapped rows, lines, far-line ends, tracks.

## Section 9: The cost model

The field's concern: more lines must not cost more time.

**What grows with the line count `N`** (all inside one stage-5 seat and one validator pass):

- the far-line ends, at most the drawn link ends of the row: one course each, `O(1)` to build;
- the corridor tracks and the line-gap rows: sums, `O(ends)`;
- the `auto` choice: `n` evaluations of `W(N)`, `O(n^2)` additions for a row of `n` units;
- the clearance checks of the validator: one rectangle query for each course segment.

**What must not grow with `N`**, and how the design holds it:

| Quantity | Why it stays |
|---|---|
| whole placement runs | An integer `N` adds none. `auto` adds at most 2 (`WRAP_FITS`), for any number of rows and lines. The line count is a formula, never a search over runs. |
| tiers, sub-tiers, bands, regions | A wrapped row is one group in one sub-tier. The lines are inside its band. |
| the ELK graph | Stage 4 sees one row. |
| lanes of 7a | A link to line 5 crosses no tier. It needs no transit lane. |
| links sent to the router | A wrap course is fixed segments. Only a residual part of the tier gap is routed, as today. |
| overlay derivations | A far-line overlay link reads its course. It runs no blocker test and no eight-way search, and it is a fixed path for the track nest. |
| stagger gate trials, lift trials | The row is no candidate. |

**The acceptance test of the cost** (ticket RW-09): one generated sheet at `N = 2` and at `N = 6`.
The number of placement runs (`attempt-counters.ts`), of ELK runs and of links in the route plan
must be equal, and the wall time of the `N = 6` run must not be more than 1.25 times that of
`N = 2` on the test runner. The ratio is a guard against a wrong order of growth, not a benchmark.

**What this design does not fix.** The cost of a sheet with 400 overlay links and nodes of 24 to 46
ports on one line each is ticket 09's question. If ticket 09 finds a cause that is per link or per
port, it stays after the wrap. The wrap removes only the costs that come from holder tiers.

## Section 10: Synthetic fixtures (`goldens/synthetic/`)

One fixture for each rule, named by the rule, as the corpus does.

| # | Fixture | Proves |
|---|---|---|
| 1 | `a-row-of-unlinked-nodes-wraps-into-three-lines` | the fill, the shared columns, the row gap with no track, the band height |
| 2 | `a-short-last-line-stands-centred-on-whole-columns` | 3.1 |
| 3 | `a-row-without-the-key-keeps-its-bytes` | absent key: the layout JSON equals the one before the ticket (also a test on three existing goldens) |
| 4 | `a-far-line-node-under-a-bar-takes-a-wrap-course` | stem, row, track, mouth; the bar spans the mouths; each tier-gap part is a drop |
| 5 | `a-unit-splits-its-stems-to-both-corridors` | 3.3, one way; rows and tracks nest with no crossing (3.4) |
| 6 | `a-row-with-links-up-and-down-keeps-two-corridor-sides` | 3.3, both ways |
| 7 | `a-wrap-corridor-grows-with-its-tracks` | 3.5: a node with one link and a node with six in one row |
| 8 | `a-far-line-node-under-a-plain-hub-takes-a-stepped-part` | Section 5: mouth to the plan; the gap height by the formula |
| 9 | `a-complete-block-into-a-wrapped-row-is-declined` | Q6 |
| 10 | `an-overlay-link-to-a-far-line-takes-the-corridor` | Section 5: overlay course, the chord from the mouth, no body or pill under the line |
| 11 | `a-wrapped-row-with-overlay-links-only` | no routed link in the sheet; no run goes to the router |
| 12 | `a-hub-face-takes-the-order-of-the-mouths` | Section 7, feed order |
| 13 | `a-row-wraps-to-the-width-budget` | `auto`: the least `N` in the allowance; at most two wrap runs |
| 14 | `a-sheet-inside-its-budget-is-not-wrapped` | `auto`: the first run is published |
| 15 | `a-budget-below-the-track-floor-is-unmet` | the width floor: the least width, `WIDTH_BUDGET_UNMET` |
| 16 | `a-wrapped-row-with-no-budget-keeps-one-line` | `ROW_WRAP_NO_BUDGET` |
| 17 | `a-row-with-a-link-inside-is-not-wrapped` | `ROW_WRAP_DECLINED`, `link-inside` |
| 18 | `a-ranked-group-with-two-ranks-is-not-wrapped` | `ranks` |
| 19 | `a-lines-key-on-a-bar-is-an-error` | parse errors (a test, no golden) |
| 20 | `a-wrapped-member-of-a-canton` | Section 7, cantons |
| 21 | `a-wrapped-row-grows-no-member-for-alignment` | `moveBeforeGrow` on and off |
| 22 | `a-group-with-one-line-does-not-stagger` | `lines: 1` |
| 23 | `a-title-stands-clear-of-the-wrap-tracks` | 7f |
| 24 | `a-pair-stays-on-one-line` | ticket 13 adds it; the wrap side is the unit contract |

## Section 11: The tickets

Each is one review step. Each keeps every sheet without the key byte-identical; the gate proves it.

1. **RW-01: the key and the words.** Parser, errors, `NormalisedDocument`, `schema.md`,
   `GLOSSARY.md`, `CONTEXT.md`. No stage reads the key. Accept: the error tests; `gate:branch` with
   zero changed rows.
2. **RW-02: the wrap plan as a pure function.** `src/layout/row-wrap.ts`: `wrapUnits`, the fill,
   `corridorOf`, the rows and tracks, the sizes, `W(N)`, the `auto` choice. Input: unit boxes and
   stem lists. No model write. Accept: unit tests for 3.1 to 3.6, the no-crossing order on random
   rows, and the table of "The width floor" from the real constants.
3. **RW-03: stage 5 seats a wrapped row that has no far-line end.** Integer `N` only. `rowWraps`,
   the seat, `stackBands`, `validateRowWraps`, `ROW_WRAP_DECLINED` with all its reasons (a row
   with a far-line end is declined with a reason that RW-04 and RW-05 remove), `ROW_WRAP_REFUSED`
   and the one-line retry, the exclusions (stagger, column, lift, seats). Accept: fixtures 1 to 3,
   17 to 19, 22; adversarial review (`src/layout`).
4. **RW-04: the wrap course of a routed link under a bar.** The course kind `wrap`, `feedPoint`,
   7d reads the mouth, stage 8 takes the fixed segments, the validator checks each course. Accept:
   fixtures 4, 5, 7, 23; no link of them goes to the router; zero crossings inside the row.
5. **RW-05: a plain hub.** 7c seats a hub over the mouths, the tier-gap plan takes the mouths, the
   far-end order reads them, the chord families decline. Accept: fixtures 8, 9, 12, 21.
6. **RW-06: links both ways.** The two corridor sides, the two halves of a line gap. Accept:
   fixture 6.
7. **RW-07: overlay links.** The overlay course, the chord from the mouth, the track nest holds
   the course, the mesh-bus decline. Accept: fixtures 10, 11; the owner's answer to Q3 is built
   here.
8. **RW-08: `lines: auto` and the budget.** The row allowance, `WRAP_FITS`, the order with the
   stagger search, `ROW_WRAP_NO_BUDGET`. Accept: fixtures 13 to 16.
9. **RW-09: cantons and the cost guard.** Fixture 20; the cost test of Section 9; the counters for
   ticket 08.
10. **RW-10: the generator and the owner's renders.** `scripts/gen-fabric.mjs` gets `--bars`,
    `--lines` and `--overlay`; before and after pairs (`npm run gate:pairs`) for 4 x 24 and
    4 x 72, routed and overlay; `pipeline.md` Stage 5; ADR-0028 "A row wraps into lines on shared
    columns". Accept: the owner reads the pairs.

Order: 01, 02, 03, then 04, then 05, 06 and 07 in any order, then 08, 09, 10. Ticket 13 can start
after RW-03 (the unit contract is in code from RW-02).

## Section 12: Open questions for the owner

Each has a recommendation and the consequence of each answer.

- **Q1. The name of the key.** (a) `lines: auto | N` (recommended): the value is a count of
  lines, and `line` is the stagger's word. (b) `wrap: auto | N`: reads as the concept, but `wrap: 4`
  does not say four of what, and `fan wrap` is a different thing. (c) `rowMax: K`, the field's
  word: the most units on a line; it needs a second key for `auto`. With (a) the field computes
  `N = ceil(units / row_max)`.
- **Q2. How a far-line end meets its node.** (a) Top face, two bends, rows in the line gap
  (recommended). (b) Lateral face from the corridor, one bend, no rows: fewer bends and a lower
  row, but ports on different faces by line, taller nodes with many links, and a pair has one free
  lateral face for each node. The choice changes RW-02, RW-04 and the size formulas; it must be
  ruled before RW-02.
- **Q3. Overlay links under `layout.overlayOverBodies: true`.** (a) They still take the corridor
  (one rule; the widths of the table). (b) They reserve nothing and pass the bodies as chords
  (recommended): the author already asked for that, a 72-node row then wraps at the cost of the
  bodies alone (about 2300 px on 4 lines), and a chord that meets a foreign pill is still bent
  with no reserved way, which is ticket 15's defect and stays there. With the option off, (a)
  always holds.
- **Q4. `auto` with no `layout.maxWidth`.** (a) One line and an info note (recommended): one rule,
  one input. (b) The line count nearest the aspect aim, as the grid: no budget to write, but a
  second rule, and the box that the aim reads at stage 5 is not the published sheet.
- **Q5. A declined authored key.** (a) A warning and one line (recommended): a batch of 154 sheets
  still draws. (b) An error, as `moveBeforeGrow: true` is strict: the author sees it at once, and
  one sheet stops the batch.
- **Q6. A chord family or a complete solid block into a wrapped row.** (a) Declined whole
  (recommended): one drawing rule for one row. (b) The chords of line 1 stay and the far lines
  bend: fewer bends in the count, two looks in one block. Your ruling of 2026-10-25 ("only the X
  is ok for complete blocks") points to (a).
- **Q7. A short last line.** (a) Centred on whole columns (recommended). (b) At the start of the
  line, as text: the reading order is plainer, the sheet is lopsided.
- **Q8. Wrapping the groups of a tier.** The eBGP sheet of the generator has one group for each
  leaf, and the key does nothing there: the width comes from groups side by side. (a) Not in
  0.5.0 (recommended): the wrap unit is a box, so a later "tier wrap" can reuse the plan with a
  frame as the unit. (b) In scope now: a second surface (a `layout` key or a tier key) and the
  title bands of every frame inside the lines.
- **Q9. The width floor.** A drawn complete fabric cannot go below `links x pitch`. (a) Document
  it and let `WIDTH_BUDGET_UNMET` report the result (recommended). (b) Add a note that names the
  floor and the aggregation that would remove it (`ROW_WRAP_TRACK_FLOOR`): more help, one more
  code.
- **Q10. `lines: 1`.** (a) Allowed, and it keeps one group off the stagger (recommended): today
  only `autoArrange: false` does that, for the whole sheet. (b) Refused as a value without
  meaning.
- **Q11. The stagger.** It stays the automatic two-line arrangement with straight drops, and its
  rules do not change. A later ticket could let the last line of a wrap stand under the corridors
  so that its links are straight (the stagger's geometry inside a wrap). It does not work for a
  pair or for a row with links both ways, so the recommendation is: not now.

## Renders

The ticket asks for before and after renders. None is in this spec.

- Before: four input sheets are ready (4 hubs, 24 nodes): the generator's iBGP sheet, and three
  hand-written sheets with the hubs as bars and `layout.maxWidth: 1600` (routed links, overlay
  links, and overlay links with `shape: grid`). The render lane was held by another job for the
  whole design session, so no sheet was rendered. The ticket report gives the paths and the
  command.
- After: needs RW-04 (routed) and RW-07 (overlay). RW-10 makes the before and after pairs.
