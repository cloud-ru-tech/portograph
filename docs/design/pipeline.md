# Pipeline

Before search, `src/auto/order.ts` orders the solver inputs by content. The input reader resolves port occurrences first. Authored IDs and port order stay with the topology and the binding writer.

The engine of [ADR-0030](../adr/0030-replace-the-layout-engine.md). It makes many complete drawings
of one topology, checks each one in full, ranks the valid ones and recommends the first. Terms are
from [`CONTEXT.md`](../../CONTEXT.md). The code is in `src/auto/`; the entry points are in
`src/auto/index.ts` and `src/api.ts`.

```text
read → measure → search (place + route) → refine → check → revise → rank → save / replay → export
```

The previous engine (ELK skeleton, tier bands, region rules, libavoid remainder) is in the git
history. Its stage numbers and terms (tier, rank, canton, bar, bundle, 7a to 7f) name nothing in
the current code.

## Stage 0 — read

`parseTopology` reads a topology: `nodes` and `links` are enough; `portograph`, `groups` and
`node.group` are optional. `parseInput` is the strict reader for hand layouts. Both validate groups,
nesting, references, roles, peers and `primaryPath`. Migration writes v3 from v2 or from the older
`diagram:` format and reports each dropped field. Format: [`docs/schema-input.md`](../schema-input.md).

`readPlacement` (`src/placement/statements.ts`) checks the syntax, the IDs and the duplicates of the
[placement relations](relative-placement.md) in both readers and keeps their authored order. The automatic
reader then proves that the required relations can hold together (`requirePossible`, `src/placement/compile.ts`):
the height equations of the authored tree have no positive cycle (`src/placement/heights.ts`). A contradiction
is an input error with the smallest conflicting set of statements. `prepare` runs the same proof once before the
search on direct library input.

Declaration order of groups, nodes and links has no geometric meaning (R3). Port occurrence order
identifies repeated names.

## Stage 1 — measure

`makeNetwork` (`network.ts`) turns the topology into a network. Every caption, port box, group
title strip, icon tile, name, description and link label has its size here, before any placement (R2).

- `textSizes` (`src/class-style.ts`) resolves the authored text sizes of node names and port labels first
  ([ADR-0032](../adr/0032-let-a-class-set-the-text-size-of-names.md)). The boxes grow with the text, so every
  later stage reads only boxes. It also resolves `portLabel.turn`: `always` is the field `turn` of the pin, `auto` is
  its absence.
- A bare node end gets its own `anonymous` pin; a bare group end gets a `frame` pin.
- Each declared port of a node or of a group gets one `named` pin, with links or without, and one code measures both
  ([ADR-0033](../adr/0033-a-group-declares-ports-on-its-frame.md)). All links on the port share the pin. A port of a
  group takes the text size and the turn from its own class, else from the class of the group.
- A pin with more than one link on a side reserves a fan (`fan`): 4 px, and 5 px for each step between two lanes. On a
  node all links are on one side. On a frame the larger set of links, inward or outward, sets the length, so a
  port with one link on each side keeps the compact box of its name.
- Peers merge `peers` with duo pairs. Same-parent pairs get a measured group with a reserved internal ID and an authored `duoId`. Before routing, top and bottom title slots are tested against children and projected port exits.
- A complete, equivalent set of overlay links (`sync`, `signal`, `flow`) collapses into one `mesh`
  item (`mesh.ts`). An incomplete graph never collapses.
- `compilePlacement` expands the placement relations on the authored tree into plain comparisons (`relations`):
  a duo frame or a mesh bar adds no member and hides none. It lists the terminals that each compared item must
  own. A sheet without relations has no such field.

## Stage 2 — search

`searchFamily` (`search.ts`) runs two families with their own budgets, so neither displaces the
other:

- **established**: the `free` and `grid` engines, each in its variants, for upright and for
  outward port text. Strategies add trials: fabric stacks (`fabric.ts`), paired trials
  (`pairs.ts`), fan, boundary order, branches, dense cuts, mesh rows, group orientations, and
  shared-hub trials that assign paths and hub colours together.
  `sizeOnFace` (`place.ts`) gives a port the box and the turn that it has on a face, from its `turn` and from this
  text policy. Each path that seats a named port on another face asks it, and stage 5 compares the drawn port with
  it. The outward pass runs only when some named port has no authored turn (`policyMatters`). One place has its own
  policy: the `banks` move of a fabric (`endBanks`, `fabric.ts`) puts the last ports of a side bank on a top or bottom
  side and always turns them.
  A sheet with placement relations first gets the [solved starts](#solved-starts-for-placement-relations).
- **general**: a bounded multi-start search over discrete container slots (`general.ts`,
  `grid/`): layered starts on both axes, seeded perturbations, hill climbing on one cost, a
  crossing-aware polish and kicks of the best results.

If the ordinary full search recommends a drawing taller than wide and the sheet specifies
neither flow nor aspect, the engine can try a second set of grid or general placements with
a 16:9 target. The original network supplies the measurements and scoring preferences for
every routed candidate. Fast mode and free-only searches skip this pass. A [start with the pull](#neighbours-through-a-port)
does not start it: with such starts among the candidates, the best drawing of the other starts decides (`tallJudge`).

Each placement becomes a scene. A scene whose digest the search has already seen is skipped.
A new scene that misses a required placement relation is refused before the router (`Budget.admit`), once for each
distinct scene. It uses one proposal of the budget and no route. A refused start gets no spread retry, also when a larger scale
would hold the relation. A preference never refuses a scene. Fabric and
shared-hub trials assign their routes with the placement, so stage 5 refuses their finished drawing.
`Budget` counts complete proposals and refinements, never time (R4). `--fast` uses a smaller
budget and retries the full budget only when every short-listed proposal fails.
A sheet with a labelled self-link that still has no drawing gets one last full search (`loopJobs`, `work.labelLoops`). In it the
slanted router makes such a loop as deep as its label needs, with a fixed number of depths, and the spread retry has five scales
(1.5, 2.5, 4, 6 and 9) in place of three. The search starts again: it takes over no seen scene and has a budget of its own.
`work` adds the counts of all searches.
A sheet that has a drawing never gets this search, so its drawing does not change. The whole-drawing check is the same.
`autoLayoutParallel` (`--parallel`) runs the two families in Node worker threads
(`search-worker.ts`); results merge in proposal order, so they equal the serial run (R3).

### Seats of the pins on a frame

`orderPorts` and `assemble` (`place.ts`) seat a pin on a frame by these rules ([ADR-0033](../adr/0033-a-group-declares-ports-on-its-frame.md)).
They read the owner of a pin, never its kind: a dot and a name box of its size stand at one place.

- **Side.** The pins on frames take their sides first. The outward links of a pin choose its side. With no outward link, the
  inward links choose it: each member votes for the edge that it is near, by its offset from the centre in half extents of
  the frame. Two pins on different frames that share a link are seated once from the centres and once more against
  those frozen seats, so the order of the pins has no effect (R3).
- **Aim.** The other end of a link to a pin on a frame aims at the seat of that pin, the point of its side at its order
  coordinate, and not at the centre of the group. The search compares this rule and does not prefer it: each ordinary start
  of `free`, `grid` and `general` has a twin without the rule, at variant + 300 (`TWIN`, `search.ts`). A twin is a proposal
  of the same budget and comes after the ordinary starts. Only a sheet with a link end on a frame has twins.
- **Line.** A pin on a frame lines up with its partners (`alignPassages`): the one far terminal on its inward side and the one on
  its outward side, when the two ends face each other and the far end has one lane there. A port with a fan lines up its
  side with one link. Partners form one unit: a passage of 1 + 1 is three terminals, a chain through nested frames is
  longer. A unit takes one coordinate where all its slacks meet. Where they do not, its pairs line up one after the
  other, outward pairs first, and a terminal that has lined up keeps its place. No body moves.
- **Title.** On the side that holds the title of a group and a box of its own that meets the title band (`meetsTitle`: a
  name box, not a dot), the title takes one end and the pins take the rest (`titleBeside`). The frame has the room of the
  title at both ends, so the pins still reach the middle of the side, where a partner outside usually stands. `clearExits`
  keeps the title on that side as it keeps an authored side.
- **Authored side.** `clearExits` moves a title to the other side when the exits of the members close every place on
  its side. For a frame that holds an end or a declared port (an idle port too), a drawing that keeps the authored side
  (`titleSide`) wins over one that does not: `keepTitleSides` (`ranking.ts`) decides this for one set of drawings, before
  they are ranked. When some drawing of the set keeps each side, each drawing that does not leaves with the refusal
  `The title of group <id> is not on its authored side, and another drawing keeps it there`. When no drawing keeps the
  sides, all stay, so the set is never empty. The ordinary and the landscape drawings of a search are one set: when a
  landscape drawing is the first that keeps a side, the ordinary drawings leave too, and the rank, the landscape
  preference and the winner come from the drawings that remain. A frame with no pin keeps the rule of `clearExits`
  alone, so a sheet with no unnamed end on a group and no declared group port keeps its drawing.

### Straight lines at the ends on a frame

The `port-lines` revision (`port-lines.ts`) draws the links at the ends on a frame ([ADR-0033](../adr/0033-a-group-declares-ports-on-its-frame.md)).
A node link gets a chord from `direct-lines`; that pass has no lane for a shared port and no direction for an inward end.

- **Links.** Each link with an end on a frame and two different ports, also between two ports of one group. The pass does not move a link at a shared port of a node.
  The drawing of that port can still change, because another candidate can win with its straight lines.
  A sheet with no end on a frame has no such link, so its drawing does not change.
- **Lanes.** Each link of a shared port keeps its own lane on the edge of the box, at the pitch of the orthogonal router
  (`laneStep`, `lanes.ts`). The lanes of one side stand in the order of the directions from the port to the partners. A link that goes
  round something can leave on the other side of its neighbour, so each port also tries the order in which its links leave now.
  When a link of the side does not move, the side keeps its lanes. Two moving links of a port that cross then try an exchange of their lanes at that port.
  The one link of a side starts at the centre. It starts at the middle of the outer edge of the name box when the line from the centre would leave
  the box through another edge (`settled`).
- **Line.** From its lane the link runs straight to the other end, or with one square turn, when the line keeps the
  clearance of a new chord from each body, name, label and foreign port and leaves both faces outward.
- **Other end.** Its side comes from the seat rule of direct lines (`seatLinks`): the present seat, the side of the nearer axis, and
  the facing side on each axis. A link alone also tries the two opposite sides, so it need not go round its own node. The
  name of a node takes its place for the new sides (`seatedName`).
- **No free line.** The link keeps its present route (`keep`), or that route without steps shorter than two lanes (`level`).
  A step goes only when the run that takes it up keeps its direction, and stays at least a lane pitch long (8 px, measured from the edge of the painted name) or gets longer. On the leader
  it can also take the shortest route or a route in the lanes of the detour search (`short`, `lanes`), which reads the port as a
  small node with the link at its lane.
- **Parallel links** at the same group ports become chords together or not at all, as in direct lines. The links of two
  owners at different group ports are sets of their own (`parallelSets`): each port can get its line without the other.
  When one link of a set has a label, the set waits for the leader.
  Known limit: two links between the same two ports of one group are no set, so one can be straight and the other
  bent. Such a set would wait for the leader and lose drawings with fewer crossings.

Each copy is a whole drawing. It must pass every check, cost less, and add no shallow crossing, crowded bend, foreign frame
pass, hairpin, hook or long run along a frame. No run may come closer beside another one (`approach`), also between two links of one port. The
rounded turns, the preferred relations and the label borders stay. At both ends the line is read as the exports paint it (`leavesClear`): the copy brings no run along
the outline of the name, no lead shorter than a lane pitch and no repeated point, but what the old route had can stay. A crossing is not free here, as it is in direct lines: the cost decides.

The pass runs before the ranking, so the ranking compares placements with their straight lines (`straightenPorts`, `search.ts`). Each
candidate of a family gets one attempt with all its links. The best six after it (`portShortlist`) also get one attempt for each
port and each link that still turns. The [starts with the pull](#neighbours-through-a-port) are a list of their own with a shortlist of the same size,
so no copy takes a place among the six. The leader gets the pass once more before `direct-lines`, with the detour search and
the labelled links. All modes run it. `portLineBound` bounds the checks of one pass, and `probeLimit` the edges of one route. `work.portLines` counts drawings, checks,
changes, searches and probes, the searches that stopped at a limit (`probeStops`, `scanStops`), and the passes that reached their limit of exchanges, one for each link of the pass, with a crossing pair left (`exchangeStops`).

### Inner room of a frame

The name box of a group port is centred on the frame line, so half of it stands inside the group. A frame gives room
for that half only on the sides that hold a box (D11 of [ADR-0033](../adr/0033-a-group-declares-ports-on-its-frame.md)).

- **Amount.** `roomOf` (`place.ts`): on each side the inner half of the deepest box, less the half of a dot (3 px), which
  the pad of every frame already holds. A frame with dots alone needs no room, and its sheet packs as before. The box of
  an idle port is drawn, so it gets its room like a port with a link: a declared group port is new input, and a sheet
  with no unnamed end on a group and no declared group port keeps its drawing.
- **Packers.** `placeScene` writes the room on its private copy of the network (`Network.room`); no drawing has it. The
  grid frame (`frame`, `grid/layout.ts`: `grid`, `general`, the landscape pass, boundary order and reflections) and the free
  frame (`computeGroupBoxes`, `free/overlap.ts`) add it to the pad of the side. The title strip holds the room of the top up
  to its height, and the pad under the strip stays, because the pad holds the half of a dot that the amount leaves out.
  With a title at the bottom the top gets all its room, and `bottomRoom` keeps it when it moves the
  members up. The solved starts have the room through their depths (`grid/relations.ts`).
- **Table.** The room table has an entry only for a frame that needs room. Each reader takes the entry of a frame
  through `roomOfFrame` (`rooms.ts`), which reads own keys only: a group can have the ID `constructor` or `toString`.
- **Starts without room.** Mesh rows, paired trials, fan, branches and dense cuts make their own frames. On a sheet whose
  frames need room (`needsRoom`) they stay out, and each leaves a refusal `The <name> start has no inner room for the
  ports of a group`. Such a refusal is no proposal: it uses nothing of the budget.
- **Bound.** The room follows the seats from pass to pass, and a change of room is a new pack. Side and size can chase
  each other: `grid` and `free` can mirror two frames after each change. `placeScene` runs its three passes with the exact
  room of their seats. If the seats then ask for room that the last pack did not give, one more pack gives the union of
  the room of the last and the new seats, and each item takes the newest seats that fit its box and its room. A scene has
  at most 5 packs (`PACKS`), and its seats always have their room. The grid cache searches a network once for all its
  rooms (`gridCache`): it keeps the slots of the first search, which has no room, and measures each room in them, so a
  change of room alone moves no member to another row or place. `work.framePacks` counts the scenes with room, their packs, the union packs and the most packs of one scene.
- **Check.** Stage 5 refuses a port that overlaps a child frame of its owner, as it refuses one over a sibling frame.

### Neighbours through a port

A packer sees a link from a node outside to a frame, and a link from the frame to a member. Neither says where in the
frame the member stands. `pullPairs` (`pull.ts`) gives the missing relation ([ADR-0033](../adr/0033-a-group-declares-ports-on-its-frame.md)):
the item beyond an outward end and the item beyond an inward end of one pin on a frame are placement neighbours.

- **Pairs.** A far end on another frame passes the pull on to the items beyond that pin, so a chain through nested frames
  and a link between two frames side by side reach the members. A far pin with nothing beyond it gives its own frame. A
  link between two pins of one frame passes nothing on, and an item is never a neighbour of a frame that holds it. The
  group tree and the links decide the pairs (`frameEnds`), each pair comes once, and the list is in the order of the ids
  (R3). A dot holds one link, so only a port with links on both sides gives pairs.
- **Work.** The items beyond a pin are one set for each pin and side, made once, and a pair of sets gives its products
  once. The visits are counted (`work.visits`): at most twice the links plus the items that the sets hold, never the
  count of the paths through a chain of ports (R4). One layout computes the pairs once (`prepare`), and every job, pass
  and scene gets that list (`SearchJob.pull`, `SceneOptions.pull`).
- **Edge models: a pair is no cable.** A start with the pull writes the pairs on its private copy of the network
  (`Network.pull`). A pair attracts its two items and does nothing more. It has no direction, no label and no line, and
  its two ids can stand either way.
  - The grid model (`grid/model.ts`: `grid`, `general`) adds one to the weight of the edge (`Edge.m`) and nothing to its
    cables (`Edge.cables`), its direction or the cable counts of the items. The tracks of a gutter count the cables
    (`grid/layout.ts`), so a pair makes no gutter wider.
  - The free graph (`free/graph.ts`) adds an edge that pulls like a cable. It is not in the sibling clearance, the count
    of cables between two roots, the dense channel, the first directions of the flow, the orientation or the flow drift
    (`free.ts`).
  - Port sides, sizes, routes and checks never read the pairs.
- **Compared, not preferred.** The ordinary starts and the twins stay, and the ranking of the whole drawings selects. The
  copies with the pull are at variant + 600 (`PULL`, `search.ts`): `free` and `grid` variants 0 and 1, and in a full
  search the starts of one more slot search of `general` on the network with the pairs, each with both port policies. A
  copy has the aim rule and upright names. The outward pass, the twins and the landscape pass have no copy. A sheet with
  no pair has no copy and keeps its search.
- **Own allowance.** A copy takes nothing from an ordinary start (`Budget.copies`). The copies come after every ordinary
  pass, count their proposals and refinement passes apart, are refined as a list of their own, and add nothing to the
  seen scenes of the ordinary starts. So each candidate and refusal of the search without the pull is in the search
  with it, the same. In a fast search the copies of `free` and `grid` get a quarter of the ordinary proposals and one
  refinement pass, and `general` gets none. In a full search their count bounds them: four of `free` and `grid`, two for
  each slot of `general`. The revision of the family leader stays with the ordinary leader; the copies get a second one
  only when their leader comes first (`reviseCopies`). The frames and the [straight lines](#straight-lines-at-the-ends-on-a-frame)
  are made for the copies as a list of their own, with their own shortlist (`portShortlist`); one list for all would
  give a place of an ordinary candidate to a copy.
- **Landscape pass.** A copy that is taller than wide does not start the landscape pass, and a copy that is wider does
  not stop it. The pass starts when the best drawing of the other starts, ranked alone, is taller than wide
  (`tallJudge`, `index.ts`), as in the search without the pull. The judge reads those drawings as the searches gave
  them, with the filter of the authored title sides for their own set: when only a copy keeps a title on its authored
  side, every ordinary drawing leaves the candidates, and they still decide the pass. The ranking then compares each
  landscape drawing with the leader, also when the leader is a copy.
- **Slot search with the pull.** Its work bound is 5 000 000 units (`PULL_WORK`), 5 of the 160 parts of the whole bound
  (`TOTAL_WORK`). Its slots are that share of the ordinary slots: `floor(3750 / work)` in place of
  `floor(120000 / work)`, one at least. A work bound of a slot search is a stop, not a ceiling: no step starts at or
  after it, and the step that reaches it ends with its last evaluation (5 003 370 counted units on the dense sheet).
- **Why this set.** A copy of every start (twins, outward names and landscape too) doubles the routes. On 60 random sheets
  with group ports this set gives 5.9 of cost (2.2 %) in a full search for 27 % more routes: 30 sheets better and three
  worse, 40 crossings to 33 and 461 visible bends to 397. In a fast search it gives 7.6 (2.7 %) for 16 % more routes: 21
  better, one worse, 51 crossings to 38. Without the slot search of `general` the full search keeps 1.8 of 7.2 (measured
  before the parallel sets of the group ports). The CPU time of a full search is 1.07 times that without the pull on the
  seven sheets of the ticket and 1.20 to 1.25 times on ten random sheets. The gain is of the random sheets: the seven sheets
  get 0.66 better in a fast search and 0.09 worse in a full one.
- **Canvas.** Neighbours in front of their ports make a drawing with arms, and the corners between the arms are empty. The
  area term of the ranking pays for them; the weight of a pair (one cable) is not tuned.
- **Late revisions.** The revisions after the ranking (`adapt`) belong to the leader of the whole layout. When a copy
  leads, the ordinary leader keeps its drawing and gets no late revision. So the drawing that the search without the
  pull recommends is often not among the candidates (28 of 60 random sheets, full); its start is, without those
  revisions.
- **Known limit.** A copy can lead with a higher cost than the drawing without the pull: its late revisions do less
  (three random sheets and two of the seven, full), or a landscape drawing with more bends than the copy cannot pass it
  (`preferLandscape`; one random sheet, which gets a crossing). A copy also gives the leader one more close rival: after a
  late revision moved the leader, the layout with that drawing as `--previous` can take the rival, which is nearer in
  the stability band of the ranking (one random sheet with the pull; two sheets have this without it). The second
  layout is then a fixed point.

### Solved starts for placement relations

The `relations` strategy (`relation-slots.ts`, variants 200 to 203) takes the heights of a grid start from one solve of the
whole sheet. A requirement gets slots 200 and 201 in a fast search and all four in a full one; a fallback adds 202 and 203.
Preferences alone get 200 and 201, and none in a fallback. The last search with deeper loops starts again with the slots of a full search, also those that
failed before. A slot gives one scene. With a previous drawing it can give a second one, so the limits in scenes are:

| Input | Fast | Full | Fallback | Last search | All searches of one layout |
|---|---|---|---|---|---|
| Any requirement | 4 | 8 | 4 | 8 | 8, or 16 with the last search |
| Preferences alone | 4 | 4 | 0 | 4 | 4, or 8 with the last search |

Without a previous drawing each limit is half. The scenes have their own count and their own set of seen
scenes, which a fallback takes over and the last search does not. The landscape pass and the outward pass do not repeat them.

- The packer (`grid/relations.ts`) keeps the slots of the start. `seedSlots` (`grid/relation-seeds.ts`) makes them from the
  relations and the links: `above` gives the order of two layers, members that a row crosses share a layer, and a row gets
  shorter links by exchanges. An authored flow gives the axis. Without one the slots cover rows, columns, and columns only
  in the containers that a row crosses. In such a container the members of the row stand side by side, and a member with
  links to more than one of them stands between them. Last, the members of each frame follow the links that leave it.
  The world y of a relation never turns.
- The room round a body is the overhang of the terminals that stand on that side (`Depths`), not the grid margin.
- `Bounds` (`src/placement/bounds.ts`) holds lower bounds between the centres of nodes and the edges of frames: containment
  with title ledge, padding and terminal depth, then the statements. Those always hold after the proof. Each cut between two
  rows of the start and each common row centre follows as a suggestion: it stays only when the bounds still have a solution.
- Along x a container that keeps its cuts takes the positions of the ordinary grid. After a lost cut, members whose heights
  meet stand side by side in seed order.
- A node with many ports on both axes gathers them on one axis when its box gets clearly smaller and no link must go
  round it (`slimSides`, `place.ts`). Start 201 turns the port names when that makes the nodes clearly smaller.
- `placeSolved` (`place.ts`) packs once with every terminal on every face, at most three times more while bodies grow, and once
  with the frozen terminals. An order that no longer fits gives way to the last one that did. `y` is not rounded: rounding each
  box alone would split a row of odd and even heights. The bounds are half pixels, so a frame in a common row can put its
  centre, and the row with it, on a quarter pixel.

Each distinct scene is checked, routed once with the spread retries, and finished like an ordinary candidate. `work.placement`
gives each slot with its packs, the cuts and rows of the seed that it dropped, its stage of failure or its earlier duplicate, and the counts of the ordinary proposals by
family and batch.

## Stage 3 — route

`routeProposal` (`route-proposal.ts`) routes every scene with the local orthogonal router
(`route.ts`, `routing/`):

- Each cable end gets its own lane: a short fan segment inside the pin box, then a straight run out.
- A bounded weighted A* on an adaptive grid joins the two lanes. A relaxation of an open state is skipped before
  the occupancy tests when the edge cost alone cannot beat the recorded cost. Every later charge (bend, cross,
  lane, conflict) is nonnegative, and the `Searcher` refuses a negative or NaN charge, so the final test would
  skip it too: an equal cost keeps the first predecessor, and no route changes.
- Wires may cross at right angles. They never share or shadow a length, bend on another wire, or
  enter bodies, ports, titles or link labels.
- When no free route exists, the router moves the wires in the way and queues them again, with a
  fixed limit a wire and a fixed expansion budget.
- An end on a frame leaves to its side (`leavesInward`, `src/attachment.ts`), and the links of a shared port have
  their own lanes on each side. The search of a wire is limited to that side of the frame: an inward wire stays in it,
  and an outward wire does not enter it. The router for slanted runs (`angular.ts`) has the same two limits.
- Each labelled cable then gets a label box beside its own wire (`routing/labels.ts`).

A proposal can give two drafts (the normal route and a channel route); both stay candidates.
The channel route and the spread retries move boxes. Each changed scene is checked for the required placement relations
before the router. A refused one keeps its reason beside a good draft (the refusal names the `retry`), and uses no extra proposal.
On a scene with an end on a frame, a spread retry whose angular route fails tries the orthogonal router too: at most once for each
of the spread scales (three, or five in the last search), and not when the track grid is expensive. `work.frameRetries` counts these routes. They use no proposal.

## Stage 4 — refine

The most promising routes are refined on copies (`refine.ts`, `local.ts`, `banks.ts`): spare port
slots, side changes on a small visibility graph, local moves of a body. A refinement is kept only
if the full drawing is better and passes the check (R2). `finishDrawing` settles lanes and
clearance; `fitFrames` fits each frame to its content.

A detour prices each chord by its crossings with the foreign segments (`crossingPrices` in
`refine.ts`). Inside one detour the sites and the foreign segments do not change, so a site can get
one row of bits per segment: its side of the segment line, and whether the segment box lies beyond
it in x or in y. A chord whose two ends lie strictly on one side of a segment line cannot cross that
segment (the floating-point product of the two sides is provably positive), and a segment box beyond
both ends fails the box test of the chord, so its price skips the segment; every other segment gets
the scalar test in list order, and the price is the same double. A site gets its row only after one
chord with that site as an end took the plain list scan (`RENT`). This is a measured choice, not an
equal-cost proof: a row is one full pass over the segments, while a list scan can stop at its first
touch. It bounds the rows of a detour to two per plain scan, and a detour that prices one chord per
site builds no row. A change of the price model (a charge for a near miss, a stroke-width pad, a
touch tolerance) must change the masks with it; `test/auto-refine-sides.test.ts` compares the masked
price with the current scalar price, also on a same-side near miss.

## Stage 5 — check

`evaluate` (`evaluate.ts`) checks the whole drawing and measures it. One error refuses it; the
refusal keeps the errors. The checks:

- counts and identities: every node, group, port and link once, the sheet title unchanged;
- boxes: valid label boxes, bodies inside their parent frame, no overlap of siblings;
- ports: attached to their owner face, inside the frame, clear of the child frames of a group that owns them, clear of the owner's name and of
  unrelated frames;
- links: attached at both ends, no zero length, no link through a foreign body, no overlap of
  strokes or segments, no self-crossing, no ambiguous junction, no label on a bend; an end on a frame leaves to its side, and its link does not
  cross that frame elsewhere ([`quality.md`](quality.md));
- placement relations: each required one holds on the actual boxes and terminals (`placementErrors`,
  `src/placement/measure.ts`). The error `PLACEMENT_VIOLATION` names the statement, the items and the
  measured range or gap. The check needs no routes, so it comes before the links, and a route draft is
  refused for it too. Wrong geometry of a compared item is an error also for a preference.

The metrics (`Metrics`) are crossings, the most crossings on one link, shallow crossings,
crowded bends (one definition, `evaluate`; every guard and the gate read it), trace turns, bends, length, area, aspect, against-flow, peer distance, and two
costs. On a sheet with preferred placement relations, `placementCost` is `missWeight` for each one that the drawing misses.
A preference that contradicts the requirements does not count, and without another one the metric is absent. Details: [`quality.md`](quality.md).

## Stage 6 — revise

`adapt` (`adaptive.ts`) spends a counted number of probes on the leader's measured congestion, in
one fixed order: `regional`, `joint`, `crossing`, `clearance`, `matrix`, `shortcuts`, `compact`,
`port-order`, `frame-routes`, `detour`, `shape`. Each revision is checked in full. A failed one becomes a refusal with its revision
name. A revision becomes the leader only when it wins the comparison. A valid result is never
lost to a failed optional move. A replacement that no ranking decides also keeps every preferred placement relation
that holds (`keepsPreferences`, `preferences.ts`): frame fitting, block chords, paid crossings, direct lines, the
placement trial, free alignment, passage alignment, and the two rules of `wins` past the ranking. It compares the statements, because an
equal cost can hide that one relation went for another. A successful `--fast` shortlist runs only
`frame-routes`. If it fails, the full search and its revisions run.
On a sheet with an end on a frame, `crossing` starts a second time from the original leader when `regional` or `joint` replaced it:
an early win can hide a clearer drawing that only this start reaches. It is one more run, and `work.adaptive.crossing` counts its probes.

The port order pass uses actual cable crossings to try moving one port past up to 24
neighbours on the same face. It keeps measured gaps and port identities, skips fixed
attachments, and can remove a redundant first turn or lead around an obstacle.
Neighbours can also exchange their first bends. An insertion
must reduce both crossings and cost without worsening peak crossings, shallow crossings,
crowded bends or flow. The pass allows at most one extra bend and 1% more cable length
over its starting drawing. After each accepted move it recomputes which cables cross.

Even without crossings, a cable that doubles back past its device can try a free slot on
the opposite face. The pass keeps the port size and orientation, reconnects to a later
point on the route and checks the entire drawing. It rejects a turn that doubles back
at the join. This move must reduce bends, length
and cost without worsening the crossing, congestion or flow measures.

The detour pass uses the settled frames and the current crossing counts.
It can change a wire and its own unnamed ports. It keeps named ports in place. It assigns trace colours on the winning copy and keeps shared hub colours.
It skips shared fans, self-links, labels, frame endpoints and mesh endpoints.

For each bent wire, the pass searches for the shortest path on a visibility graph.
Both searches use outward leads, free slots and a 3 px gap from other bodies,
ports and titles. A new turn must clear frame edges by 5 px. The earlier
frame fit prefers more room. It can count a tangent at exactly 5 px as a
contact. Both wiring passes allow that distance on a fixed frame. Keep an inside
wire inside and an outside wire outside. A tangent must not turn into a cut
that reaches 1 px inside a frame. Do not increase the length that
follows a frame edge. Count changes between the inside and the outside
of each frame. A point within 0.00001 px of the rim, inclusive, is on the
rim. Use the same tolerance for a segment that grazes a corner. Ignore a
touch or a run along the rim until the wire takes
a side again. Opposite ends require one change of side. Ends on the same
side require none. Do not add any extra pairs of changes. Each smoothed
wire, including a neighbour, must stay smooth or become straight.
Check this on each move with the reserved captions. At the end of each
changed pass, check it again on copies of the starting and winning drawings
with their final checked label alignment. Include shared hubs. If a wire
loses its last rounded turn and still bends, discard the pass and count
one refusal in `guarded`. Keep the original label reservations for selection.
Both passes reject a new edge if its ends differ by at most 0.00001 px
on each axis. This keeps the bend count consistent with the sheet check.
The excess is the old route length minus this path length. A severe detour has
an excess of at least two size units and at least half the old route length
(`severeExcess`): two size units are about the width of two nodes, so a jog
round one node is never severe; half the length means the roundabout costs
more than the wire needs to reach its other end.
The pass checks up to six wires in order of decreasing excess. The solver's content rank breaks ties, including for parallel links.
It tries at most two complete drawings per wire. The first uses the shortest path.
The second uses offset lanes on both sides of obstacles. It limits crossings and
allows up to four size units more than the shortest path. After a change, the
next search uses the new wires. See [the admission rule](quality.md#severe-detours).

Both passes can turn at the four outside corners of a frame, 6 px from each edge
(`rimStrip`, the strip of the rim guard; at least the 5 px `frameGap`), so a route
that turns there passes the corner without following the rim.
Skip a frame that contains both ends. The lane search and the shape pass also
sample the quarter points and midpoint of each side. Try four lanes at steps
of ¼ size unit beyond the 5 px gap. These samples count against the scan limit.

The lane search uses heuristics. It samples offsets of ¼, ½, ⅔, 1 and 2
size units to cover narrow and wide gaps. It adds one size unit for a turn
or a nearby bend and two for a crossing to find an alternative to the
shortest route. These prices do not decide whether a drawing wins.

The first search has 1,000,000 graph edge probes for the whole sheet. Each selected
wire has 200,000 more for both the updated shortest path and the second route.
`work.detour` reports edge probes, selected wires and complete drawings checked.
`exhausted` means a graph search reached its limit. `truncated` means the six-wire
limit cut the list. An incomplete path cannot enter the comparison.
`scans` counts slots, sites and candidate pairs before pruning. Each search
has a scan limit of 20 times its probe limit. This heuristic allows for
cheap rejections. `scanExhausted` reports that limit. The pass indexes boxes
and segments once per incumbent. `sceneTooLarge` reports the same setup
limits as frame routing, 3,000 items and pins or 3,300 segments.

The shape pass runs after the detour pass. It has its own budget. Select up
to three wires with a [hairpin or hook](quality.md#link-ends). Give priority
to more hairpins, then more hooks. The solver's content rank breaks ties.
Use the same exclusions, outward leads, clearance, frame limits and curve
protection as the detour pass.

Try a free port slot on any face that lets the wire start towards or square
to the far end. Also try a new elbow at the current port. For a hook, try a
slot on the same face nearer the incoming run. Try one elbow in place of
two along the incoming run. The search samples five positions in the middle
third of that run and offsets up to six pin widths. These are heuristics.
For a hook with one bend, try the frame sites in place of that bend.
For the frame sites, stay within two size units of the old wire's bounding box.
If a frame title blocks the way from a fixed port, try a turn 3 px outside
the title as well. Discard a draft with more crossings if the bend saving
or the angle cannot pay for them, before selecting the four trials.
Any retained point inside the frame band can move to the inner edge of
the band, even at the other end of the wire. The pass does not move a
retained point just outside the frame away from the band. Such a point
can rule out the draft. Check all resulting segments.

For each wire, allow 12,000 slot and candidate scans, 12,000 edge probes
and four complete drawings. Keep drafts with fewer end defects and shorter
close runs first. Break ties by shallow crossings, nearby bends, crossings,
length and sample order. Check each drawing and apply the same admission
rule as for detours, both for the move and from the start of the shape pass.
Among the winners, prefer fewer end defects, then shorter close runs, then
lower cost. Stop after one visit to each selected wire. `work.shape` reports
the same counters and limits as `work.detour` for this separate search.
`trialLimit` means the four-drawing limit dropped a draft.

Run `block-chords` once on the selected
placement after the landscape and orientation comparisons in stage 7.
Skip it on a successful fast shortlist. Skip a winner with an
[ordered routing family](quality.md#complete-solid-blocks).
Find the complete solid blocks in the network. Visit larger blocks first. Use the solver's
link ranks to break ties and to order the members. Try all bent members in one
block together. If that fails, try one member at a time on the current drawing.
Keep the bodies, frames, named ports and all other routes fixed.

Use opposite faces across the larger separation of the two body centres.
Also try the horizontal and vertical directions for the whole set if they
give different faces. On each face, order the ports by the bearing of
the opposite body centre from the body centre (the angle from the face
normal toward the face), so a near and a far body at one place along the
face keep their links apart. Keep the link rank for equal bearings
(exactly equal: the sort needs a total order). Fit unnamed ports between fixed
terminals with the centre at least 8 px, and at least half the port span,
from a corner, so the whole box stays on the face. A new seat must
follow all earlier terminals and precede all later ones, even if some
fixed terminals are out of order. The ends of one face stand in the order
of their directions, so two links of one node do not cross at it: a fixed
terminal with one route bounds a new seat on the side where the seat's
target lies, as seen from the terminal (the bearing from the terminal to
the target against the bearing from the terminal to its first route
point off the terminal centre along the face, or to its last point for a
route square to the face); a fixed terminal with no route or with
several routes, or one whose route leaves toward the target (equal
bearings within `bearingTolerance`), is passed in the sweep. Connect each pair
of terminals with one segment. Check the complete drawing. Apply the same
outward, clearance, frame and smoothing guards as for detours above.
Apply the shape pass rule for long close runs. Compare each changed
member with its neighbours before and after the entire move. Accept
only a decrease in the number of bent protected members. Keep all straight members straight
on each move. Compare the winner and its revision again after the final
checked label alignment. If a cable that still bends loses its last
rounded turn, discard the revision. Count one guard refusal and report
zero changed members. Retain the former winner as the first alternative after a
successful change. If a later revision bends a straight block member,
record a refusal with the revision name. The new wires do not take part in placement selection.

`work.blockChords` reports the number of blocks and distinct members. Skip
detection above 3,000 items plus pins or 1,100 cables. Limit the search to
1,000,000 comparison units and 4,096 distinct sets of common destinations.
If the search stops at a limit, discard the partial list.
Skip route trials above 3,300 segments. Share 24 attempts across all
blocks, including failures to find a slot. Report scans and attempts,
missing slots, complete checks, guard refusals and members changed.
`sceneTooLarge`, `scanExhausted` and `exhausted` identify the limits.
`ordered` records a skip for an ordered family.

After `block-chords`, `foreign-turn` retries placement on the settled winner
alone. Skip ordered families, successful fast shortlists and scenes over
120 links or 450 items plus pins. Skip an incomplete block catalogue.
Count each foreign turn once. Follow each wire from its source to the
first turn where the endpoints and a foreign frame occupy three distinct
branches of a common container. Among these wires take the greatest excess
over the chord, breaking ties by solver link rank.

Keep the more connected endpoint branch fixed. Try the other two branches
on each of its four sides. The prototype reserves 1.5 size units for the
approach and spreads the outer feeds one size unit beyond each end of the
intervening frame. Reseat unnamed ports together. Stop an attempt if a
rebuilt branch needs a labelled wire, shared terminal or frame attachment.
Translate opposite siblings together toward the anchor, keeping the grid
gap to stationary siblings with overlapping projections. Leave tighter gaps
untouched. Outside the rebuilt branches only unlabelled two-point wires may
span a changing gutter. Count every attempt in `work.foreignTurn`.

Check each complete drawing against the same incumbent. Require fewer
foreign turns in total, no increase on any wire and every protected chord
still straight. Count each wire that enters a foreign frame once per frame,
even on re-entry. Refuse an increase in the sheet total. After final label
alignment refuse any new link label and frame border collision by wire and
frame identity. Use the ordinary revision comparison or, for more crossings,
the full detour price and safeguards. Take the lowest cost among admitted
drawings, then side order. Keep the incumbent as the first alternative.

After `foreign-turn`, `near-slot` can remove a lone outer row or column.
Look at grouped nodes with one bent, unlabelled link to another node.
Intersect existing sibling rows and columns between the member and its
peer. Keep the grid gutter, frame padding and measured margins. Try the
largest reductions in centre distance first. Trim only the vacated edge,
preserving the title ledge and measured minimum. Leave frames with
attachments intact and skip the same ordered families and large scenes
as the foreign turn retry.

Use the detour shortlist size and share one detour route budget across all
slots. Try the existing shortest and turn-priced paths from the new body.
Only this link can change. Require a shorter wire without hooks or hairpins,
no new or extended long close runs, no more bends or
crossings, no loss of tracing, no extra foreign turns or foreign frame
pairs, and no new label collision with a frame border. Check the entire
drawing. Among ordinary revision wins over the same incumbent, take the
lowest cost, then probe order. Keep the previous winner as an alternative.

After the near slot retry, the leader gets the [straight lines at the ends on a frame](#straight-lines-at-the-ends-on-a-frame).
Then the full search tries `direct-lines` on
the winning placement. Keep the frames and bodies fixed.
For the node-to-node wires with separate terminals, try every bent
wire together at the current terminals, and seat their ends together
as in the block pass (near, horizontal and vertical, then the two mixed
seatings: for two bodies apart on both axes, the end on the left body on
a side face and the end on the right body on a top or bottom face, or
the reverse; the faces come from the geometry, not from the direction of
the link, so parallel companions take the same faces; for other bodies a
mixed seating is the near one); in this first batch also with the
existing chords in the seating. An unnamed end moves; a named end moves
too when its port has this one link, to any face, at the size of its port
on that face in the port orientation of the candidate (`sizeOnFace`, as
placement seats it). A named port that several links share keeps its
seat. When the order of the links leaves a new chord no room on a face,
the other chords that end on that face are seated again with it, once,
toward their far ends, and stay chords. Such a chord runs between two
nodes with no fan end, its end on the face may move, and its far end
stands on a face where no end moves. Titles turn and labels are placed
again for these chords as for the new ones. Each seating
is tried once: a copy equal to one already tried in the batch costs no
trial. Copies that straighten the same links compare first by crossing
points on title text (inside a title box grown by one title line), then
by their whole cost, strategy order last, so the seating with fewer
crossings wins. If the batch fails, try one unit at a time: a wire,
together with all members of the complete solid blocks that share it and
all parallel links (the same two nodes), bent or already straight, so a
block never mixes chords with its ordered runs and its straight members
can give up a slot. Take units in order of decreasing excess over the
chord, then solver link rank. Shared fans, frame endpoints, buses and
self-links keep their routes.

A group title stands away from the links. When a new chord passes
through a group title (with the `clearance` band around it), the title
takes the side of its frame with fewer link passes; tie order top, then
bottom, so the top stays the default. A turn has two forms, tried in this
order for one seating (`titleForms`): first the frame stays and the content
moves (`turnTitle`): the title strip and the free band on the other side
change places, links inside the frame move with it, a link that leaves the
frame moves its inner end up to its first vertical run, and a turn that
would tilt a link that is level in the seated copy is not made. Then the
content stays and the frame moves (`shiftFrame`): both frame edges on that
axis shift by the difference of the two bands, every link keeps its
geometry, each ancestor frame grows on that side only by what its content
now needs past the margin it had there (once, however many children
shift), and the canvas is composed again on all sides as stage 4 composes
it, with the sheet title above the content. Every moved or grown frame
keeps what placement and `fitFrames` guarantee (`keepsFramePlace`,
frames.ts): the room of `fitFrames` (minimum size, 8 px inside the parent
and from siblings and outside terminals, children and member terminals
8 px inside, labels clear of the border by 3 px, no route pushed out or
cut), the sibling gap of placement (`GAP`, 36 px, sibling terminals and
bus tap stems included; a tighter gap is not made tighter), no new cable
contact within `frameGap`, no label of a link that does not belong to the
frame on or inside it, and its title clear of its children. A frame that
owns a terminal does not shift, and an ancestor that owns a terminal on
the side it would grow does not grow: then form 2 is not available. The
checks of the trial decide each form; `keepsClearance` compares every
frame as it is after the move with every cable near it. All frames first
turn in form 1 together, since two turns can need each other. Then each
frame that a chord still passes decides on its own, deepest first, then
by place, top to bottom and left to right (`turnable`; the id only breaks
a tie of place): the first form of its turn that passes stays and the
next frame turns on top of it. A frame with no passing form is tried
again after a round in which another frame turned; then it keeps its
title. Form 2 leaves the label of a new chord, which still stands at the
removed route, out of its checks, and the trial composes the canvas again
after that label has its place. A copy tried before
in the batch keeps its verdict and costs no trial. An author's
`titleSide` and a duo frame keep their title. A title never turns onto a
left or right side, so the strip never moves from a short side to a long
side. The side is the place of `titleBox`: the saved layout, replay and
every export read it, and a layout without a turned title reads as before.
If no title turns, the seating is tried with the titles in place: then a
crossing may sit on a title, with the halo.

Before a whole-drawing trial, screen the new chords: each keeps the
clearance band (`clearance`, 3 px) from node and bus bodies that are not
its ends, terminals of other nodes, the sheet title and labels that stay
in place (level or turned), and does not touch another terminal of its
own nodes; a bent link that a title turn moved is not screened here
(stage 5 checks it), and a link carried with its frame keeps its label.
A screened copy costs no trial. Reposition each moved wire's
label using the final label search, also on a level run. Refuse the copy
if a label finds no place. Record `titleHalo` on each group title that a
two-point wire enters, and on no other. Only a two-point wire may pass
behind a haloed group title. A link label stays solid for every other
link: it shows its owner only by its place. No box collision is exempt.

A link that is still bent after the chords has no legal chord seat. It
still takes the shortest bent route over every free seat of its ends: the
detour search (`detourGraph`, unnamed ends on any face, named ends in
place) runs once with no severity bar, 200 000 probes a wire, for at most
six searched wires (largest excess first, then solver link rank; a wire the
search cannot take, such as a labelled run, takes no place). Only a link
that no complete solid block and no parallel companion holds retries: those
change as one (`linkUnits`). The route must have fewer bends than the old
one (the search keeps it shorter) and is judged as a chord is: crossings
are free, every guard below holds, and stage 5 checks the whole drawing.
When the crowded-bend guard refuses it, each of its bends that stage 5
counts as crowded (`crowdedBends`) is closed and the search runs once more
within the same probes. `work.direct.bent` counts the searched wires,
`truncated` when the limit left wires unsearched, the second searches
(`reopened`), trials, probes and changes.

Crossings and the peak per link may rise: they never justify a roundabout.
Every other guard of the wiring passes stays, against the incumbent:
no new shallow crossing, no new crowded bend, no more foreign wire and
frame pairs, no lost rounded turn and no more length along a frame rim
(`keepsClearance`, also after the final labels), no longer or closer long
run (`preservesGaps`) and no new label on a frame border, and no crossing
between two parallel links. Shared hubs keep one trace per fan; other drawings
trace the new crossings. Keep the previous winner as an alternative.
Use the block pass limit of 24 trials and the same scene limits as the
detour pass; skip the pass when the block catalogue is cut off. See
`work.direct` for trials, screens, guards by name, limits and wires
straightened.

### Free alignment

On the recommended drawing of a full layout, after the [placement trial](#placement-trial)
and the final labels and before the [end correction](#end-correction) (`free-align.ts`,
revision `free-align`). A *block* is a node, or a frame whose children are all nodes and
that no link ends on. When every link between a block and the rest of the drawing is a chord
that leaves one side of the block and arrives at the opposite face of its other end, the
block may slide along that side: one rigid copy for each distinct offset of a diagonal
chord (the whole frame, idle children too). When each linked member of a frame has one
offset, one more copy gives each linked member its own offset and leaves each idle (unlinked)
member in place, if that differs from every rigid slide (a change of pitch). The frame
follows its members with its old insets, so a change of pitch makes it taller or wider; a
top title moves with the top edge, a bottom title with the bottom edge. Node sizes, terminal
faces and terminal offsets stay. A bent link whose two ends would move apart refuses the copy
(`route`).

A carried wire (all points moved by one vector) keeps its caption on its run. A chord that
changes its angle drops its stored caption place (segment and envelope), and the label stage
places the caption again (`alignLinkLabels` for those wires only); a caption it cannot place
refuses the copy (`caption`). Every caption that held the place rule of the label stage
(`labelHolds`) before holds it on the copy, moved or not (`caption`).

A copy stands only as a whole checked drawing: a level or vertical chord stays level or
vertical (`tilt`, the 1 px `level` tolerance of direct lines, on either axis), the copy has
strictly fewer diagonal chords (`fewer`; in floating point a slide far from the origin can
miss its peer, so the proposals do not make it so), its padded extent from `compose`, with
its captions placed again, fits the old canvas on all four sides, which it keeps (`canvas`),
each moved frame and the parent of each moved body keep
their place and sibling gap (`keepsFramePlace`, `frame`; 36 px `GAP` or the old gap, the
smaller, `gap`), no moved chord meets a body, terminal or label (`blocked`), no label moves
onto a frame border (`labels`), no more foreign wire and frame pairs (`foreign`) or crossings
of parallel companions (`companion`), no longer run along a frame rim (`clearance`), each
rounded turn of each wire keeps its vertex (carried with its wire) as a rounded turn of the
exports (`turns`; a count could trade one corner for another), no longer or closer long run
(`closeRun`), stage 5 passes (`check`), no term that the ranking reads (`rankedTerms`) is
worse (refused by the name of the term), each preferred placement relation that holds still
holds (`preference`), and with a previous drawing the stability cost does not rise (`stability`). The title halos follow the chords (`chordHalos`). One function
(`accept`) runs every guard on the final copy, with its halos and captions placed and its
title turns done; each copy, the plain one and its title-turn variant alike, goes through it
once, as the last step. Only `route` is decided while the copy is built: a routed link whose
ends would move apart gives no copy.

The alignment is optional, so a wire stroke (half the cable width) that was clear of a
caption, a group title or its painted halo (`haloArea`), the sheet title or a port name stays
clear of it (`text`). The
owner's rule for titles: move the title away from the links. A copy whose only new contacts
are with group titles that can turn (`turnable`) is built once more with each of those titles
on its other ledge (`turnTitle`, the title turn of direct lines) and checked in full again by `accept`, with no guard left out.
One turn can change whether the next can turn, so the turns go in the order of `turnable`
(deepest first, then by place), never by id. A new contact there, or a title that cannot turn, refuses the copy (`text`).

Each copy is built from the recommended drawing; no accepted copy feeds another. The fewest
diagonals win, then the ordinary ranking (`rankCandidates`, with the previous drawing) on
copies sorted by the geometry of the block (its box, the axis and the moves of its members
top to bottom), which breaks a last tie; no id decides (R3). The winner keeps the selection
adjustment of the leader (selection cost less cost) on its own cost. The earlier drawing
stays the first alternative; `work.duplicates` counts the aligned copy among the inputs of
the last distinct set. Passage alignment and the end correction then judge the aligned drawing. Free alignment
never sees an outer end (a drawing with one is refused, `outerEnds`).

Work (`work.freeAlign`): `bound` bounds the copies, not the inspections: at most four rigid
copies for each link (its two end nodes and their two frames) and one pitch copy for each
group; `tried` counts them. A copy with new title contacts is built once more (`variants`,
at most `tried`). `checks` counts the whole-drawing checks where they happen: one of the
recommended drawing and one for each copy that passed every geometric guard, at most
`1 + tried`. Each copy also reads the label scene, the smoothing and the close runs of the
whole drawing once (twice with a variant), a finite traversal with no cut. It records the
copies accepted, the diagonal chords before and after and the refusals by their first
reason. Fast layouts skip it. Replay reads the saved drawing and never runs it.

A frame that spreads its members can hold empty room between them: the room mirrors the
gap between their peers, and the canvas does not grow. Two equal sibling frames can end at
different heights after one of them slides: the links are what the input states, and the
shared edge line of two frames is no relation of the input.

### Passage alignment

On the leader, port lines precede direct lines and free alignment. Both fast and
full layouts then try passage alignment before end correction. Fast skips direct
lines and free alignment. `passage-align.ts` tries a slide for each stepped passage
with one link on each side.
It follows a chain through nested or sibling frames as one unit. A group port with just
one link can line up with its node too. A dot alone starts no slide. A chain touching
a fan or changing axis between frames stays as it was.

Keep the frame sides and the order and pitch of the ports. A node port that faces away takes
the measured box for the facing side, clear of the node name and inside the placer's
corner insets, or the slide is refused. Try each end in turn,
sliding the node or an enclosing frame with its contents by at most the longer side
of that node. Line up the frame ports with the fixed end. With just one node also
try moving only the frame ports to its level. A single node aims at the nearest
frame port level, then the smaller coordinate on a tie. Read straightness between
the painted exits (`visiblePath`). A turn inside a name box is hidden.

A straight link can follow one moving end if it stays straight and keeps any
horizontal or vertical alignment. A shared port or a visible bend rules out that
move. Every wire carried by both ends takes its lanes and caption along. Changed
wires pass the port-line guards on painted exits, hooks and separation.

The final copy passes the guards of free alignment (`accept`), including the full
check, the old canvas, gaps, held preferences, stability and every ranked term.
Here the whole chain must become straight in place of the test for fewer diagonals.
Only turns replaced by those straight lines may go. No title changes sides.
Prefer a copy that keeps the level rows and columns of sibling nodes. A slide
that breaks one may only narrow gaps down to the placer's normal frame padding
and sibling gap outside the body margins. The ordinary ranking compares the
remaining copies together, with the original selection adjustment carried forward.
When breaking slides tie, prefer fewer lost pairs of level siblings, then a shorter slide.
The last tie goes by geometry of the moving block and seats, axis, target and shift.
The original drawing stays among the alternatives.

With `--previous`, each slide holds every node, frame and pin still at its previous
centre. Match bodies by identity, kind and ancestry as in the stability term. Match
pins on surviving owners by identity, kind and face. New or displaced parts can
still slide if all guards pass. Stability ranks proposals before the slide, so a
change of leader can hide the source of a previous straight passage.
On the same topology, if the reference has a straight link at a named frame port
and the guided winner differs, try one search without the reference. It wins only
if a checked passage slide and end correction reproduce the entire previous drawing.
`work.previousPassage` records the other search and its refusals.

Each winning copy removes every chain it straightened from the next round. Stop when no copy wins or
no chain remains. For C stepped chains and G groups, `work.passageAlign.tried` is at
most `2 × (1 + G) × C²` copies, two ends and their ancestors per chain per round.
`checks` counts at most one inspection per copy and one per round for the leader.
Replay uses the saved drawing directly.

### End correction

The last change of the recommended drawing, in every mode (full, `--fast`, `--previous`,
`--parallel`), after the final labels (`end-exit.ts`, revision `end-exit`). It runs after the
[placement trial](#placement-trial), [free alignment](#free-alignment) and [passage alignment](#passage-alignment) too: the trial can replace the leader, and the correction
must judge the drawing that is finally recommended. Before the trial it would correct a leader
that the trial may then put among the alternatives, and the trial would compare a corrected
leader with uncorrected challengers. The search is the
same; a link still ends at the centre of its terminal there. The name of a port with one link is
painted over the first part of its wire. When that wire leaves the painted name box through
another edge than its outer edge, the end correction
tries the middle of the outer edge as the end of the link, on a copy: an *outer end*.
The outer edge is the edge through which the link leaves (`onLinkSide`, `terminal.ts`): the edge that faces away from
the node or the group, and for an inward link of a group port the edge inside the frame. `frameEnds` (`attachment.ts`) gives the direction. The exports
clip the path at the painted box with one routine (`exitBox` in `terminal.ts`); the pass reads
the edge where that clip leaves the box. A corner of the outer edge is on the outer edge.

Bodies, faces, port order, seats, the other points of every wire, the labels, the title halos,
the trace colours and the canvas stay. The pass decides nothing that another stage owns and asks
no placer: it judges the kept geometry with pure functions and never writes it (R1). A copy that
would need another title halo (`chordHalos`, a function of the chords, refusal `halo`) or another
trace colour (`traceColours`, `assignTraces` from no colours, refusal `trace`) is refused. The
text stays where it is: the painted stroke of the moved wire (its visible path, half the cable
width on each side) may meet no label chip (`labelArea`), title box or halo (the title box grown
by the widest cable stroke) that the stroke before the move did not meet (`meetsNewText`, with
the one segment-to-box distance `segmentBoxGap` of `src/geometry/segment-box.ts`,
refusal `text`). When an end on a frame moves, the stroke may also meet no side of a group frame that it did not
meet before (`meetsNewFrame`, refusal `frame`). The two links of a group port that look like one line through it keep
that (`breaksPassage`, refusal `passage`): their first visible runs point in opposite directions, and the centre line of
each, made longer, passes the exit of the other within the sum of the two half strokes. The rule holds at any angle and
reads both ports of the moved link, since the far end turns with it or is carried. A passage that turns at the port can
still get both of its edges. And each caption that held the place rule of the label stage before the move
holds it after (`labelHolds`: `labelClear` with the caption padding on its run, and no bend
inside it; the label stage places by the same `labelClear`; refusal `label`). The ranking record `alsoFoundBy` is dropped from a corrected winner. Keep
the copy only when stage 5 passes the whole drawing (an outer end leaves its face outward, does
not turn back within its lead, `reverses` after the first turn that the ink shows, and does not
enter its painted name), the visible length of the wire (between the painted boxes) grows by at
most half the short side of each moved name (`inkAllowance`: half the thickness of the name for
each moved end, so a wire with two moved ends may grow by the sum; the length metric runs
between terminal centres and does not change), the painted stroke does not graze the painted
name beyond the point where it leaves it (`grazesName`: half the cable width, in px, from the
visible box grown by half its outline; refusal `graze`), the wire gets no new hairpin or hook and no longer long close
run (all three judged on the painted name boxes that the exports clip at, not on the routing
reservation; the close run clips the neighbour at its painted names too, while the obstacles of
the scene stay the routing ones), keeps its rounded turns and its length along frame rims (`keepsClearance`), and no metric
is worse: crossings, peak, shallow crossings, crowded bends, trace turns, bends, length, area,
against-flow, peer distance and both costs. Otherwise the end stays at the terminal centre.

On a straight wire the move also turns the run at the other end. When that end then leaves
its name through another edge, it takes its outer midpoint in the same copy (`carried`); a
shared name there refuses the copy (`otherEnd`).

Visit the ends once in the order of the solver links, `from` before `to`; an accepted copy is
the incumbent of the next trial. Each wrong-edge end costs one checked drawing, so the work is
at most two drawings for each link of the sheet. The wire stores the decision (`outerEnds`:
`from`, `to` or `both`; absent means no outer end). It does not name the edge: the direction of the link decides
that, and nothing else can disagree with it. Stage 5, the saved layout, replay,
smoothing and every export read that record. Every reader refuses an outer end on a dot, on a
port with a fan, on a port with more than one link on a side (`laneCounts`), or on the edge of the other side of the
frame (R5). A port without a fan has no `fan` field; a zero is refused too. Stage 5 and the check before an export read the first
run of an outer end with one function (`outerEndFaults`, `terminal.ts`), so no export paints a run that goes back through
the name. The draw.io export pins an outer
end at the middle of the outer edge from its face and its direction, not from its coordinates. The length of a link still runs between
terminal centres. A shared name (a port with several links) keeps its ends: moving one of its
lanes would move the whole bank. A group port with one link on each side has no fan, so each of its two ends can move to its
own edge. With two links on one side it is a shared name, and the single link on the other side stays too.

The straight lines at the ends on a frame already start at the middle of the right edge when the line *to the centre of
the other port* would leave through another one. What stays for the end correction is mostly a link between two group ports: it
ends at the edge of the other name, so its angle is another one.

`work.endExit` counts wrong-edge ends, shared ends, trials,
corrections, carried ends and the refusals by their first reason. The alternatives keep the ends of the
search.

## Stage 7 — rank

`rankCandidates` (`ranking.ts`):

1. Sort by cost. A clearer bend is a tie-break, at most 0.125, and never trades more crossings
   or bends.
2. Where the leader has crossings, a candidate with fewer crossings gains, discounted when the
   crossing is avoided by a detour outside a shared frame.
3. With a previous drawing, the candidates within 0.10 of the winner sort by stability cost
   (`stability.ts`). If one has no comparable arrangement, the order stays. The cost reads the side and the order of the
   named ports of nodes and of groups alike. It does not read an unnamed end or a repeated name, and it does not take a
   node for a group of the same name.

The cost of a missed preferred relation is part of the cost, so these steps and the landscape comparison below can outweigh it.

After adaptive revisions, `preferLandscape` compares the original winner with valid
alternatives from both passes. A closer fit to 3:2 earns extra weight only when it preserves
or improves total crossings, worst crossings on one link, shallow crossings and crowded
bends, without adding turns. The candidate must also fit at least as well on a 16:9 display.
Any increase in cable length must be covered by an equal or larger gain in display scale.
The same stability tie-break applies among eligible drawings.

When flow is unspecified, `orientPipeline` checks the final drawing for a directed pipeline.
It uses sibling groups or nodes as stages and looks through enclosing frames. Parallel
cables count as one transition. If the graph is acyclic and every longest path spans at
least two transitions and ends wholly left of its start, the engine compares one horizontal
reflection. Mixed directions on a transition, logical buses and ambiguous endpoints keep
the original. The reflection moves boxes and wire points together, swaps east and west
faces, and leaves glyphs and the sheet title readable. It must pass `evaluate` and preserve
cable readability and stability against any previous drawing. The original remains an
alternative. Replay uses the saved coordinates directly.

`distinctDrawings` merges equal drawings and records the other proposals that found them
(`alsoFoundBy`). The result is `{recommended, alternatives, refused, work}`,
and `placement` on a sheet with placement relations: the outcome of each statement on the final recommended drawing, after the
end correction (`placementOutcomes`, `src/placement/report.ts`). `score` and the CLI measure it again from the drawing. No valid candidate
throws `NoValidLayout` with every refusal. With required placement relations its code is `PLACEMENT_EXHAUSTED`,
and the message names the searches when more than one ran, and gives the scenes of the relation slots, the other proposals by what became of them, the first failure of each stage in
proposal order, the first other cause of the last search with deeper loops at that stage and, for each requirement, the placements in which it held. Required rows that share a node are one requirement (`src/placement/attempts.ts`). On a sheet with
relations a refusal records its `stage` (`place`, `route` or `check`) and the strategy of its start; a revision is its own stage.

With a previous drawing, the general family also tries the surviving routes of that drawing
(`surviving.ts`) as one more proposal, checked like any other. When that proposal fails a check, the search
records a refusal that starts with `Surviving routes:`. It uses no proposal of the limit; the message of an exhausted
search counts it as placed with routes.

On a sheet with placement relations, a previous drawing can also give a relation slot a second scene, in which nodes
keep their old form (`runRelationSlots`). When the old or the new sheet has a pin on a frame, the frame of a group is no old form
for a node of the same name. Without such a pin the earlier behaviour stays (ADR-0033). It is one more candidate for the ordinary ranking, so the result can differ from
a search without the previous drawing by more than the stability band.

Apply [block chords, the foreign turn retry and direct lines](#stage-6--revise) on the winner.
They preserve the order of the other candidates.

### Placement trial

Direct lines works on the placement of the winner. Two cases stay on every
seating of that placement while another placement has a straight or a
short way. First, direct lines changes the links between the same two
nodes (a parallel unit) as one, and its bent retry never moves one of them
alone, so a member can keep a long roundabout. Second, a single link can go
round because a sibling of one of its ends stands on its chord, or round
an open chord that the routes of the placement never take. After direct
lines, `trialPlacements` (`placement-trial.ts`) lets the other placements
challenge the winner in these cases only. One pass serves both triggers.

- **Trigger: a tour on a parallel unit.** A member of a parallel unit of
  the winner (`companionUnits`: two or more links between the same two
  nodes that direct lines seats, `directLinks`) has a severe visible
  excess: the length of its drawn part, clipped at both terminal boxes by
  the routine the exporters draw with (`drawnPaths`, `render.ts`), less the
  distance between its two visible ends, is at least `severeExcess` of that
  drawn length (two size units or half the length, the larger, the edge
  included; the scale of the detour pass, see [stage 6](#stage-6--revise)).
  Curves are paint and are left out. A link with a frame end or a fan end
  is no member: direct lines excludes it from seating, in a trial too; a
  different placement can still supply a different route for it.
- **Trigger: a single link with a clear detour** (`sightCases`). A link
  that direct lines seats and that is no member of a parallel unit (a link
  whose only companion direct lines never seats, a fan or frame link, is
  single here) has a visible
  excess of at least `severeUnits` (2) size units, the floor of the severe
  scale without its half-length part: a long link can hide a roundabout of
  several nodes below half its length. Then one of:
  - *shadow*: its ends have different parents, and the straight line
    between its visible ends enters the open body of a node with the same
    parent group as one of its ends. Members of a group are placed
    together, so a member in the way says that the arrangement faces the
    wrong way. A node at the root, a frame outline or a terminal is no
    sibling body.
  - *excursion*: its drawn path leaves the rectangle of its visible ends by
    more than `excursionUnits` (1) size unit, one node, farther than a lead
    that turns round one node; and its own chord between the terminal
    centres is legal (`openChord`): it passes the legality path that every
    seat of direct lines passes (`seatLegality`, `direct-lines.ts`), the
    chord screen (`blocked`, the clearance band), the text guard (a halo on
    a group title that a chord enters, the link label placed again on the
    chord or refused) and stage 5. The route goes round although the
    straight line is open. The guards that direct lines adds against its
    incumbent (shallow crossings, crowded bends and the others of `keeps`)
    are not asked, so direct lines may still keep the route. `screens`
    counts these inspections on the winner only, at most one a link.
- **Placements.** Each other returned candidate, in rank order. It is
  left out when it is larger than the winner (`larger`): a larger canvas
  area (`metrics.area`, px squared) or a larger height fitted to a 16:9
  display (`fitHeight`, px: the canvas height or 9/16 of its width, the
  larger); equal is not larger. When a tour on a parallel unit alone opened
  the trial (`allChords`), it is left out when a link that direct lines cannot seat (a frame
  endpoint, a fan wire, a self-link) is bent there: then no drawing of it
  can be all chords. A drawing equal (`digest`) to one tried before, or to
  the drawing on which the winner had its own direct lines, is not tried
  again.
- **Trial.** Every other placement gets one run of direct lines, the same
  pass as the winner had, on its own copy. The complete solid blocks are
  catalogued once for all runs.
- **Acceptance** (`acceptance`, one function for both triggers). A checked
  drawing of a trial is accepted only when (`refuses`) it has no crossing
  between two companions, a winner with no crossing keeps none (the first
  crossing changes what a reader follows on the whole sheet), and no term
  that the ranking reads is worse than the winner's, except the free terms
  (`freeTerms`): total crossings and the peak per link, as in direct lines,
  and the aspect error, from the default 3:2 and from an authored
  `sheet.aspect` alike (owner decision). So the placement trial may leave
  an authored aspect when that removes a long detour, also where the
  winner meets the aim. The canvas area and the fitted height stay bound,
  so the winner is never larger; within them, width and height may move
  with no further bound. On the flat block of named ports, which authors
  8:1, the leader is 1211x601 (2.01) and the winner 890x586 (1.52). The terms come from one place, `rankedTerms`
  (`evaluate.ts`), which `cost` reads too: shallow crossings, crowded
  bends, bends, trace turns, length, canvas area, the aspect error, links
  against the flow, peer distance and missed preferred placement relations.
  Each preferred relation that the winner holds must still hold
  (`preference`), because an equal number of misses can hide another miss.
  The fitted height may not rise either. With a previous drawing, its stability cost may not rise where
  both drawings compare (as `orientPipeline`). Equal is not worse.
  - When a tour on a parallel unit alone opened the trial (`allChords`),
    the drawing must also be all chords: no bend.
  - When a single link opened it (`refusesSight`): the summed visible
    excess must be smaller (crossings may rise, so the trial must buy less
    roundabout; equal buys nothing), and the worst visible excess may not
    rise (the eye finds the worst tour first). Bends and length are ranked
    terms: they may not rise, and no drawing must have fewer of them. A
    bent link may stay, also when a tour on a parallel unit opened the
    trial too.
  - For both triggers, the closing condition (`keptTours`): no link that
    direct lines seats keeps a visible excess of `severeUnits` (2) size
    units or more, whether or not it is a case of a trigger. This holds
    every case that would open the trial again (a single link of
    `sightCases` has this excess, a severe tour on a parallel unit at least
    as much), so the trial ends at a drawing that would not open it, or
    keeps the winner. A link that direct lines excludes from seating (a
    self-link, a frame or fan link) is not counted: a different placement
    can supply a different route for it, so the winner may hold a longer
    one than the earlier winner, and within a placement a title turn can
    move one of its ends.
- **Choice.** The accepted drawings are ranked as whole drawings by the
  ordinary ranking (`rankCandidates`, with the previous drawing); the
  first becomes the winner. The sort is stable on input in rank order, so
  rank order breaks a tie. A winner that direct lines returned unchanged
  (it was all chords) moves to the front and does not stand twice. The
  earlier winner stays first among the alternatives.

Only whole checked drawings are compared. No returned candidate changes.
Work (`work.placementTrial`): at most one direct-lines run per returned
candidate, a finite list. A run has at most `trialAttempts` (36) seat
attempts: 24 chord attempts, and two for each of six bent retries (a retry
that the crowded-bend guard refused searches once more). An attempt is
admitted after the chord screen, and the text guard may still refuse it
before stage 5. The whole-drawing inspections are counted where they
happen, at the owner of the stage 5 check (`inspectionCount`,
`evaluate.ts`), and a run has at most `trialChecks` (80) of them: one for
the final labels of its first incumbent, two for each chord attempt (stage
5 and the final labels of the copy), five for each bent retry (two
attempts and one crowded-bend inspection), and one for the finished
drawing. The acceptance inspects nothing. The single-link trigger adds at
most one inspection a link on the winner only (`screens`). So a trial
inspects at most `trialBound`: the links of the sheet, and `trialChecks`
for each other returned candidate. It records the tour, the single-link cases
(`sight`), the placements left out by reason, each run with its rank,
verdict, attempts, inspections, bent-retry probes and the bounds that cut it (`cut`:
chord trials, block census, scene limit, bent-retry wires or probes), the
total checks, the runs cut and the rank of the chosen placement. Without
either trigger on the winner it runs no trial. Fast layouts skip it, as
they skip direct lines. Replay reads the saved drawing and never runs it.

A sheet where a link is never a chord (a self-link, a bent frame or fan
link on every placement) has no all-chord placement, so a tour on a
parallel unit alone never changes it; the work records that as
`unseatable`. Where a single link opened the trial too, all chords are not
asked and such a placement is tried.
A severe link alone does not open the trial: it opens only with a sibling
on its chord or an open chord (a broader trigger, any severe link, changed
a drawing with no crossings into one with crossings for a lone link that
the bent retry handles).

### Final link labels

After frame and orientation changes, `alignLinkLabels` checks the segment beside each
reserved label and turns the label along it. Text reads left to right on diagonals and
bottom to top on verticals; this reading direction never changes.

A label sits on its cable: the feet of its letters point to the cable, and the tops point
away from it. So the label is above a level or a leaning run, and on the left of a
vertical run. This is a preference, not a check.

A label also stands clear of the cables of other links. A place has room when no cable of
another link is nearer to the label than 11 px (`apart` in `link-labels.ts`). The number
is fixed and does not follow the label height. It comes from the corpus: each moved label
that was judged worse to read had a cable of another link 9.2 px or nearer. It is about
one line of the present 9 px label text. A label between its cable and a near cable of another link
reads as the label of either cable, so room comes before the side. Without room, the
limit is the 2 px of clear space that every place keeps.

The search takes the candidate runs nearest the reserved place first, and tries on each
run, in this order:

1. with room, the sitting side at the fixed positions: the reserved position, the middle,
   the quarter points and the two ends of the run;
2. with room, the sitting side at a free stretch of the run. The search computes the free
   stretches from the obstacles, the bends of the cable and the canvas, and takes the free
   position nearest the reserved one;
3. with room, the other side at the fixed positions;
4. without room, the sitting side at the fixed positions, then at a free stretch;
5. without room, the other side at the fixed positions;
6. an inline chip at the fixed positions.

Where all of these are blocked on every candidate run, a second pass over the runs takes
a free stretch on the other side, then a free stretch for an inline chip. The second pass
does not ask for room: it keeps only the 2 px of clear space. A nearer run comes before the
sitting side of a farther run: a label does not go to a far or a short run only to sit.
A label that fits on no stretch keeps its checked horizontal placement.

The search is greedy in link order: each label takes its place in turn, and the places
already taken are obstacles for the next label. So a label that moves first can take the
sitting place of a later label, which then keeps its place or hangs.

Beside a level run, the reserved place is already the place of the label. The search
moves such a label only from below its run, or from an inline chip, to a clear place
with room above the same run (steps 1 and 2). Where no place above is clear and has room,
it stays where it is.

The stored `labelSegment` points to the start of the selected run and `labelBox` encloses
the turned rectangle. A label beside a level run has no `labelSegment`.
Collision checks use the actual turned rectangle. Smoothing keeps the supporting run
straight across the text. Older snapshots omit the segment and retain horizontal labels.
The rule is in the search only: a saved layout and a hand layout keep the side that
their file gives.

## Stage 8 — save and replay

`saveAutoLayout` checks the drawing and writes it with its topology, a topology digest and a
geometry digest (SHA-256 of key-sorted JSON, `digest.ts`). The topology digest (`topology.ts`) reads the placement
relations in canonical order with the strength written out; every other list keeps its order. An outer end is part of the drawing
(`outerEnds` on the wire); a layout without it replays as before. The style of a port label is part of it
too (`labelStyle` on the port, absent at the default; [text measurement](text-measurement.md)). `restoreAutoLayout` checks both digests
and the whole drawing, then returns it; it never routes or searches. A different topology, damaged
geometry or an old format gives an actionable error. For a different topology it names the first input path that
differs in the canonical form (`topologyMismatch`, `topology.ts`): a changed relation has the code
`PLACEMENT_MISMATCH`, and the order of the relations is no difference. For a measured value it names the object and
the field (`inputDifference`, `saved-difference.ts`), with the field check of stage 5 (`network-match.ts`). A
message shows a value only when it is a number or a fixed word of the schema.

Restore and save look in this order. Steps 1 to 4 stop at the first fault and give one message for it, whatever the order of the
records in the file. Step 5 lists each rule that fails, so one cause can have several messages there: a port with a wrong side is
detached, and its link also leaves to the wrong side.
1. The shape (`shapeFault`, `drawing-structure.ts`): the type and the value of each field, an ID that is no text, and an ID that is there twice.
2. The records: an item, a port or a link of the input that is absent, then one that is not in the input.
3. The references (`referenceFault`): owners, parents, link ends and outer ends.
4. The first measured field that differs.
5. The rules of stage 5 for the whole drawing.

The shape and the references are the structure of a drawing (`structureFault`). `score`, each export and `--previous` check it too before they
read a field, so a lookup by a side or by a trace colour never gets a value of another type. `score` gives a damaged structure as its one
error, with NaN for each metric.

A file that is older than the first release can have no `solid` mark on a line. `restoreAutoLayout` and save permit that. `score` and
`restoreFinalLayout`, and so each replay of the command line, refuse it. A direct export compares the mark only on a link that ends on a group port
(`check-group-port-bindings.ts`); each other line is drawn as the drawing records it.

A port of a group is saved as a port of a node is: its owner, side, box, label, class, active flag and `fan`, the room for
its links. Restore measures all of them again except the side, for which the box must stand on that side of the frame.
The file does not say whether a link leaves inward: the group tree decides it. The measures of old styles (bold port labels, no content
style) do not apply to an input with group ports, because no version that drew those styles read group ports.

Earlier versions drew an unnamed group end on either side of its frame, so a restore does not check that side. A new save
does. `restoreAutoLayout` remembers the digests of the file for the drawing object that it returns (`replayed.ts`). While the
geometry and the topology of that object still have these digests, `score` and `saveAutoLayout` excuse its unnamed ends too, so
an old layout saves to the same bytes. There is no option for it. A new, edited or copied drawing gets the full check of the side,
and a named group port gets it always.

A previous drawing (`--previous`) has a smaller check: its format, its geometry digest and its structure (`structureFault`:
fields of the right type, known owners, parents and link ends). The rules of stage 5 do not apply to it, for example a link end that is not on
its port is accepted. Its topology may differ. An ordinary search never draws it; an [incremental layout](#incremental-layout) reuses its geometry. The new drawing is checked in full. It does not fix a
seat: a port of a node or a group can change its side when no close candidate keeps it.

## Stage 9 — export

SVG, PNG and draw.io read the same drawing (`render.ts`). `drawingProblems` checks the contract
first (ids, parents, port faces, attachments). Cables are drawn as straight runs, angled bends or
quarter circles (`smooth.ts`). Paint comes from the theme (`snack.ts`); it never changes geometry.
A group title flagged for a halo is drawn over the chords in SVG and PNG with a background stroke one primary cable width (2.5 px) on each side. Draw.io has no halo: the title is the label of its frame, and the chord crosses the text.
A cable label gets an opaque chip that differs from both the page and the group fills. The
visible port pill may be smaller than its reserved routing box. Both SVG and draw.io use the
same visible pill bounds and keep its centre on the node edge or group frame. An outer end starts its wire
on the edge of the pill on the side of its link; smoothing measures its lead from there, and draw.io pins it at the
middle of that edge (0.5).
Draw.io follows the [binding contract](../drawio-binding-contract.md) (`bind.ts`). SVG follows the
[native SVG binding contract](../svg-binding-contract.md) (`render.ts`). PNG export uses
resvg and is Node only.
With a supplied or attached topology, export measures group ports again and checks the content, ends and
frame directions of their links. A binding-only source gives the identities and any stated labels and classes.
A mismatch raises `GROUP_PORT_DRAWING_MISMATCH`. Save and replay check the full topology and measured geometry.

## Incremental layout

With `incremental` (`--incremental`), the previous drawing is the base of the new one (`src/auto/incremental/`).
Stages 1 and 5 run as usual; the search of stages 2 to 4 and the revisions and ranking of stages 6 and 7 do not.
An input with the topology of the previous layout is a replay of that file. Otherwise the layout matches the old
objects to the new ones by identity (`match.ts`, which also gives the difference of the two topologies to the report
and to the gain), keeps the matched boxes, ports and wires in their old coordinates, places each
new object in free space and routes the new and the obstructed links with the old wires as they are. The open
choices (growth of a box, place, port variant, seat) form a descent: change one, draw the whole sheet, check it (stage 5) and keep the
better drawing. When the first drawing fails, each step (growth, place, seat, relation, route) reports all of its faults, and
`mend.ts` corrects them together: faults that share no choice each walk through their own changes, one drawing tries the next
change of all of them, and a change that removes its fault stays. The number of complete drawings has a fixed bound (R4). Level 1
keeps each old node. A box grows on the sides without linked ports (`growths`); a port that gets its first link holds no side
and takes its seat after that. Objects take their size, place and seat one after
the other, so a list of choices has one cut (`eligible`): it starts with the choices that break no required relation, and one choice for each
different shift of a box, or for each side of a port, stays behind them, since a later object can need it. Of the boxes that a required
relation joins, the one that must go farthest grows first, and the others of its row follow it to its height (`fittingOrder`). When level 1
has no drawing then, it looks once more in the reverse order. A relation counts with the objects and port seats that have a place (`violation`). A place must meet the required relations before the list of places is cut (`spotsFor`). When an object of the edit has no place
beside the others that meets every condition, one more search of level 1 looks at all
free room of its frame (`anywhere`). The result is that drawing, or one of level 2 that moves less and leaves alone all that the author
did not change (`leavesAlone`), and keeps the preferred relations of the first one. When no such drawing exists, a level 2 drawing
comes first too that moves unchanged nodes a very short way, saves a changed node a long one (`shortShift`) and is no worse to
read (`noWorse`). When level 1 has no
valid drawing, level 2 relaxes the neighbourhood of the edit in three steps (`repairs`): boxes grow with their linked
ports; the ends of a link part for its label (`gap.ts`); one node takes another place, or the nodes beside shift, or the
frames beside shift as blocks. Among the drawings of a step the one with the least motion wins (`effort`). A wire between two ends that shifted together goes with them. A level 2
drawing replaces another valid level 1 drawing only for a clear gain (`gain.ts`), which counts crossings and severe detours of
the links of the edit and never the cost, and it keeps the preferred relations of the level 1 drawing (`keepsPreferences`). With `allowFull`, a failure runs stages 2 to 9 and the report gives the reasons. The result
saves, replays and exports as any drawing. User rules: [incremental layout](../incremental-layout.md).

## Hand layout

A layout file gives node cells, port lists and coarse routes ([`docs/hand-layout.md`](../hand-layout.md),
[`docs/schema-layout.md`](../schema-layout.md)). It does not apply placement relations: `checkLayout` gives one
`placement-not-applied` warning, which every hand command prints and which is no defect. `checkLayout` resolves the file, `computeGeometry` sizes it,
`routeLayout` routes it (the channel router, and libavoid in a Node worker for `auto` links), and
`check` runs the objective checks. Draw.io edit import (`import-drawio`) writes a layout file back
([`docs/drawio-import.md`](../drawio-import.md)). This path is optional and Node only.

## Packages

`tsc` writes the Node ESM tree to `dist/`; `scripts/build-bundles.mjs` adds `dist/index.cjs`, the
CLI entry `dist/portograph.js`, and the browser bundles `dist/browser.js` and
`dist/portograph.umd.cjs` (global `portograph`). The browser bundles include `yaml` and no Node
builtin; `tests/smoke/` checks that all entries give the same drawing.
