# Row wrap (design)

Status: ruled again, 2026-12-01 (field-2026-12 ticket 10). The owner ruled Q2 twice on that day.
The second ruling is option B: a far-line end keeps its facing face, and its link is one straight
vertical. This spec is the contract for B. The first design (lateral faces, corridors) is not in
this text; Section 14 says why it was rejected and where it is.

No code yet, apart from the parser key (ticket 20, in work). Section 13 lists the tickets (20 to
31). Section 15 holds four new owner questions.

Code references are to `main` at 4dc6d6e2 (the same source as `dev-0.5.0` at 4e70ae5f). The
lines were read; nothing in this spec was run.

## Problem

A tier of many nodes stands on one line. A sheet with 72 nodes in one tier is a ribbon. The author
has three tools today, and none of them wraps a tier.

- **The stagger gives two lines for a narrow case.** A far-line member has exactly one link
  (`decideFar`, `src/layout/stagger.ts:484-493`). Every link leaves through one horizontal face
  (`exitSide`, `stagger.ts:70-88`). A member needs a plain routed link (`stagger.ts:53-56`,
  `808-818`). A leaf with four uplinks, a leaf with links up and down, and a sheet of overlay
  links are all refused.
- **The grid stacks rows, but not rows that link out one way.** A column holds at most one node
  that exits upward (`gridColumnFloor`, `src/layout/grid.ts:398-403`).
- **The width budget only asks for more staggers** (`src/pipeline/width-budget.ts:48-71`).
- **The workaround costs time.** The field splits the tier into holder groups on consecutive
  tiers. Each holder is one more ELK layer, band and region.

**Two lines are the limit of centred ports, not of straight links.** The drops of a further line
must pass the bodies of the nearer lines. When the ports stand centred on their face, any two
nodes on different lines must stand `w/2 + S/2 + c` apart (`S` = the span of the ports, `c` = the
clearance of a link from a body). Two lines reach that; a third saves nothing. When the ports
stand at one end of the face, a further line needs only `a + S + c` beyond the line before it.
More lines then save more width. This spec uses that.

The pipeline's one rule is: never let a route, size or spacing be discovered during routing that
could have been reserved during placement.

## The picture

One tier group of many nodes stands as several lines. Each further line stands one shift to the
right of the line before it: an echelon. The ports of every node stand at the right end of its top
face. A link from a far line runs straight up, past the right edges of the nearer lines.

```
        ====================== S1 (bar) =======================
            |   |   |           |   |   |           |   |   |
        +-----+ |   |       +-----+ |   |       +-----+ |   |
line 1  | L01 | |   |       | L04 | |   |       | L07 | |   |
        +-----+ |   |       +-----+ |   |       +-----+ |   |
            +-----+ |           +-----+ |           +-----+ |
line 2      | L02 | |           | L05 | |           | L08 | |
            +-----+ |           +-----+ |           +-----+ |
                +-----+             +-----+             +-----+
line 3          | L03 |             | L06 |             | L09 |
                +-----+             +-----+             +-----+
        |<----- one period ------->|
```

Sketches to scale, with one and with two uplinks for each node, are in `/tmp/field12/q2/`
(`b-straight-1up.png`, `b-straight-2up.png`, `index.html`; `a-lateral-*.png` show the rejected
option). They are hand-made mock geometry on the constants of Section 2, not pipeline output, and
they stand outside the repository. Ticket 31 makes the real renders. The sketches and the memo
call the shift "step" and the stem corridor "channel".

## Vocabulary (to be added to `GLOSSARY.md` and `CONTEXT.md` by ticket 20)

`channel` belongs to a bundle (`GLOSSARY.md:183`, `238`) and `step` to the line step of a stagger
(`StaggerRow.step`), so this spec uses neither. `seat` is the 7c decision (`CONTEXT.md:60`); stage
5 here **places** the lines.

| Term | Definition |
|---|---|
| **row wrap** | A reserved arrangement of one row in two or more lines, in echelon. The author asks for it; stage 5 reserves it. _Avoid_: stagger (two lines, alternate members, chosen by stage 5 or the budget), fan wrap, grid. |
| **line** | One level of the nodes of a wrapped or staggered row. Line 1 is the top line. |
| **wrap unit** | The smallest thing the fill does not split: one node, or one pair (ticket 13). |
| **period** | `N` consecutive wrap units of the row order, one on each line. The last period may be short. |
| **shift** | The distance in x from a unit to the next unit of its period. |
| **cluster** | The ports of one face of a member that carry a drawn end out of the row, from the first to the last. The up cluster stands on the top face; the down cluster on the bottom face. |
| **far-line end** | A drawn link end on a member that has one or more lines of its row between it and the tier its link goes to. |
| **facing end** | A drawn link end with no such line: an end up from line 1, an end down from the last line. |
| **far-line stem** | The vertical of a far-line end from its port to the edge of the row. It is the first part of the link's one vertical. |
| **stem corridor** | The reserved strip that holds the far-line stems of one cluster: from the cluster to the row edge, the span of the cluster plus one clearance on each side. |
| **line gap** | The reserved space between two lines of one row. No link runs along it. |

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
| integer `N`, 2 or more | Exactly `min(n, N)` lines, where `n` is the number of wrap units. The budget does not change `N`; an unmet budget is reported as today. |
| `1` | One line. The row is also no stagger candidate. |

Rules of the key:

| The group | Result |
|---|---|
| a tier group with no `shape`, with `shape: ranked` or with `shape: row` | allowed |
| `shape: bar` or `shape: grid` | error `LINES_SHAPE` |
| `shape: ring` or `shape: free` | `UNSUPPORTED_SHAPE`, as today; no second error |
| a flank (`align`) | error `LINES_FLANK` |
| a canton, or a child group (`parent`) | error `LINES_GROUP` |
| a member of a canton | allowed (Section 9) |
| a value that is not `auto` or a positive integer (0, a negative number, a fraction, another string, a boolean) | error `INVALID_TYPE` |

- The key is stored as `NormalisedDocument.groups[id].lines`. The group key list is
  `src/parse/index.ts:60`.
- The key applies when the group stands as one row: one rank, no child group. Else the row is
  declined (`ranks`, Section 10); that is no parse error.
- A group that writes `lines` is authored: stage 5 chooses no stagger and no column for it.
- `layout.autoArrange: false` does not switch the key off.
- The unit of the wrap is a node (later a pair) of one row group. The groups of a tier do not wrap.

Relation to the shapes and to the stagger:

| | Lines | Who decides | Order | Links to the far lines |
|---|---|---|---|---|
| `row` | 1 | - | row order | - |
| stagger | 2 | stage 5 or the budget search | alternate members | straight drops, ports centred |
| `grid` | many | the aspect aim | by exit rank | none: a column is a corridor |
| row wrap | many | the author (`lines`) | row order in x, period by period | straight far-line stems, ports at the face end |

The row wrap is no new shape. The group stays a `row`.

**What the ruling for B changes in this section** (against commit 4e70ae5f; for the builder of
ticket 20):

1. Nothing in the parser: the key, its values, the four errors and the stored field are as before.
2. Nothing in the errors or their codes.
3. The meaning of an integer is now exact: `min(n, N)` lines. This is stage 5; the parser reads
   nothing of it.
4. The words for `GLOSSARY.md` and `CONTEXT.md` change. Out: wrap column, wrap corridor, wrap
   track, wrap face, wrap course, and the new sense of mouth and side run. In: period, shift,
   cluster, far-line stem, stem corridor. Kept: row wrap, line, wrap unit, line gap, facing end,
   far-line end (with the definition above).
5. The row "row wrap" of the table above, for `docs/design/schema.md`: the order and the last
   column.
6. A clarification from the reviews, not from B (astra finding 20): `shape: ranked` written out is
   allowed, as the default is; `ring` and `free` give no second error. The table above is the
   whole acceptance table.

## Section 2: Constants

Every number of this spec is computed from these. Ports are anonymous unless a line says "named".

| Constant | Value | Source |
|---|---|---|
| Stroke of a link and of a node | 1.5 px | `src/theme/geometry.ts:5-13` |
| `c`: routed centre line to a foreign body | 10 + 1.5 = 11.5 px | `nodeObstacleReach`, `src/layout/bands.ts:206-209`; G6, `src/score/gates.ts:288` |
| Routed centre line to a foreign pill | pill edge + 1.25 px | `src/route/obstacles.ts:51-57` |
| Routed parallel pitch | 10 + 1.5 = 11.5 px | `nudgingDistance`, `bands.ts:218-220`; G6 `parallel-clearance` |
| Stem minimum | 15 px | `src/route/validate.ts:391`; `gates.ts:414`; `src/layout/title-room.ts:17` |
| `q`: face pitch, anonymous / named | 12 / 15 px | `src/geometry/index.ts:46-53`; pill 24 x 11 px, `src/text/index.ts:87-90` |
| `a`: end inset of a face (padding 10 + q/2) | 16 / 17.5 px | `portEndInsets`, `src/layout/port-insets.ts:41-51` |
| Least slot gap of a bar face | 12 px | `src/layout/bars.ts:112` |
| Pill reach out of a face | 12 px (24 px pill) | pill width / 2, `geometry/index.ts:34-43` |
| Node gap: row gap floor and line gap floor | 20 + 1.5 = 21.5 px | `nodeGap`, `src/layout/skeleton-graph.ts:8,25-28` |
| Group padding | 20 px | `src/layout/group-padding.ts:6` |
| Overlay clearance / overlay track pitch | 7.75 / 5.5 px | `src/theme/geometry.ts:65,71` |

A builder reads each value through its function, never as a number: the obstacle of a member
through `obstacleX` (`stagger.ts:44-50`, to be exported), the pitch through `neighbourPitch`
(`src/layout/pair-pitch.ts`), the inset through `portEndInsets`, the row gap through `rowGap`
(`src/layout/sides-two.ts:684`).

## Section 3: The geometry

Inputs, all known at stage 5 after `sizeNodes` and `orderFace`: the wrap units in row order
(`rowOrder`, stage 4), the box of each node, the ports with their final sides, order and pitches,
and the drawn links.

**3.1 Drawn ends and their way.** A link is drawn when the route plan draws it (`drawn`,
`src/route/plan.ts:137`), read after resolution. So a requested stub that falls back to a routed
link, and each member of a group-link, count as they are drawn (astra finding 7). A drawn end of a
member whose far node stands outside the row goes **up** when the far node stands in a tier above,
**down** when below. A routed end is a routed drop. An overlay end reserves nothing (Section 5).

**3.2 The fill.** With `n` units and the key `N`: `L = min(n, N)` lines. Unit `i` (from 1) stands
on line `((i - 1) mod L) + 1`, in period `ceil(i / L)`. Every line holds a unit. Only the last
period may be short; its units stand on lines 1 to `m`. A break falls only between two wrap units.
The row order in x is the row order of stage 4: the fill never changes it.

**3.3 The cluster at the face end.** Stage 5 stands the ports of each member again, after the
slots of `orderFace`:

- the run of ports of the **top** face moves as one, so that its last port stands
  `portEndInsets(node, 'top').high` from the right edge;
- the run of ports of the **bottom** face moves as one, so that its first port stands
  `portEndInsets(node, 'bottom').low` from the left edge.

The order (`engineOrder`) and every neighbour pitch stay. Every member follows the rule, also on
line 1 and also with no far-line end, so all nodes of the row look alike. The up cluster of a
member runs from its first to its last top port with a routed up end: `xu1 .. xu2`. The down
cluster likewise on the bottom face: `xd1 .. xd2`. For `k` ports at the pitch `q` the span is
`S = (k - 1) q`.

**3.4 The clearances.** Take two units `i` before `j` in the row order. `lo(u)` and `hi(u)` are
the obstacle extent of a unit (`obstacleX`: the body with `c`, the routed pills with 1.25 px).

| Relation | Rule |
|---|---|
| `i` and `j` on one line, neighbours on it | `left(j) >= right(i) + rowGap(i, j)` |
| `j` on a lower line | the up stems of `j` pass `i`: `xu1(j) >= hi(i)`. The down stems of `i` pass `j`: `lo(j) >= xd2(i)`. |
| `j` on a higher line (a later period) | the up stems of `i` pass `j`: `lo(j) >= xu2(i)`. The down stems of `j` pass `i`: `xd1(j) >= hi(i)`. |

A rule with no cluster on its side binds nothing. Under these rules no stem stands nearer than
`a + c` to a stem of another unit, so the parallel pitch holds; the validator checks it.

**3.5 The sweep (mixed widths).** Two levels, one pass in row order.

1. **Inside a period.** The first unit has the offset 0. Each next unit takes the least offset
   that is 0 or more and keeps the rules of 3.4 against the units before it in the period.
2. **The period.** The whole period moves as one block to the least x that keeps the rules of 3.4
   between each of its units and every unit of the periods before it. The first period stands at
   the left edge of the row.

A unit never stands left of the first unit of its period. No shared column exists; a wide node
wastes no width of another line. With no cluster in the row every offset is 0: the units of a
period share their left edge, and the pitch of the periods is the widest unit of each period and
the row gap. That is the case "shared columns" of ruling Q3.

**3.6 Equal units, one way.** For units of the width `w` with `k` routed up ends each:

- `shift = a + S + c` (27.5 px for one end, 63.5 px for four)
- `period = max((L - 1) shift + w - a + c, w + rowGap)`
- row width `W(L) = (K - 1) period + (m - 1) shift + w`, with `K = ceil(n / L)` periods and `m`
  units in the last period; the group box adds the group insets (40 px with no named pill)
- the floor, for many lines: `n (a + S + c)`

Two lines give `period = w + 2c`: the pitch of today's stagger (`stagger.ts:105-139`).

**3.7 Links both ways.** The rules of 3.3 and 3.4 are point-symmetric: up clusters stand top
right, down clusters bottom left, and one shift serves both. `shift = a + max(S_up, S_down) + c`
for equal units. Every stem is vertical and every two stems stand on different x, so no two links
of the row cross inside it.

**3.8 The lines in y.** Line 1 keeps the y of the row. The height of a line is its tallest unit.
The line gap between two lines is the largest `nodeGap` of the row, plus the reach of the bottom
pills of the upper line, plus the reach of the top pills of the lower line: 21.5 px with anonymous
ports, 33.5 px with named top pills. This is the rule of the stagger's line step
(`stagger.ts:132-138`), for each pair of lines. No node changes its size: neither the width nor
the height.

**3.9 The stem corridor.** For each cluster with a far-line end, the strip from the cluster to
the row edge, from `x1 - c` to `x2 + c`, is reserved. 3.4 keeps the units of the row out of it.
The proof of Section 4 keeps everything else out of it.

**3.10 The line count for `auto`.** Stage 5 computes the row box for `L = 1 .. n` with the sweep
(each in `O(n L)` rule tests) and takes the least `L` whose box is within the **row allowance**
(Section 8). `W(L)` falls with every line until one period holds the whole row, so "the least
width" is no rule for a row that cannot fit: see owner question OQ1. Until it is ruled, the rule
is the recommendation there.

## Section 4: Bars, plain hubs, and the proof

**A bar.** 7d takes the x of a bar slot from the member's port (`desiredX`, `bars.ts:68`), builds
the path from that anchor (`physicalPath`, `bars.ts:364-400`) and pushes two slots apart to the
bar's pitch (`bars.ts:112`). A far-line port keeps its facing face, so 7d needs no change: the
link is one vertical from the port to the bar. Two things can break that, and stage 5 proves both:

- two drawn ends of the row on one bar port: one of the drops cannot be straight;
- two slots of one bar face nearer than the bar's pitch. Slots of different members stand a shift
  apart, 27.5 px or more. Two ends of one member to one bar are a bundle and decline the row
  (Section 10), so this binds only where a named bar port gives a wider pitch than the members'.

Either case refuses the row by name (`bar-slot`). The centring feed of a bar into a wrapped row
is skipped, as for a stagger row (`src/layout/read/feeds.ts:50`).

**A plain hub.** A wrapped row widens no hub.

- The wrap never calls `seatFeeds` (`stagger.ts:191-269`), which widens an ordinary parent over
  its drops. No hub is moved or sized by stage 5 for a wrap.
- 7c may move a hub over the stems as over any ports; the feed readers read the real port
  (`read/feeds.ts:55`). 7c grows no hub for a feed from a wrapped row. The reading of the 7c seat
  for that rule is the first step of ticket 27 (Section 12).
- A far-line end whose hub port does not stand over it takes a **stepped part** in the tier gap:
  the gap plan takes any top or bottom port as a tip (`src/layout/gap-plan.ts:1234-1237`). The
  upper or lower leg of the part is the far-line stem, prolonged. Two bends.
- A direct family, a fan family and a complete solid block whose row is wrapped are declined
  whole, by name (ruling Q6; Section 7).
- A complete fabric on plain hubs gets a tall gap, by the formula of `tier-gap-rows.md`. The bar
  is the shape for a hub that feeds a whole row.

**The proof at stage 5** (`proveWrap`, each refusal by name, R6). After the lines stand:

1. The far port of every far-line end stands on the horizontal face that looks at the row
   (`far-face`).
2. Every far-line stem, from its port to the row edge, is clear at the clearances of a straight
   corridor (`straightCorridorClear`, `src/layout/row-paths.ts:130`): no foreign body, pill, title
   or group box (`stem-blocked`).
3. The bar rule above (`bar-slot`).
4. The bands are valid after `stackBands` (`validateSkeletonBands`; `bands`).

## Section 5: Overlay links

| | The rule |
|---|---|
| `layout.overlayOverBodies: true` | Ruling Q3. An overlay end reserves nothing: no cluster, no shift, no corridor. A row with no routed drop stands on shared columns (3.5). Each link is drawn by today's rule (`publishedOverlayPath`, `src/layout/overlay-paths.ts:598`): one straight segment when it meets bodies only. |
| the option off | The row is **declined** (`overlay-option-off`) when it has a drawn overlay link with an end on a member and the other end outside that member's unit. It stands on one line. The note names the option. |

Why a decline with the option off (owner question OQ2). A straight overlay segment may cross no
body (`straightBetween`, `overlay-paths.ts:508-530`). From a far line that holds only when the hub
port stands over the stem corridor. Otherwise the link would fall to the derived detour at
routing, round the bodies of its own row: a discovery. The other answer is a reserved stem and a
chord from the row edge. It needs a new overlay course (astra finding 14), stands its ports at the
face pitch 12 and not at the track pitch 5.5, and gives a row up to 1.9 times as wide as the
rejected option. The field's overlay sheets use the option.

With the option on:

- **Where a chord meets the hub is not decided here.** That is ticket 15. Ticket 24 changes no
  hub. It counts the overlay links of wrapped rows that are published bent, once for each link,
  and gives each the info note `ROW_WRAP_CHORD_BENT` with the reason the overlay rule gives (an
  inward exit, a ridden face, an end body or a foreign pill: `overlay-paths.ts:508-530`,
  `560-575`) and the blocker when there is one.
- **7f reads the published rule.** The side round, the overlay-course round and the label room
  read `overlayPath`, which is not the rule under the option (`src/layout/side-measure.ts:39`,
  `149`; `src/pipeline/rounds.ts:541`; `src/layout/link-labels.ts:80`; `bands.ts:1625`, `1678`;
  carbon F-07, not read again). A link with an end in a wrapped row is no candidate of the two
  rounds, and its label reads the published path. First step of ticket 24: read those call sites.
- An overlay link between two units of the row is drawn like any other overlay link.
- A mesh bus on a wrapped row is declined (`MESH_BUS_DECLINED`, new reason `wrapped-row`); its
  members are overlay links between units (Section 7).

## Section 6: The wrap unit (the contract for ticket 13)

A wrap unit is what the fill counts and what a stem corridor never enters.

1. **Adjacent.** The nodes of a unit are adjacent in the row order of stage 4. The wrap refuses a
   unit that is not one run.
2. **One box.** A unit has one box at stage 5: its nodes on one line and what it reserves between
   them. The wrap moves it as one and never looks inside. Its obstacle extent is that of the box.
3. **Clusters.** Each node of the unit follows 3.3. The up cluster of the unit runs from the first
   to the last top port with a routed up end, over all its nodes.
4. **Inner links are the unit's.** A link between two nodes of one unit is drawn inside the box
   by the unit's own rule. It is no link inside the row for the wrap.
5. **No size change.** The wrap changes no node of a unit. (The old rule 5 on height is gone.)
6. **Decided at stage 1.** `wrapUnits(model, group)` is the one function that lists the units.
   Today it returns each node. Ticket 13 adds the pair there, and nowhere else.

**Finding the pairs is ticket 13's.** A single routed link between two nodes is no bundle, so
the bundle neighbours rule does not stand them side by side today (`lateralPairs`,
`src/layout/bundle-ends.ts:44-51`; carbon F-12, not read again). A chain of three or more nodes is
no pair: it declines the row (`link-inside`).

**What a pair gets.** A pair of two nodes of 110 px with a peer link between their facing lateral
faces is one unit of 241.5 px (strip 21.5 px, anonymous ports). Its left node's cluster stands in
the middle of the unit. The next line must clear that cluster, so
`shift = w + strip + a + S + c`: 159 px with one uplink for each node, 195 px with four. No link
crosses another: ruling N2 has nothing to count.

| 36 pairs of 110 px nodes | 1 line | 2 lines | 4 lines | 6 lines | 8 lines |
|---|---|---|---|---|---|
| routed, 4 uplinks each node | 9446 | 7780 | 7402 | 7276 | 7234 |
| routed, 1 uplink each node | 9446 | 7132 | 6430 | 6196 | 6118 |
| overlay under `overlayOverBodies: true` | 9446 | 4712 | 2346 | 1556 | 1294 |
| for comparison: 72 single nodes, routed, 4 uplinks | 9446 | 6088 | 5332 | 5080 | 4954 |
| for comparison: 72 single nodes, routed, 1 uplink | 9446 | 4792 | 3388 | 2920 | 2686 |

- With overlay uplinks under the option, a pair row wraps as well as a row of single nodes. This
  needs tickets 20 to 24 and ticket 13, nothing more.
- With routed uplinks the gain is 18 to 23 percent for four uplinks and 25 to 35 percent for one,
  and it almost stops after two lines. The rejected option gave about 48 percent at four lines.
- The wrap does **not** decline a pair row: a unit is a body, and the rule is the same for every
  body. The `auto` rule of OQ1 keeps such a row at few lines.
- A **stacked pair** would give the pair the widths of single nodes: the two nodes on two
  consecutive lines of one period, the peer link one vertical in the line gap. The two bodies
  overlap by `w - shift - 2a` in x: 50.5 px with one uplink, 14.5 px with four, so one peer port
  fits and a peer bundle of two does not at four uplinks. It is another picture of a pair and a
  change of ticket 13. It is not designed here: owner question OQ3.

## Section 7: The record, resolve, and today's stagger

**A second record, one reader.** The stagger is not generalised in place. `StaggerRow`
(`src/model/layout.ts:1078`), `seatStaggerRows`, `validateStaggerRows` and the search of the width
budget keep their code and their bytes (ruling Q11). The wrap has its own record,
`LayoutModel.rowWraps`. The modules that ask "does this group stand in stage-5 lines" ask one new
reader, `src/layout/read/lines.ts`:

- `rowLines(model, groupId)`: the lines of a stagger row (near, far) or of a placed wrap, top to
  bottom; `undefined` for any other group;
- `standsInLines(model, groupId)`: whether it has them.

| Reader today | Line | Change |
|---|---|---|
| `validatePlacementStructure` | `src/layout/mutation.ts:288-296` | A stagger row: as today (centres). A wrapped row: x rises in row order **inside each line** of `packRowsOf`, and the lines stand in y order. |
| the freeze | `mutation.ts:665`, `717` | `rowWraps` is copied and compared like `staggerRows`. |
| `packRowsOf` | `src/layout/grid.ts:522-530` | Returns `rowLines`. So `rowNeighbour` (`sides-two.ts:93-103`) and `parentSpread` read no neighbour across a line break. |
| stage 6, flatten and repack | `src/layout/rows.ts:42`, `105` | Skip a group that `standsInLines`. |
| 7c, `movable` | `src/layout/centre.ts:398`, `1000` | `standsInLines`. A member of a wrap also gets no seat at all (Section 9). |
| the seat set | `src/layout/seat-set.ts:93` | `standsInLines`; reason "a wrapped row". |
| the free slots | `src/layout/free-slots.ts:44` | The same. |
| the bar feed | `src/layout/read/feeds.ts:50` | `standsInLines`. |
| the feed split | `src/layout/feed-split.ts:182` | Also runs `validateRowWraps`. |
| the ledger checks | `src/layout/reservations.ts:568`, `613` | The cell move check reads `standsInLines`. |
| the stagger candidates | `stagger.ts:91-97`, `795-798`, `803` | A group that writes `lines` is no candidate and no row of the wrap gate, in every state of its record. |

A sheet with no `lines` key has no `rowWraps`, the reader returns what the stagger test returned,
and resolve gets no wrap input. Such a sheet keeps its layout hash. Every ticket proves it:
`npm run gate:branch` with zero changed rows.

**The record** (R1, R5). One entry for each group that writes `lines`, in the order of
`orderedGroupIds(model.document)` (R3). The field is absent exactly when no group writes the key.

```ts
type RowWrap =
  | { group: string; source: string; requested: 'auto' | number; state: 'single'; why: 'one' | 'no-budget' | 'fits' }
  | { group: string; source: string; requested: 'auto' | number; state: 'declined'; reason: WrapDecline; owners: string[] }
  | { group: string; source: string; requested: 'auto' | number; state: 'refused'; refusal: WrapRefusal; text: string }
  | { group: string; source: string; requested: 'auto' | number; state: 'placed';
      lines: number;            // L, the decision (the key, or the choice of 3.10)
      units: string[][];        // row order; the node ids of each wrap unit
      offsets: number[];        // the left edge of each unit, relative to the first unit
      tops: number[];           // the top of each line, relative to line 1
    };
```

- `group` is the layout group (the rank cell of a canton member, `id#0`); `source` is the authored
  group.
- The decisions are `state`, `lines` and `units`. The first stage 5 that places the row decides
  them; every later placement run of the command reads them and places the same lines.
- `offsets` and `tops` are measured by each run on its own boxes, as `StaggerRow.pitches` is
  (`stagger.ts:105-139`). They are relative, so a move of the whole group keeps them.
- `validateRowWraps` (publication and every restore) trusts the record and the geometry only: the
  entries match the keyed groups; `units` is the row order; each unit stands at its offset and
  its line; the rules of 3.3, 3.4 and 3.8 hold on the geometry; no two stems stand nearer than the
  parallel pitch. It does not run the sweep again. A diagnostic grants no exception.
- Restore accepts `single` only with its `why`, and `refused` only with its refusal. A keyed group
  with no entry, or an entry for a group without the key, is refused. `rowWraps` is registered in
  `FIELD_CHECKS` (`src/layout/reservations.ts:1112`).

**Resolve against stage 5** (carbon F-06, astra finding 13). Mesh buses, fan families and solid
blocks are found in resolve (`src/resolve/index.ts:406-409`), and every stage checks the model
against a fresh resolve (`validateDocument`, `mutation.ts:242-251`). A bus rewrites attachments
and removes ports, so stage 5 cannot undo it. So the wrap is an **input of resolve**, like
`declinedSolidBlocks` (`resolve/index.ts:19-22`):

- `ResolveOptions.wraps`: for each keyed group, the line count to try (the integer, or the choice
  the command made for `auto`), and the groups a former attempt refused.
- Resolve computes the **wrapped groups** once, before `detectMeshBuses`: the keyed groups with
  two or more lines to try, less the refused, less those a stage-1 decline keeps on one line
  (Section 10). It writes the `single`, `declined` and `refused` entries of `rowWraps`; stage 5
  writes `placed`.
- A mesh bus on a wrapped group is declined (`wrapped-row`). A fan family or a solid block with a
  member in a wrapped group is declined whole, by name, before any block pitch is reserved
  (`reserveBlockPitch`, `sides-two.ts:1120`). `planDirectFamilies`
  (`src/layout/direct-families.ts:407`) declines by `rowWraps` in 7f.
- A group on one line (`single`, `declined`, `refused`) keeps its bus, its families and its
  blocks, as with no key.
- Restore passes the same input, read from `rowWraps`, so the fresh resolve agrees.
- **A canton member.** `expandRankedGroups` drops the key on a rank cell (`withStyle`,
  `src/layout/rank-cells.ts:136-139`). It copies `lines` when the plan has exactly one cell. A
  plan with more cells is the decline `ranks`.

**Refusal and retry.** A refusal of stage 5 or later (`ROW_WRAP_REFUSED`) ends the attempt. The
next attempt gives resolve the refused groups, so the row stands on one line with its bus and its
families. Each attempt refuses one group or more, so the attempts end; they share `MAX_RERUNS`
(`src/pipeline/limits.ts:13`), as a refused stagger does (`src/pipeline/initial.ts:70-80`). The
snapshot of a failed trial restores the wrap input with the other fields (`initial.ts:95-104`).
So an integer `N` adds no run **unless the row is refused**; a refused row adds one.

## Section 8: `lines: auto` and the width budget

The driver is `fitWidthBudget` (`src/pipeline/width-budget.ts`). It strips `maxWidth` before the
first run (`width-budget.ts:30-39`), so the command tells resolve apart "no budget" (then
`single`, `no-budget`, with `ROW_WRAP_NO_BUDGET`) and "a budget, first run" (then `single`,
`fits`, with no note).

1. The first run has every `auto` row on one line. When its canvas fits the budget, it is
   published.
2. Else, **for each tier band** `t` that holds an `auto` row and is wider than its room:
   `room(t) = budget - (canvas width - the width of the widest band)`,
   `fixed(t) = band width(t) - the sum of the one-line boxes of its auto rows`,
   and each `auto` row `g` of the band gets
   `allowance(g) = (room(t) - fixed(t)) x box1(g) / sum of box1 over the auto rows of t`.
   The box is the group box, with its insets and its title floor; 3.10 compares the same box.
3. One run places the sheet with the line counts of 3.10. If the canvas is still over the budget,
   each band lowers its room by its own overshoot, shares it in the same way, and one more run
   follows. That is the last wrap run (`WRAP_FITS = 2`, R4).
4. The command keeps the narrowest valid result of the runs so far, the first run included.
5. The stagger search then runs as today for the other rows, with the chosen line counts as input
   of every trial. No keyed row is a stagger candidate.
6. The growth choice of `moveBeforeGrow` (`src/pipeline/index.ts:54-69`) runs the command again;
   that run takes the line counts already chosen and makes no wrap fit of its own.

A budget below the floor of 3.6 is reported by `WIDTH_BUDGET_UNMET` (ruling Q9).

## Section 9: The stages, and the rules that keep the row whole

| Stage | Change |
|---|---|
| 0 parse | The key and its errors (ticket 20). |
| 1 resolve | `wrapUnits`; the stage-1 declines; the wrap input; the rank cell keeps the key (Section 7). |
| 2 sides, 3 size, 4 skeleton | No change. Stage 4 sees one row and gives the row order. |
| 5 sides two | Places the lines where the stagger is seated (`sides-two.ts:1203`): the clusters (3.3), the sweep (3.5), the lines (3.8), `fitRegionGroup`, the tier closed up as `seatOnce` does (`stagger.ts:620-626`), `stackBands`, the proof (Section 4), the record. No node is sized again. |
| 6 rows | A wrapped row is not flattened or repacked (reader). A canton member: ticket 30. |
| 7a lanes | No change. A far-line stem is no lane. |
| 7c centring | The row moves only as one box. A member gets no seat: no slide, no growth, no alignment of a port inside its body. |
| 7d bars | No change (to be confirmed by ticket 25 before it builds). |
| 7e bundles | A bundle with an end in the row declines the row. |
| 7f bands, gaps, rounds | The label room cut never splits a wrapped row. No side hint on a member's port or on the far port of a far-line end. No course for a link with an end in the row. The gap plan reads the far-line port as a tip. |
| 8 route | No change for a bar drop or a planned part. |
| 9 labels | The label of a far-line link stands outside the box of the row. |
| 10 validate | `validateRowWraps` at publication and restore. |
| 11 emit | No change. |

The rules, each with its reference:

- **7c grows a stage-5 body in place today** (`centre.ts:398`: "it aligns inside the width it may
  grow to"). A grown body of a nearer line closes a stem corridor, and an aligned port leaves the
  face end. So `seatNode` returns no seat for a member of a placed wrap, and the default mode
  (`centre.ts:1006-1015`) keeps no target for it. `alignmentAllowance`
  (`src/layout/size.ts:202-205`) returns the member's width, as for a node of a feeding chain.
  A member never grows, so `giveBackGrowth` (`centre.ts:285-294`) never stands its ports on
  centred slots again, and the end trim leaves it (`src/layout/end-trim.ts:63`).
- **The label room cut** (`insertRoomAt`, `bands.ts:1317-1353`) moves the nodes of a group that
  stand beyond a split. For a wrapped row it moves the whole group when the group starts at or
  beyond the split, and nothing of it otherwise. A split inside the box of a wrapped row is
  refused before any node moves (R2). First step of ticket 23: read the callers and say what the
  refused room costs the label.
- **The side rounds.** `hintRefusal` (`src/layout/side-hints.ts:24`) refuses a port of a member
  of a wrapped row, and the far port of a far-line end ("the port stands in a wrapped row"). The
  side-lane probe, the side judge and the course rounds read that reader; `refused`
  (`src/layout/course-measure.ts:76`) refuses a link with an end in a wrapped row. A straight
  stem has no planned bend, so `plannedBends` needs no change.
- **The lift.** A unit of `liftUnits` (`src/layout/lift.ts:77`) that holds a keyed group is out
  of scope ("a wrapped row"), as a bar is.
- **Titles** (astra finding 17). The title leg reader takes every routed port on a top or bottom
  face of a member, on every line (`legRectsFor`, `bands.ts:567-581`). The title slides to a span
  free of legs; with no free span it stands across them with its halo and records them, by the
  rule that exists (`bands.ts:545-558`). No new rule.
- **Link labels.** Stage 9 offers every run of a path (`labelRuns`,
  `src/layout/link-labels.ts:748`). A far-line link is one vertical, most of it inside the row.
  The part inside the group box of the row is no label support; label room planning, stage 9 and
  restore read the same interval. Ticket 28 reads stage 9 first.
- **Feed order and G5.** The clusters keep the row order in x (3.4), so the order that `orderFace`
  gave a hub face on one line (`sides-two.ts:1181-1203`) is the final order, and G5 reads the far
  anchor, which is the stem (`src/layout/far-end-faults.ts:29-41`). No change.
- **R3.** The wrap adds no order of its own: the row order is stage 4's, the face order stage 5's.
  The entries of `rowWraps` follow `orderedGroupIds`; the owners of a decline are sorted by id.
  Every fixture of Section 13 has a twin test with the nodes, groups and links declared in
  reverse.
- **Cantons.** A member of a canton may write `lines`. If the canton band seat of stage 6 cannot
  hold the taller member, the row is refused by name (`canton-seat`).
- **`moveBeforeGrow`.** The rules above hold in both modes.

**The known problems of B, and the rule for each:**

| Problem | Rule |
|---|---|
| The row is wider than with option A | Accepted with the ruling. The floor is `n (a + S + c)` (3.6); `WIDTH_BUDGET_UNMET` reports a budget below it (Q9). |
| The picture slants, and reads in x | Accepted with the ruling. The fill is 3.2; `auto` adds no line that does not pay (OQ1). |
| The pair gains little side by side | Section 6: placed, not declined; the gain is stated; OQ3. |
| No straight way for an overlay link with the option off | The decline `overlay-option-off` (Section 5, OQ2). |
| A plain hub cannot stand over every stem | No hub is widened; the link takes a stepped part (Section 4). |
| The cluster must stay at the face end | 7c gives a member no seat; no rule sorts or centres its face again (`seat-set.ts:93`, `free-slots.ts:44`, `centre.ts:285-294`); the validator checks the end of each face and each stem (`lost-lines`). |
| The freeze reads a stagger row by centres, and mixed widths can turn two centres round | A wrapped row is read line by line (Section 7). |
| A grown body or a label cut closes a stem corridor | The rules above for 7c and `insertRoomAt`. |

## Section 10: Failure and diagnostics

No wrap is dropped in silence (R6).

| When | Code | Severity | Result |
|---|---|---|---|
| parse | `LINES_SHAPE`, `LINES_FLANK`, `LINES_GROUP`, `INVALID_TYPE` | error | no layout |
| stage 1, a rule keeps the row on one line | `ROW_WRAP_DECLINED`, with the reason | warning | one line, no stagger, no further run |
| stage 5 to 7f, the placed wrap cannot stand | `ROW_WRAP_REFUSED`, with the refusal | warning | the next attempt has the row on one line |
| `auto` with no budget | `ROW_WRAP_NO_BUDGET` | info | one line |
| the budget is not met | `WIDTH_BUDGET_UNMET` (today's code) | warning | the narrowest result |
| an overlay link of a wrapped row is published bent | `ROW_WRAP_CHORD_BENT` | info | today's path |

Reasons of `ROW_WRAP_DECLINED`, decided in stage 1 from the document and the resolved links, in
this order; the first that holds is the reason:

| Reason | The rule |
|---|---|
| `ranks` | The group has two or more ranks, or a child group. |
| `one-unit` | Fewer than two wrap units. |
| `link-inside` | A routed link joins two units of the row (ruling N4). |
| `end-face` | A drawn routed end of a member has an authored `side` that is not the horizontal face toward its far node (ruling N3). |
| `same-tier-link` | A drawn routed end of a member goes to a node of its own tier outside the row, or to a flank of its group. Such an end has no facing face (astra finding 19). |
| `shared-port` | A port of a member carries two or more drawn routed ends out of the row (astra finding 2). One port has one stem. |
| `bundle` | A bundle has an end on a member and its other end outside that member's unit. The member pitch and 7e were not read for a stem (carbon F-11). |
| `overlay-option-off` | Section 5. |

Refusals of `ROW_WRAP_REFUSED`: `far-face`, `stem-blocked`, `bar-slot`, `bands` (Section 4),
`canton-seat`, and `lost-lines` (the validator found the lines, a cluster or a stem corridor
changed after stage 5).

A declined or refused authored key is a warning and a drawing, not an error (ruling Q5).

Counters for ticket 08: wrapped rows, lines, far-line ends, bent overlay links of wrapped rows.

## Section 11: Width

72 nodes of 110 x 50 px, anonymous ports, one way. The envelope of the bodies in px; the group box
adds 40. **Computed** from Section 2 by the formulas of 3.6 (`/tmp/field12/q2/gen.py`). No number
is measured on a run. Ticket 21 computes the tables again from the code as a unit test.

| 72 nodes, 110 px | 1 line | 2 lines | 4 lines | 6 lines | 8 lines |
|---|---|---|---|---|---|
| routed, 4 uplinks | 9446 | 6088 | 5332 | 5080 | 4954 |
| routed, 1 uplink | 9446 | 4792 | 3388 | 2920 | 2686 |
| overlay under `overlayOverBodies: true` | 9446 | 4712 | 2346 | 1556 | 1162 |
| rejected option A, routed, 4 uplinks | 9446 | 6324 | 4884 | 4404 | 4164 |
| rejected option A, routed, 1 uplink | 9446 | 4902 | 2878 | 2202 | 1865 |

- The floor for 72 x 4 routed links is 72 x 63.5 = 4572 px. A budget of 1600 px is not reachable
  with drawn routed links. With overlay links under the option the row is 1556 px at 6 lines.
- B is 9 to 19 percent wider than the rejected option at 4 to 8 lines with four uplinks, and 18
  to 44 percent with one. The owner accepted that with the ruling.
- With named ports (24 px pills, `q = 15`, `a = 17.5`): 5604 px at 8 lines with four uplinks, and
  12 px more for each line gap.
- The slant: at 8 lines the last line stands 192 px right of the first with one uplink and 444 px
  with four. The group box has two empty corners.
- The sketches: 12 nodes on 3 lines, row width 646.5 px with one uplink and 742.5 px with two.
- The pair: Section 6.

## Section 12: Not verified by a run

Each ticket named here starts with the reading or the probe, and reports a conflict with this
spec before it builds.

| What | Read so far | Ticket that verifies first |
|---|---|---|
| 7d on a drop that passes a body of a nearer line | `bars.ts:54-124`, `364-400` | 25 |
| The gap plan with a tip deep inside the band; the height solve | `gap-plan.ts:1227-1247`; not `stemPlan`, not `gap-room.ts` | 27 |
| The 7c seat and what a hub is owed for a feed from a wrapped row | `centre.ts:385-432`, `992-1028`; not `seatOwes` | 27 |
| A routed remainder in a stem corridor that is exactly `2c` wide (the stem reach adds 0.25 px, `title-room.ts:21`) | not run | 27 |
| Stage 9 on a vertical that passes the row | `link-labels.ts:735-753` | 28 |
| 7e bundle geometry with a stem | not read | none in this split: bundles decline. A later ticket reads 7e first. |
| The 7f readers of `overlayPath` under the option | from carbon F-07 only | 24 |
| The callers of `insertRoomAt` | `bands.ts:1317-1353` | 23 |
| `stackBands` and the band checks with more than two lines | `stagger.ts:598-659` | 23 |
| The lift, the side rounds, the course rounds | `side-hints.ts:20-34`, `lift.ts:72-96`, `course-measure.ts:70-88` | 25 |
| The canton band seat of stage 6 | not read | 30 |
| The growth choice run and the wrap input | `pipeline/index.ts:50-70` | 29 |

`dev-0.5.0` at 4e70ae5f has the same `src` and `scripts` as `main` at 4dc6d6e2, so the line
numbers hold on both. A builder on a later base checks them.

## Section 13: The tickets

Each is one review step. Each keeps every sheet without the key on its layout hash; the gate
proves it. Tickets 21 to 29 of the first split are void. The order follows the field's need: the
lines of a row with no routed far-line end, then overlay chords over bodies, then straight drops
under a bar, then the rest. Ticket 13 (the pair) can start after ticket 23.

Until a ticket ships its case, a row of that case is declined by a named temporary reason
(`unbuilt-routed-end`, `unbuilt-overlay`, `unbuilt-both-ways`, `unbuilt-plain-hub`, `unbuilt-auto`,
`unbuilt-canton`); the ticket that ships the case removes the reason.

| # | Ticket | Scope | Accept (fixtures of `goldens/synthetic/`; each with a reversed-declaration twin) |
|---|---|---|---|
| 20 | **The key and the words** | Parser, errors, `schema.md`, `GLOSSARY.md`, `CONTEXT.md` (Section 1 and the vocabulary). | `a-lines-key-on-a-bar-is-an-error` (a table test of Section 1); zero changed rows. |
| 21 | **The wrap plan, a pure function** | `src/layout/row-wrap.ts`: the fill, the clusters, the rules of 3.4, the sweep, the lines, `W(L)`, the box, the `auto` choice. Input: unit boxes, obstacle extents, cluster ends, row gaps. No model write. | Unit tests: 3.2 with 6 units on 4 lines, 5 on 4, 3 on 4; the formulas of 3.6; the tables of Sections 6 and 11; random rows of mixed widths and ways keep every rule of 3.4 and the parallel pitch; a unit of two nodes. |
| 22 | **Stage 1: units, declines, the resolve input, the record** | `wrapUnits`; the declines of Section 10 that need no geometry; `ResolveOptions.wraps`; the rank cell keeps the key; `rowWraps` with `single` and `declined`; restore and `FIELD_CHECKS`. No row is placed yet. | `a-row-without-the-key-keeps-its-bytes` (also three existing goldens); `a-group-with-one-line-does-not-stagger`; `a-ranked-group-with-two-ranks-keeps-one-line`; `a-row-with-a-link-inside-keeps-one-line`; `a-row-of-one-unit-keeps-one-line`; a restore test: a missing entry, a forged decline. |
| 23 | **Stage 5 places a row with no routed drop** | Integer `N`. The placement at `sides-two.ts:1203`; `read/lines.ts` and the readers of Section 7; the freeze; `validateRowWraps`; `ROW_WRAP_REFUSED` and the retry; the rules of Section 9 for 7c and the label room cut; the lift and stagger exclusions. Rows of unlinked members only. First step: Section 12. | `a-row-of-unlinked-nodes-stands-in-three-lines`; `a-short-last-period-stands-at-the-start-of-its-lines`; `a-row-of-three-nodes-with-lines-four-stands-in-three-lines`; `a-wide-node-sets-the-pitch-of-its-period`; `a-label-room-cut-never-splits-a-wrapped-row`; restore tests: a swapped line, a moved unit, a changed record. Adversarial review. |
| 24 | **Overlay links** | Section 5: nothing reserved under the option; the decline with the option off; the bus decline; the 7f readers; the counter and `ROW_WRAP_CHORD_BENT`. First step: Section 12. | `an-overlay-link-over-bodies-reserves-nothing`; `a-wrapped-row-with-overlay-links-only` (no link goes to the router); `an-overlay-chord-that-is-bent-is-counted` (one with no foreign pill); `an-overlay-link-with-the-option-off-keeps-the-row-on-one-line`; `a-mesh-bus-on-a-wrapped-row-is-declined`; `a-declined-wrap-keeps-its-mesh-bus`. |
| 25 | **Routed drops under a bar, one way** | 3.3, 3.4, 3.9; the proof of Section 4; the validator rules for clusters and stems; the bar feed reader; `hintRefusal`, the course refusal, the lift scope; the declines `end-face`, `same-tier-link`, `shared-port`, `bundle`. First step: 7d (Section 12). | `a-far-line-node-under-a-bar-drops-straight`; `a-node-with-four-uplinks-keeps-its-ports-at-the-face-end` (one, two and four ends in one row); `a-wide-node-in-an-echelon-clears-every-stem`; `named-ports-widen-the-line-gap`; `two-ends-on-one-bar-port-refuse-the-row`; `a-port-of-a-wrapped-row-takes-no-side-hint`; `a-bundle-to-a-hub-keeps-the-row-on-one-line`; `a-stub-on-a-far-line-has-its-stem-corridor`; `an-authored-side-away-from-the-hub-keeps-one-line`. No link of them goes to the router; zero bends; zero crossings in the row. |
| 26 | **Links both ways** | 3.7: the down clusters; a bar above and a bar below. | `a-row-between-two-bars-drops-straight-both-ways`; `a-port-with-links-both-ways-keeps-the-row-on-one-line`. |
| 27 | **Plain hubs** | Section 4: no hub widened; the stepped part; the declined families and blocks; the hub face order. First step: Section 12 (three rows). | `a-far-line-node-under-a-plain-hub-takes-a-stepped-part` (the gap height by the formula); `a-wrapped-row-widens-no-hub` (both modes of `moveBeforeGrow`); `a-complete-block-into-a-wrapped-row-is-declined`; `a-hub-face-keeps-its-one-line-order`. |
| 28 | **Titles and link labels** | Section 9: the label support of a far-line link; the title on a strip that every stem crosses. First step: stage 9. | `a-title-stands-on-a-span-free-of-stems`; `a-title-with-no-free-span-takes-its-halo`; `a-label-of-a-far-line-link-stands-outside-the-row`. |
| 29 | **`lines: auto` and the budget** | Section 8 and 3.10 (with the ruling on OQ1). | `a-row-wraps-to-the-width-budget`; `a-sheet-inside-its-budget-is-not-wrapped`; `a-budget-below-the-floor-is-unmet`; `a-wrapped-row-with-no-budget-keeps-one-line`; `two-auto-rows-of-one-tier-share-the-allowance`; `two-tiers-each-take-their-own-allowance`; a worse second fit keeps the first; a budgeted `lines: 1` fan does not stagger. |
| 30 | **Cantons, the cost guard, the counters** | The wrapped member of a canton; the cost test of Section 16; the counters for ticket 08. First step: the canton band seat. | `a-wrapped-member-of-a-canton` and its sibling. |
| 31 | **The generator and the owner's renders** | `scripts/gen-fabric.mjs` gets `--bars`, `--lines` and `--overlay`. In `--mode ibgp` the row `leafs` is a canton member; in `--mode ebgp` each leaf is its own group, so only `hosts` is a row (`gen-fabric.mjs:47-56`, carbon F-13). Before and after pairs (`npm run gate:pairs`) for 4 x 24 and 4 x 72, routed and overlay with the option on. `pipeline.md` Stage 5; ADR-0028 "A row wraps into lines in echelon". | The owner reads the pairs. |

Order: 20, 21, 22, 23, 24, 25, then 26, 27 and 28 in any order, then 29, 30, 31. The field has its
overlay sheets after 24 and its bar sheets after 25.

Not in this split, each a later ticket with its own ruling: a bundle on a wrapped row; overlay
links with the option off (OQ2); the stacked pair (OQ3).

## Section 14: Rulings (owner, 2026-12-01)

| # | State | Ruling |
|---|---|---|
| Q1 | stands | The key is `lines: auto \| N`. |
| Q2 | **changed**, second ruling of 2026-12-01 | A far-line end keeps its facing face. Its link is one straight vertical through a reserved stem corridor. The lines stand in echelon; the ports stand at the end of the face. |
| Q3 | stands | Overlay links under `overlayOverBodies: true` are chords over bodies; nothing is reserved, and the row stands on shared columns. |
| Q4 | stands | `auto` with no `maxWidth`: one line and an info note. |
| Q5 | stands | A declined authored key is a warning and one line. |
| Q6 | stands | A chord family or a complete solid block into a wrapped row is declined whole. |
| Q7 | **falls away** | The fill is by periods. Only the last period may be short, and it stands at the start of its lines. No line is centred. |
| Q8 | stands | The unit is a node (later a pair) in one row group. No wrap of the groups of a tier in 0.5.0. |
| Q9 | stands, new floor | The width floor is accepted: `n (a + S + c)`. `WIDTH_BUDGET_UNMET` reports it. |
| Q10 | stands | `lines: 1` is allowed and keeps the group off the stagger. |
| Q11 | **changed** | The stagger is unchanged: its record, its rules and its bytes. The row wrap is a second record behind one reader. Every line of a wrap is straight. |
| N1 | **falls away** | No node of a wrapped row changes its size. There is no height cap. |
| N2 | **falls away** | No two links cross inside a wrapped row, with a pair or without. Nothing is counted. |
| N3 | **changed** | An authored `side` on a drawn end of a member that is not the horizontal face toward its far node declines the row (`end-face`). No side hint is honoured on a port of a member, or on the far port of a far-line end. |
| N4 | stands | Every routed link between two units of the row declines the row (`link-inside`). A peer link is modelled as a pair (ticket 13). |

**Rejected: option A**, the first ruling of Q2 (a lateral face, one bend, a wrap corridor between
shared columns). Two reviews found 13 blockers and 22 major findings in it. Most came from two of
its properties: ports change their face after sizing, and a new course runs inside the row that
stages 7a, 7c, 7d, 7f and 8, the validators, G5 and restore do not know. It also bends every
far-line link, grows nodes, and gives the lines different faces. Its advantage is width (Section
11) and the pair (Section 6). Under B, 6 of the 13 blockers do not arise and 6 are smaller.

Also rejected, as before: the top face with a jog in the line gap (two bends, link rows in every
line gap); `wrap: N` and `rowMax: K` as the key; a tier wrap in 0.5.0.

Papers, outside the repository: the reviews `/tmp/field12/spec-review-astra.md` and
`/tmp/field12/spec-review-carbon.md`; the memo `/tmp/field12/q2/memo.md`, which marks every
finding for B. The text of option A is this file at commit 4e70ae5f.

## Section 15: Owner questions

| # | Question | Recommendation | The other choices |
|---|---|---|---|
| OQ1 | **`auto` when no line count fits.** Under B the row gets narrower with every line, down to one period that holds the whole row. "The least width" would give a staircase of `n` lines. | **A line must pay for itself:** when no `L` fits, take the least `L` at which one more line saves less width than it adds height. For 72 nodes that is 6 lines with four uplinks and 9 with one. No constant. | A fixed cap (8 lines): simple, but a number with no measure behind it. One line when nothing fits: the author who sets a low budget gets no wrap at all. |
| OQ2 | **Overlay links with `overlayOverBodies` off.** | **Decline the row** (`overlay-option-off`). The author sets the option, or draws the links routed. | A reserved stem and a chord from the row edge: one bend, a new overlay course (the findings astra 14 and carbon F-07 return), and a row up to 1.9 times as wide as option A's. Worth a ticket only if the field has such sheets. |
| OQ3 | **The pair with routed uplinks.** Side by side, a pair row gains 18 to 35 percent (Section 6). The field's leaf pairs are this case if their uplinks are routed. | **Side by side in 0.5.0**, and ask the field which layer its uplinks use. With overlay uplinks under the option there is nothing to solve. | The stacked pair: the widths of single nodes, the peer link one short vertical; a new picture of a pair, a change of ticket 13, and no room for a peer bundle at four uplinks. Needs a sketch and a ruling first. Or decline a pair row: no gain at all, and a special case. |
| OQ4 | **Two parallel uplinks to one hub** are a bundle, and a bundle declines the row. A leaf with a LAG to each spine is that case. | **Decline in 0.5.0**; one later ticket that reads 7e first and gives a bundle its stems at the member pitch. | Build it now: 7e was not read, and the ticket split grows by one unread stage before the field has its first rows. |

## Section 16: The cost

The field's concern: more lines must not cost more time.

- **What grows with the line count:** the sweep, `O(n^2)` rule tests for `n` units at worst; the
  `auto` choice, `n` sweeps; one clearance test for each far-line stem in the proof and in the
  validator. All inside one stage 5 and one validator pass.
- **What must not grow:** placement runs (an integer adds none unless refused; `auto` adds two at
  most); tiers, bands and regions (a wrapped row is one group in one sub-tier); the ELK graph;
  the lanes of 7a; the links sent to the router (a bar drop is built by 7d, a part by the gap
  plan); side-round and stagger trials (the row is no candidate).
- **The acceptance test** (ticket 30): one generated sheet at 2 lines and at 6 lines, the same
  topology. Equal counts of fit trials, placement starts, ELK runs, router connectors and
  batches, and wrap refusals (`attempt-counters.ts`; astra finding 21). The wall time is recorded
  as a benchmark beside them, not asserted.

The cost of a sheet with 400 overlay links and nodes of 24 to 46 ports is ticket 09's question.
The wrap removes only the cost of the holder tiers.
