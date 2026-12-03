# Duo: two nodes with their links in a strip (design)

Status: design note, 2026-12-02 (field-2026-12 ticket 13). No code. The owner rules the four visual
questions of Section 14; Section 13 splits the build into tickets.

Code references are to `dev-0.5.0` at 6e053c05. The lines were read. The renders of Section 12 were
run on that commit. The "after" pictures are hand-made geometry on a real render: the theme, the
nodes, the pills and the frames are the engine's; the moves follow the rules of this note. They are
not pipeline output.

The pipeline's one rule is: never let a route, size or spacing be discovered during routing that
could have been reserved during placement.

## Problem

The field asks for "MLAG pairs as a primitive: two nodes, their peer links in a strip between
them, stacked when there are several" (report 0.4, item 11). Row wrap needs the same thing: its wrap
unit is "one node, or one pair (ticket 13)" (`row-wrap.md`, Section 6), and ruling N4 says that a
routed link between two units of a wrapped row must be modelled as a pair.

Today the engine has no such unit. Five things were measured on `dev-0.5.0`:

1. **Two labelled links between two firewalls lose both labels.** Two routed links between one node
   pair form a bundle (`groupBundles`, `src/resolve/index.ts:319-356`). A bundle member reserves no
   label room: `describedLink` returns false for `link.bundle` (`src/layout/run-label-box.ts:191-195`).
   So the gap stays at the two pills and the wire (36 px), and stage 9 gives `LINK_LABEL_OMITTED`
   twice. Picture: `fw-before.png`.
2. **Unequal weights shorten every label.** Three links of `weight: 4, 2, 1` stand at the bundle
   pitch, 16 px plus the widest stroke, for every port of the face (22 px). The labels stand above
   their links and are cut to `...` (`LINK_LABEL_SHORTENED` three times). Picture: `weights-before.png`.
3. **A child group as a pair frame breaks the row.** The field draws each pair as a group with a
   title ("pair frames"). A child group in a ranked parent stands on a rank of its own
   (ADR-0019). The single leaves drop to a second rank, and their uplinks take long orthogonal
   detours. Picture: `row4-before-child-group.png`.
4. **One link between two nodes gives no promise.** Only a lateral bundle seats two nodes side by
   side (`lateralPairs`, `src/layout/bundle-ends.ts:43-52`; `seatBundleNeighbours`,
   `src/layout/bundle-neighbours.ts:27-46`), and only in a free row. One link is no bundle. Row wrap
   counts nodes (`wrapUnits`, `src/resolve/wrap-requests.ts:30-32`), so such a row declines
   `link-inside`.
5. **The strip is the node gap.** With one unlabelled link on anonymous ports, the gap inside a pair
   is 21.5 px, the same as the gap between two pairs. Picture: `wrap-before.png`.

## Principles

Each decision below names the principle it follows.

| Id | Principle | Source |
|---|---|---|
| P1 | Reserve at placement. The router and stage 9 find nothing. | `AGENTS.md`; CODING_STANDARDS R2 |
| P2 | Redundant pairs sit side by side. | `quality.md`, checklist item 4 |
| P3 | A unit is a body: the wrap moves its box as one and never looks inside. | `row-wrap.md`, Section 6 |
| P4 | A label follows its run, and placement reserves its length. | ADR-0014 |
| P5 | The author states the intent with a key; a sheet without the key draws as before, byte for byte. | ticket 14 (`junction`), row wrap (`lines`) |
| P6 | Straight links between facing faces. | owner, 2026-11-03 |
| P7 | A frame exists for a title. No title, no band. | ticket 19 |
| P8 | Decide once and store the decision; a validator reads the record. | CODING_STANDARDS R1, R5, R11 |
| P9 | Keep output independent of incidental input order. | CODING_STANDARDS R3 |

## Section 1: The key

### 1.1 The name: `duo`

| Candidate | Why not |
|---|---|
| `pair` | The code uses "pair" for any two ports, nodes or stems: `pairPitch` (`src/layout/pair-pitch.ts`), `FacingPair` (`rows.ts`), `NeighbourPair` (`bundle-ends.ts`), "the pair rules" (`row-wrap.md` 3.5). A new term must not share that word. English diphthong. |
| `twin` | `w` (naming rule). Twins are equal; a duo can join two different nodes. |
| `tandem` | Means one behind the other. |
| `couple` | Diphthong; weak meaning. |

**`duo`**: Latin and Italian root, two syllables, Cyrillic "дуо" one to one, short in YAML. The
plural key is `duos`.

Words for `GLOSSARY.md` and `CONTEXT.md` (ticket D1):

| Term | Definition |
|---|---|
| **duo** | Two nodes of one row, written by the author, that stand side by side as one unit, with their duo links in a strip between them. _Avoid_: pair (any two things), MLAG pair (a profile word), twin. |
| **duo link** | A link with one end on each node of a duo. It runs straight across the duo strip. _Avoid_: peer link (in GLOSSARY.md a peer link is a rank term: a link that does not lengthen a rank path). |
| **duo strip** | The reserved space between the two facing lateral faces of a duo. It holds the duo links, their pills and their labels, and nothing else. |
| **duo stack** | The duo links of one duo, one above the other, in one order on both faces. |
| **duo frame** | The box around a kept duo. A label gives the frame a title. A duo frame is no group. |

### 1.2 The YAML form

A top-level map, like `groups` and `nodes`:

```yaml
duos:
  fw:  { nodes: [fw-1, fw-2] }                        # no label: an untitled frame
  p01: { nodes: [lf-1a, lf-1b], label: Pair 01 }      # a frame with the title "Pair 01"
  p02: { nodes: [lf-2a, lf-2b], label: Pair 02, titleSide: top, meta: { rack: r2 } }
links:
  - [fw-1.ha, fw-2.ha, { label: HA }]
  - [fw-1.sync, fw-2.sync, { label: state sync }]
```

| Key | Type | Meaning |
|---|---|---|
| `nodes` | list of two node ids | Required. The left node, then the right node. Both in one group. |
| `label` | string | Optional. It gives the duo frame a title (Section 5). The coercion and the warning `LABEL_COERCED` are those of a group label. An empty or white-space label is no label. |
| `titleSide` | `top` \| `bottom` | Optional, only with a label. The edge of the title, as for a group. |
| `meta` | map | Optional, only with a label. Written on the duo cell of the draw.io export (Section 10). |

Why this form (P5, P8, P9):

- **A key, not detection.** Detection would change every sheet that has two nodes with links between
  them in one row: a default change across the corpus. A title also needs text. The key changes
  nothing on a sheet without it. Detection stays possible later, as its own default change with
  before and after pairs.
- **Not a group.** A node belongs to exactly one group. A group as a duo costs a rank (finding 3) and
  takes the nodes out of the row that `lines`, a canton, the feed order and the title rules read. A
  duo leaves the group membership as it is.
- **Not a node key.** A relation of two nodes, written on one node, is either one-sided or written
  twice and checked for agreement. A top-level entry is written once.
- **An id.** The duo id is the key of every record (R11) and of the draw.io cell.
- **The list order is the left-to-right order.** The author writes the order, so it is meaningful
  and not incidental (R3). Stage 4 does not mirror a duo.

The top-level key list of the parser (`src/parse/index.ts:499`) gets `duos`. A sheet that
writes `duos: {}` is a sheet without duos.

## Section 2: Duo links

**A duo link is every link with one end on each node of the duo** (P2): routed and overlay, after a
group-link endpoint expands into its members. A link from a node of the duo to itself is no duo
link. No other link runs in the strip.

| The duo link | Result |
|---|---|
| no `route`, `route: straight` or `route: orthogonal` | routed, one straight horizontal segment |
| `route: overlay` (or an overlay class) | overlay, one straight horizontal segment, in the same stack |
| `route: bundle` or `route: merge` | the duo is declined (`route`, Section 8): the stack is no bundle |
| `route: stub`, `route: group-link` | as today: a warning and a routed link (M1 fallback) |
| an authored `side` that is the facing face | kept |
| an authored `side` that is not the facing face | the duo is declined (`side`) |

**Duo links form no bundle.** `groupBundles` skips every link that stage 1 marks as a duo link. So
findings 1 and 2 go away: a duo link is a described link (`describedLink` admits it, because it has
no `bundle`), and its pitch is the stack pitch of Section 4, not the bundle pitch.
A kept duo link also stays out of the mesh-bus candidate graph. An overlay duo link keeps its own path.

A duo with no duo link is allowed. It is two nodes that stand side by side as one unit, with the
node gap between them (for example two servers of one cluster).

## Section 3: The strip and its reservation

**The facing faces.** The right face of the left node and the left face of the right node. They
hold the ports of the duo links, and only them (Section 6).

**The width of the strip** is the row gap of the two nodes (`rowGap`, `src/layout/sides-two.ts:688`),
read with the duo links admitted as described links. It adds no new term; it is the largest of:

- the node gap, `nodeGap` (21.5 px by default);
- the two facing pills and the wire, `pL + pR + PILL_WIRE_GAP` (`sides-two.ts:50`);
- for each labelled duo link, the straight floor of `rowLabelNeed`
  (`src/layout/row-label-room.ts:29-37`): the label width, two shorten margins (2 x 8 px), and two
  times the larger pill half for a routed link (the sum of the two pill halves for an overlay link).

A duo link is always straight and level (Section 4), so the detour term of `rowLabelNeed` never
applies. P4: the length of a label is reserved by the same function that reserves it for any
facing link of a row (R1: one function, one predicate).

**Where and when.** Stage 5 reads the row gap of the two nodes, as it does today for every two row
neighbours, and node positions carry the width. Stage 5 then writes the placed duo (Section 9). The
strip is a reservation of stage 5, before the chord freeze and before 7a: no lane, course, fan row
or label may later claim it (P1).

| Sheet | Strip today | Strip with the duo | Why |
|---|---|---|---|
| two firewalls, links `HA` and `state sync`, named pills `ha` (24 px) and `sync` (27 px) | 36 px (pills and wire) | 89.1 px | `state sync` 46.1 + 16 + 27 |
| two leaves, links `peer-link` and `keepalive`, pills 32 px | 41 px | 90.7 px | `keepalive` 42.7 + 16 + 32 |
| two core switches, links `40G`, `10G`, `1G`, anonymous ports | 21.5 px | 34.4 px | `40G` 18.4 + 16 |
| two leaves, one link, no label, anonymous ports | 21.5 px | 21.5 px | node gap |

The field's wish for narrower named pills ("side pills cost 80 px", report 0.3, item 2.11) is not
in this note. It is a change of where a pill stands on any lateral face (ticket 11, the name box).

## Section 4: The stack

**Order** (P9, Q2). An authored `order:` on the ports of the facing faces sets the order. When the
two faces carry authored orders that disagree, the duo is declined (`order`). The link id is the
last key (`docs/drawio-binding-contract.md`, 2.1). Weight sets no order. Without an authored order,
stage 1 records a free stack and stage 5 reads its face order. Routed and overlay links share one stack.

Compare binding ids as text, whether authored or derived. Only expanded members or sources with
the same derived binding id need a further key. That key uses directed concrete ends and
weight-free source content. Two bare links that differ only by weight have no identity apart
from their place in the document. Their declaration order is the last key (ticket 22, R3).
Reversing those two declarations exchanges their stack slots. Restore reads the stored order
and checks the same tie-break at each step.

**Pitch.** For two neighbours, `i` above `j`, with strokes `s` and `t`:

```
pitch(i, j) = max( q,                         the larger pill pitch of the two faces (portPitch)
                   10 + (s + t) / 2,          G6, two parallel routed runs
                   11 + 2 * 2 )               only when both neighbours have an on-line label
```

The line is cut where its label stands. The on-line label takes no extra top room.
If a later stage must move a label above its link, the pitch term becomes
`s/2 + t/2 + 2 * 4 + 11` px, with `s/2 + 4 + 11` px above a labelled top link.
That fallback belongs to D4 (Section 16, Q1).

**Sizing** (stage 3). The pitches are known from the document: strokes, labels, pills. Stage 3
reads one stack span for both faces. Each face adds its own two end insets. A node
can grow taller for its stack; it never grows wider for it (owner, 2026-11-03: "no stretched
nodes"). Each facing face carries `duo` pair pitches. Stage 3 reserves each possible neighbour
pair before the seat order exists. Readers use `neighbourPitch` (R1).
The span sums the largest pitches up to the number of gaps. A pair can occupy only
one gap, even if its links are heavier. This bound reads the same pitches on both faces,
not either face's scalar. Early restore checks the corner records, measured pitch and
finite stack capacity before comparing them with the body.

**Position.** Stage 5 stands the stack once, on both faces, centred on the common span of the two
faces (the two nodes share the row's top; with unequal heights the common span is the shorter
face). Both ends of each link get one y. Each face keeps the two end insets that stage 3 reserved on
it (`portEndInsets`, R1): the first link stands below the larger top inset, and each body ends at
least its own bottom inset below the last link. A body that is too short for this grows taller at
stage 5, and its other faces stand again on the new height. `levelFacingPorts`
(`src/layout/rows.ts:195`) skips the faces of a duo, as it skips a placed wrap today.

**Path.** Each duo link is one straight horizontal segment between the two path ends of the shared
path-end rule: a pinned row path
(`expectedRowPath`, `src/layout/row-paths.ts:231`). Stage 8 receives it fixed (P6).

| Three links, `weight: 4, 2, 1` (strokes 6, 3, 1.5), on-line labels | Pitches | Face floor |
|---|---|---|
| named ports | 15, 15 | 65 px: 30 px span and two 17.5 px insets |
| anonymous ports | 15, 15 | 62 px: 30 px span and two 16 px insets |

## Section 5: The frame and the title

P7: **every kept duo has a frame.** A duo with no label has no title band. The owner will review
the frame again in D8 (Section 16, Q3).

- **The box.** The two nodes, their pills, the strip and its labels, plus 10 px of duo frame
  padding on each side and a band on the title edge when there is a title (Section 16, Q4).
  A long title widens the frame, not the strip.
- **The title edge.** `titleSide` when written. Else the rule of ADR-0011: the edge opposite the
  links, by the count of distinct incident routed ports on their natural sides. A shared port counts
  once. A leaf duo with uplinks gets its title at the bottom. That is what the field draws by
  hand today (report 0.4, item 6).
- **The title** is measured, reserved and placed by the rules of a group title (`quality.md`,
  checklist item 5; ADR-0023). Stage 5 holds space beside shared feed arms, beside several feed
  ports on one member, or beside both members that feed the authored edge. If no clear span
  remains, a vertical or diagonal link may cross the title and it gets the halo. A horizontal
  segment through the text fails G3.
- **The frame is no group.** It has no rank, no column, no feed order and no tier band. In a row it
  is the box of the unit. The gap between a duo frame and its row neighbour is the node gap.
- **Paint.** The frame paints as a child frame of its group (`group-box` with the node class of the
  group). No new colour. No legend row.

A duo frame in a group frame nests like a child frame: the group grows by the padding around it
(the mock-ups do this). Stage 5 measures the frame insets and title width before packing the row.
The frame box follows the two bodies when they move together or grow outwards. Placement reads
the same box for the row gap, the containing group's live title inset and the link-label windows.
The frame adds no routing obstacle. Stage 4 compares the orders of a small pair of facing free
rows with a duo and only local feeds. The duo can move as one unit. The trial does not grow the
rows. Triggered direct families of facing rows with a duo can offer all their chords together
before the freeze. They keep the offer only if every chord clears the existing checks.

## Section 6: The faces a duo keeps for other links

Each node of a duo keeps three faces for its other links: **top, bottom and its outer lateral
face**. The facing face holds only duo links (P1: the strip is reserved, so nothing in it is
discovered later).
An unused port with an authored facing side also declines the duo (`inner-face`).

| An end of a duo node that is no duo link | Result |
|---|---|
| its natural side (stage 2 table) is the facing face | it takes the top face when its far node is above or on its own sub-tier, else the bottom face |
| an authored `side` that names the facing face | the duo is declined (`inner-face`) |
| a side hint, a lane hint or a course end that would give the facing face | refused: `hintRefusal` (`src/layout/side-hints.ts:25`) gets the reason `duo`; the course filters read the same predicate |

A routed level link from a duo node to a node beyond its partner (the far node votes the facing face)
would leave by the top or the bottom face and pass the partner. No existing reservation holds that
run: the row bypass needs a lateral end with a stem in the gap toward the far node, and that gap is
the strip; a `u-turn` course needs both ends on one top or bottom face and a tier gap on that face.
So the stage-5 writer of the faces refuses the duo with `pass` (Section 8), and the sheet lays out as
without the duo. An overlay link is not refused: its derived path goes round the bodies. In a wrapped
row such a link is a link between units and declines the row (`link-inside`, N4).

## Section 7: The duo in each arrangement

| Where | Rule |
|---|---|
| **a row** (`shape: row`, or a ranked group with one rank) | Stage 4 seats the duo side by side, left node first, at the place of its first node in the row order. The writer is the one that seats bundle neighbours (`seatBundleNeighbours`, `gatherPairs`): duo pairs are always kept, and a lateral bundle pair that conflicts with a duo is dropped by the chain rule (`keptPairs`, `formsChains`). Stage 4 writes the `duoSeat` record (Section 9). |
| **a ranked group with several ranks** | Both nodes must stand in one rank cell. A duo link does not lengthen a rank path (GLOSSARY, peer link). When the two nodes still fall in two rank cells, the duo is declined (`rank`). |
| **a wrapped row** (`lines`) | The duo is one wrap unit (P3). `wrapUnits` returns `[left, right]` for each duo and `[node]` for each other node. The unit box is the frame when the duo has one, else the two nodes, their pills and the strip. Each node holds its own clusters (`row-wrap.md` 3.4), so the up cluster of the left node stands in the middle of the unit. The stems of other units pass the unit hull, so no stem enters the strip. A duo link is "inside a unit" (`row-wrap.md` 3.2): `link-inside` and `end-face` do not read it. A routed link between two nodes of a row that are no duo still declines the row, and the note of the decline names `duos:`. |
| **a canton** | A member of a canton may hold duos. No other rule. A member with `lines` wraps as a plain row does (ticket 30); a row with a kept duo declines `duo` until D6. |
| **a child group** | Allowed when both nodes are in it, by the rules of a ranked group. |
| **a stagger and a column** (`autoArrange`, ADR-0024) | A row with a duo is no stagger candidate and no column candidate. `groupArrangements` records `{ chosen: 'row', reason: 'duo' }`. The tool for a long row of duos is `lines`. |
| **a grid** | Parse error `DUO_GROUP`. A grid column is a corridor; a unit of two columns is not designed. |
| **a bar** | Parse error `DUO_GROUP`. |
| **a flank** (`align`) | Parse error `DUO_GROUP`. A flank stands as a column. |

**Width in a wrapped row** (the mock-up `wrap-duo.png`: four duos of 58 px leaves, one routed
uplink for each node to a bar, a label on each duo, `lines: 2`). Computed by the rules of
`row-wrap.md` 3.5 with the frame as the hull of the unit:

| | One line | Two lines |
|---|---|---|
| no frames | 613.9 px | 483.9 px |
| frames, padding 20 | 773.9 px | 583.9 px (shift 126.9) |
| frames, padding 10 | 693.9 px | 533.9 px (shift 116.9) |

## Section 8: Refusals by name

**Parse errors** (stage 0). The sheet does not lay out.

| Code | When |
|---|---|
| `DUO_NODES` | `nodes` is not a list of two distinct ids of known nodes |
| `DUO_MEMBER` | a node is in two duos |
| `DUO_GROUP` | the two nodes are in two groups, or the group is a `bar`, a `grid` or a flank |
| `INVALID_TYPE`, `UNKNOWN_KEY` | as for every map of the document |

**Parse warning.** `DUO_KEY_UNUSED`: `titleSide` or `meta` on a duo with no label. The key is ignored.

**Declines** (stage 1). The warning `DUO_DECLINED` names the duo and the reason. The duo is dropped,
and the two nodes lay out as on a sheet without it. Stage 1 reads them in this order; the first that
holds is the reason.

| Reason | When |
|---|---|
| `rank` | the two nodes stand in two rank cells |
| `route` | a duo link has `route: bundle` or `route: merge` |
| `side` | a duo link has an authored `side` that is not its facing face |
| `inner-face` | a non-duo attachment or an unused port has an authored `side` that names a facing face |
| `shared-port` | a duo link and any other link share one concrete port |
| `order` | the authored port orders of the two facing faces disagree |

**Refusals** (stages 4, 5 and 7a). The warning `DUO_REFUSED` names the duo and the reason. The command
runs placement once more with the duo dropped, as the wrap input does for a refused row
(`WrapInput.refused`, `src/model/layout.ts:1150-1154`). The count is bounded: one more run for each
refused duo, all in one batch (R4).

| Reason | When |
|---|---|
| `seat` | stage 4 cannot seat the two nodes side by side in a free row or in their one frame cell. A plain flanked row, a flank that would split the pair, a ring of kept neighbour pairs, and lack of room all refuse the seat. |
| `strip` | stage 7a cannot keep a fixed lane clear of the strip: the lane writer has no other place for the lane. The owners are the duo and the lane owner. The record names the lane, its owner and both boxes. Restore checks that the lane id is one that its writer can emit for that owner (a gap course owns `gap-lane:<link>:0`, a bypass `:0` and `:1`, a perimeter course `perimeter:<link>`) and that the ledger backs the owner (a course, a spanning chord or a lane owner), at every stage, stage 1 included: an absent ledger backs nothing, and the placement run gives `resolve` its ledger. No stage-5 guard refuses the strip today (Section 16, Q1). |
| `pass` | stage 5 finds a routed level link from a duo node to a node beyond its partner (Section 6). The owners are the duo and the link. The record keeps the stage-5 seat that the face vote read for the far end (`PeerSeat`): the row order of the one row that holds both ends, the flank side of a flank end, or the two centres of two groups of one sub-tier. Restore checks that the link exists, is routed, has exactly one end on the duo and, once the sub-tiers are final, is level; that the seat fits the document (a row seat is an order of that row with the duo side by side, left first); and that the seat passes the same predicate as the writer (`seatPassesPartner`). It does not run the allocator. |

## Section 9: The records and the validator

R1: each decision is stored once; every later reader reads the record.

| Record | Writer | Content |
|---|---|---|
| `model.duos` | stage 1 | `byId` and the authored `order`. Each record holds the left node, the right node, the stable duo link identities, the label and the title side. Translate the identities to the current model links before use. A `kept` duo has an authored or free stack. A `declined` duo has a reason and no stack. Absent: no duos. Empty: not used. |
| `duoSeat` reservation | stage 4 | the duo id and the two nodes; the row order holds them side by side at the same top |
| `freeze.placedDuos` | stage 5 | for each kept duo: the strip (`x0`, `x1`, `y0`, `y1`) and each link with its `y`, pitch to the next and label place. The top of the left facing edge is the origin. The frame records the box insets and width floor, plus the side, height and feed ports of an optional title band. |
| `freeze.duoInput` | the command | the refused duos and their reasons, as `wrapInput` |

The seat writer and restore read the same check. The row order must list every member once.
The members must have finite, positive boxes. The two tops must agree within `PLACEMENT_EPS`.
When the row is a frame cell, its box must be readable and must contain both bodies.

**`validateDuos`** runs at publication and at every restore (early and after the freeze). It reads
the records and the geometry, never a diagnostic (R5). It refuses by name when:

1. a node of a placed duo is missing, or the two nodes are in two groups, or their tops differ by more
   than `PLACEMENT_EPS`;
2. the left node does not stand left of the right node, or a body of the group stands between them;
3. the gap between the two facing faces differs from the recorded strip by more than `PLACEMENT_EPS`;
4. a duo link is not one horizontal segment between the two path ends of the shared path-end rule
   at its recorded `y`,
   or the stack order differs from the record, or a neighbour pitch is less than the recorded one;
5. a port that is no duo link stands on a facing face;
6. a segment of another link, a pill of a third node, a body, a lane or a label other than a duo
   link label meets the strip rectangle (`x0` to `x1`, `y0` to `y1`);
7. a frame does not hold its two nodes, their pills, the strip labels and its title, or the title
   stands on the other edge (D5).

`RESERVATION_CHECKS` (`src/layout/reservations.ts:1085`) gets one entry for `duoSeat`, with its one
predicate `duoSeatFailure` (adjacency, order, nothing between), and the three readers say how they
call it (R5). Every record is matched by the duo id (R11); a test sorts the keys of a saved layout
and restores it, and one test each rejects a missing, a duplicate and an unexpected duo id.

**Guards after stage 5.** The two nodes of a duo move as one box: a move of one node alone is
refused by the move guard (`src/layout/move-reservations.ts`). A growth that moves a facing face is
refused by the growth guard (`src/layout/growth-guard.ts`); a node may grow away from its partner.
A member of a duo gets no seat of its own in 7c (`moveBeforeGrow`): the seat moves the duo.

## Section 10: draw.io binding

The contract (`docs/drawio-binding-contract.md`) gets new attributes and one new `pg-kind`. Neither
changes `pg-schema` (Section 6 of the contract).

| Thing | Binding |
|---|---|
| a node of a duo | the attribute `pg-duo="<duo id>"` on the node object, with a frame and without |
| a duo link | the attribute `pg-duo="<duo id>"` on every run of the link |
| a duo with a label | a container cell `pg-kind="duo"`, `pg-id="<duo id>"`, cell id `pg-duo~<duo id>`, a child of its group cell. The two node cells are its children. Its `meta` is on it. Its title has the two forms of a group title: the `label` of the object, or a separate cell `pg-kind="duo-title"`, `pg-of="<duo id>"`, cell id `pg-duoTitle~<duo id>` |
| a duo with no label | no cell |

Every edge end still binds to a port cell or a node cell. A duo link between two named ports binds
to the two pills, as today.

## Section 11: The stages

| Stage | Change |
|---|---|
| 0 parse | `duos` and its errors (D1). |
| 1 resolve | `model.duos`; duo links; the declines; no bundle of duo links; the stack order; `wrapUnits` returns the duo; `link-inside` does not read a duo link (D2). |
| 2 sides one | Duo links take their facing faces. Other ends of a duo node leave the facing faces (Section 6). Hints refused (D3). |
| 3 size | The facing faces take the stack pitches as `duo` pair pitches; the node height floor reads them (D3). |
| 4 skeleton | The duo seat (`duoSeat`). A row with a duo is no stagger and no column candidate (D3). |
| 5 sides two | `rowGap` reserves the strip with its duo link labels. Stage 5 seats the stack on both faces and writes `freeze.placedDuos` (D4). The same record reserves the duo frame and its title band (D5). |
| 6 rows | `levelFacingPorts` skips duo faces. The repack moves a duo as one (D4). |
| 7a to 7f | No lane or course in the strip. 7c moves a duo as one. The guards of Section 9 (D4). At the end of 7f, the duo title takes a span in the band that stage 5 reserved (D5). |
| 8 route | Duo links are pinned straight paths (D4). |
| 9 labels | Each duo link label stands at the place stage 5 recorded under Q1 (D4). The duo title stays at the position read from 7f (D5). |
| 10 validate | `validateDuos` (D4). |
| 11 emit | SVG `g.duo` contains the frame and its visible title. The wire layers cut under the title so its halo stays clear. draw.io (D7). |

## Section 12: Mock-ups

Before: real renders of `dev-0.5.0` at 6e053c05. After: the same render with the nodes moved, the
links drawn again and the frames added by `/tmp/f12-13/mock_*.py` on the rules of this note. A copy
of the pictures, the base sheets and the scripts is in `~/.cache/portograph-research/f12-13/`.

| Case | Before | After |
|---|---|---|
| two firewalls with two labelled duo links | `/tmp/f12-13/pics/fw-before.png` (both labels omitted) | `/tmp/f12-13/pics/fw-duo.png` (strip 89.1 px, labels above) |
| a duo in a row of four, two uplinks for each node | `/tmp/f12-13/pics/row4-before.png` (labels omitted); `/tmp/f12-13/pics/row4-before-child-group.png` (the field's child group form) | `/tmp/f12-13/pics/row4-duo.png` (frame "Pair 01", title at the bottom) |
| four duos in a wrapped row, `lines: 2`, one routed uplink for each node to a bar | `/tmp/f12-13/pics/wrap-before.png` (one line, 613.9 px) | `/tmp/f12-13/pics/wrap-duo.png` (two lines, 583.9 px with frames) |
| three duo links of `weight: 4, 2, 1` | `/tmp/f12-13/pics/weights-before.png` (labels cut to `...`) | `/tmp/f12-13/pics/weights-duo.png` (heaviest at the top) |

What the pictures show that the text does not: in `wrap-duo.png` the up stem of the left node of a
line-2 duo passes the frame of the line-1 duo above it at 11.5 px; the frames add 160 px to one line
of four duos and 100 px to the wrapped row.

## Section 13: The tickets

One ticket is one review step. Each ticket adds a synthetic fixture under `goldens/synthetic/`, and
each fixture has a twin with the nodes, the links and the duos declared in reverse, compared by
`npm run r3`. "Hash parity" means: every sheet of the corpus without `duos` gives the same bytes as
the base.

| # | Ticket | Scope | Acceptance |
|---|---|---|---|
| D1 | **The key and the words** | `duos` in the parser and the schema doc; the errors and the warning of Section 8; GLOSSARY.md and CONTEXT.md (Section 1.1); `row-wrap.md` says "duo" where it says "pair" for the unit (R8). `schema.md` says "accepted; no effect before D4"; D4 removes the sentence. | One parse test for each error, the warning and each accepted form; the layout of a sheet with `duos` equals the layout of the sheet without it; hash parity. |
| D2 | **Stage 1** | `model.duos`; duo links; the five declines in their order; `groupBundles` skips duo links; authored or free stack (Q2); `wrapUnits`; `link-inside` and `end-face` skip duo links; restore by id (R11). A wrap request with a kept duo declines with reason `duo`. D6 removes this temporary reason. | One test for each decline, and one where two declines hold (the first wins); a duo of three links forms no bundle; one wrap unit per kept duo; sorted-keys restore; missing, duplicate and unexpected duo ids refused. |
| D3 | **Stages 2 to 4** | Facing faces fixed; other ends off them (Section 6); `hintRefusal` reason `duo`; the `duo` pair pitches on the facing faces and the height floor; the `duoSeat` writer through the bundle neighbours writer, also for a rank cell and a canton member; the stagger and column exclusion. First step: report whether `reseatRow` seats a rank cell and a canton member; if not, the ticket names the predicate that fails and gives the refusal `seat` for it. | A duo whose nodes the base order splits stands side by side; a bundle pair that conflicts with a duo is dropped; a ring gives `seat`; the facing face of the weight fixture is 65 px, or 62 px with anonymous ports; `groupArrangements` reason `duo`. |
| D4 | **Stages 5 to 8 and the validator** | The strip in `rowGap` (duo link labels admitted); the stack stood once; `levelFacingPorts` skips; pinned straight paths; `freeze.placedDuos`; the move and growth guards; `validateDuos`; the refusal `strip`; ADR-0029 "A duo reserves its strip at placement". | The firewall fixture: strip 89.1 px, no `LINK_LABEL_OMITTED`, G1 to G9 pass; the weight fixture: strip 34.4 px, pitches 23.5 and 21.25, no `LINK_LABEL_SHORTENED`; each validator rule of Section 9 refuses a forged model (a moved node, a widened strip, a foreign segment in the strip, an injected diagnostic); `npm run gate:branch` with hash parity. |
| D5 | **Frame and title** | The frame box, the title edge (ADR-0011, `titleSide`), the title reservation; SVG `g.duo`. | `fw-duo`, `row4-duo` and the weight fixture rendered with `npm run png` and read against `quality.md`; the title of a leaf duo with uplinks stands at the bottom; `titleSide: top` moves it. |
| D6 | **The duo in a wrapped row** | The unit box function and the predicate that restore uses for it (`row-wrap.md` Section 6, items 3 and 5); the frame as the hull. Needs row wrap ticket 23 (merged) and, for uplinks, 24 (overlay) or 25 (routed under bars). | The four widths of Section 7 (583.9, 533.9, 483.9 and the one-line values) to the quarter pixel in a `wrapPlan` test; `wrap-duo` rendered; G1 to G9 pass. |
| D7 | **draw.io** | `pg-duo` on nodes and links, the `duo` cell and its title, the contract doc. | The export of the row fixture opened by the draw.io CLI; every edge end binds to a cell; `pg-duo` read back for both nodes and every duo link; hash parity of the export for sheets without `duos`. |
| D8 | **The owner's renders** | Before and after pairs (`npm run gate:pairs`) for the four cases of Section 12; the before sheet has no `duos`. | The owner reads the pairs. |

Order: D1, D2, D3, D4, D5; then D6 and D7 in any order; then D8. D5 waits for the answers to Q1, Q3
and Q4; D2 waits for Q2.

## Section 14: Owner questions

Each question is a visual judgment. The pictures are pairs of the same sheet.

| # | Question | Recommendation | The other choice |
|---|---|---|---|
| Q1 | **Where does the label of a duo link stand?** | **Above its link** (`/tmp/f12-13/pics/q1-labels-above.png`). It is the rule of every horizontal run (ADR-0014 rule 1), and the line stays whole. Cost: the stack pitch is 20.5 px for two labelled links. | **On the link**, the line cut under the text (`/tmp/f12-13/pics/q1-labels-on-line.png`), the rule of a direct line (architecture ticket 16). Pitch 15 px, so a node with many duo links stays shorter; the strip is the same width. |
| Q2 | **In what order do duo links of unequal weight stand?** | **Heaviest at the top** (`/tmp/f12-13/pics/q2-heaviest-top.png`). The main link reads first; the order is weight, then link id. | **Heaviest in the middle** (`/tmp/f12-13/pics/q2-heaviest-middle.png`). Symmetric; 1.5 px taller here. |
| Q3 | **Does a duo with no label get a frame?** | **No** (`/tmp/f12-13/pics/q3-no-label-no-frame.png`). The strip and the links show the unit; a frame without a title adds ink only (ticket 19: no title, no band). | **An empty frame** (`/tmp/f12-13/pics/q3-no-label-empty-frame.png`). Every duo looks boxed; each duo is 40 px wider, and its row 40 px taller. |
| Q4 | **How much padding has a duo frame?** | **The group padding, 20 px** (`/tmp/f12-13/pics/q4-frame-padding-20.png`). One rule for every frame, no new constant. | **10 px** (`/tmp/f12-13/pics/q4-frame-padding-10.png`). The wrapped row of four duos is 50 px narrower (533.9 against 583.9) and 40 px shorter; a new constant with its owner (R10). |

## Section 15: Not verified, and one note on the brief

- No code was written. The widths of Sections 3 and 7 are computed from the constants of
  `row-wrap.md` Section 2 and from measured text (`measureText`, 9 px). The "after" pictures are
  composed geometry, not pipeline output.
- D3 checks a rank cell and a canton member. The writer bypasses `freeRow` only in the one
  frame cell that owns both duo nodes. A plain flanked row refuses the seat. A frame cell
  uses column mode before the pack. The cells, canton members and flanks keep their order.
- The gap between a duo frame and its neighbour is taken as the node gap. The tier band gap between
  frames may apply instead; D5 measures it.
- The brief of this ticket says that row wrap gives a pair node "only its outer lateral face"
  (`freeFaces`) and that ruling N2 counts corridor crossings. The text of `row-wrap.md` at
  6e053c05 has no `freeFaces`, and N2 "falls away" (no two far-line stems cross; nothing is
  counted). This note follows the file: a duo node keeps its top, bottom and outer lateral faces
  (Section 6), and its clusters follow `row-wrap.md` 3.4.

## Section 16: Owner rulings, 2026-12-02

These rulings replace the recommendations of Section 14. Where an earlier section says otherwise,
this section is correct.

| # | Ruling | What changes |
|---|---|---|
| Q1 | **The label stands on its link; the line is cut under the text.** When there is no room, the strip grows. When the strip cannot grow, the label moves above its link. | Section 4: the third pitch term is `11 + 2 * halo = 15` px between two labelled neighbours. Section 3: the strip width keeps the straight floor of `rowLabelNeed` (the label on the line needs the same width), so "grow" is the normal case. The fallback: when a named guard refuses the strip width (Section 8 `strip` reasons, a frozen box), stage 5 places that label above its link, with the pitch term of Section 4 (label above). Stage 5 writes the choice per duo link in the placed duo record (`label: 'on' \| 'above'`, R1); stage 9 and the validator read it and never decide it again. D4 (2026-12-03): no real stage-5 guard limits the strip today. After the stage-5 pack and sweep, no group, flank, body, lane or fan row can stand in the strip, so stage 5 grows the strip and writes `on` for every label. The `above` place, its pitch term, the record, the stage-9 consumer and the validator exist, and only a guard reaches them; in D4 the only guard is the test-only record `duoInput.testStripGuards`. The first real guard is expected with a width budget on a wrapped row (D6, with tickets 29 and 30). |
| Q2 | **Weight sets no order.** Crossings and positions come first. | Section 4: the stack order is the order of the ports on the facing faces: an authored `order:`, else the order that the stage 5 face-order round gives (ticket 46), else the port order of the parser (a meaning of the document). The link id is the last key (R3). `weight` changes only the pitch. |
| Q3 | **Every duo has a frame**, also a duo with no label (no title band then). Provisional: the owner said "looks better, but idk"; D8 shows the pairs again. | Section 5 (P7): the frame box exists for every duo; the title band only with a label. `DUO_KEY_UNUSED` stays for `titleSide` and `meta` without a label. |
| Q4 | **The duo frame padding is 10 px.** | A new constant `DUO_FRAME_PADDING = 10` (px) beside the group padding in `src/layout/group-padding.ts`, with its owner line (R10). Section 7 widths: the wrapped row of four duos is 533.9 px. |

Ticket rows that change: D2 (stack order, Q2), D4 (the label place record and the fallback, Q1; the
pitch term), D5 (labels on the line with the cut, Q1; the frame for every duo and 10 px padding, Q3
and Q4), D6 (the unit widths with 10 px padding and a frame on every duo).
