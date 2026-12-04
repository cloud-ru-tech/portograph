# Row wrap (design)

Status: revised 2026-12-01 (field-2026-12 ticket 10). The owner ruled Q2 twice on that day; the
second ruling is option B: a far-line end keeps its facing face, and its link is one straight
vertical. This revision carries the second review of the B spec (Appendix A) and four more owner
rulings (Section 14, R1 to R4). The first design (lateral faces, corridors) is not in this text;
Section 14 says why it was rejected and where it is.

No code yet, apart from the parser key (ticket 20, in work). Section 13 lists the tickets (20 to
32). Tickets 21 to 24 leave no decision to the builder. Tickets 25 and later keep open points; each
open point names the ticket that owns it and what that ticket measures first.

Code references are to `main` at 4dc6d6e2 (the same source as `dev-0.5.0` at 4e70ae5f). The lines
were read. One thing was run: a sheet of three nodes for Appendix A, finding 2. The targeted
re-check of this spec and what it changed are in Appendix B. Every width in this
spec is computed, not measured (Section 11).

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
right of the line before it: an echelon. The routed ports of every node stand at the right end of
its top face. A link from a far line runs straight up, past the right edges of the nearer lines.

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

A row with no routed link out of it has no shift: the units of a period share their left edge, and
the row is a block of columns (ruling Q3).

Sketches to scale, with one and with two uplinks for each node, are in `/tmp/field12/q2/`
(`b-straight-1up.png`, `b-straight-2up.png`, `index.html`; `a-lateral-*.png` show the rejected
option). They are hand-made mock geometry on the constants of Section 2, not pipeline output, and
they stand outside the repository. Ticket 31 makes the real renders. The sketches and the memo
call the shift "step" and the stem corridor "channel". The numbers of this revision come from
`/tmp/field12/rev2/plan.py`, a reference of the rules of Section 3, also outside the repository.

## Vocabulary (to be added to `GLOSSARY.md` and `CONTEXT.md` by ticket 20)

`channel` belongs to a bundle (`GLOSSARY.md:183`, `238`) and `step` to the line step of a stagger
(`StaggerRow.step`), so this spec uses neither. `seat` is the 7c decision (`CONTEXT.md:60`); stage
5 here **places** the lines.

| Term | Definition |
|---|---|
| **row wrap** | A reserved arrangement of one row in two or more lines. The author asks for it; stage 5 reserves it. _Avoid_: stagger (two lines, alternate members, chosen by stage 5 or the budget), fan wrap, grid. |
| **line** | One level of the nodes of a wrapped or staggered row. Line 1 is the top line. |
| **wrap unit** | The smallest thing the fill does not split: one node, or one duo (ticket 13). |
| **period** | `L` consecutive wrap units of the row order, one on each line. The last period may be short. |
| **shift** | The distance in x from a unit to the next unit of its period. |
| **cluster** | The ports of one face of a member that carry a routed end out of the row, from the first to the last. The up cluster stands on the top face; the down cluster on the bottom face. |
| **held face** | A top or bottom face of a member that has a cluster. Stage 5 stands its ports at the face end; no later rule orders, slots or centres it again. |
| **far-line end** | A routed link end on a member that has one or more lines of its row between it and the tier its link goes to. |
| **facing end** | A routed link end with no such line: an end up from line 1, an end down from the last line. |
| **far-line stem** | The vertical of a far-line end from its port to the edge of the group box. It is the first part of the link's one vertical. |
| **stem corridor** | The reserved strip that holds the far-line stems of one cluster: from the cluster to the box edge, the span of the cluster plus one clearance on each side. |
| **line gap** | The reserved space between two lines of one row. No link runs along it. |
| **wrap request** | What resolve says about one keyed group for one placement run: one line (with why), declined, refused, or to be wrapped in `L` lines. |
| **placed wrap** | What stage 5 records for a wrap request that is to be wrapped: the units in row order, their offsets and the lines. |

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
| `auto` | The fewest lines whose row fits the width budget (`layout.maxWidth`); when no count fits, the selector of 3.10. With no budget the row keeps one line, with the info note `ROW_WRAP_NO_BUDGET`. |
| decoded YAML number `N`, a safe integer of 2 or more | Exactly `min(n, N)` lines, where `n` is the number of wrap units. The budget does not change `N`; an unmet budget is reported as today. |
| `1` | One line. The row is also no stagger candidate and no column candidate. |

Rules of the key:

| The group | Result |
|---|---|
| a tier group with no `shape`, with `shape: ranked` or with `shape: row` | allowed |
| `shape: bar` or `shape: grid` | error `LINES_SHAPE` |
| `shape: ring` or `shape: free` | `UNSUPPORTED_SHAPE`, as today; no second error |
| a flank (`align`) | error `LINES_FLANK` |
| a canton, or a child group (`parent`) | error `LINES_GROUP` |
| a member of a canton | allowed (Section 9) |
| a value other than `auto` or a decoded YAML number that is a positive safe integer | error `INVALID_TYPE` |

- The key is stored as `NormalisedDocument.groups[id].lines`. The group key list is
  `src/parse/index.ts:60`.
- The key applies when the group stands as one row: one rank cell, no child group. Else the row is
  declined (`ranks`, Section 10); that is no parse error.
- A group that writes `lines` is authored: stage 5 chooses no stagger and no column for it, and the
  group lift does not move it, in every state of its wrap request.
- `layout.autoArrange: false` does not switch the key off.
- The unit of the wrap is a node (later a duo) of one row group. The groups of a tier do not wrap.

**The order of the decisions** (stage 1; the first that holds is the state of the wrap request,
and no later one is read or reported):

1. `lines: 1`: one line. No note.
2. `lines: auto` and the command has no width budget (the budget bit of `wrapInput`, Section 7):
   one line, `ROW_WRAP_NO_BUDGET`.
3. A decline of Section 10, in the order of that table. A group with no node or one node is the
   decline `one-unit`.
4. A temporary decline of Section 13 (a case no shipped ticket builds yet).
5. The command's input refuses the group (Section 7): one line, `ROW_WRAP_REFUSED`.
6. The command's input says the retries are spent (Section 7): one line, `ROW_WRAP_REFUSED`.
7. Else the row is to be wrapped in `L = min(n, N)` lines. (`auto`: ticket 29.)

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
3. The meaning of an integer is exact: `min(n, N)` lines. This is stage 5; the parser reads
   nothing of it.
4. The words for `GLOSSARY.md` and `CONTEXT.md` change. Out: wrap column, wrap corridor, wrap
   track, wrap face, wrap course, and the new sense of mouth and side run. In: period, shift,
   cluster, held face, far-line stem, stem corridor, wrap request, placed wrap. Kept: row wrap,
   line, wrap unit, line gap, facing end, far-line end (with the definition above).
5. The row "row wrap" of the table above, for `docs/design/schema.md`: the order and the last
   column.
6. `shape: ranked` written out is allowed, as the default is; `ring` and `free` give no second
   error. The table above is the whole acceptance table.
7. Ticket 20 ships the key before any stage reads it. Until ticket 22 the key changes no layout:
   `schema.md` says so in one sentence ("accepted; no effect before 0.5.0"), and ticket 22 removes
   the sentence.

## Section 2: Constants

Every number of this spec is computed from these. Ports are anonymous and strokes are the default
unless a line says otherwise.

| Constant | Value | Source |
|---|---|---|
| Stroke of a link and of a node | 1.5 px; a link with `weight: k` is `1.5 k` px | `src/theme/geometry.ts:5-13`; `strokeWidth`, `src/resolve/index.ts:56-61` |
| G6, a routed segment to a foreign body | 10 px **visible**: centre distance `10 + (s + node stroke) / 2` | `src/score/gates.ts:279-289` |
| G6, two parallel routed runs | 10 px **visible**: centre distance `10 + (s + t) / 2` | `parallelClearance`, `gates.ts:161-193`; `runClearance`, `src/score/sheaf.ts:43-44` |
| G6, two members of one bundle | 16 px visible: centre distance `16 + (s + t) / 2` | `gates.ts:190`; `MEMBER_GAP`, `src/layout/bundle-geometry.ts:20` |
| `c`: the hull reach of a body | `10 + (node stroke + widest routed stroke of the sheet) / 2` = 11.5 px | `nodeObstacleReach`, `src/layout/bands.ts:206-209` |
| Hull reach of a routed pill | `(widest routed stroke + pill stroke) / 2` beyond the pill edge: 1.25 px by default, 2 px for a 3 px link and a 1 px pill stroke | `obstacleX`, `stagger.ts:43-49`; `src/route/obstacles.ts:51-57` |
| Stem minimum | 15 px | `src/route/validate.ts:391`; `gates.ts:414`; `src/layout/title-room.ts:17` |
| `q`: face pitch, anonymous / named | 12 / 15 px; no rule reads a stroke | `portPitch`, `src/geometry/index.ts:46-53`; pill 24 x 11 px, `src/text/index.ts:87-90` |
| Face pitch of a face with a bundle member | `16 + widest member stroke` = 17.5 px, for every port of the face | `src/layout/sides-two.ts:1104-1113` |
| `a`: end inset of a face (padding 10 + pitch / 2) | 16 / 17.5 px; 18.75 px at the bundle pitch; more at a reserved corner | `portEndInsets`, `src/layout/port-insets.ts:41-51` |
| Least slot gap of a bar face | 12 px | `src/layout/bars.ts:112` |
| Pill reach out of a face | 12 px (24 px pill) | pill width / 2, `geometry/index.ts:34-43` |
| Node gap: row gap floor, line gap floor and column gap | 20 + 1.5 = 21.5 px | `nodeGap`, `src/layout/skeleton-graph.ts:8,25-28` |
| Group padding | 20 px | `src/layout/group-padding.ts:6` |
| Overlay clearance / overlay track pitch | 7.75 / 5.5 px | `src/theme/geometry.ts:65,71` |

A builder reads each value through its function, never as a number: the hull of a member through
`obstacleX` (`stagger.ts:44-50`, to be exported), the pitch through `neighbourPitch`
(`src/layout/pair-pitch.ts`), the inset through `portEndInsets`, the row gap through `rowGap`
(`src/layout/sides-two.ts:684`), the group box through `contentBox`
(`src/layout/regions.ts:114-118`).

## Section 3: The geometry

Section 3 is the contract of ticket 21, a pure function. It reads no model. Stage 5 (ticket 23)
measures its input and installs its output.

**3.1 The input of the plan.** For each wrap unit, in the row order of stage 4 (`rowOrder`):

- the width and the height of its box, and its baseline top (3.8);
- the stroke of the body (default 1.5 px), and each routed pill's rectangle relative to the box and its
  stroke, for clearance at a finite stem end;
- its hull: `lo` and `hi`, the offsets of `obstacleX` from the left edge of the box: the body with
  `c`, each routed pill with `(widest routed stroke + pill stroke) / 2` (1.25 px by default). A
  pill of a lateral face reaches beyond the body, so `lo` can be less than `-c` and `hi` more than
  `w + c`;
- its up cluster and its down cluster: for each cluster port, the anchor offsets from the left
  and top of the unit and the stroke of its link. A single-node unit gets the local y from its face.
  A unit with two members gives the actual local y of each anchor. A unit can have neither, one
  or both clusters;
- the top reach and the bottom reach of its pills (for the line gap).

And for the row: the line count `L`; the node gap of each pair of units (`nodeGap`); the row gap
of each two units that are neighbours on one line (`rowGap`, see 3.6).

The plan gives: the line and the period of each unit, the left edge of each unit, the translation
of each line and the installed top of each unit (3.8), the envelope of the boxes, and a refusal by
name when a face or a unit cannot hold its own stems (3.4, 3.5). Use `contentBox` on the installed
nodes for the group box (3.6).

**3.2 The ends and their way.** Stage 1 puts every link end on a member of a keyed row into one
class, from the resolved attachments before a mesh bus rewrites them (Section 7):

| Class | The link |
|---|---|
| inside a unit | both ends on nodes of one wrap unit (a duo link, ticket 13) |
| between units | the ends on two units of the row |
| level | the far node stands in the row's own sub-tier outside the row, or in a flank of the row |
| up / down | the far node stands in a sub-tier above / below, after the rank expansion and the group lifts |

The layer of a link is its resolved layer (`link.layer`, `src/resolve/index.ts:131-139`). A stub
resolves to a routed link there, and a member of a group-link keeps the layer of its class; each
counts as the end it resolves to. Whether
the router removes a link later is not known at stage 1 and is not read: `drawn`
(`src/route/plan.ts:137`) is no input of the wrap. A routed up or down end is a routed drop: it
joins the cluster of its face. An overlay end joins no cluster and reserves nothing (Section 5).

**3.3 The fill.** With `n` units and the key `N`: `L = min(n, N)` lines. Unit `i` (from 1) stands
on line `((i - 1) mod L) + 1`, in period `ceil(i / L)`. Every line holds a unit. Only the last
period may be short; its units stand on lines 1 to `m`. A break falls only between two wrap units.
The fill starts with the row order of stage 4. A free overlay wrap can reserve a different
assignment to the same slots (Section 5). Left edges are nondecreasing within each period and line. A later period may start left of the last unit of the preceding period.
The plan is not called for `n < 2` or `L < 2` (Section 1, the order of the decisions).

| Units, key | Lines of the units |
|---|---|
| 6 units, `lines: 4` | 1, 2, 3, 4, 1, 2 |
| 5 units, `lines: 4` | 1, 2, 3, 4, 1 |
| 3 units, `lines: 4` | 1, 2, 3 (`L = 3`) |

**3.4 The held face and its cluster.** Stage 5 stands the ports of each held face again, after
the slots of `orderFace` and before the hulls are read:

- the run of **all** ports of a held **top** face moves as one, so that its last port stands
  `portEndInsets(node, 'top').high` from the right edge;
- the run of all ports of a held **bottom** face moves as one, so that its first port stands
  `portEndInsets(node, 'bottom').low` from the left edge.

The order (`engineOrder`) and every neighbour pitch stay, so the move is a translation and the
face holds the run as before (`portSideCapacity`). A face with no cluster is not moved: its ports
keep the slots of `orderFace`. So a row of overlay links only, or of unlinked nodes, has the faces
it has on one line. Every member with a cluster follows the rule, also on line 1 and also with no
far-line end, so all nodes of the row look alike. After the move stage 5 rebuilds the pills from
the anchors (`rebuildNodeGeometry(..., 'current')`), then reads the hulls.

The cluster of a face runs from its first to its last port with a routed end out of the row:
`xu1 .. xu2` on the top face, `xd1 .. xd2` on the bottom face. These are the actual anchors. An
overlay port or an unused port that stands beyond the cluster is part of the run and not of the
cluster, so the distance of the cluster from the face end is the inset plus those slots. For `k`
cluster ports at the pitch `q` with nothing between them the span is `S = (k - 1) q`.

**The face must hold its own cluster.** Two stems of one cluster run side by side from the face to
the box edge. For every two ports `i`, `j` of one cluster the plan requires

`|x(i) - x(j)| >= 10 + (s(i) + s(j)) / 2`.

With default strokes that is 11.5 px. Since ticket 33, sizing reads the link strokes before
stage 5 seats the final faces. Two links of `weight: 2` on anonymous ports have a 13 px pitch
on one line and on a wrapped row. The wrap adds no pitch and changes no node size (ruling N1).
A staged 12 px face refuses the row with `face-pitch` and names the node, face and both links.
Two members of one bundle are ticket 32.

**3.5 The pair rules.** Take two units `i` before `j` in the row order. `left`, `right` are the
edges of the box; `lo(u)`, `hi(u)` the hull; `xu1(u) .. xu2(u)`, `xd1(u) .. xd2(u)` the clusters,
all in row coordinates.

| Relation of `i` and `j` | Rule |
|---|---|
| on one line, and neighbours on it | `left(j) >= right(i) + rowGap(i, j)` |
| `j` on a lower line | **Stems:** the up stems of `j` pass `i`: `xu1(j) >= hi(i)`. The down stems of `i` pass `j`: `lo(j) >= xd2(i)`. **When neither binds** (`j` has no up cluster and `i` has no down cluster): in one period `left(j) >= left(i)`; in different periods `left(j) >= right(i) + nodeGap(i, j)`. |
| `j` on a higher line (always a later period) | **Stems:** the up stems of `i` pass `j`: `lo(j) >= xu2(i)`. The down stems of `j` pass `i`: `xd1(j) >= hi(i)`. **When neither binds:** `left(j) >= right(i) + nodeGap(i, j)`. |
| in one period, always | `left(j) >= left(i)`: no unit stands left of a unit before it in its period |
| every pair of finite stems | Apply the finite stem distance below, including pairs of one unit. For distinct units the stem of `i` stands to the left when the distance needs more room in x. |
| every finite stem and obstacle rectangle of another unit | Apply the finite obstacle distance below. The earlier unit's stem or rectangle takes the left side when the distance needs more room in x. |

The rule "when neither binds" is the **column rule**. Where a stem passes between two units, the
stem rule sets their distance and the later unit may stand partly over or under the earlier one.
Where no stem passes, the later period stands wholly right of the earlier unit, a node gap away.
A row with no cluster therefore stands on shared columns (ruling Q3), and a row of equal units
with clusters stands in echelon. Nothing in the rules asks which of the two the row is.

**Finite stem distance.** Use the installed tops from 3.8 and each anchor's local y. Each stem
starts at its anchor and extends to the row box edge on its side. A pair needs the G6 centre distance
`10 + (s + t) / 2` for link strokes `s` and `t`. Two up stems share a y range, as do two down
stems. For opposite stems, their anchor heights determine the vertical gap. Baseline offsets
can make opposite stems of the same line overlap. Disjoint ranges still need clearance when
their endpoints stand close, as in `parallelClearance` (`src/score/gates.ts`). A pair within a unit
keeps its distance under a translation. Check all such pairs before the sweep and refuse an
insufficient distance. Use `face-pitch` for one face and `stem-pair` for opposite faces.

**Finite obstacle distance.** The passing rules above keep the other line's hull clear. Measure
against every body and routed pill rectangle of another unit. The centre distance to a body
must reach `10 + (s + body stroke) / 2`. To a routed pill it must reach `(s + pill stroke) / 2`.
Use the finite segment, including the distance from its anchor to a rectangle behind it.

For either finite distance, let `d` be the gap between the y ranges and `c` the required centre
distance. If the ranges meet, reserve `c` in x. If the vertical gap alone satisfies the distance,
the pair needs no room in x. Otherwise project `sqrt(c² - d²)` onto the quarter-pixel grid. Test
the lower grid value and advance one quarter pixel if it fails. The plan compares the visible
distance to the required visible clearance less `EPS`, as G6 does. It subtracts the half
strokes from the measured centre distance before it compares.

After each period gets an origin, check all its affected pairs from the installed coordinates.
This includes pairs that moved together because translation can change their floating-point
distance. If the check fails, advance the origin by a quarter pixel and round outward by one
representable step. Try up to four advances because a later origin can repeat the residue.
If all four fail, return the pair's refusal. A stem pair gives `face-pitch` or `stem-pair`.
A stem beside a foreign rectangle gives `stem-blocked`.
With default strokes the body rule gives more (27.5 px against 11.5).
Three leaves of 110 px with one uplink of `weight: 24` each (36 px) on
three lines stand at 0, 46, 92. The body rule alone gives 0, 44.75, 89.5, and two stems 8.75 px apart.

**3.6 The sweep and the box.** Two levels, one pass in row order.

1. **Inside a period.** The first unit has the offset 0. Each next unit takes the least offset
   that keeps the rules of 3.5 against every unit before it in the period.
2. **The period.** The whole period moves as one block to the least x that keeps the rules of 3.5
   between each of its units and every unit of every period before it. The first period stands at
   x 0.

The origin of a period is therefore one number, and it is defined once: the least x of step 2. For
a row with no cluster it is the greatest right edge of **all** units of the periods before it,
plus the node gap (or the row gap of two neighbours of a line, when that is more), also when the
period is the short last one.

The **envelope** is the union of all the boxes as placed: its width is the greatest right edge
less 0. It is not the right edge of the last unit: a full period before a short last period can
reach further right. The **group box** is `contentBox` on the installed nodes: the envelope, the
group insets and the title floor (`regions.ts:91-118`). `fitRegionGroup` fits the group to it.
Every width that the wrap compares with a budget or an allowance is the width of this box.

The row gap of two neighbours on one line is `rowGap(model, i, j)`. It reads the y of both nodes
and the far anchors of their lateral ports (`sides-two.ts:704-721`). So stage 5 writes the y of
every line first (3.8), then reads the row gaps, then calls the plan. It reads them with
`labelDetours = false`, as every reader before the freeze does (`sides-two.ts:684`).

No theorem says that more lines give less width. Three examples with mixed widths, all unlinked
units with the gap 21.5 px, each a test of ticket 21:

| Units (widths), key | Left edges | Envelope |
|---|---|---|
| 100, 400, 100, `lines: 2` | 0, 0, 421.5 | 521.5 |
| 100, 100, 400, 400, 100, 100, `lines: 2` | 0, 0, 121.5, 121.5, 543, 543 | 643 |
| the same six, `lines: 3` | 0, 0, 0, 421.5, 421.5, 421.5 | 821.5 |

And one echelon with a wide unit (each unit one up end, 16 px from its right edge; widths 110,
110, 300, 110, 110, 110; `lines: 3`): left edges 0, 27.5, 27.5, 323, 350.5, 378; envelope 488.
The wide unit stands under the unit before it, and its stem at x 311.5 clears both.

**3.7 Equal units.** For units of the width `w`, each with the same clusters. `aT` is the distance
of the last up port from the right edge, `aB` that of the first down port from the left edge, `S`
the span of a cluster.

- `shift = max(aT + S_up + c, aB + S_down + c)`, over the clusters the units have. One way, with
  `a = aT`: `shift = a + S + c`, 27.5 px for one end and 63.5 px for four.
- `period = max((L - 1) shift + w + c - a*, w + rowGap)`, where `a*` is the smaller of `aT` and
  `aB` over the clusters the units have.
- the envelope, with `K = ceil(n / L)` periods and `m` units in the last one:
  `W = (K - 1) period + (L - 1) shift + w` when the last period is full or `K = 1` (then `L = n`);
  with a short last period
  `W = max((K - 1) period + (m - 1) shift + w, (K - 2) period + (L - 1) shift + w)`.
- when a stem past a body sets both the shift and the period (the rules of the first three rows
  of 3.5),
  `W = w + (n - 1) shift + (K - 1)(w - a* + c - shift)`. `L` enters only through `K`: two line
  counts with the same number of periods give the same width.
- **One period is the least width only under conditions:** the hull is the body with `c` (no
  lateral pill reaches further), and `w - a* + c - shift >= 0`. Then the least width is
  `w + (n - 1) shift`. Where the coefficient is negative, fewer lines are narrower. Example: four
  units of 130 px with seven named top ports at the pitch 15 and one routed end on the leftmost
  port (22.5 px from the left edge, so `aT = 107.5` and `shift = 119`): two lines give 0, 119, 153,
  272 and the envelope 402; one period gives 487. So no code leaves out a line count by this
  formula, and no budget is called unmet from it: the selector reads the plan's box for every
  count (3.10), and `WIDTH_BUDGET_UNMET` reads the published width.
- the stems of two units (3.5) add `shift >= S + 10 + s` for the stroke `s`. With one end that
  binds only when `s` is more than `2a + 1.5` (33.5 px at `a = 16`); the numbers of this section
  are for default strokes.

Two lines give `period = max(w + S + 2c, w + rowGap)`: 133 px with one end, 169 px with four. Four
units of 110 px on two lines stand at 0, 27.5, 133, 160.5 with one end and at 0, 63.5, 169, 232.5
with four. This is not the pitch of today's stagger, which measures centres
(`stagger.ts:105-139`); the two share no code.

Both ways: the rules of 3.4 and 3.5 are point-symmetric. Up clusters stand top right, down
clusters bottom left. Four units of 110 px with two up ends and two down ends each stand at 0,
39.5, 145, 184.5 on two lines. Inside the row no two far-line stems of different units cross, and
each stem keeps the required clearance to other units.

**3.8 The lines in y.** The input is the baseline top `t(u)` of each unit (the y of its box on
one line, less the least y of the row) and its height `h(u)`. The units of a row need not share
their top at stage 5: stage 4 keeps the y that ELK gave (`src/layout/skeleton-geometry.ts:69-93`),
the repack of stage 5 keeps it (`sides-two.ts:1140-1151`), and only the rows stage levels a row
(`src/layout/rows.ts:39-51`). So:

- for line `l`: `b(l)` is the least `t(u)` of its units and `e(l)` the greatest `t(u) + h(u)`.
  The height of a filled line is the union height `e(l) - b(l)`, not the height of its tallest
  unit;
- the translation of a line: `T(1) = 0`, and `T(l + 1) = T(l) + e(l) + lineGap(l) - b(l + 1)`;
- the installed top of a unit of line `l` is `y(row) + T(l) + t(u)`. Every unit keeps its
  baseline offset, and a line moves as one;
- `lineGap(l)` is the largest `nodeGap` of the row, plus the greatest bottom pill reach of line
  `l`, plus the greatest top pill reach of line `l + 1`: 21.5 px with anonymous ports, 33.5 px
  with named top pills. This is the rule of the stagger's line step (`stagger.ts:132-138`, which
  reads the pill bounds and adds no half stroke).

One function, `wrapLinesY`, gives the translations and the installed tops. `wrapPlan` calls it
before the x sweep for the finite distance checks in 3.5. Stage 5 calls the same function first
because `rowGap` reads the y of both nodes
(`sides-two.ts:704-721`). Four bodies 40 px high on two lines: the baseline tops 0, 0, 20, 0 put
line 2 at 81.5; the baseline tops 0, 0, 0, 0 put it at 61.5. No node changes its size.

**3.9 The stem interval.** Each far-line end owns one interval: its link, its port, the x of the
port, and the y range from the port to the edge of the group box on the side it leaves by. The
stem corridor is that interval widened by the applicable clearance in 3.5.
The interval is an obligation on the **published** path, not only a strip at stage 5:

- the published path of the link covers the whole interval as one vertical run at that x, in the
  direction away from the port, with no turn inside it;
- no body, pill or label of another object, and no path of another link, stands in the corridor
  at less than its own G6 distance, on the final geometry.

Who proves it: ticket 25 for a bar drop, ticket 27 for a link to a plain hub (Section 4). A row of
ticket 23 or 24 has no far-line end and no interval.

**3.10 The line count for `auto` (the selector).** The selector is one pure function apart from
the plan: `chooseLines(boxes, allowance)`, where `boxes[L]` is the width and the height of the
group box at `L` lines, for `L = 1 .. n`, each computed by the plan. Its tests give it boxes as
numbers and call no geometry.

1. If one or more `L` have `width(L) <= allowance`: the least such `L`. All counts are read,
   because the width does not fall with every line.
2. Else, **a line must pay for itself** (ruling R1). Start at `L = 1`. While `L < n` and
   `width(L) - width(L + 1) > height(L + 1) - height(L)`, take `L + 1`. The result is the first
   `L` whose next line saves no more width than the height it adds.

Rule 2 looks one line ahead. With nondecreasing heights, it stops at a width **plateau** (3.7:
two counts with the same number of periods have the same width) or a rise (mixed widths).
When the next box is shorter, rule 2 can take it at a plateau. Four unlinked bodies of width
110 and heights 200, 40, 40, 200 produce group boxes of 544.5 x 240, 281.5 x 461.5,
281.5 x 363, and 150 x 584.5. With an allowance of 100 px, rule 2 takes three lines.
For 72 nodes of 110 x 50 px where no count fits:

| Row | Rule 2 gives | Box there | The least width + height |
|---|---|---|---|
| routed, 4 uplinks | 6 lines | 5120.5 x 447.5 | the same |
| routed, 1 uplink | 9 lines | 2648.5 x 662 | the same |
| overlay, shared columns | 9 lines (10 lines have the same 8 columns) | 1070.5 x 662 | 12 lines, 807.5 x 876.5 |

This is the ruled selector, stated as it is. The author who wants the later count writes it as an
integer. Owner question NQ1 (Section 15) asks whether the plateau should be looked over.

## Section 4: Bars, plain hubs, and the proof

This section is the contract of tickets 25 to 27. Its open points are listed at the end, each with
its owner.

**A bar.** 7d takes the wanted x of a bar slot from the member's port, but that is not the whole
rule. `desiredX` first takes the adjacent lane the link owns, then the mean of **all** links on
the bar port (`src/layout/bars.ts:59-68`). The slots of both faces of a bar are spread jointly to
the least gap of 12 px, idle ports included, and an authored order ranks above the wanted x
(`bars.ts:69-124`). 7d then installs the anchor, builds the path and rebuilds the drops; a body in
the way gives a warning and leaves the path (`bars.ts:337-349`, `434-469`). So "7d needs no change"
is true only for the plain case: one link on the bar port, the slot free at the stem's x, the bar
in the next band on that side. On a bar that serves a selected wrap, a wrapped slot loses
an exact wanted-x tie to an unwrapped slot. Stable port id breaks the remaining tie.
This does not change the authored order of the bar stack. The contract:

- A far-line end to a bar is accepted when, **after the last bar rebuild of the placement run**,
  the installed bar slot stands at the x of the stem interval, the bar port faces the row, the
  path is one vertical from the port to the bar, and the corridor is clear (3.9). Stage 5 predicts
  it with the slot producer of 7d (one shared function, R1); 7d checks it on what it installed. For a bundle member, the 7d check reads the installed drop hint; from 7e it checks the fixed path.
  A near-line drop must also keep its slot at the member port, without a jog. Only the far-line
  drop has a stem interval to cover.
- A straight drop may cross an intervening bar of the same bar group if it clears the bar's
  name using G3's stroke distance. The path keeps the `barCross` record. There is no router
  connector, even if the body hulls touch. A name hit refuses the row (`stem-blocked`) before
  the placement run publishes. The retry places it on one line.
- A slot pushed off its x by another face or by an idle or authored port refuses the row. A
  wrapped bundle gives `bundle-bent` if its slot cannot follow or if a neighbouring direct
  drop on the bar would need a jog. Other drop failures, including lanes and bypasses, give
  `bar-slot`.
- A link that 7d does not draw as a bar link (`barLink` leaves out a member of a group-link,
  `bars.ts:48-55`) has no bar proof: the row is declined at stage 1 (`group-link`).
- The centring feed of a bar into a wrapped row is skipped, as for a stagger row
  (`src/layout/read/feeds.ts:50`).

**A plain hub.** A wrapped row widens no hub.

- The wrap never calls `seatFeeds`, which widens an ordinary parent over its drops. Stage 5 does
  not move or size the hub. A feed with a wrapped end owes no seat or spread in 7c, in either
  growth mode. An unwrapped feed of the same hub keeps its usual rights.
- The far port of a far-line end keeps its slot in the lane turn and the far-end round. Stage 5
  stores the port id, its slot index and the face order before any trial order. A free face can
  take an order that keeps those slots. Restore reads the index in the prior order and checks
  the installed and proposed orders against it. G5 still reads
  the actual far anchors.
- A far-line end whose hub port does not stand over it takes a **stepped part** in the tier gap.
  The gap plan takes a top or bottom port as a tip (`src/layout/gap-plan.ts:1234-1237`), at
  `anchor.y +- stemPlan.depth`, which for a far line lies inside the band. That gives no promise
  of two bends: a small offset is a jogged drop, a cycle or a foreign shared run leaves a residual
  for the router, a Z has more turns (`gap-plan.ts:805-809`, `872-877`, `1333-1348`). Ticket 27
  accepts the row on the **installed** plan: the allowed shapes are the straight drop and the
  stepped part whose leg at the member covers the whole stem interval. A jogged drop refuses
  even if its jog stands outside the row. A Z, a residual, an owned transit lane or a part that
  needs a router connector also refuses the row by name (`stem-shape`). A foreign through-lane
  that makes the part residual refuses the row and names the lane's link. The wrap does not
  reserve room to detour around that lane.
  A refusal names the failed stage-4 row order, member line and terminal positions. The
  measurement binds them to the input and to the failed part, bundle pieces or measured owner
  box. A lane witness has to reach over that gap. A name witness reads the measured content
  of its owner and meets the stem in its tier. A missing part without a measured cause is not
  a refusal witness. The retry reader checks these facts without placing the failed row again.
- At the end of 7f the writer records the full path of each accepted plain-hub stem in
  `freeze.wrapGapPaths`, by link id. Publication checks the installed shape and the whole stem.
  The router gets no connector for that link. Restore checks the record and, where the link has
  a published path, its agreement with the record. The step keeps the installed gap row and
  clears the reserved normal at both ends. The bands reader checks the assigned part by link
  id, not just the y saved with the path. A plain bundle can seat its far block only within
  the hub's existing face room. 7e checks the settled slots before it builds the channel.
  A bent far-line bundle refuses by name (`bundle-bent`). Stage 5 can translate the whole row
  to keep a near-line bundle straight when all its bundle members agree on the shift and the
  row fits between its neighbours. It can also align ordinary drops and keep a compatible
  bar drop. The shift keeps the same clearances and moves no hub or other row.
- A direct family, a fan family and a complete solid block whose row is wrapped are declined
  whole, by name (ruling Q6). A single chord or span to an owned far-line end is no candidate
  either (`spanCandidate`, `src/layout/frame-paths.ts:165-170`; `span-measure.ts:65-69`).
- A complete fabric on plain hubs gets a tall gap, by the formula of `tier-gap-rows.md`. The bar
  is the shape for a hub that feeds a whole row.

**The proof at stage 5** (`proveWrap`, each refusal by name, R6). After the lines stand:

1. Each cluster holds its own stems (`face-pitch`, 3.4). The stems of both faces of each unit
   also hold their finite clearance (`stem-pair`, 3.5), using the actual anchors.
2. The far port of every far-line end stands on the horizontal face that looks at the row
   (`far-face`).
3. Every stem interval is clear on the stage-5 geometry: no foreign body, pill or group box
   (`stem-blocked`). Only routed pills are obstacles. `straightCorridorClear` (`src/layout/row-paths.ts:168-225`) is the reader; it
   leaves out group titles by design. A title on the row's own box is the title rule of Section 9,
   not a block.
4. The bar rule above, as a prediction (`bar-slot`).
5. The bands are valid after `stackBands` (`validateSkeletonBands`; `bands`).

The proof at stage 5 is a preflight. The obligation of 3.9 is checked again where the path exists:
7d for a bar drop, the gap plan and the publication check for a stepped part.

**Open points of this section:**

| Open point | Owner | First step of the owner: measure and report |
|---|---|---|
| The slot producer of 7d as a prediction at stage 5; bars of one bar group that a drop crosses (`barDrops.barCross`) | 25 | On `a-far-line-node-under-a-bar-drops-straight` with two and with four bars: the predicted and the installed x of every slot, and every `bar-slot` cause that occurs. |
| A stem between two hulls that touch (open width 0) | 25, 27 | A bar drop is a fixed path and needs no router channel. For a stepped part: whether the planned leg is fixed before a connector exists. Report the count of connectors of far-line links; the aim is 0. |
| The deep tip, the height solve, the shapes | 27 | A deep tip with an x offset of 0, of less than the nudging pitch, and of more; with a foreign lane and with a taller neighbour. Report the shape, whether the stem stayed straight to the box edge, and the connector count. |
| What a hub is owed for a feed from a wrapped row (`seatOwes`, `spreadPlans`, `spreadParent`, `src/layout/centre.ts:365-398`, `994-1015`, `1081-1152`) | 27 | A hub that feeds a wrapped row and an unwrapped row; a hub that may spread. Report every move and every growth of the hub and of a member. |
| The hub face order when a hub feeds two rows (G5 reads the far anchors of each pair of free ports, `src/layout/far-end-faults.ts:29-72`) | 27 | The same fixture: the G5 result, and whether the lane turn (`turn-order.ts:354-410`) or the far-end round (`far-end-order.ts:59-133`) offers a face order that moves a held port. |

## Section 5: Overlay links

| | The rule |
|---|---|
| `layout.overlayOverBodies: true` | Ruling Q3. An overlay end reserves nothing: no cluster, no shift, no stem interval. A row with no routed end out of it stands on shared columns (3.5). Each link is drawn by today's rule (`publishedOverlayPath`, `src/layout/overlay-paths.ts:598-604`): one straight segment when it meets bodies only. |
| the option off | Ruling R2. The row is **declined** (`overlay-option-off`) when it has an overlay link with one end on a member and the other end outside that member's unit. It stands on one line. The note names the option. |

Why a decline with the option off: a straight overlay segment may cross no body (`straightBetween`,
`overlay-paths.ts:508-530`). From a far line the link would fall to the derived detour at routing,
round the bodies of its own row: a discovery. A reserved stem with a chord from the box edge is a
new overlay course and a row up to 1.9 times as wide as the rejected option.

With the option on, these are the decisions (the contract of ticket 24):

- **Where the overlay ports stand.** On a face with no cluster they keep the slots of `orderFace`
  (3.4), so the inward-exit and ridden-face tests of an overlay link read what they read on one
  line. On a held face they move with the run.
- **The port trade of 7f is legal.** `nestOverlayPorts` exchanges the slots of two free overlay
  ports of one face and one pill size (`src/layout/overlay-nest.ts:37-41`, `125-142`). A port with
  a routed link is not free, so the trade moves no cluster port and no anchor of a held run leaves
  its slot. The placed wrap keeps the stage-5 seat of each port by ID (Section 7).
  A trade can replace a port at that seat index only with an equal-size free port.
- **The end seat of 7f is legal.** After the trade, `seatOverlayEnds`
  (`src/layout/overlay-seat.ts:39`; `placement-attempt.ts:442-445`) moves a free overlay port
  along its face and pushes free neighbours on. A port with a routed link is never free, the order
  of the face and the neighbour pitches stay, the last port stays inside the end insets
  (`overlay-seat.ts:23-31`), and the seat runs under its guard `holds`. So it moves no cluster
  port, and members of a wrap are not left out of it. Both the trade and the seat may change the
  live offset of a free overlay port. Restore checks its saved offset against the stage-5 face
  run in saved x order. It also checks the live insets and neighbour pitches.
- **A separated track uses existing 7f room.** A vertical middle run in the side padding
  of a placed wrap can ask for more padding after the other detours take their tracks.
  Stage 7f keeps that need with `trackRoomPadding`. The stage-8 reader uses only the
  padding the box holds. This is room for the track, not a reservation on either end.
  A horizontal middle run can take a free track in the existing interline gap. The
  separation also tries one pitch from the track it shares, so a run already part of a pitch
  away does not have to move a full pitch. It keeps both faces and does not grow the gap.
- **The row order.** The overlay pass of 7c orders the nodes of a row that has no routed link by
  their overlay partners and packs them again on one line (`orderNodes`,
  `src/layout/overlay-place.ts:492-519`). It returns at once for a placed wrap. The wrap keeps the
  slot order that stage 5 reserved. Every other writer of that file moves a whole group (`moveGroup`,
  `overlay-place.ts:426`, `629`, `664`), which is legal.
- **Canton heads and pill clearance.** At 7f a free head can move within its canton, between the
  same walls, to clear a fan that goes to a wrapped member. The head keeps its port slots and sides.
  The move must clear a crossing pair or a foreign pill contact without adding either or adding turns.
  A straight overlay on a sheet with a wrapped canton member tests both half strokes at a foreign
  pill. Its shape query includes that reach, also for the over-body branch.
- **No course and no side hint.** A link with an end on a member of a placed wrap is no candidate
  of the overlay-course round (the filter `eligible` in `src/layout/course-measure.ts`). The
  routed-course filter `refused` also excludes that link. It has a predicate test in ticket 24
  and needs a real-sheet test when ticket 25 places routed ends. Neither end of an overlay
  link to a selected wrap takes a side hint (`hintRefusal` in `src/layout/side-hints.ts`).
  Placement and restore refuse a course on either end of a selected wrap before using
  the course's faces. Early restore checks both the saved courses and the active course
  ledger against the resolved document. It also checks the stored hints and active side-face ledger.
- **An authored `side` on an overlay end is honoured**, as today. The decline `end-face` reads
  routed ends only (ruling N3).
- **An overlay link between two units of the row** is drawn like any other overlay link. Under the
  option it may pass over the bodies of its own row. Ruling N2 does not count it.
- **A mesh bus.** A mesh "row" of `detectMeshBuses` is a sub-tier, not a group (`rowOf`,
  `src/resolve/mesh-bus.ts:81`), and a clique may hold nodes of several groups of that sub-tier
  (`across-frames`, `mesh-bus.ts:219-222`). So the rule is on the clique. `detectMeshBuses` gets
  the layout groups whose wrap request says "wrap". A candidate clique is **excluded** when one of
  its members stands in one of those groups (the holders of its members, `holder`,
  `mesh-bus.ts:77-78`, meet the selected groups). An excluded clique is declined whole, with
  `MESH_BUS_DECLINED` and the new reason `wrapped-row`, at the place of the decline `shape`
  (`mesh-bus.ts:211-212`): before `busPorts` and `attach` (`mesh-bus.ts:215-222`, `527-546`), so no
  attachment and no anonymous port of a member changes. Collect the excluded links before
  choosing any bus. A clique that shares an excluded link declines as `wrapped-row-overlap`
  and names the protected links. The note does not say where the candidate's other links draw.
  A clique that does not use any excluded link can take the bus by
  today's precedence. `canBeBus` counts only cliques that can take the bus under both rules. So `mayCross`
  (`mesh-bus.ts:111-118`) takes a link to a node that stands only in an excluded clique as a
  foreign link, and a named bus port that carries such a link gives the near mesh the decline that
  exists, `shared-port`: no trunk will join the two, so the link is a foreign link on that port.
  A trunk joins only buses that exist. A row on one line (one line, declined or refused) keeps its
  bus.
- **Track separation.** A wrap with bundled or both-way drops reserves room at stage 5 for each vertical overlay run
  that stands in a gap between two bodies, so 7f never discovers it:
  - Between neighbours of a line, the gap holds both pill reaches, two overlay port clearances and
    one track pitch for each pair of opposing overlay exits (`trackRoomBetween`).
  - Between two units of different periods, each member overlay link from the right face of the
    earlier unit to the left face of the later unit reserves the same room (`memberTrackRooms`,
    the `trackRooms` input of `wrapPlan`), when the row has two or more member overlay links.
    A single member link shares a track with no other member run. The later unit then stands that far right of the earlier
    one. Each such run thus has a span of one pitch or more between its two cleared ends. Two
    spans that overlap can hold two runs one pitch apart, so each pair of these runs can separate.
    This holds for runs between units on different lines too.
  - Units of one period are not ordered left to right, and two units of one line with a unit
    between them have a body in that gap. Neither pair reserves a gap.

  The validator reads the same rooms. The 7f track-room pass separates the vertical runs within
  that room. It can move a run only inside its group and with its original clearance from the
  bodies and pills. It never makes a late cut through the wrapped row.
  A detour round a body is not reserved: a link between units of one period, a link whose faces
  point away from each other, and a run in the group padding or in the interline gap. Its track
  comes from the path derivation at 7f, and ticket 24's separator moves it. Other wraps rely
  on that separator without the extra room.
- **Overlays across a feeding bar.** After the routed bar proof, stage 5 checks approaches to
  other groups. It refuses an overlay beyond a bar that supplies a routed drop of the row.
  An overlay to a separate group on the bar's tier must approach beside the bar. Placement
  checks the span from anchor to anchor against the placed bar and the x positions its drops
  reserve. The member gaps have no room for turns and pill clearance across that span.
  The refusal `overlay-beyond-bar` names the links and bars. The placement driver retries on
  one line. An overlay to the bar itself or to a tier before the bar does not raise this
  refusal. The validator and restore check the same limit on a placed wrap.
- **The count.** Ticket 24 counts the overlay links with an end on a member of a placed wrap whose
  published path has more than one segment, once for each link, and gives each the info note
  `ROW_WRAP_CHORD_BENT`. Stage 9 reads the selected route, including a reused ordinary route.
  The note names the link and gives no reason, because the path does not record a cause.
  A chord that meets a hub is ticket 15.

**Overlay labels** (ticket 28). Ticket 24's three-line probe placed all three labels on one line
but omitted Birch after a wrap. For a placed wrap, label room reads the published overlay path
(`overlayLabelPath`). The yield record still reads the ordinary path that the rounds judge.
If a label does not fit at the usual centre, stage 9 tries other centres beside the run and
inside a region before it shortens the text. This moves no link, port or box. The remaining
overlays keep their ordinary label rule.

An overlay link that leaves a placed wrap for another tier is read like a routed far-line link
(ticket 28, review 1). Its published chord can pass over the bodies of the other lines, and
stage 9 never stands a label on a body. So 7f and stage 9 clip the chord to the gap between the
wrapped box and the box of its far end (`wrapOverlayLabelInterval`, through
`exteriorLabelInterval`), and the 7f solve opens that gap for the turned label. Before this, 7f
measured the whole chord and counted the room inside the bodies, and stage 9 omitted the label.

The labels that stand in one exterior gap compete for it (ticket 28, re-check 2). 7f reserves the
largest room that one label asks, but chords that converge on one line need more: stage 9 places
their labels in link order, and each is an obstacle for the next. So, at the end of 7f, stage 9
places the exterior labels on a copy, on the paths placement reserved (`exteriorLabelFaults`).
When it omits or shortens one, the gap takes the least floor, to 1 px, at which stage 9 places
them all whole (`reserveExteriorLabelGaps`, `leastHoldingFloor`): the floor doubles from the
growth the gap takes anyway, and bisection closes in. The solve starts again from the pre-solve
draft each time, as for an authored junction label. The cap is the sum of the label lengths. A
gap that no floor up to the cap settles keeps its growth, and stage 9 decides. The growth note
names the labels (`TIER_GAP_GROWN`). The chord order stays as it is (ticket 54). On the five-line
example (`five-overlay-labels-of-a-wrap-share-their-gap`) the gap is 345 px, not 130 px.

### Chord slot order (ticket 54)

Stage 4 keeps its row order. Stage 5 can assign the wrap units of a free overlay row to
different slots of the same fill. It keeps the original slots when `layout.corridorRowOrder`
is false, a hard order holds the row, the units are not interchangeable, or the row has a held face.

An external chord must leave and enter a horizontal face. The far face keeps its authored
keys, then its parser order for the remaining ports. The choice reads that sequence before
it searches. Placement checks the same sequence after the free-port trades.

With one chord per member, find a shortest perfect matching of members and slots in O(n³).
Two properly crossing segments can exchange endpoints and become shorter. This proves zero
proper crossings when the member endpoints have equal offsets in their slots. For several
chords per member, count the proper intersections between chords on both faces. Search
at most eight units and 32 chords in one row. When either bound stops the search, keep the
stage-4 slots and give `ROW_WRAP_SLOT_SEARCH_LIMIT` for that row.

The slot trial can run only on a sheet with at most 150 nodes and links in total. Above this
limit, keep the stage-4 slots and give `ROW_WRAP_SLOT_SIZE_CAPPED`. If stage 5 places every
target row in its standing slots, stop the trial there.

The complete placement and route check a different proposal against the ordinary run.
The far-face order stays fixed. Keep the trial only if it lowers the crossing count at equal
canvas dimensions and bends. It must keep the links and labels that the ordinary run draws.
None of the five shared scene counters or the count of mixed crossings on painted wires
can rise. A tie keeps the stage-4 slots. No routing stage can change the assignment.

## Section 6: The wrap unit (the contract for ticket 13)

A wrap unit is what the fill counts and what a stem corridor never enters.

1. **Membership is stage 1.** `wrapUnits(model, group)` is the one function that lists the units,
   from the topology. It returns each kept duo as one unit and each other node as one unit.
   The wrap request carries the units as sets.
2. **Adjacency is stage 4.** The nodes of a unit must be one run of the row order. Stage 5 checks
   it and refuses the row by name when a unit is not one run (`unit-apart`). Stage 1 cannot
   promise it: the order does not exist there (`src/pipeline/place.ts:96-120`).
3. **One box, with its producer.** A duo's wrap unit is its frame box. The frame encloses the two
   nodes and the duo strip. Every duo has a frame with 10 px padding, even without a label
   ([duo design](pair.md), Section 16). Ticket 13 gives the function that measures the box and
   the predicate that restore uses for it. The wrap moves the box as one and never looks inside.
4. **Clusters.** Each node of the unit follows 3.4. The up cluster of the unit runs from the first
   to the last top port with a routed up end, over all its nodes.
5. **Inner links are the unit's.** A link between two nodes of one unit is drawn inside the box by
   the unit's own rule, and ticket 13 proves it on the final geometry. It is no link between units
   and no end out of the row: the declines `link-inside` and `end-face` do not read it.
6. **No size change.** The wrap changes no node of a unit.

**Declaring a duo is ticket 13's.** The author declares the two nodes with `duos`. A single
routed link is not a bundle. The bundle neighbours rule does not stand its nodes side by side
today (`lateralPairs`, `src/layout/bundle-ends.ts:44-51`). A chain of three or more nodes is not a
duo. Its links between units decline the row (`link-inside`).

**What a duo gets (ruling R3: side by side in 0.5.0).** Two 110 px nodes with a 21.5 px strip
give a 261.5 px unit with 10 px padding on each side. The example uses anonymous ports.
The next line must clear the left node's cluster. In Section 3.7, the right inset `aT` increases
from 16 to 26 px, while `S` stays the same. The shift is 169 px with one uplink per node and
205 px with four.

The duo widths below include the frame padding.

| 36 duos of 110 px nodes, envelope in px | 1 line | 2 lines | 4 lines | 6 lines | 8 lines |
|---|---|---|---|---|---|
| routed, 4 uplinks each node | 10166.5 | 8150.5 | 7772.5 | 7646.5 | 7604.5 |
| routed, 1 uplink each node | 10166.5 | 7502.5 | 6800.5 | 6566.5 | 6488.5 |
| overlay under `overlayOverBodies: true` | 10166.5 | 5072.5 | 2525.5 | 1676.5 | 1393.5 |
| for comparison: 72 single nodes, routed, 4 uplinks | 9446.5 | 6088.5 | 5332.5 | 5080.5 | 4954.5 |
| for comparison: 72 single nodes, routed, 1 uplink | 9446.5 | 4792.5 | 3388.5 | 2920.5 | 2686.5 |

- With overlay uplinks under the option, a row of duos uses shared columns, as for single nodes.
- With routed uplinks the gain is 20 to 25 percent for four uplinks and 26 to 36 percent for one.
  Most of the gain comes at two lines. These are computed examples, not field coverage. The
  coordinator asks the field which layer its leaf uplinks use (ruling R3).
- The wrap does **not** decline a row of duos. It applies the same rule to every unit box.
  The selector of 3.10 keeps such a row at few lines.
- The stacked duo (the two nodes on two consecutive lines) is not designed and not in 0.5.0.

## Section 7: The request, the placed wrap, resolve, and today's stagger

**Two records and one input.** The stagger is not generalised in place. `StaggerRow`
(`src/model/layout.ts:1078`), `seatStaggerRows`, `validateStaggerRows` and the search of the width
budget keep their code and their bytes (ruling Q11). The wrap has three things of its own, each
with one writer:

| On the model | Writer | What it is |
|---|---|---|
| `wrapInput` | the command (`env`), copied by resolve | What no document says: the rows that earlier attempts refused, and whether the retries are spent. An input of the run, never a result of it (R5). |
| `wrapRequests` | resolve (stage 1) | One wrap request for each keyed group: the state of Section 1. A function of the document and `wrapInput`. |
| `rowWraps` | stage 5 | One placed wrap for each request in the state `wrap`. |

```ts
interface WrapInput {
  refused?: { source: string; refusal: WrapRefusal; text: string; proof?: WrapRefusalProof }[]; // sorted by source id
  spent?: true;     // this start wraps no row
  budget?: true;    // the command has a width budget; written only for a sheet with `lines: auto`
  auto?: WrapAutoInput;  // the limit, allowances and chosen counts of one run (Section 8)
}

type WrapRequest = { source: string; requested: 'auto' | number; cells: string[] } & (
  | { state: 'one-line'; why: 'key' | 'no-budget' | 'spent' | 'budget-probe' | 'fits' | 'auto-capped' }
  | { state: 'declined'; reason: WrapDecline; owners: Owner[] }        // Section 10; the temporary reasons too
  | { state: 'refused'; refusal: WrapRefusal; text: string }           // copied from wrapInput
  | { state: 'wrap'; group: string; lines: number; units: string[][] });

interface PlacedWrap {
  group: string;        // the layout group; equal to the request's
  lines: number;        // L; equal to the request's
  units: string[][];    // the wrap units in slot order, each with its nodes in row order
  slotOrder?: {         // absent when the stage-4 order stands (ticket 54)
    seats: { node: string; slot: number }[]; // one seat per unit, keyed by its first node, zero-based
    farFaces: { node: string; side: 'top' | 'bottom'; ports: string[] }[];
  };
  widths: number[];     // the box width of each unit
  offsets: number[];    // the left edge of each unit, less the least left edge
  tops: number[];       // the least unit top of each line, less that of line 1
  yOffsets: number[];   // the top of each unit, less the least unit top of its line
  heights: number[];   // the box height of each unit
  held: { node: string; side: 'top' | 'bottom'; ports: string[]; x: number[];
    slots: { port: string; x: number }[] }[]; // the routed cluster in face order and every stage-5 slot by port id
  stems: { link: string; node: string; port: string; side: 'top' | 'bottom' }[];    // each far-line end (3.9)
}
```

- `source` is the authored group. `cells` are the layout groups it became: itself, or its rank
  cells. `group` is the one layout group that holds the row (`cells` has one entry then).
- The requests are sorted by `source` (`compareId`), the units of a request by their first node
  id, the nodes of such a unit by id (R3). A request's units are sets; the placed wrap has the
  order.
- `wrapRequests` is absent exactly when no group writes the key. `rowWraps` is absent when no
  request is in the state `wrap`. `wrapInput`: see "What is serialized" below.
- The slot reservation is separate from stage 4's record. Its seats are matched by node id.
  The wrap validator checks the request membership, the slot bijection, the face sequence and
  the installed geometry. Restore checks the reservation in both saved copies. A save before
  stage 5 cannot carry a placed wrap.
- A row of tickets 23 and 24 has no cluster and no far-line end: `held` and `stems` are empty.
  Ticket 25 writes them.

**Selected, not yet placed.** From stage 1 to stage 4 a request in the state `wrap` has no placed
wrap. That is the selected state: resolve has already declined the mesh bus of the row, stage 2
already refuses a side hint on its ports, and no stagger or column is chosen for it. From stage 5
on, every request in the state `wrap` has exactly one placed wrap, or the run ended in a refusal.

**The key survives the rank expansion.** A group with two or more ranks, and every member of a
canton, is replaced by a frame and rank cells (`expandRankedGroups`,
`src/layout/rank-cells.ts:43-48`, `118-148`), and the expanded document is the input of every
replay: it is not expanded again. `withStyle` copies no `lines` to a cell (`rank-cells.ts:136-139`).
So the expansion writes the key on the **frame** of the source (`NormalisedFrame.lines`, a new
optional field), never on a cell. Resolve reads the keyed sources from two places: the groups that
write `lines`, and the frames that carry it. For a frame, `cells` is `frames[source].cells`. One
cell and no child frame: the row is that cell. Else the decline `ranks`, and the request still
names the source, so restore can check it.

**Where resolve decides.** In `resolve` (`src/resolve/index.ts:400-411`), after the second
`resolveBeforeExpansion` and `applyLifts`, and before `detectMeshBuses`: one new step,
`planWraps(final, options.wraps)`. At that point the attachments are the resolved ones and no bus
has rewritten them (a bus re-attaches its members and removes anonymous ports, `mesh-bus.ts:527-546`);
the bundles exist (`groupBundles`, `resolve/index.ts:284-320`); the sub-tiers are final.
`planWraps` writes `wrapInput` and `wrapRequests`. It throws when the input refuses a group that
no rule would wrap (a refusal of an unkeyed, declined or `lines: 1` group is a forged input).

- `ResolveOptions.wraps` is the `WrapInput`. `place` passes `env.wrapInput`
  (`src/pipeline/place.ts:42`, beside `declinedSolidBlocks`).
- `detectMeshBuses` gets the groups in the state `wrap` (Section 5). `detectFanFamilies` and
  `detectSolidBlocks` get them from ticket 27 on; before ticket 27 a row with a routed end to a
  plain hub can wrap. A direct family, fan family or solid block that meets a selected wrap
  declines whole (`wrapped-row`).
- A group on one line (`one-line`, `declined`, `refused`) keeps its bus, its families and its
  blocks, as with no key. Ticket 22 puts no request in the state `wrap`, so it declines no bus.

**The budget bit** (ticket 22). `fitWidthBudget` removes `layout.maxWidth` from the document
before the first run (`width-budget.ts:31-39`), and the published document does not have it. So
`lines: auto` with a budget and without one are the same document for resolve. The driver passes
`LayoutOptions.wrapBudget: true` to every run it starts: the first run, each stagger trial and
each replay. `createEnv` copies it to `env.wrapInput.budget` when a group writes `lines: auto`.
Resolve reads it for decision 2 of Section 1. The model carries it, so both restore paths read it.
Ticket 22 ships the bit; ticket 29 ships what a budget does with it.

**Restore** (R5). Both paths of `restoreLayoutModel` call resolve again with the same recorded
inputs, and compare what resolve says with what the model says:

| Path | Today | With the wrap |
|---|---|---|
| a model before stage 5 (`src/layout/mutation.ts:767-780`) | `resolve(model.document)`, result dropped | resolve with the inputs of the frozen path: `wraps: model.wrapInput`, the declined trunks and blocks, the group lifts (resolve applies the lifts before it reads the buses, `resolve/index.ts:406-407`). Then three comparisons with the fresh result: `wrapRequests`; the stage-1 projection (`semantics`, `mutation.ts:160-170`: the links with their attachments and their bus, the bundles, the group-links, the mesh buses); the port identities of every node. And the model has no `rowWraps`: a selected request with a placed wrap before stage 5 is rejected. |
| a frozen model (`validateDocument`, `mutation.ts:242-259`) | resolve with the recorded declines; the projection and the port identities compared | the same call gets `wraps: model.wrapInput`; `wrapRequests` is part of the comparison; then the one-line predicate and `validateRowWraps` |

- A decline is computed again from the document, so a forged decline of an eligible row, a
  missing request and a request for an unkeyed group all fail the comparison.
- **Every request that is not `wrap` stands on one line, and restore checks it**: `one-line` with
  every `why` (`spent` among them), `declined` and `refused`. From stage 5 on, for each cell of the
  request and every two consecutive members of its `rowOrder`: `left(next) >= right(previous)`.
  The test reads x only, because two members of a row may differ in y before the rows stage (3.8).
- **A refusal must be attainable for its source.** `wrapInput` is registered in `FIELD_CHECKS`
  (`src/layout/reservations.ts:1113-1118`; early and final; no round writes it) with the predicate
  `wrapInputFault`: the shape and the order; each owner of `refused` is a keyed source, named once,
  whose request without that entry would be `wrap`; and the refusal is one that this source can
  raise, by the column "attainable" of Section 10. The routed refusals carry a typed proof
  of their owners. Both restore paths match them to the resolved drops and check the recorded
  text against the proof. `test` outside a test run is rejected. The failed geometry is not
  built again. A port blocker must be able to draw a routed pill or its label. An anonymous port
  draws neither. A node body cannot block its own stem. A heavy stroke may still reach its
  node's name or description. The proof names that label and gives the measured distance. This
  is like the declined solid block, which resolve copies only for a family
  it detects (`src/resolve/solid-blocks.ts:89-101`).
- **Restore requires valid reserved geometry, not the compact result.** The rules below are lower
  bounds and equalities with the record. A sheet whose third unit stands at 461.5 in place of
  421.5, with the record, its frozen copy and the boxes changed to match, is accepted: it keeps
  every reservation. Compactness is a property of the producer and is tested there (ticket 23
  compares the installed model with the plan's numbers). Restore does not call the plan again:
  `rowGap` reads label detours once the model is frozen (`sides-two.ts:684`) and would not give
  the gaps of stage 5.
- `validateRowWraps(model)` (from stage 5 on; at publication, at every restore, and wherever
  `validateStaggerRows` runs on a trial, `feed-split.ts:182` among them) reads the request, the
  placed wrap and the geometry:
  1. each request in the state `wrap` has one placed wrap with its `group` and `lines`; no other
     placed wrap exists; `lines = min(n, N)`;
  2. `units`, flattened, is exactly `group.rowOrder`; as sets the units are the request's;
  3. unit `i` stands on line `((i - 1) mod L) + 1`: `tops`, `yOffsets` and `offsets`,
     measured again on the boxes, equal the record within `NO_MOVE_EPS`; `widths` and `heights`
     equal the boxes within `PLACEMENT_EPS`; all are finite;
  4. the lines do not meet: each node of line `l + 1` starts at or below the lowest bottom of line
     `l` plus the line gap of 3.8;
  5. the pair rules of 3.5 hold on the installed geometry. Check all finite stems against
     foreign bodies and routed pills and all finite stem pairs, including those of a single
     unit. Use the actual anchor heights and the same distance test as placement;
  6. stage 5 stores the offset of every port on a held face by port id, including idle ports.
     Restore matches each port by ID and checks its saved offset against a stage-5 seat. The
     recorded clusters still keep the routed ports and their order. From 7f on, a free overlay port
     can occupy a different live offset. Only an equal-size free port can take its seat index.
     The live run keeps both insets and each neighbour pitch.
     The two faces of one unit keep the finite distance of 3.5 using their actual anchors;
  7. from ticket 25: each `stems` entry keeps the obligation of 3.9 where a path exists. The
     writer and restore at `sides-two`, `rows`, `lanes`, `flanks` or `centre` use the same slot
     prediction. A writer that invalidates a slot refuses the wrap before returning a snapshot,
     so the placement driver can retry. Restore rejects an invalid saved slot without a retry;
  8. `held` and `stems` hold exactly the clusters and the far-line ends that the links give. In
     tickets 23 and 24 that is none: the lists are empty, and no member has a routed end out of
     the row.
  A failed bar proof during placement raises a named refusal through 7d. Other failures, and any
  restore failure of these rules, use `lost-lines` and the first rule that failed. No retry follows
  that error, as for a stagger record that does not hold.

**The readers.** There is no common reader "stands in lines". Each caller asks its own question,
and each old branch for a stagger or a column stays as it is. `src/layout/read/lines.ts` gives five
answers:

| Function | Answer | From |
|---|---|---|
| `wrapRequestOf(model, group)` | the request whose `cells` hold this layout group, in any state | stage 1 |
| `selectedWrap(model, group)` | that request when its state is `wrap` | stage 1 |
| `placedWrapOf(model, group)`, `wrapLines(placed)` | the placed wrap; its lines top to bottom, each in x order | stage 5 |
| `inPlacedWrap(model, node)`, `heldFace(model, node, side)` | whether a node is a member of a placed wrap; whether a face is held | stage 5 |
| `stemOf(model, link, end)` | the stem interval of a far-line end (3.9) | stage 5, ticket 25 |

**The writers and readers on `main`, and what each does.** Verified lines carry no mark. A line
marked (r) is from the second review's inventory and was not read again; the ticket that owns it
reads it first.

| Reader or writer | Question it asks | Change | Ticket |
|---|---|---|---|
| `staggerCandidates`, `rowReason`, `wrapGateOwns` (`stagger.ts:91-97`, `795-827`) | may this row stagger | No, when `wrapRequestOf` answers: "the author set the lines". | 22 |
| `admit` (`src/layout/column-arrangement.ts:51`) | may this group be a column | The same reason, before the other tests. `reserveColumns` runs before the wrap is placed (`sides-two.ts:1126`), so the test reads the request, not the placed wrap. | 22 |
| `liftUnits` (`src/layout/lift.ts:77-106`) | may this unit rise | A unit with a keyed group is out of scope ("a keyed row"), as a bar is. | 22 |
| `packRowsOf` (`src/layout/grid.ts:522-530`) | the rows a repack walks | A new first branch: `wrapLines` of a placed wrap. The stagger branch stays; it returns near then far, and near is the lower line of a stagger that exits downward (`stagger.ts:598-614`), so it is no "top to bottom" answer and is not replaced. Readers: `centre.ts:1149`, `1709`. | 23 |
| `rowNeighbour` (`sides-two.ts:93-103`) | the next node on the row | It indexes the slot order of a placed wrap, else `rowOrder`. For a selected wrap, the neighbour in one line is `L` slots before or after its slot. | 23 |
| `validatePlacementStructure` (`mutation.ts:288-296`) | does x follow the row order | A new branch for a placed wrap: left edges rise in row order **inside each line**. The stagger and column branch (centres) stays. | 23 |
| the freeze and its comparison (`mutation.ts:665`, `683-688`, `708-718`) | did a frozen record change | `wrapInput`, `wrapRequests` and `rowWraps` are copied and compared like `staggerRows`. | 22, 23 |
| stage 6: flatten and repack (`src/layout/rows.ts:42`, `105`); the pair levelling and the second repack (`rows.ts:192-234`) (r) | may the row be packed on one line | Skip a placed wrap. A move of the whole group stays legal. | 23 |
| the seat set, solve and replay (`src/layout/seat-set.ts:93`, `353-355`, `543`) (r); the free slots (`src/layout/free-slots.ts:42-45`, `66-75`) (r); `closedSlotsFault` (`reservations.ts:613`) | may the members be seated or sorted again | No for a placed wrap, with the reason "a wrapped row". `staggerDeclineFailure` (`reservations.ts:565-571`) is the predicate of a declined stagger and is **not** changed. | 23 |
| 7c: `seatNode`, the default mode, `alignmentAllowance`, `giveBackGrowth` (`centre.ts:285-294`, `398`, `1006-1015`; `size.ts:202-205`) | may this node slide, grow or align a port | No for `inPlacedWrap`. A whole group still moves. | 23 (no member moves), 25 (ports), 27 (feeds) |
| 7c overlay pass: `orderNodes` (`overlay-place.ts:492-519`) | the best order of a row without routed links | Returns for a placed wrap. | 24 |
| 7e: `block` (`bundle-geometry.ts:569-664`) | where the members of a bundle stand | A bundle without a held member keeps the usual block rule. For a held member, it records the lead and reads the stage-5 anchors without moving ports or growing the member. | 32 |
| 7f: the label room cut (`insertRoomAt`, `bands.ts:1317-1353`; callers `1524`, `1650`, `1758`) | which nodes move right of a split | The preflight below. | 23 |
| 7f: the chord clearance, one node inside its group (`src/layout/chord-clear.ts:351-410`) | may one node step out of a chord | It sorts the row by x and reads the two x-neighbours, which in a wrap stand on other lines. Skip the node move for `inPlacedWrap`. The group move (`:340-348`) and the slide of a whole row in a cell (`:355-378`) stay. | 23 |
| 7f: the end trim (`trimmedBody`, `src/layout/end-trim.ts:40-71`) | may this body lose slack | It compares the width with a floor and does not ask whether 7c grew the node. Skip `inPlacedWrap`. | 23 |
| 7f: the group close-up (`src/layout/close-up.ts:106`, `134`, `152`) (r) | may the group close up | A whole-group move: legal. The owner reads the three lines and reports a node-level move as a defect. | 23 |
| 7f: `nestOverlayPorts` (`overlay-nest.ts:42`) | may two overlay ports trade | Legal (Section 5). No change. | 24 |
| the side round, the course rounds, the span round (`side-hints.ts:24`, `side-lanes.ts:49` (r), `course-measure.ts:76-85`, `491-498`, `span-measure.ts:65-69` (r)) | may this port or link take a hint, a course, a span | No for a port of a member of a selected wrap, and for a link with an end on one. Also when the hint, course or span comes from a replay ledger (`place.ts:61-85`). | 24 (overlay), 25 (routed) |
| the flat-order readers of a link (`row-label-room.ts:46`, `read/courses.ts:57`, `150`, `course-bypass.ts:64`) (r) | the neighbours of a link's end on its row | Not reached for a wrapped row while its links are no course candidates. The owner checks that, and uses `rowNeighbour` where one is reached. | 25 |
| 7a transit lanes (`src/layout/lanes.ts:2084-2085`) (r) | a lane for a link that skips a sub-tier | A far-line end whose link owns a transit lane refuses the row (`stem-shape`). | 25, 27 |
| the lane turn and the far-end round (`turn-order.ts:354-410`, `far-end-order.ts:59-133`) (r) | a new order of a whole face | No proposal for a held face, and none that moves the far port of a far-line end. | 25, 27 |
| the bar feed (`read/feeds.ts:50`) | does a bar centre over this row | Skip a placed wrap. | 25 |
| the pipeline (`place.ts:32-53`, `initial.ts:51-109`, `round.ts:105-109`, `width-budget.ts:41-53`) | the trial state | Below. `straightDrops` (`width-budget.ts:20-28`) and the stagger acceptance gate stay stagger-only. | 23 |

**The guard for a node.** One sentence holds from stage 5 to stage 11: no member of a placed wrap
moves, grows or loses width alone, and no port of a held face changes its offset except for a
free overlay port in 7f (Section 5). A move of the whole group is legal. Each row of the table is one place where the sentence could break.
The checked writer compares the movement of each member with the movement of the row
using `NO_MOVE_EPS`, the same tolerance as the validator uses for relative positions.
`validateRowWraps` is the net under the writers and reads the saved geometry.

**The label room cut** (`insertRoomAt`). It moves the lanes and the mesh risers beyond the split
first, then the nodes, and its three callers record the room and set `changed` whatever it
returns. So the test comes before the call, and the cut has an outcome:

- `movesWithCut(group, node, split, ownTier)` is the rule of `bands.ts:1345-1346`, taken out as
  one function (R1): in the link's own tier a node moves when it starts at or beyond the split, in
  another tier when any part of it lies beyond.
- `roomCutBlocked(model, split, ownTier)` returns the first placed wrap (by group id) of which
  some nodes would move and some would not. A wrap of which all nodes move, or none, is not
  blocked: that is a whole move.
- Each caller asks it first. When it answers, the caller makes no cut, records no room and leaves
  `changed`; it reports the label with `LINK_LABEL_ROOM_UNRESERVED` and the text "the room would
  split the wrapped row G". The three callers share one reporting function for that; the helper
  at `bands.ts:1609` is local to one of them today. The label placement of stage 9 then decides,
  as for every unreserved label today.
- The cost: a label that needs room at an x inside the span of a wrapped row of another tier gets
  none. A cut between two periods would be legal geometry, but it changes the recorded offsets; it
  is not built. Ticket 28 may add it.

**Refusal, retry, and the drawing that always exists** (ruling Q5). A refusal is raised only
inside a placement run (`place`, stages 1 to 7e): by the proof of stage 5, by the canton rule of
stage 6, by 7d for a bar slot. It is a `PlacementRefusal` of the kind `wrap` with the refused
source groups as owners. 7f raises none: a cut is not offered (above), and a record that does not
hold is an error.
For overlay links on a sheet with a wrapped canton member, the placement writer previews 7f.
It refuses a member that still has crossing overlay feeds or a painted foreign pill contact.
It names the links or the link and pill. The next reader of the same placement reuses the preview.

`placeOnce` is not called once. `firstState` calls it for the first accepted placement
(`src/pipeline/initial.ts:117-118`) and then again for comparisons: the leg-pitch round
(`initial.ts:129-145`), the stagger gate (`placeWith`, `initial.ts:191-205`), the room rounds
(`initial.ts:286-292`) and the flat-gap trial (`initial.ts:319-332`). Each comparison restores a
snapshot first, and a started placement is never given back. So the probes belong to one search
only:

| Where the refusal arrives | What follows |
|---|---|
| the **baseline search**: the first call of `placeOnce` in `firstState`, before any comparison | The owners that are not yet refused join `env.wrapInput.refused`, and the placement starts again. If every owner is refused already, the error stands (a refused row was wrapped again: a defect). The failed start is a **wrap probe**. |
| in that search, after `WRAP_PROBES = 2` probes, or when the start is the last the budget allows (`env.reruns >= env.maxReruns`, `initial.ts:55-59`) | `env.wrapInput.spent` is set. Resolve then gives every request that would be `wrap` the state `one-line`, `spent`, with `ROW_WRAP_REFUSED` and the refusal `retries-spent`. No row is wrapped in that start, so no wrap refusal can end it. |
| a **comparison** inside `firstState` (every later call of `placeOnce`) | No probe and no new refused row: `placeOnce` throws the refusal on. Each of the four callers takes it as it takes a stagger refusal or a producer refusal today (`initial.ts:138`, `202`, `292`, `327`): the comparison is rejected, and its snapshot is restored, with the `wrapInput` of the baseline (the refused rows and `spent`: the baseline policy). |
| a placement without a withdrawn seat set (`bandsWithoutWithdrawnSeats`, `seat-retry.ts`) | The retry is refused. The last placement and declined-seat map return, including the previous wrap policy. `SEAT_SET_RETRY_REFUSED` names both the seat rows and the wrap's source groups. The failed start is not a wrap probe. |
| a trial of a round (`open`, `src/pipeline/round.ts:150-162`) | `withdraws` (`round.ts:105-109`) holds for a wrap refusal at `place`: the trial is refused and the baseline stays, with its placed wraps and its `wrapInput`. |
| a stagger trial of the width budget (`width-budget.ts:49-58`) | A whole pipeline run that must keep its baseline. It starts with the `wrapInput` of the run it is compared with, the refused rows **and** `spent` (`LayoutOptions.fixedWraps`, passed as `fixedLifts` is, `width-budget.ts:42`), and it has no probe: a wrap refusal ends the trial, and the driver notes a refused trial as today. |
| a lift trial, the growth-choice run (`src/pipeline/index.ts:54-69`) | A new baseline of its own: one search with two probes. Their number is the drivers' (one run and the lift trials; two runs). |

Two counters, both monotone and **outside** `EnvSnapshot` (`initial.ts:95-109`); no `restoreEnv`
lowers them:

- `env.wrapProbes`: the failed starts of the baseline search, 2 at most. `place` subtracts it from
  the cap (`src/pipeline/place.ts:39`), as it subtracts `env.blockProbes`.
- `env.wrapStarts`: every placement start that a wrap refusal ended, in the search, in a
  comparison or in a trial. It is a counter for ticket 08 and for the tests; no rule reads it.

**One owner for each credit.** A start under `env.exemptPlacing` is credited when it starts
(`place.ts:36-37`), before the cap is checked. A wrap refusal there credits nothing more, by the
rule of the solid-block handler (`initial.ts:67`: "it is not credited again"). The baseline search
never runs under `exemptPlacing`, so a probe and an exempt start are never the same start.

**Order (R3).** Stage 5 places and proves the selected wraps in the order of the sorted requests
(by source id), not in the declaration order of the group loop (`sides-two.ts:1128`). A refusal
names every keyed source that the failed check names. For `bands`, `validateSkeletonBands`
collects its errors in the insertion order of the groups (`src/layout/skeleton-geometry.ts:108-124`),
so stage 5 takes every selected wrap of a failing band, sorts them by source id, and raises one
refusal with all of them as owners. All owners join the refused set in one probe. So the map from
source to outcome and both counters are equal when the declarations are reversed.

**What is serialized.** `wrapInput` is written only for a sheet with a keyed group, and each field
only where a request reads it: `budget` only when a group writes `lines: auto`; `spent` only when
one request or more would be `wrap` without it; `refused` only with an entry. A sheet with no key
never carries the field, also on its last allowed run, so its hash does not change.

What this proves:

- The wrap takes no placement start from the cap: two failed starts at most are probes, and they
  are credited once. Every other failed start is a comparison or a trial that the pipeline already
  credits or counts.
- A restored snapshot cannot give a probe back: the probes are not in the snapshot, and no
  comparison has one.
- The last start of the baseline search has no wrapped row. So that search ends where the search
  of the same sheet with every keyed row on `lines: 1` ends: Q5's drawing exists whenever today's
  pipeline gives one.
- Cost: an integer adds no placement start unless a row is refused. A refused row adds two starts
  at most to a baseline search, and one start to each comparison or trial that it ends.

A test option drives it: `LayoutOptions.testWrapRefusals: { group: string; at: number }[]`. Stage 5
refuses `group` with the refusal `test` in the placement start number `at` (the count of
`env.placements`). So a test can refuse in the baseline search, or only in a comparison or a trial.
The command passes permission to resolve. Republication starts from the owning live snapshot,
keeps its document and refusal input, and only updates named fields. Permission never comes from
another snapshot or from JSON. A restore from JSON rejects a saved refusal `test`, even while
another command uses the hook.

## Section 8: `lines: auto` and the width budget

An auto row with no budget stays on one line and gives `ROW_WRAP_NO_BUDGET`.
An auto row above 72 units stays on one line and gives `ROW_WRAP_AUTO_SIZE_CAPPED`.
The cap applies to each row in each fit. It does not apply to a numeric key (R4).
A kept duo counts once. The probes read its reserved frame for width, height and position.
The saved proof uses the first node as the unit's id and keeps both measured bodies and faces.
The same eligibility and placement refusals apply to numeric and auto wraps.

The driver is `fitWidthBudget` (`src/pipeline/width-budget.ts`). It removes `maxWidth` before the
first run, so resolve reads the budget bit and the operational limit of `wrapInput` (Section 7).
A first-run request says `budget-probe` until the command can read its final canvas.
The width driver records `fits` only on a first-run canvas that fits the limit.
A run started with legacy stagger rows from the width search cannot claim this result.

1. The first run has every `auto` row on one line. When its canvas fits the budget, it is
   published.
2. Else each `auto` row gets an **allowance**: an estimate, used only to pick the counts to try.
   For each tier band `t` that holds an `auto` row,
   `room(t) = budget - (canvas width - band width(t))`, `fixed(t) = band width(t) - the sum of
   the one-line boxes of its auto rows`, and each row `g` of the band gets
   `allowance(g) = (room(t) - fixed(t)) x box1(g) / the sum of box1`. A row of a band with no
   positive room gets the allowance 0, so rule 2 of 3.10 chooses its count.
3. One run places the sheet. In it, stage 5 calls the selector of 3.10 for each `auto` row, on
   boxes that the plan computes from the row as that run resolved it: selected, so with its mesh
   bus declined and its real ports. A count of 1 from the selector is a refusal of the kind
   `wrap` (`no-gain`), so the next attempt has the row on one line with its bus.
4. If the published canvas is still over the budget, each band lowers its room by the overshoot
   of the canvas, and one more fit run follows. That is the last (`WRAP_FITS = 2`, R4).
5. The command keeps the narrowest **published valid** result of the runs so far, the first run
   included, and `WIDTH_BUDGET_UNMET` names its width when it is over the budget (ruling Q9). A
   one-line first run that is narrower than every wrapped trial stays, with the requests it had;
   `fits` is written only for a run that met the budget.
6. The stagger search then runs as today for the other rows, with the chosen counts as input of
   every trial. No keyed row is a stagger candidate.

The allowance uses the cell box for a row inside a frame. The band width is its union in x.
The canvas-minus-band term holds the frame margins once. A legend or an unkeyed band can
keep the canvas wide after a row narrows. Keep the earlier run at a width tie. A valid trial
adds no failed error gate and removes no link that the first run keeps.
The fit saves the first publication and, for the second fit, the completed first fit.
Restore checks both publications and uses the writer's validity and stop rules to measure the
overshoot. It reads the saved bands with the same allowance formula as the writer.
The selector includes the canton feed span in every candidate box when the cell holds it.

The selector skips a count that cannot produce a plan box and names its refusal.
The fallback pay rule compares consecutive available boxes. If no wrap count has a box,
the first named refusal stands. The selected run records the count and its measured seats
by source and node id. It also keeps the measured preflight bodies and ports, including the
peers that share a canton's title edge. Restore checks the packed one-line seats and reads the
same title-floor rule. A count that fails its clearance check keeps the rejected period, and
a routed refusal keeps the originally selected probe and its failed seats. Restore checks the
tight period bounds and the claimed failure on this geometry. It does not choose seats or
start placement.
The one-line retry checks measured bodies by node id, even if an overlay changes their order.
A measured drop refusal carries the actual count of the rejected placement.

Each effective `moveBeforeGrow` mode owns both fits and the lift selection of its first run.
The winning mode keeps its counts. The later face, slot, room and stagger trials use those counts.
Auto does not change the stage-4 row order. A tie keeps declaration order, as an explicit count does.

First-step measurements:

| Open point | First step |
|---|---|
| The allowance when bands share x in a canton or a frame, when only the legend or a band without an `auto` row sets the canvas width, and at a tie | Read `skeleton-geometry.ts:262-276` and the carry of the publication fit (`width-budget.ts:61-82`). Fixtures: a plateau, a one-line first run kept over the budget, a wide band that cannot shrink. |
| Which run owns the two fits when `moveBeforeGrow` runs the command twice (`pipeline/index.ts:54-69`), and the lift trials (`decideLifts`) | Read both drivers. Fixture: the growth-choice run changes the width; say which counts win. |
| The cost of the selector for a long row: one plan is `O(n^2)` pair tests as written and `O(n L)` with a running maximum for each line; all counts are `O(n^3)` and `O(n^2)` times the mean `L` | Count the pair tests for rows of 72, 300 and 1,000 units. Propose a bound only with those numbers. |

## Section 9: The stages, and the rules that keep the row whole

| Stage | Change |
|---|---|
| 0 parse | The key and its errors (ticket 20). |
| 1 resolve | `wrapUnits`; the classes of 3.2; `planWraps`; the key on the frame (Section 7). |
| 2 sides, 3 size, 4 skeleton | Stage 2 refuses `bundle-order` if an allotted port takes a face where its authored key splits a bundle block. Neither sizing nor the skeleton changes. Stage 4 sees one row and gives the row order. A port of a member of a selected wrap takes no side hint (`hintRefusal`). |
| 5 sides two | Checks newly assigned sides for `bundle-order` before it seats a bundle. Gives keyed bundles a shared reference order before either end takes slots. Places the wraps after the last `rebuildNodeGeometry(..., 'current')` and before `arrangeGroups` (`sides-two.ts:1198-1202`), so a stagger draft is judged on a model that has them. For each selected wrap: the held faces (3.4), the y of the lines (3.8), the row gaps, the plan (3.6), the install, `fitRegionGroup`. Then once: the tier closed up as `seatOnce` does (`stagger.ts:620-626`), `stackBands`, the proof (Section 4), the placed wraps. No node is sized. |
| 6 rows | A placed wrap is not flattened or repacked. A canton member is no exception (ticket 30): no new code. |
| 7a lanes | No change. A far-line stem is no lane. |
| 7c centring | The row moves only as one box. A member gets no seat: no slide, no growth, no alignment of a port inside its body. |
| 7d bars | The check of Section 4 after the last bar rebuild (ticket 25). The bar also keeps its neighbouring direct drops straight. A slot that does not reach a bundled member or a neighbouring direct drop refuses with `bundle-bent`. |
| 7e bundles | Reads the held member anchors and records the lead. A counted merge refuses with `bundle-bent`. |
| 7f bands, gaps, rounds | The label room cut never splits a placed wrap. No node of one steps out of a chord or is trimmed alone. No side hint, course or span for its ports and links. |
| 8 route | No change for a bar drop or a planned part. |
| 9 labels | Section 5 (overlay) and ticket 28 (routed). |
| 10 validate | `validateRowWraps` at publication and restore. |
| 11 emit | No change. |

More rules, each with its reference and its owner:

- **`stackBands` has no two-line limit.** It moves every group of a band by one amount and reads
  the band height that results (`src/layout/skeleton-geometry.ts:262-270`). Checked by the second
  review.
- **Titles** (ticket 28). The title leg reader takes every routed port on a top or bottom face of
  a member, on every line (`legRectsFor`, `bands.ts:567-581`). The title slides to a span free of
  legs; with no free span it stands across them with its halo and records them, by the rule that
  exists (`bands.ts:545-558`). So a stem may cross the title band of its own row; the proof of
  Section 4 does not call that a block.
- **Routed link labels** (ticket 28). `farLineLabelInterval` reads the live stem and the far box.
  The usable vertical is the gap between the boxes. The group box of the wrap holds the stem,
  and the far box can hold intervening bars. Neither interior lends length to the label. The
  7f gap solve and stage 9 clip to the same interval. Both restore checks use those producers.
  Stage 9 keeps the published segment index for the label's support, even for one vertical that
  passes through the row. If the exterior interval is still too short, the usual shortening and
  omission rules apply there. No fallback takes a span inside the row.
  An exterior label, of a far-line drop or of an overlay link that leaves the row's tier, is never
  given up to stage 9 (`labelRoomUnsettled`): its exterior run grows one to one with the gap, so
  the solve settles it. The writer and restore read one rule (`labelRoomMayBeGivenUp`), so restore
  refuses a record that names one.
  The record is 7f's: a save of an earlier stage that holds one is refused.
- **The side of a drop label** (ticket 28, review 1). A wrap puts the drops of all lines side by
  side in one gap. Stage 9 stands the label of a vertical run beside it, first right, then left,
  in link order, and the labels of one gap share its height. Stage 5 reads the same order and the
  same two boxes (`labelSideFault`): a labelled drop with no clear side refuses the wrap
  (`label-side`) when the label or a blocker is a far-line drop, and the row keeps one line. Two
  near-line labels that block each other are left to stage 9, as on one line. The validator reads
  the same predicate.
  A far-line member of a placed bundle (ticket 32) is no exception: 7f reserves its exterior room
  through the same writer and interval (`farLineBundleMember`, an amendment to ADR-0014 rule 2).
  Its label must stand outside the wrapped box, and 7e cannot open the gap. A near-line member
  and every member of an unwrapped bundle keep rule 2: no label room.
- **Feed order and G5** (tickets 25 and 27). The clusters keep the row order in x, so the far
  anchors of one wrapped row keep the order they have on one line. That says nothing about a hub
  that also feeds another row, or about a face order that a later round proposes (Section 4, open
  points).
- **A stagger beside a wrap** (ticket 25). `seatFeeds` widens the ordinary parent of a stagger row
  (`stagger.ts:191-269`). A row whose parent is a member of a selected wrap is no stagger
  candidate ("its parent stands in a wrapped row"). A row of tickets 23 and 24 has no routed link,
  so no member of it is a parent.
- **R3.** Stage 4 keeps its row order. Stage 5 can reserve a different slot assignment for a
  free overlay wrap (Section 5). The records are sorted by id (Section 7). Every fixture of Section 13 has a twin with the nodes,
  the groups and the links declared in reverse; the twin is compared by the projections that the
  R3 gate reads (`npm run r3`), not by its bytes.
- **Cantons** (ticket 30). A member of a canton may write `lines`, and it wraps as a plain row does.
  Ticket 30 measured the three predicates that a taller member could fail, on ten sheets
  (the comments of ticket 30), and none fails, so no refusal `canton-seat` exists (owner
  ruling 2026-12-03). The band: `stackBands` in stage 5 and `reseatBands` in stage 6
  (`rows.ts:66-86`) seat each band at the bottom of the band above plus the larger of the tier gap
  and `gapBandDemand`, so a taller member makes its band taller and every lower band moves;
  `gapBandDemand` reads title and bus bands, not a member height. The frame containment: the member
  frame and the canton frame are derived after placement (`deriveFrames`), so they grow with the
  member. The separation of two frames: in y the bands keep it; in x a wrap only makes the member
  narrower, and stage 5 does not close up a band with a frame (`placed-wrap.ts`, `placeRowWraps`), so
  the frame column rules of stages 6 and 7f stand. The seat-set solver reads no wrapped row
  (`seatSetScope`). A later change of stage 6 that lets a taller member fail adds the refusal.
  A member with no routed end keeps its one-line span when a routed link of the canton passes its tier. An overlay end on the member does not give up that room.
  Stage 5 records the span in `feedSpan`. The cell and its frame hold the span even where the bodies
  leave that room free. A keyed sibling row still runs the stage-4 member-order pass. Its overlay
  body proxy does not split linked siblings on account of a cross-tier overlay of the keyed member
  when the author lets overlays pass over bodies.
- **`moveBeforeGrow`.** The rules above hold in both modes.

**The known problems of B, and the rule for each:**

| Problem | Rule |
|---|---|
| The row is wider than with option A | Accepted with the ruling. `WIDTH_BUDGET_UNMET` reports a budget that no count meets (Q9); no formula stands in for the plan (3.7). |
| The picture slants, and reads in x | Accepted with the ruling. The fill is 3.3; the selector adds no line that does not pay (R1). |
| The duo gains little side by side | Section 6: placed, not declined; the gain is stated (R3). |
| No straight way for an overlay link with the option off | The decline `overlay-option-off` (R2). |
| A plain hub cannot stand over every stem | No hub is widened; the link takes a stepped part or the row is refused (Section 4, ticket 27). |
| The cluster must stay at the face end | The node guard of Section 7; `held` in the placed wrap; the validator. |
| The freeze reads a stagger row by centres | A placed wrap is read line by line (Section 7). |
| A grown body, a trimmed body or a label cut closes a stem corridor | The node guard and the cut preflight of Section 7. |
| A face too tight for wide strokes | The refusal `face-pitch` (3.4). |

## Section 10: Failure and diagnostics

No wrap is dropped in silence (R6).

| When | Code | Severity | Result |
|---|---|---|---|
| parse | `LINES_SHAPE`, `LINES_FLANK`, `LINES_GROUP`, `INVALID_TYPE` | error | no layout |
| stage 1, a rule keeps the row on one line | `ROW_WRAP_DECLINED`, with the reason and the owners | warning | one line, no stagger, no further run |
| a placement run cannot keep the wrap | `ROW_WRAP_REFUSED`, with the refusal, in the run that has the row on one line | warning | one line |
| `auto` with no budget | `ROW_WRAP_NO_BUDGET` | info | one line |
| the budget is not met | `WIDTH_BUDGET_UNMET` (today's code) | warning | the narrowest published result |
| an overlay link of a wrapped row is published with a bend | `ROW_WRAP_CHORD_BENT` | info | today's path |
| a label room would split a wrapped row | `LINK_LABEL_ROOM_UNRESERVED` (today's code) | warning | no room; stage 9 decides |

`lines: 1` gives no note. A request reports one thing: the first decision of Section 1 that holds.

**Declines** (`ROW_WRAP_DECLINED`), decided in stage 1 by `planWraps` from the expanded document
and the resolved links before any bus. The first that holds is the reason. A ticket that ships a
case removes its temporary reason and changes no other row of this table, so an input that a
shipped ticket declines keeps its reason.

| # | Reason | The object and the rule | Owners named |
|---|---|---|---|
| 1 | `ranks` | The source became two or more rank cells, or has a child frame. | the source |
| 2 | `one-unit` | Fewer than two wrap units. | the source |
| 3 | `link-inside` | A routed link of the class "between units" (ruling N4). A routed self-link also declines the row because its loop needs room. A duo link is "inside a unit" and is not read. | the links |
| 4 | `same-tier-link` | A routed end of the class "level". Such an end has no facing face. | the links |
| 5 | `end-face` | A routed up or down end with an authored `side` that is not the horizontal face toward its far node: `top` for up, `bottom` for down (ruling N3). Also the far end of such a link, when its authored `side` does not look at the row. An overlay end is not read. | the ports |
| 6 | `shared-port` | A port of a member carries two or more routed ends out of the row, or the far port of a routed end out of the row carries a second link, of this row or of another (7d takes the mean of all links on a bar port, Section 4). One port has one stem, at both ends. | the port and its links |
| 7 | `group-link` | A routed end out of the row is a member of a group-link (7d draws it as no bar link). | the links |
| 8 | `overlay-option-off` | `overlayOverBodies` is not `true`, and an overlay link has one end on a member and the other outside that member's unit. | the links |
| 9 | `bundle-order` | On a held face, strict authored order keys interleave two bundle blocks, or put a single routed drop or a port with an authored side inside a bundle block. A bundle between units is `link-inside`. Links with `route: straight` or `route: orthogonal` are not bundle members. | the constraining face ports and bundles |
| 14 | `unbuilt-routed-end` (until ticket 25) | A routed up or down end. | the links |
| 17 | `unbuilt-placement` (ticket 22 only) | Every request that would be `wrap`. Ticket 23 removes it. | the source |

**Refusals** (`ROW_WRAP_REFUSED`), raised from stage 5 on, each with the row and the thing that
failed:

| Refusal | Stage | Names | Attainable when the source | Ticket |
|---|---|---|---|---|
| `bands` | 5 | every selected wrap of the failing band, sorted, and the predicate of `validateSkeletonBands` | is selected | 23 |
| `unit-apart` | 5 | the unit and the node between its nodes | has a unit of two nodes | 13 |
| `bundle-order` | 2 or 5 | the held face, exposing port, constraining keys and bundle | a newly allotted or deferred side puts an authored key inside a bundle block | 32 |
| `face-pitch` | 5 | the node, the face, the two links, the pitch they have and need | has both named drops on the same node face | 25 |
| `stem-pair` | 5 | the unit, both links and faces, and the measured and required centre distances | has opposite routed stems whose local stage-5 seats do not clear | 26 |
| `overlay-beyond-bar` | 5–7e | each overlay link and the feeding bar on its approach | has no reserved approach past a feeding bar, including to a separate group on the bar's tier | 26 |
| `far-face` | 5 | the link and its two ports | has that routed drop between the named ports | 25 |
| `stem-blocked` | 5 (plan), 5–7e (corridor, bar crossing) | the link and the blocker | the kept checkpoint has that routed drop and the named blocker | 25, 30, 57 |
| `bar-slot` | 5–7e | the link, the bar port, the wanted and the given x | the bar check on the kept checkpoint gives the same reason and coordinates | 25, 30, 57 |
| `overlay-crossed` | 7e, on a 7f preview | the two overlay links | is in a canton and both links feed its row | 30 |
| `overlay-pill` | 7e, on a 7f preview | the overlay link and the foreign pill | is in a canton and owns a link end or the pill | 30 |
| `stem-shape` | 7a, 7f | the link and the shape or the lane | has a routed end to a node of no bar group, or a routed link that skips a sub-tier | 27 |
| `bundle-bent` | 5–7e | the bundle and the end that cannot keep its fixed path | the bar check on the kept checkpoint finds a displaced member or neighbour, the bundle needs a counted merge, or its plain-hub path turns | 27, 32, 57 |
| `label-side` | 5 | the labelled drop and every drop or label that blocks both sides | has that labelled routed drop and the blockers are other drops of the row on the same face | 28 |
| `no-gain` | 5 | the row (`auto` chose one line) | writes `lines: auto` | 29 |
| `test` | 5 | the row (`testWrapRefusals`) | is selected, and only inside a run with that test option (Section 7) | 23 |

For `stem-pair` the message names the unit and both links with their faces. It gives the measured
and required distances. The proof holds the body size, face orders and scalar pitches of the
unit. Restore checks the face ports by ID against the resolved inputs. Stage 5 and restore
reserve scalar pitches through the same bundle member faces and measure the body with the
same sizing rule. A larger claimed body can line up opposing stems, so a lower bound is not
enough. When the member's height cannot clear the stems on its own, its held faces sort by
reference coordinates from measured ports in source order. The stage-5 sorter puts idle
ports last, keeps authored seats and keeps each keyed bundle in its common order. Restore
reads that order and never uses an index from the proof to seat a port. It derives each held
anchor and uses the same opposite-stem predicate as placement. The nearest points are the
anchors. Restore does not place the failed row or its feeding bars again.

For `bundle-order` the proof names the stage that refused (`phase`). Restore reads the stage from
the stage-2 rule for the exposing port alone (`sidesOneSettles`): stage 2 settles the side when a
grid chain, a duo face or a lift face fixes it, or when its tier votes win against every lateral
vote. Then the phase must be `sides-one`, else `sides-two`. Restore allots no side.

For `overlay-crossed` and `overlay-pill` the proof names the link and its path piece by index,
and for a pill the named port. The refusal keeps the rejected stage-7f checkpoint and the named
paths. Restore checks the checkpoint against the same document and wrapped member, validates
the whole path of each named link against that geometry, and reads any pill from the checked port.
It then uses the writer's crossing or painted-contact predicate on those pieces. Restore does
not rerun placement or the router.

From the stage-5 freeze to 7e, the row-wrap check keeps a rejected checkpoint for a blocked
stem, a bar-slot refusal or a bent bar drop. If the stage-5 plan finds a blocked stem, it
finishes the draft row so the freeze can test the actual blocker. A refusal after the freeze
also keeps the immediately preceding publication. Restore checks that the predecessor could
publish with the same wraps. It collects all faults of the rejected boundary before it checks
the claim for the named row. It does not plan the row again.

The stem check reads the installed member boxes and port anchors. The bar check reads the
skipped tiers or fixed lane runs for `transit`, the slot allocator for `prediction`, and the
installed drop by link ID for `path`. It reads the installed member and bar anchors for a bent
neighbour. A bent member uses the predicted or installed bar slot, whichever failed first.
The refusal must give the same owners, reason and coordinates as the check. A counted merge
stops stage 7e before it derives paths, so that predecessor cannot certify an installed path
refusal.

The plain-hub gap check in 7f keeps its own gap refusal records (ticket 27). A blocked stem
keeps the rejected bands checkpoint. Restore reads the reserved paths and the far-line stem
from the checked checkpoint and uses the same corridor predicate as the writer.

`retries-spent` is the refusal that `ROW_WRAP_REFUSED` names for a request that is `one-line`,
`spent`. It is no entry of `wrapInput.refused`.

The first run with a plain far-line end reads its 7f result inside the same bounded retry as the
stage-5 proof. It saves the refusal witness and retries on one line. Both restore paths check the
witness against the resolved ends and the saved measurements. Neither assigns a gap row again.
A trial that cannot keep the wrap leaves the previous placement in place.

`lost-lines` is no refusal. It is the error of `validateRowWraps` (Section 7).

A declined or refused authored key is a warning and a drawing, not an error (ruling Q5).

Ticket 30 removed the decline `unbuilt-canton`. The refusal `canton-seat` that this table had for
it was never built: no stage can raise it (Section 9, "Cantons"), and restore rejects a stored
`canton-seat` as a refusal with no owner.

Counters for ticket 08: wrapped rows, lines, far-line ends, bent overlay links of wrapped rows,
wrap probes. Ticket 30: the first four are `snapshot.counters.rowWraps` of the score (`rows`, `lines`,
`farLineEnds`, `bentOverlay`; present only when a group writes `lines`), read from the published
model; `bentOverlay` and the note `ROW_WRAP_CHORD_BENT` read one predicate (`bentWrapChords`,
`pathBends`). The wrap probes are a count of the command, not of the model:
`attemptCounters.wrapCost.probes` (and `starts`, `env.wrapStarts`).

## Section 11: Width

72 nodes of 110 x 50 px, anonymous ports, default strokes, one way. The envelope of the bodies in
px; the group box adds 40. **Computed** from Section 2 by the rules of Section 3
(`/tmp/field12/rev2/plan.py`; the closed form of 3.7 agrees with the sweep for 72, 70 and 7 units
on 2, 3, 4, 6 and 8 lines). No number is measured on a run. Ticket 21 computes the tables again
from the code as a unit test, with these exact values.

| 72 nodes, 110 px | 1 line | 2 lines | 4 lines | 6 lines | 8 lines | one period (72 lines) |
|---|---|---|---|---|---|---|
| routed, 4 uplinks to 4 hubs | 9446.5 | 6088.5 | 5332.5 | 5080.5 | 4954.5 | 4618.5 |
| routed, 1 uplink | 9446.5 | 4792.5 | 3388.5 | 2920.5 | 2686.5 | 2062.5 |
| routed, 2 x 2 bundled uplinks (2 hubs, a bundle of 2 to each; ticket 32) | 9446.5 | 6685.25 | 6325.25 | 6205.25 | 6145.25 | 5985.25 |
| routed, 1 x 2 bundled uplinks (1 hub, one bundle of 2; ticket 32) | 9446.5 | 5425.25 | 4435.25 | 4105.25 | 3940.25 | - |
| overlay under `overlayOverBodies: true` | 9446.5 | 4712.5 | 2345.5 | 1556.5 | 1162 | 110 |
| rejected option A, routed, 4 uplinks | 9446 | 6324 | 4884 | 4404 | 4164 | - |
| rejected option A, routed, 1 uplink | 9446 | 4902 | 2878 | 2202 | 1865 | - |

- **The bundle rows.** A face with a bundle member stands every port at the member pitch, 17.5
  px, and its end inset is 18.75 px (Section 2). Four ports: `S = 52.5`, `shift = 18.75 + 52.5 +
  11.5 = 82.75`, against 63.5 for four single uplinks. Four units on two lines stand at 0, 82.75,
  185.5, 268.25. The row with 2 x 2 bundles is 10 to 24 percent wider than the row with four
  single uplinks at 2 to 8 lines, and it gains 29 to 35 percent on its one line.
- For this row of 72 x 4 routed links the least width is 110 + 71 x 63.5 = 4618.5 px (3.7). A budget of 1600 px is
  not reachable with routed links out of every node. With overlay links under the option the row
  is 1556.5 px at 6 lines.
- B is 9 to 19 percent wider than the rejected option at 4 to 8 lines with four uplinks, and 18
  to 44 percent with one. The owner accepted that with the ruling.
- With named ports (24 px pills, `q = 15`, `a = 17.5`): 5604 px at 8 lines with four uplinks, and
  12 px more for each line gap.
- The slant: at 8 lines the last line stands 192.5 px right of the first with one uplink and
  444.5 px with four. The group box has two empty corners.
- The sketches: 12 nodes on 3 lines, envelope 646.5 px with one uplink and 742.5 px with two.
- The duo: Section 6.

## Section 12: Which field shapes wrap, and after which ticket

| Field shape | Wraps after | What it needs, and what keeps it on one line until then |
|---|---|---|
| Single leaves with routed uplinks under bars | **25**, when each leaf has one link to each bar. **32** when a leaf has two or more parallel links to one bar (a bundle, ruling R4). | A port of its own for each end, at both ends; the slot of each bar at the stem's x (Section 4). Before 25: `unbuilt-routed-end`. Before 32: `unbuilt-bundle`, and one leaf with a bundle is enough to keep the whole row on one line. Links with labels: **28**. Links down to hosts in the same row: **26**. Hosts under plain leaves (a row of hosts, each with one uplink to its leaf): **27**. |
| Leaf duos (a routed duo link between two leaves) | **13**, and the ticket of the duo's uplinks: 24 for overlay uplinks under the option, 25 or 32 for routed uplinks under bars. | Until ticket 13 the link joins two units: `link-inside`. After it the duo is one unit, side by side (ruling R3). Routed uplinks gain 20 to 36 percent (Section 6). With overlay uplinks the units stand on shared columns. |
| Overlay-only sheets with `overlayOverBodies: true` | **24**, for a row group that is no canton member. | Nothing is reserved; the row stands on shared columns. A labelled overlay link: **28**. A mesh among the members is drawn as overlay links, with no bus. With the option off the row is declined (`overlay-option-off`, ruling R2), in every ticket. |
| The generator's iBGP leaf row (`leafs` is a member of the canton `as65000`) | **30**, and with it: 24 for the sessions; 25 for the physical links if `--bars` puts the spines in a bar group outside the canton, else 27; 28 for the label that every session carries; 26 or 27 for the host links. | Before 30: `unbuilt-canton`. With `--sessions`, the sheet has a routed link and an overlay session between each spine and leaf. With `--overlay-only`, both rows stand outside a canton and there are no routed links. By default in `--mode ebgp`, each leaf has its own group. An explicit `--lines` request writes one shared leaf row. |

What no ticket of this split gives: a row with a routed link between two of its units that is outside a
duo; a row with overlay links out of it with the option off; a row whose links leave by a lateral
face or go to its own tier.

## Section 13: The tickets

Each is one review step. Each keeps every sheet without the key on its layout hash. **The proof of
that is an explicit count:** the compare of the branch against its base (`npm run gate:compare`,
`scripts/gate-compare.mjs:77-94`) reports zero changed hashes for the sheets that the base has,
and the ticket's comments record that count. A green `npm run gate:branch` is not enough: it fails
only on a worse or a newly failing row (`scripts/gate-branch.mjs:205-209`).

Every fixture stands in `goldens/synthetic/` and has a twin with the declarations reversed (R3,
Section 9). A fixture gives its nodes an authored `size`, so the numbers below are exact.

A row of a case that no shipped ticket builds is declined by a temporary reason (Section 10, rows
9 to 17); the ticket that ships the case removes the reason.

| # | Ticket | Scope | First step: measure and report | Accept |
|---|---|---|---|---|
| 20 | **The key and the words** | Parser, errors, `schema.md` (with the sentence "no effect before 0.5.0"), `GLOSSARY.md`, `CONTEXT.md` (Section 1 and the vocabulary). | - | `a-lines-key-on-a-bar-is-an-error`: a table test of Section 1, every row. Zero changed hashes. |
| 21 | **The plan, a pure function** | `src/layout/row-wrap.ts`: `wrapFill` (3.3), `wrapLinesY` (3.8), `wrapPlan` (the pitch rule of 3.4, the rules of 3.5 with the stem rule, 3.6) and, apart from them, `chooseLines` (3.10). Input as 3.1. No model read, no model write. `wrapPlan` is not called for one line. | - | **Fill:** the table of 3.3; seven units with `N = 8` give `L = 7`. **Y:** four bodies 40 high on two lines: baseline tops 0, 0, 20, 0 give the translations 0, 81.5 and the tops 0, 81.5, 20, 81.5; baseline tops 0, 0, 0, 0 give 0, 61.5; equal bodies on three lines give 0, 61.5, 123. **Unlinked x:** the three rows of the table of 3.6. **Echelon:** 0, 27.5, 133, 160.5 and 0, 63.5, 169, 232.5 (3.7); both ways 0, 39.5, 145, 184.5; the wide unit 0, 27.5, 27.5, 323, 350.5, 378 with envelope 488. **Stems of two units:** three units of 110 px, one up end at the offset 94 with the stroke 36 (`weight: 24`), hull reach 28.75, three lines: 0, 46, 92 (the body rule alone gives 0, 44.75, 89.5 and 8.75 px visible between two stems); the same with the end at the offset 92.75: 0, 46, 92, where the body rule and the stem rule are equal. **Face offsets:** a cluster at 70 and 94 with another port between: 0, 51.5, 157, 208.5; a last port 30 px from the edge: 0, 41.5, 133, 174.5; up 82 to 94 and down 17.5 to 47.5 (unequal pitches): 0, 59, 164.5, 223.5; a hull of 135.25 on a body of 110 (a lateral pill): 0, 41.25, 146.75, 188. **Pitch:** two cluster ports 12 px apart with strokes 3 and 3 refuse `face-pitch`; with strokes 1.5 and 1.5 they pass; 13 px apart with 3 and 3 they pass. **No floor:** four units of 130 px with one up end at the offset 22.5: two lines 0, 119, 153, 272 (envelope 402); four lines 0, 119, 238, 357 (487). **Tables:** the rows of Sections 6 and 11 that B computes (not the two rows of option A, not a dash cell), at 2, 4, 6 and 8 lines and the one-period column, to the quarter pixel; the 1-line column is the test's own sum of widths and gaps, outside `wrapPlan`; the closed form of 3.7 for 72, 70 and 7 units on 2, 3, 4, 6 and 8 lines. **Oracle:** a test helper written without the plan's inequalities and without its hulls. The generator of the test keeps, for each unit, the raw rectangle of the body with its stroke, the raw rectangle of each routed pill with its stroke, the anchors of the cluster ports with the strokes of their links, and a row box padded by a constant of the test. The oracle stands these at the plan's left edges and tops, makes each stem a finite vertical segment from its anchor to the edge of that box, and measures segment to rectangle and segment to segment: a stem to a body of another unit, 10 px visible (`10 + (s + body stroke) / 2` from the centre line); a stem to a pill of another unit, `(s + pill stroke) / 2`; two finite stems (also with disjoint y ranges), `10 + (s + t) / 2`; two neighbours of a line, the given row gap. A stem is not measured against the body and the pills of its own unit. **The oracle is tested alone:** a passing placement with one unit moved 0.5 px across an equality (the 133 of the one-end echelon, the 46 of the stroke-36 row, the row gap of a line) is rejected by the oracle with no call of the plan. A disjoint-range stem pair with a vertical gap of 0.25 px passes at 55 px horizontal clearance and fails at 54.5 px. **Random:** 200 seeded rows (widths 50 to 400, baseline tops 0 to 30, 0 to 6 cluster ports each way, link strokes 1.5 and 3, pill strokes 1, 2 to 8 lines): the oracle passes or the plan refuses the exact two links with insufficient pitch. Pin 183 refusals, 17 placements, and 1 placement with stems both ways. Another 200 rows with valid face pitches give 25 `stem-pair` refusals and 175 placements, including 75 with both directions and 25 with both ends on the shorter member of a unit. **Selector** (`chooseLines` on literal boxes; heights 90, 161.5, 233, 304.5, 376 for 1 to 5 lines): widths 900, 600, 650, 500 with the allowance 620 give 2 (the least count that fits); 900, 700, 720, 500 with 550 give 4 (a later fit); 1000, 700, 600, 560, 555 with 100 give 3 (a line must pay); 1000, 928.5 with 100 give 1 (a tie: the line saves the 71.5 px it adds); 1000, 700, 700, 300 with 100 give 2 (a plateau); 1000, 700, 750, 300 with 100 give 2 (a rise); one box of 300 with 100 gives 1; 1000, 800 with 100 gives 2; the falling-height plateau of 3.10 gives 3. **Finite clearance:** widths 50, 110, 50, 50, 110 on three lines, baseline tops 0, 20, 0, 0, 0, stroke 36 and a same-line left pill: the second period moves from 150.5 to 152.5 px. Widths 110, 50, 110 on two lines with a stroke-54 up stem: the last unit stands at 131.75 px. The opposite stroke-45 stems on three lines with baseline tops 0, 50, 0, 0, 0 and with 39.75 in place of 50 take the second period at 133 px. Widths 50, 110, 110 on three lines with a stroke-108 up stem on unit 2: unit 3 stands at 135.25 px. **Order:** widths 104, 104, 104, 260 on three lines with down offsets 88, 88, none, 244 give 0, 99.5, 199, 125.5. **All pairs:** three 50 x 40 units with stroke-36 up and down stems on the middle unit refuse `stem-pair` (43.86 px versus 46). In the five-unit row whose last unit contains 40 px and 100 px members, the local down anchor y of 40 puts period 2 at 133 px. At the 74.98 px vertical equality the lower unit stays at 0. Baselines 0.01, 0, 3.26 give 0, 0, 158.75. The diagonal equality gives 119.75, and a shortfall beyond `EPS` takes the next quarter pixel. The stroke-36 lateral pill on the overlay layer gives 150.5 px. |
| 22 | **Stage 1: units, requests, the input, restore** | `wrapUnits`; the classes of 3.2; `planWraps` with the order of Section 1 and the reasons of Section 10; `WrapInput` with the budget bit and its way through the driver, `ResolveOptions.wraps`, `env.wrapInput`; `NormalisedFrame.lines`; `wrapRequests`; both restore paths with the stage-1 projection and the one-line predicate; `wrapInputFault`; the freeze; the exclusions from the stagger, the column and the lift. Every request that would be `wrap` is declined (`unbuilt-placement`): no row is placed, no bus is declined. | - | **Reasons:** a table test on resolve with one sheet for each reason that can be first in this ticket: 1 to 14 and 17, with the reason and the owners; two reasons on one row give the first. The sheet of 17 is an unlinked row. The sheet of 13 is an anonymous overlay triangle of one class with the option on, and it keeps its mesh bus. Reasons 15 and 16 cannot be first while 14 matches every routed end: their predicates are tested alone here, and their sheets are fixtures of ticket 25. **Exclusions:** `a-group-with-lines-one-does-not-stagger` (a budgeted fan that staggers without the key); `a-keyed-row-is-no-column` (a row that `admit` takes today); `a-keyed-row-does-not-rise` (the lift). **Requests:** `a-ranked-group-with-two-ranks-keeps-one-line` (the request names the source and two cells); `an-empty-keyed-group` and `a-keyed-group-of-one-node` (`one-unit`). **Budget bit:** two unlinked nodes with `lines: auto`: with `layout.maxWidth: 500` the published first run says `fits`, without it `one-line`, `no-budget` with `ROW_WRAP_NO_BUDGET`. Each through `fitWidthBudget` itself, in a stagger trial of it, on a model saved before stage 5 and on a frozen model. **Restore**, each on a model before stage 5 and on a frozen model: a missing request; a request for an unkeyed group; a decline of an eligible row; a changed reason; a `wrapInput` that refuses an unkeyed group; a `wrapInput` and requests that agree with each other and not with the document; a two-rank source after one save and load. Before stage 5 also: a changed attachment of a link, and a mesh bus that the fresh resolve does not give. Frozen also: two nodes of a declined row at (0, 0) and (0, 61.5) are rejected by the one-line predicate. **No key:** an unkeyed sheet on its last allowed run (`testMaxReruns: 0`) and under a width budget has no `wrapInput`. Zero changed hashes. |
| 23 | **Stage 5 places a row with no link out of it** | Integer `N`, rows of unlinked members (every other row has a decline). The placement of Section 9, stage 5, in the order of the sorted requests; `PlacedWrap`; the readers and writers of Section 7 marked 23; `validateRowWraps` rules 1 to 5 and 8; the attainable refusals; the cut preflight with one reporting function; the refusal `bands` with all its owners; the baseline search with its two probes, `spent`, the comparisons, `withdraws`, `fixedWraps`, `testWrapRefusals`. Adversarial review. | (a) Read the lines marked (r) and 23 in Section 7 and list each writer as "skips a placed wrap", "moves the whole group" or "defect". (b) Lay out 200 seeded sheets with keyed unlinked rows of mixed sizes, titles, other tiers with links and labels, in both modes of `moveBeforeGrow`: report the count of `lost-lines` (the aim is 0) and of blocked cuts. | **Placement** (the installed model against the plan's numbers): `a-wide-node-sets-the-pitch-of-its-period` (100, 400, 100, `lines: 2`: 0, 0, 421.5; box 561.5 with no title floor); the six-unit row on 2 and on 3 lines (643, 821.5); `a-short-last-period-stands-at-the-start-of-its-lines` (5 nodes, `lines: 4`); `a-row-of-three-nodes-with-lines-four-stands-in-three-lines`; tops 0, 61.5, 123 for heights 40. `a-keyed-row-beside-a-legacy-stagger`: a stagger that exits downward keeps the geometry it has with the key removed. `a-named-side-pill-on-an-unlinked-row`: the pill clears the next unit of its line. **Cut:** `a-label-room-cut-never-splits-a-wrapped-row`, once for each of the three callers, from another tier with a lane and a mesh riser beyond the split: `LINK_LABEL_ROOM_UNRESERVED` names the row; no node, lane or riser moved. `a-label-room-cut-left-of-a-wrapped-row-moves-it-whole`. `a-node-of-a-wrapped-row-does-not-step-out-of-a-chord`. **Retry**, each also with the declarations reversed, with the same map from source to outcome and the same counters: one row refused at start 1: one probe, one line, `ROW_WRAP_REFUSED`; rows A, B and C all refused at start 1: one probe, all three `test`; A refused at start 1, B at start 2, C at start 3: two probes, start 3 wraps no row, C is `one-line`, `spent` with `retries-spent`, and the cap is not touched; `testMaxReruns: 0`: no wrapped row and no probe. **Comparisons:** a refusal only in a placement of the stagger gate: that comparison is rejected and the baseline keeps its placed wrap and its `wrapInput`; three such comparisons: `wrapProbes` 0, `wrapStarts` 3, and `placements - gateRuns - wrapProbes` as on the run without the hook (no start credited twice). A round trial whose placement refuses the wrap: the trial is refused and the baseline stays. A stagger trial of the budget starts with the refused rows and the `spent` of its baseline, and a wrap refusal in it ends the trial. An unkeyed sheet on its last allowed run has no `wrapInput`. **Restore**, frozen: a swapped line; a moved unit; a changed `offsets` or `tops`; a member grown from 100 to 130 px wide with the record as it was (rule 3, `widths`), and with `widths` changed in both copies (rule 5: its neighbour of the line stands 121.5 from its left edge); a member grown from 40 to 70 px high (rule 3, `heights`), and with `heights` changed (rule 4: line 2 stands at 61.5 and needs 91.5); a `held` or `stems` entry on an unlinked row (rule 8). Two nodes at (0, 0) and (0, 61.5) with `wrapInput`, its frozen copy and both requests changed to a refusal `bands` and no placed wrap: rejected by the one-line predicate. A refusal `bar-slot` of an unlinked row; the refusal `test` outside a test run; an owner named twice; an unkeyed owner: each rejected. The third unit of 100, 400, 100 at 461.5 with the record and the boxes changed to match: **accepted** (valid reserved geometry). **Restore**, before stage 5: a selected request with any placed wrap is rejected. Zero changed hashes. |
| 24 | **Overlay links** | Section 5: the option on (nothing reserved, the faces not moved); the decline with the option off; the clique rule in `detectMeshBuses` with `canBeBus`; `orderNodes`; the two course filters and `hintRefusal`; the port trade and the end seat left as they are; the count and `ROW_WRAP_CHORD_BENT`. Removes `unbuilt-overlay`: a row is wrapped when its only links out of a unit are overlay links. | (a) The label step of Section 5, with its fixed outcome. (b) Read the writers of `overlay-place.ts` (`place`, `sweep`, `sweepMembers`, `stepOutOfChords`, `standLinklessBeside`, `orderNodes`) and list each as in ticket 23. | `a-wrapped-row-with-overlay-links-only`: 12 nodes of 110 px, `lines: 3`: left edges 0, 0, 0, 131.5 (x3), 263 (x3), 394.5 (x3); envelope 504.5; the slots of every member face **at the end of stage 5** equal those of the same sheet with `lines: 1`; the final port offsets are also equal, and the test asserts that no trade and no seat fired on this sheet; no link goes to the router. `an-overlay-end-seat-on-a-wrapped-row`: two bent overlay links share an end track after the wrap; the seat moves a free port; the row stays valid. `a-port-trade-keeps-a-wrapped-row-valid`. `an-overlay-chord-that-is-bent-is-counted` (one bent link, one note). `an-overlay-link-with-the-option-off-keeps-the-row-on-one-line`. **Mesh:** `a-mesh-bus-on-a-wrapped-row-is-declined`; `a-clique-across-a-wrapped-and-an-unwrapped-group` (A and B in the keyed group G, C in the unkeyed group H of the same sub-tier, one triangle: no bus, `wrapped-row`, the attachments and the anonymous ports of A, B and C as before any bus); `a-disjoint-mesh-of-the-tier-keeps-its-bus` (the same sheet with a second triangle in H); `a-named-bus-port-with-a-link-to-an-excluded-clique` (the near mesh is declined, `shared-port`); `a-mesh-of-two-rows-keeps-the-bus-of-the-unwrapped-row`; `a-declined-wrap-keeps-its-mesh-bus`. **Restore**, before stage 5: the triangle of one keyed group with a selected request and the bus, the bus ports and the attachments of its one-line resolution: rejected. `a-wide-title-does-not-reorder-an-overlay-row` (the box has room; `rowOrder` stays). `an-authored-lateral-side-on-an-overlay-end-is-kept`. `an-overlay-link-of-a-wrapped-row-takes-no-course` (one test for each filter) and no side hint. |
| 25 | **Routed drops under a bar, one way** (also the mirror above a bar) | 3.4 (held faces), 3.9, Section 4 (bar), `held` and `stems`, validator rules 6 and 7, the node guard for ports, the bar feed, the hint and course refusals for routed links, the stagger parent rule, the refusals `face-pitch`, `far-face`, `stem-blocked`, `bar-slot`. Open points: Section 4. | The first two rows of the open points of Section 4. | `a-far-line-node-under-a-bar-drops-straight` and its mirror `a-far-line-node-over-a-bar-rises-straight`; `a-node-with-four-uplinks-keeps-its-ports-at-the-face-end` (one, two and four ends in one row); `a-wide-node-in-an-echelon-clears-every-stem`; `named-ports-widen-the-line-gap`; `a-mixed-face-with-an-unused-end-slot`; `two-weight-two-links-keep-the-reserved-face-pitch` and a staged 12 px `face-pitch` refusal; `two-ends-on-one-bar-port-keep-the-row-on-one-line` and `a-bar-port-shared-with-another-row` (`shared-port`); `two-bar-faces-want-one-x`, `a-reversed-bar-order`, `an-idle-bar-port-pushes-a-slot` (`bar-slot`); `a-stem-between-two-bodies-at-the-least-distance` and 0.5 px less (`stem-blocked`); `a-long-side-pill-beside-a-stem`; `a-port-of-a-wrapped-row-takes-no-side-hint`; `a-stub-on-a-far-line-has-its-stem`; `an-authored-side-away-from-the-hub-keeps-one-line`. No far-line link goes to the router; zero bends; each stem interval covered by the published path. The sheets of the reasons 15 and 16 (a routed end to a plain hub; ends up and down), which can be first only when this ticket has removed reason 14. |
| 32 | **Bundles keep whole in one cluster** (ruling R4) | Adjacent bars follow the member blocks. Authored conflicts give `bundle-order` in stage 1, 2 or 5. | Below. | Below. |
| 26 | **Links both ways** | The down clusters; a bar above and a bar below. Only bars on both sides. Removes `unbuilt-both-ways`; the row with a plain hub on one side belongs to the later of tickets 26 and 27. | - | `a-row-between-two-bars-drops-straight-both-ways` (0, 39.5, 145, 184.5 for 110 px nodes with two ends each way); two ports of one member, one up and one down, at unequal pitches (0, 59, 164.5, 223.5); `a-port-with-links-both-ways-keeps-the-row-on-one-line` (`shared-port`). |
| 27 | **Plain hubs** | Section 4 (plain hub): the allowed shapes, `stem-shape`, how a 7f refusal reaches the first run, the hub's seat and growth, the families and blocks declined by resolve, the chord and span candidates, G5 on a hub that feeds two rows, a row that is itself a parent. | The last three rows of the open points of Section 4. | `a-far-line-node-under-a-plain-hub-takes-a-stepped-part` (the gap height by the formula); `a-wrapped-row-widens-no-hub` (both modes of `moveBeforeGrow`); `a-complete-block-into-a-wrapped-row-is-declined`; `a-hub-that-feeds-a-wrapped-and-an-unwrapped-row`; `a-wrapped-row-that-is-a-parent`; `a-residual-refuses-the-row`. |
| 28 | **Titles and labels of routed far-line links** | Section 9: the label support of a far-line link outside the group box, also when the link is one segment and when the part outside is too short; the title on a strip that every stem crosses. Removes `unbuilt-label`. It is no first protection: tickets 24 to 27 and 32 ship no label on a link of a wrapped row before it. | Stage 9 on a vertical that passes the row (`link-labels.ts:691-752`): where the label of a far-line link stands today. | `a-title-stands-on-a-span-free-of-stems`; `a-title-with-no-free-span-takes-its-halo`; `a-label-of-a-far-line-link-stands-outside-the-row`; `a-far-line-link-too-short-outside-the-row`. |
| 29 | **`lines: auto` and the budget** | Section 8, with `chooseLines` of ticket 21. | The open points of Section 8. | `a-row-wraps-to-the-width-budget`; `a-sheet-inside-its-budget-is-not-wrapped`; `a-budget-that-no-count-meets-is-unmet`; `a-wrapped-row-with-no-budget-keeps-one-line`; `two-auto-rows-of-one-tier-share-the-allowance`; `two-tiers-each-take-their-own-allowance`; a plateau; a one-line first run kept over the budget; a wide band that cannot shrink; the growth-choice run; an `auto` row with a mesh bus that chooses one line keeps its bus. |
| 30 | **Cantons, the cost guard, the counters** | The wrapped member of a canton; the measure found no predicate that fails, so no `canton-seat` (Section 9, "Cantons"). The cost test of Section 16, on a sheet made by a helper of the test (not by ticket 31's generator). The counters for ticket 08. Removes `unbuilt-canton`. | The band and the frame checks of stage 6 for a member that became taller (`rows.ts:64-77`). Done: none fails. | `a-wrapped-member-of-a-canton` and its sibling `a-wrapped-member-of-a-canton-with-overlay-links`; `a-canton-holds-a-taller-member` (in place of `a-canton-that-cannot-hold-a-taller-member`); the cost test (`test/pipeline/row-wrap-cost.test.ts`). |
| 31 | **The generator and the owner's renders** | `scripts/gen-fabric.mjs` gets `--bars`, `--lines`, `--overlay-only`, `--lag` and `--pairs`, so that each row of Section 12 has a sheet. Before and after pairs (`npm run gate:pairs`) for 4 x 24 and 4 x 72 in each mode; the before sheet has no key, so the base accepts it. `pipeline.md` Stage 5; ADR-0028 "A row wraps into lines in echelon". | - | The owner reads the pairs. |

| 54 | **Chord slot order** | Section 5. Stage 5 assigns a free overlay wrap to the same slots. | Measure proper chord crossings with the far face fixed. | The ticket sheet and its twin draw zero overlay crossing pairs. The two multi-chord sheets draw 14 and 18. The canvas, bends and labels stay. |

Order: 20, 21, 22, 23, 24, 25, 32; then 26, 27, 28 and 30 in any order; then 29; then 31. Ticket 13
(the duo) can start after ticket 23; its fixture with uplinks needs the ticket of those uplinks.
Section 12 says which field sheet has its row after which ticket.

**Ticket 32: bundles keep whole in one cluster** (ruling R4: two parallel routed uplinks from one
node to one hub must wrap in 0.5.0).

What was read: the pitch of a face with a bundle member (`sides-two.ts:1100-1113`); the bundle
order (`orderDistinct`, `src/layout/bundle-geometry.ts:96-119`; `orderBundles`, `:529-535`); the
block of a facing bundle (`block` in `prepareBundleGeometry`, `:569-664`); the lateral pairs
(`src/layout/bundle-ends.ts:44-51`); the tied components (`tiedPortComponents`,
`src/layout/sides-one.ts:39`); G6 `bundle-member-gap` (`gates.ts:190`).

What the code does today for a facing bundle between a member and a hub:

- Resolve forms a bundle of every two or more routed links of one node pair that leave on one
  side (`groupBundles`, `resolve/index.ts:284-320`). All ports of the bundle at a node are one
  tied component and take one side.
- Stage 5 raises the pitch of **every face that holds a member port** to
  `16 + widest member stroke` (17.5 px), for all ports of the face, before the nodes are sized.
- 7e orders the members, then stands the block at both ends from one **common start**: the
  greater of the two nodes' low face ends (after the ports that lead the block). It writes the
  member anchors at both ends and may grow either node to hold them. Where a limit stops that, the
  bundle stays bent.

So 7e is a second writer of the anchors of a held face, and it can grow a member. The rule of the
ticket:

1. **The block is part of the cluster.** The member ports of each bundle stand next to each
   other, in the order 7e gives them, at the member pitch. Two bundles of one face stand side by
   side in face order. The face has that pitch already (stage 5), so the wrap adds no pitch. Stage 1 declines an authored order that splits a block on a known face. Stage 2 or 5 refuses the same conflict when an allotment or deferred side exposes it. The saved witness names that port and side and the constraining authored keys. Restore checks those facts without assigning sides again. Geometry alone does not refuse: stage 5 places whole blocks. Stage 5 applies the common reference order, by authored keys and port id, before the hold; it does not change the order of the row or the bar stack.
2. **The wrap owns the member end.** Stage 5 stands the held run at the face end (3.4). For a
   bundle with a member port on a held face, 7e reads those anchors as the start of the block,
   records the member as the lead (`Bundle.lead`), and neither moves a port of the member nor
   sizes the member.
3. **The hub end follows or the row is refused.** A bar: the slots of the members stand at the
   members' x, by the bar rule of Section 4, at the member pitch. A plain hub: the block of the
   hub reaches the members' x inside the limits 7e reads, or the bundle would stay bent; a bent
   bundle with an end on a far line refuses the row (`bundle-bent`). A counted merge also refuses with `bundle-bent`, because the shared run needs turns. The one-line retry keeps the authored merge.
4. **The pitch rule of 3.4.** Two members of one bundle need `16 + (s + t) / 2`, which the member
   pitch gives. A member and a port of another link, or of another bundle, need `10 + (s + t) / 2`,
   which the same face pitch gives.
5. **The decline that stays.** A bundle between two units is `link-inside`. A bundle inside a duo
   is ticket 13's. A bundle to a node of the row's own tier is `same-tier-link`.

What it changes in the formulas: nothing in their form. The rules of 3.5 read the actual cluster,
and the equal-unit formulas of 3.7 hold with `a = 10 + p / 2` and `S = (k - 1) p`, where `p` is
the member pitch and `k` counts **all** cluster ports of the face. For 2 x 2 bundles: `a = 18.75`,
`S = 52.5`, `shift = 82.75`; two lines: `period = 110 + 52.5 + 23 = 185.5`. The width table has
the two bundle rows (Section 11). One thing does change against a row of single links: a single
link on a face that also holds a bundle stands at the member pitch too, so one bundle on a face
widens the whole cluster of that face.

First step (measure and report, before building): on `a-leaf-with-two-links-to-one-bar` on one
line and on a far line, read from the model after 7e: the anchors of the member ports at both
ends, which end 7e took as the lead, whether a node grew, the bar slots that 7d gave, and whether
the members are straight. Then the same with two bundles on one face and with a plain hub. If 7e
cannot be made to read the held anchors without a change of the block order rule
(`applyBundleOrder`), report that before building.

Accept: `a-leaf-with-two-links-to-one-bar-wraps`; `two-bundles-on-one-face-stand-side-by-side`
(four units of 110 px on two lines: 0, 82.75, 185.5, 268.25); `a-bundle-and-a-single-link-on-one-face`;
`a-bundle-to-a-plain-hub-keeps-one-line` (ticket 27, refusal `bundle-bent`); G6 `bundle-member-gap` and `parallel-clearance` hold; no member grew; the
width table row of Section 11 as a unit test of ticket 21's plan.

## Section 14: Rulings (owner, 2026-12-01)

| # | State | Ruling |
|---|---|---|
| Q1 | stands | The key is `lines: auto \| N`. |
| Q2 | **changed**, second ruling of 2026-12-01 | A far-line end keeps its facing face. Its link is one straight vertical through a reserved stem corridor. The lines stand in echelon; the routed ports stand at the end of the face. |
| Q3 | stands | Overlay links under `overlayOverBodies: true` are chords over bodies; nothing is reserved, and the row stands on shared columns. |
| Q4 | stands | `auto` with no `maxWidth`: one line and an info note. |
| Q5 | stands | A declined or refused authored key is a warning and one line. Section 7 says why that drawing always exists. |
| Q6 | stands | A chord family or a complete solid block into a wrapped row is declined whole. |
| Q7 | **falls away** | The fill is by periods. Only the last period may be short, and it stands at the start of its lines. No line is centred. |
| Q8 | stands | The unit is a node (later a duo) in one row group. No wrap of the groups of a tier in 0.5.0. |
| Q9 | stands, corrected | The width floor is accepted. It is the least box over all line counts, read from the plan. `w + (n - 1)(a + S + c)` is that floor only under the conditions of 3.7. `WIDTH_BUDGET_UNMET` reports the narrowest published result. |
| Q10 | stands | `lines: 1` is allowed and keeps the group off the stagger. |
| Q11 | **changed** | The stagger is unchanged: its record, its rules and its bytes. The row wrap has its own records. Every far-line link of a wrap is straight. |
| N1 | stands as "no size change" | No node of a wrapped row changes its size. There is no height cap. A face too tight for its strokes refuses the row; the wrap widens no face. |
| N2 | **falls away** | Inside a wrapped row no two far-line stems cross, with a duo or without. Nothing is counted. An overlay chord under the option is not a stem. |
| N3 | **changed** | An authored `side` on a routed end of a member that is not the horizontal face toward its far node declines the row (`end-face`). An overlay end is not read. No side hint is honoured on a port of a member, or on the far port of a far-line end. |
| N4 | stands | Every routed link between two units of the row declines the row (`link-inside`). Declare a duo to keep its link inside one unit (ticket 13). |
| R1 | **new** (was OQ1) | `auto` when no count fits: a line must pay for itself. The selector is 3.10, rule 2, stated exactly and tested apart from the geometry. |
| R2 | **new** (was OQ2) | Overlay links with `overlayOverBodies` off: the named decline `overlay-option-off`. |
| R3 | **new** (was OQ3) | The duo stands side by side in 0.5.0. The coordinator asks the field which layer its leaf uplinks use. |
| R4 | **new** (was OQ4; not the recommendation) | Bundles are in 0.5.0: two parallel routed uplinks from one node to one hub must wrap. Ticket 32 places bundles to bars. A conflicting authored order keeps one line (`bundle-order`), at stage 1 if the face is known or at stage 2 or 5 when the side settles. |

**Rejected: option A**, the first ruling of Q2 (a lateral face, one bend, a wrap corridor between
shared columns). Two reviews found 13 blockers and 22 major findings in it. Most came from two of
its properties: ports change their face after sizing, and a new course runs inside the row that
stages 7a, 7c, 7d, 7f and 8, the validators, G5 and restore do not know. It also bends every
far-line link, grows nodes, and gives the lines different faces. Its advantage is width (Section
11) and the duo (Section 6).

Also rejected, as before: the top face with a jog in the line gap (two bends, link rows in every
line gap); `wrap: N` and `rowMax: K` as the key; a tier wrap in 0.5.0; the stacked duo.

Papers, outside the repository: the reviews `/tmp/field12/spec-review-astra.md`,
`/tmp/field12/spec-review-carbon.md` (option A) and `/tmp/field12/spec-review-b-astra.md` (this
option, Appendix A); the memo `/tmp/field12/q2/memo.md`. The text of option A is this file at
commit 4e70ae5f; the B spec before this revision is commit 593e8fb2.

## Section 15: Owner questions

| # | Question | Recommendation | The other choice |
|---|---|---|---|
| NQ1 | **The plateau in `auto`.** Rule 2 of 3.10 stops at the first line that does not pay. For 72 overlay nodes that is 9 lines (1070.5 x 662), because 10 lines have the same 8 columns; 12 lines give 807.5 x 876.5. | **Keep the rule as ruled.** It needs no constant, and the author who wants 12 lines writes `lines: 12`. | Take the least width + height over all counts (12 lines here). It looks over a plateau, and it gives a taller row than a reader of "a line must pay" expects. |
| NQ2 | **Wide strokes on anonymous ports.** Two links of `weight: 2` on neighbour ports at the pitch 12 fail G6 today on one line (measured, Appendix A). The wrap refuses such a row (`face-pitch`). | **One ticket outside this split:** the face pitch reads the strokes of its links (`10 + stroke`, as the bundle pitch does). The wrap then takes such rows with no change. | Leave it: weighted links wrap only with named ports (pitch 15). |
| NQ3 | **Labels on overlay sessions.** The generator's sessions all carry a label. If ticket 24's first step finds a label worse on a wrapped row, such rows wait for ticket 28. | **Move ticket 28 before 26 and 27** if the field's overlay sheets carry labels. The coordinator can ask with the question of R3. | Keep the order; labelled overlay rows wrap later. |

## Section 16: The cost

The field's concern: more lines must not cost more time.

- **What grows with the row:** one plan is `O(n^2)` pair tests for `n` units as the sweep is
  written, and `O(n L)` when each line keeps the running maximum of each bound (every bound of 3.5
  is "a number of `i`" less "a number of `j`"). `validateRowWraps` rule 5 has the same cost, and
  it runs at each protected boundary (`mutation.ts:393-403`). The proof and rule 7 read the model
  once for each far-line stem (`straightCorridorClear` scans nodes, ports, labels, lanes and
  bundles, `row-paths.ts:171-225`). `auto` adds one plan for each line count (Section 8).
- **What must not grow:** tiers, bands and regions (a wrapped row is one group in one sub-tier);
  the ELK graph; the lanes of 7a; the links sent to the router (a bar drop is built by 7d, a part
  by the gap plan); side-round and stagger trials (the row is no candidate). Placement starts: an
  integer adds none unless a row is refused, then two at most for a baseline search and one for
  each comparison or trial that the refusal ends (Section 7);
  `auto` adds two fit runs at most.
- **The acceptance test** (ticket 30): one sheet at 2 lines and at 6 lines, the same topology.
  Equal counts of fit trials, placement starts, wrap probes, ELK runs, router connectors and
  batches (`attempt-counters.ts`). The pair tests of the plan and of the validator are counted
  and reported. The wall time is recorded beside them, not asserted. Equal counts on one topology
  are a regression guard, not a proof of equal cost.
- **The test** (`test/pipeline/row-wrap-cost.test.ts`): a bar of 12 ports over 12 leaves, and a
  yard below with links that go to the router. At 2 and at 6 lines, and at `lines: 1`: 2 complete
  runs, 2 placement starts, 0 probes, 2 ELK runs, 2 router batches with 4 connectors. Pair tests: the
  plan 288 at both counts, the validator 2852 at 2 lines and 3312 at 6. The counters are
  `attemptCounters.wrapCost` (`attempt-counters.ts`).

The cost of a sheet with 400 overlay links and nodes of 24 to 46 ports is ticket 09's question.
The wrap removes only the cost of the holder tiers.

## Section 17: Not verified

Nothing in this spec was run, apart from one sheet of three nodes (Appendix A, finding 2). Each
open point has an owner ticket and a first step in the section named.

| What | Read so far | Owner |
|---|---|---|
| 7d as a prediction; drops that cross bars of one bar group | `bars.ts:48-124`, `337-349`, `434-469` | 25 (Section 4) |
| The gap plan with a deep tip; the shapes; a 7f refusal and the first run | `gap-plan.ts:1227-1247`; not `stemPlan`, not `gap-room.ts` | 27 (Section 4) |
| The 7c seat and spread for a hub that feeds a wrapped row | `centre.ts:285-294`, `385-432`, `992-1028` | 27 (Section 4) |
| A router channel between two hulls that touch | not run | 27 (Section 4) |
| The label of an overlay link under the option | `overlay-paths.ts:598-604`, `link-labels.ts:74-84`, `bands.ts:1609` | 24 (Section 5) |
| Stage 9 on a vertical that passes the row | `link-labels.ts:735-753` | 28 |
| 7e with a held face | `bundle-geometry.ts:80-119`, `529-664`; not `applyBundleOrder`, not `bundle-paths.ts` | 32 (Section 13) |
| The writers marked (r) in Section 7 | the second review's inventory | 23, 25, 27, as marked |
| `decideLifts`, the growth choice and the budget fits | `pipeline/index.ts:50-70`, `210-228`, `width-budget.ts:14-84` | 29 (Section 8) |
| The canton band and frame checks of stage 6 | measured by ticket 30: none fails for a taller member (Section 9) | 30, done |
| `overlayEndFixed` and the other tests of the overlay-course filter | `course-measure.ts:484-500` | 24 |

`dev-0.5.0` at 4e70ae5f has the same `src` and `scripts` as `main` at 4dc6d6e2, so the line
numbers hold on both. A builder on a later base checks them.

## Appendix A: Review dispositions (second review, `/tmp/field12/spec-review-b-astra.md`)

Each claim was checked in the code before it was taken. "Taken" means the smallest change of the
finding is in the section named.

| # | Finding | Disposition | Evidence, and where it is now |
|---|---|---|---|
| 1 | The sweep, shared columns and `auto` give different boxes; no theorem that more lines are narrower | **Taken**, with one difference. | 100, 400, 100 on two lines gave 400 by the old sweep and 521.5 by the old text; both kept the old rules. Now one definition: the pair rules of 3.5 with the column rule, the two-level sweep, the envelope as a union, the box as `contentBox` (`regions.ts:114-118`). The three examples are tests (3.6). The floor and the width formula are corrected (3.7, Q9). The difference: the review asks for the origin of a period by the greatest width of the whole period before it. That holds where no stem passes between two units. In an echelon the next period stands `a - c` (4.5 px) under the last unit of the period before it, which is what the stem rule allows and what the tables of the ruling were computed with; the column rule is therefore a rule of a pair, not of the row. |
| 2 | A face pitch can be too small for its own cluster once strokes count | **Taken**, the refusal; **not taken**, a wider pitch. | G6 is 10 px visible (`gates.ts:190-193`, `sheaf.ts:43-44`); `portPitch` reads pills only (`geometry/index.ts:46-53`). Measured on `main`: one leaf with two links of `weight: 2` and `route: orthogonal` to one bar, on one line, gets top ports at x 51 and 63 and fails G6 `parallel-clearance` (`/tmp/field12/rev2/w2.yaml`). So the pair is a defect of the face pitch on one line, not of the wrap. The plan checks every two stems of a cluster and refuses (`face-pitch`, 3.4); the wrap widens no face (N1). Owner question NQ2. Also taken: the two-line period is `w + S + 2c` (169 px for four ends); both end insets; actual face offsets; the claim "every two stems stand on different x" is gone (3.7). |
| 3 | The resolve input cannot be recovered at the stages that need it | **Taken.** One point **not taken**. | Early restore is `resolve(model.document)` with no option (`mutation.ts:770`); `withStyle` drops the key (`rank-cells.ts:136-139`); the expanded document is not expanded again (`rank-cells.ts:46-47`). Now: `WrapInput`, `WrapRequest` with the selected state, `PlacedWrap`; the key on the frame; `planWraps` before any bus; both restore paths (Section 7). Not taken: a second run of the failed geometry at restore. Revised by Appendix B, point 7: the refusal must be attainable for its source, and the row must pass the one-line predicate. |
| 4 | Finite retries do not give the promised one-line drawing | **Taken.** | `MAX_RERUNS = 3` is shared and the cap is checked before resolve (`limits.ts:13`, `place.ts:39`). Now: wrap probes outside the cap, two at most; the last run has no wrapped row; a trial refusal withdraws the trial (Section 7). |
| 5 | The common reader does not guard the writers | **Taken.** | `rowNeighbour` indexes `rowOrder` (`sides-two.ts:98-101`); `admit` reads no key and runs before the placement (`column-arrangement.ts:51`, `sides-two.ts:1126`); `orderNodes` packs an overlay row on one line (`overlay-place.ts:492-519`); `insertRoomAt` moves lanes and risers first and its callers record whatever it returns (`bands.ts:1321-1339`, `1524-1529`, `1650-1654`, `1758-1762`); the chord clearance moves one node between its x-neighbours (`chord-clear.ts:351-410`). Now: five answers in place of one reader, the table of writers, the cut preflight (Section 7). |
| 6 | "Reserves nothing" needs decisions on overlay ports and their order | **Taken**, with two choices of this spec. | Faces with no cluster are not moved (3.4). The port trade is legal, because a port with a routed link is not free (`overlay-nest.ts:37-41`, `125-142`). N3 reads routed ends only. The bus is declined on the membership before a bus exists (`mesh-bus.ts:202`). Choice 1: the bent count carries no reason; `publishedOverlayPath` returns no cause (`overlay-paths.ts:598-604`), and a new reason type is not needed for a count. Choice 2: the label path is a first step of ticket 24 with a fixed outcome, because only a run can show whether the wrapped row is worse than the one-line row (Section 5). |
| 7 | 7d does more than read one far port | **Taken** as the contract and the open points of ticket 25. | `desiredX` and the joint slots (`bars.ts:59-124`); `barLink` (`bars.ts:48-55`). Section 4; the declines `shared-port` and `group-link`. |
| 8 | The corridor is no route reservation | **Taken.** | `straightCorridorClear` leaves out titles (`row-paths.ts:168-225`). The stem interval is an obligation on the published path (3.9); the title claim of the proof is corrected (Section 4). |
| 9 | A deep tip gives no two-bend promise | **Taken** as the contract and the open points of ticket 27. | Section 4: the allowed shapes, `stem-shape`. |
| 10 | The cluster identity and the far order are not protected | **Taken.** | `trimmedBody` does not ask whether a node grew (`end-trim.ts:40-71`). `held` in the placed wrap, the node guard, the open points of Section 4, the stagger parent rule (Section 9). |
| 11 | Define each decline on the right object and stage | **Taken.** | The classes of 3.2; the table of Section 10 with objects, owners and one order; the temporary reasons in the same order; `drawn` is no input (`route/plan.ts:137`). |
| 12 | The budget needs observable inputs and outputs | **Taken** as the contract and the open points of ticket 29. | The driver strips the budget (`width-budget.ts:34-36`). Section 8; the cost bounds in Section 16. |
| 13 | The duo box and the label owner were split from their first users | **Taken.** | Section 6 (membership at stage 1, adjacency at stage 5, the box producer with ticket 13); `unbuilt-label` until ticket 28 (Sections 5, 9, 10). |
| 14 | Hashes, R3 and the reference generator need exact conditions | **Taken.** | `packRowsOf` returns near then far for a stagger (`grid.ts:523-524`), so no common "top to bottom" reader replaces it (Section 7). The count of changed hashes (Section 13). Exact values in every table (Sections 6, 11); the closed form with a short last period (3.7). |

The review's table "Which field shapes still wrap" is answered in Section 12. One row of it no
longer holds: the review says that two parallel uplinks to one spine keep the whole row on one
line. Ruling R4 makes that ticket 32.

Its section "Previous review dispositions" is taken as it stands: under B only the exact fill is
closed with no condition; the other five findings that the memo called absent return as findings
2 and 7 to 10 of this table.

## Appendix B: The targeted re-check (`/tmp/field12/spec-recheck-b-astra.md`)

The re-check named a fix for each open point. Each code claim was checked; none was contradicted.
After this revision the spec has no further review: each ticket has its own review on its diff.

| # | Point | Disposition | Where |
|---|---|---|---|
| 1 | Ticket 21, y: the plan had no baseline tops | **Adopted.** Baseline tops, the union height of a filled line, the translation of a line, the installed top of a unit; one function `wrapLinesY` for the plan and for stage 5. | 3.1, 3.8; ticket 21 "Y" (81.5 and 61.5) |
| 2 | Ticket 21, stems of two units | **Adopted, as spacing in the sweep**, not as a refusal: the distance is room that placement can reserve, and it changes no size. | 3.5; ticket 21 "Stems of two units" (0, 46, 92 and the equality at the offset 92.75) |
| 3 | Ticket 21, the oracle | **Adopted.** Raw rectangles with strokes, anchors, a padded row box; segment distances; own incidence left out; the oracle tested alone across an equality. The pill reach is `(widest routed stroke + pill stroke) / 2`. | Section 2, 3.1; ticket 21 "Oracle" |
| 4 | Ticket 21, the homogeneous minimum and the acceptance rows | **Adopted.** The minimum has its conditions and the counterexample (402 against 487); nothing prunes a count by it. Numeric B cells only, the 1-line column outside `wrapPlan`, `min(n, N)`, a literal vector and allowance for each branch of `chooseLines`. | 3.7, Q9; ticket 21 |
| 5 | Ticket 22, the budget bit | **Adopted.** `WrapInput.budget`, from the driver through every run and both restores. | Section 7 "The budget bit"; Section 8; ticket 22 "Budget bit" |
| 6 | Ticket 22, the decision table | **Adopted.** Sheets for the reasons 1 to 14 and 17; the triangle for 13 keeps its bus; 15 and 16 as predicate tests now and as sheets in ticket 25. | Ticket 22 "Reasons"; ticket 25 |
| 7 | Tickets 22 and 23, restore | **Adopted.** The one-line predicate for every request that is not `wrap`; attainable refusals with the kind of owner and the test-only reason in its context; the early path compares the stage-1 projection and the port identities with the same inputs, lifts included; a placed wrap before stage 5 is rejected. Restore requires **valid reserved geometry**, not the compact result. The grown member has its dimensions (100 to 130 px wide, 40 to 70 px high) and `heights` joins the record. | Section 7 "Restore"; Section 10; tickets 22 and 23 "Restore" |
| 8 | Ticket 23, probes | **Adopted.** Probes only in the baseline search; both counters monotone and outside the snapshot; a refusal in a comparison rejects it and restores the baseline policy; one owner for an exempt start; sorted requests and all owners of a band failure; `spent` and `budget` written only where a request reads them. One choice of this spec: a stagger trial of the budget has no probe of its own. | Section 7 "Refusal, retry"; ticket 23 "Retry", "Comparisons" |
| 9 | Ticket 24, mesh and the end seat | **Adopted.** The clique rule on member holders, declined whole before attachment; disjoint cliques kept; `canBeBus` counts no excluded clique, so a named bus port with a link to one gives `shared-port`. `seatOverlayEnds` is **allowed under its guard**: it moves free overlay ports only. | Section 5; ticket 24 |

Also taken from the notes of the re-check: one reporting function for the three blocked cut
callers; "`L` units" for the neighbour of a line.

