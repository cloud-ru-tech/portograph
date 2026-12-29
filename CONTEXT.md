# portograph — Domain Context

Vocabulary and invariants for the project. Use these terms exactly; do not drift to synonyms. When a
concept you need is missing here, that is a signal: either you are inventing language the project
does not use, or there is a real gap to record.

`portograph` turns a YAML topology of nodes, ports, links and groups into a laid-out drawing (SVG,
PNG, editable draw.io). The engine compares whole drawings, checks the geometry of each one and
recommends one while it keeps the alternatives ([ADR-0030](docs/adr/0030-replace-the-layout-engine.md)).
Network diagrams first.

For short definitions, see [GLOSSARY.md](GLOSSARY.md). For the stages, see
[docs/design/pipeline.md](docs/design/pipeline.md). For the input format, see
[docs/schema-input.md](docs/schema-input.md).

---

## Core vocabulary

| Term | Definition | Not to be confused with |
|---|---|---|
| **topology** | Nodes, ports, links, groups and intent, with no coordinates. The input of the engine. | a *drawing* |
| **node** | An element with zero or more ports. It may belong to one group or stand at the root. | *device* (network profile alias) |
| **port** | A named attachment point on a node or group. Port occurrence order identifies repeated names (`eth#2`). A declared port with no link is idle. | *interface* (alias) |
| **unnamed port** | The own attachment point of a link end that names only a node. Two such ends never share one point. | a named port that two links reuse |
| **group** | An optional container of nodes and groups, at most one parent, drawn as a **frame**. Nesting from the input is kept. | *tier* (previous engine) |
| **group endpoint** | A link end on a frame. It implies no member node. | |
| **group port** | A named attachment point that a group declares on its frame. A declared group port is new input: with a link or idle, its box is drawn, its frame has room for it and keeps the rules of a frame that holds an end or a declared port. A sheet with no unnamed end on a group and no declared group port keeps its drawing. | an unnamed group end |
| **inward / outward** | An end on a frame leaves inward when the other end is on the same frame or within the group at any depth. It leaves outward otherwise. | *outer end* |
| **passage** | A group port with both an inward and an outward link. | a single link |
| **neighbours through a port** | The item beyond an outward end and the item beyond an inward end of one pin on a frame (`pullPairs`). A start with the pull gives them to its packer as an attraction between the two items. A pair is no cable: no direction, no label, no track in a gutter. The search compares such a start with the ordinary ones, on an allowance of its own. | a link; a passage |
| **link** | A connection with two ends. `from` and `to` keep the author's direction; a consistent multistage path can guide the default reading direction. Self-links and parallel links are allowed. | *edge* |
| **intent** | `role`, `peers`, `primaryPath`, `sheet.flow`, `sheet.aspect`: meaning and preferences, none fixes a position or a size. A `placement` relation is the one exception. | a layout rule |
| **placement relation** | One authored statement of `placement` about relative heights: `sameRow` (one node centre height on the sheet) or `above` (all of the first item over all of the second, terminals included). `required` (the default) is a check of every drawing; `preferred` never refuses one, but a miss has a fixed cost in the ranking. The [design](docs/design/relative-placement.md) defines the boxes and the expansion. | a coordinate; a port side |
| **contradiction / exhausted search** | A proof, before the search, that the height equations of the requirements have no solution / a counted search that found no valid drawing. The second says only what was tried. | each other |
| **network** | The measured model (`makeNetwork`): items, pins, cables, each with its size. | the *topology* |
| **item / pin / cable** | A node, group or mesh; a port (`named`, `anonymous`, `frame`); a link, in the network. | |
| **body / terminal / wire** | A placed item; a placed pin with its face (`N`, `E`, `S`, `W`); a routed cable with its polyline and label box. | |
| **complete solid block** | Two sets of at least two nodes each. Each node has one separate solid link to each node in the other set. The [block rule](docs/design/quality.md#complete-solid-blocks) specifies which members to protect. | an overlay mesh |
| **chord** | A straight wire between its two terminal centres. | |
| **foreign turn** | A bend strictly inside a group frame that neither contains nor is either endpoint. Count a bend once even inside several such frames. | a straight pass through a frame |
| **mesh** | One measured box for a complete, equivalent set of overlay links (`sync`, `signal`, `flow`). Never inferred from density, a label or a dashed stroke. | a hub node |
| **drawing** | Bodies, terminals, wires, canvas and title in world pixels, top-left boxes. | a *saved layout* |
| **proposal** | One placement plus its routes, from one engine (`free`, `grid`, `general`), variant and strategy. | |
| **candidate** | A proposal whose drawing passed every objective check, with its metrics. | a *refusal* |
| **refusal** | A failed proposal with its errors. Kept for diagnostics; never drawn. A placement that misses a required placement relation is refused before routing. | |
| **revision** | A change to a candidate after routing (`regional`, `joint`, `crossing`, `clearance`, `matrix`, `compact`, `shortcuts`, `port-order`, `frame-routes`, `detour`, `shape`, `orient`, `block-chords`, `foreign-turn`, `near-slot`, `port-lines`, `direct-lines`, `free-align`, `passage-align`, `end-exit`). | |
| **compact label** | A port name painted in a box of its own size inside the routing reservation of its port. A port with a fan paints the compact name in a box that fills the reservation and hides the fan. `src/auto/port-label.ts` owns the statement; the saved layout stores `labelStyle` only for another font than the default 9 px regular. | the 10 px bold label of an old layout, which fills its reservation |
| **outer end** | A link end on a named port that stands at the middle of the outer edge of the painted name box, not at the terminal centre. The outer edge is the edge through which that link leaves: away from the node or the group, or, for an *inward* link of a group port, the edge inside the frame. The port has no fan: one link, or one on each side of its frame. Only the end correction makes one, on the recommended drawing; the wire stores it (`outerEnds`), and the edge follows from the direction of the link. | the terminal centre, where every other end stands |
| **hairpin / hook** | A short lead that reverses direction / a short return along the port face. See [link ends](docs/design/quality.md#link-ends). | |
| **long close run** | Two unrelated wire segments that stay close on the same side for at least 64 px. | |
| **recommended / alternatives** | The first ranked candidate; the other distinct candidates. `--alternatives DIR` writes them all with `ranking.json`. | |
| **saved layout** | A drawing for exact replay, with its topology, a topology digest and a geometry digest. | a *layout file* |
| **previous drawing** | A saved layout given for an edited topology. Read only. In an ordinary search it breaks close calls by stability cost. On a sheet with `placement` it also adds candidates in which nodes keep their old form, so the result can differ from a search without it by more than the stability band. | |
| **incremental layout** | A drawing of an edited topology made on the previous drawing: what the edit does not touch keeps its old coordinates. It has a **level** and a report ([docs/incremental-layout.md](docs/incremental-layout.md)). | a search that only has a *previous drawing* |
| **layout file** | An authored hand layout: node cells, port lists, coarse routes ([docs/schema-layout.md](docs/schema-layout.md)). | a *saved layout* |
| **profile** | Vocabulary, conventions, theme and icons for a kind of diagram. The network profile ships. | |
| **theme** | `auto`, `light`, `dark`, `print`, `classic`. Paint only. | |

---

## Invariants

1. **Headless core.** The library has no DOM, no framework and no font-file dependency. Text
   measurement uses the checked-in Verdana table ([text-measurement.md](docs/design/text-measurement.md)),
   so Node and a browser measure the same sizes and draw the same drawing.
2. **Node-only parts stay at the edge.** Worker threads, PNG export (resvg), file access and the
   libavoid fallback are Node only. The browser entry (`src/browser.ts`) lays out, replays and exports
   SVG and draw.io with none of them.
3. **A topology needs only nodes, ports and links.** Groups, roles, peers and the primary path are
   optional. A supplied group keeps its nesting. A link never loses an end, and no link is removed.
4. **Measurement precedes placement.** Every caption, port and title has its size in the network
   before any engine places it. Placement, port order and routing may change together; endpoints
   never change.
5. **A drawing is valid or it is not a candidate.** `evaluate` checks the whole drawing: counts and
   identities, containment, required placement relations, overlap, attachment, labels, names that fit
   their boxes, cable overlap, junctions and the side of each end on a frame. One failed check refuses the drawing. A revision is checked
   again in full; a rejected revision leaves the candidate
   as it was.
6. **Compare whole drawings.** The ranking reads the metrics of complete routed drawings. A partial
   score of a placement never selects the result.
7. **Work is counted, not timed.** Budgets count proposals, routes and refinements. A placement refused
   before routing counts as one proposal and no route. A clock only ends
   the whole command (`--deadline`) with a named error; it never changes the drawing.
8. **The output does not depend on incidental order or on execution.** Declaration order of groups,
   nodes, links, placement relations and the members of a row has no geometric meaning. Parallel workers merge in proposal order, so a tie never
   depends on which worker returned first.
9. **Replay never searches.** Restoring a saved layout checks both digests and the whole drawing,
   then draws it. It never routes or places. A changed topology or damaged geometry is an
   actionable error that says to lay out the topology again.
10. **One drawing, three exports.** SVG, PNG and draw.io read the same geometry. Draw.io keeps the
    [schema 1 binding contract](docs/drawio-binding-contract.md) and the author's `meta:`. SVG keeps the
    [native SVG binding contract](docs/svg-binding-contract.md).
11. **No element is styled by value in YAML.** Nodes, ports, links and groups carry `class`; a profile and a
    theme give the paint. A declared class can hold a line pattern, the text size of node names and port
    labels, and the turn of port labels ([ADR-0032](docs/adr/0032-let-a-class-set-the-text-size-of-names.md)).
12. **The repository holds no real site data.** Fixtures, tests, docs and messages use invented names
    and documentation address ranges ([CONTRIBUTING.md](CONTRIBUTING.md#fixtures-and-personal-data)).

---

## Numbers that are decisions

| Number | Where | Why |
|---|---|---|
| Fast budget: 2 to 8 proposals a family, from `60000 / (links × (items + pins))` | `Budget`, `src/auto/search.ts` | A large sheet gets fewer complete proposals, not shorter ones. A placement refused before routing uses one. |
| Relative placement slots of each search: 2 fast, 4 full, 2 in the fallback after a fast search, 4 again in the last search with deeper loops, so at most 8 in all. Preferences alone: 2, none in the fallback, 2 again in the last search, so at most 4. One scene each, with a previous drawing at most two; at most 5 packs a scene | `relationSlots`, `src/auto/relation-slots.ts`; `GROWTHS`, `src/auto/place.ts` | Starts of the `relations` strategy, apart from the fast budget: a sheet whose ordinary starts all miss a relation still gets a drawing. Their seeds read the relations (`seedSlots`, `src/auto/grid/relation-seeds.ts`) and, without a flow, cover both axes. |
| Slim nodes in the relation starts: area at most 0.7, short side at least 72 px less; in the second scene toward a previous drawing at most 0.5 of the area to leave the old form; names turned at 0.8 of the node area | `SLIM_AREA`, `SLIM_SAVING`, `SLIM_CHANGE`, `TURNED_AREA`, `src/auto/place.ts` | A node with many ports on both axes is wide and high with an empty middle. It favours one axis, and the other sides keep the ports that fit anyway. |
| Stability band: 0.10 of selection cost | `rankCandidates`, `src/auto/ranking.ts` | Only candidates this close to the winner are reordered by a previous drawing. The band does not limit the candidates that a previous drawing adds. |
| Missed preferred relation: 2 of cost each | `missWeight`, `src/auto/evaluate.ts` | One fixed price for a statement, whatever the distance or the number of members, so a preference can lose to a much clearer drawing. Chosen by the owner from measured pairs ([ADR-0031](docs/adr/0031-relative-placement.md)). A preference that contradicts the requirements costs nothing. Only the ranking can pay it: a replacement outside the ranking keeps each preference that holds (`keepsPreferences`, `src/auto/preferences.ts`). |
| Clearance tie-break: at most 0.125 | `rankForRevision`, `src/auto/ranking.ts` | Clearer bends never outweigh more crossings or bends. |
| Primary path weight 1.5 | `src/auto/ranking.ts` | A detour on the primary path costs more. |
| Severe detour: an excess of two size units and half the length, the larger | `severeExcess`, `src/auto/detour.ts` | A jog round one node is never severe; a roundabout longer than the way to the other end is. The detour pass and the placement trial read the one scale. |
| Clear detour of a single link: two size units of visible excess (`severeUnits`); an excursion of more than one size unit outside the rectangle of its ends (`excursionUnits`) | `sightCases`, `src/auto/placement-trial.ts` | The floor of the severe scale without its half-length part, since a long link can hide a roundabout of several nodes below half its length; one node is the jog that is never severe. |
| Placement trial: crossings, the peak per link and the aspect error (also from an authored `sheet.aspect`) are free | `freeTerms`, `src/auto/placement-trial.ts` | Direct lines never pays a roundabout to avoid a crossing. The owner frees the aspect in this trial: it may leave an authored aspect to remove a long detour; area and fitted height stay bound. A drawing with no crossing keeps none. |
| Placement trial closing condition: no seated link keeps two size units of visible excess | `keptTours`, `src/auto/placement-trial.ts` | The trigger floor (`severeUnits`); it holds every case that would open the trial again, so the trial ends at a fixed point. |
| Placement trial work: 36 seat attempts and 80 whole-drawing inspections a run; links + 80 per other candidate a trial | `trialAttempts`, `trialChecks`, `trialBound`, `src/auto/placement-trial.ts` | Derived from 24 chord attempts and 6 bent retries; inspections counted at their owner (`inspectionCount`, `evaluate.ts`). |
| Detour prototype, 20° and 1.0 times the crossing charge | `src/auto/detour-price.ts` | Require twice the shallow angle threshold and the full saving that offsets the crossing cost. |
| Shape prototype, 80 px, 120° and 64 px | `src/auto/terminal.ts` (`shortLead`, `reversal`), `src/auto/end-shape.ts` (64 px) | Screen short reversals and protect sustained gaps between wires. |
| Default aspect 1.5 at weight 0.35 when `sheet.aspect` is absent; weight 1 when present | `src/auto/evaluate.ts` | A preference, never a fixed shape. |
| Contract tolerance 0.5 px | `EPSILON`, `src/auto/render.ts` | Geometry checks before export. |
| Row tolerance 0.5 px, inclusive | `rowTolerance`, `src/placement/measure.ts` | The rendering allowance for one common height: the largest less the smallest node centre of a `sameRow`, over all required rows that share a node. `above` accepts touching, with the stage 5 coordinate tolerance (`eps`, `src/auto/box.ts`). |
| Label room 11 px | `apart`, `src/auto/link-labels.ts` | A link label prefers a place this far from the cables of other links, so that it reads as the label of its own cable. A preference: where no place has the room, 2 px is the limit. A fixed number from the corpus (each label judged worse to read had a foreign cable 9.2 px or nearer), about one line of the present 9 px label text; it does not follow the label height. |
| Authored text size: whole px from 6 to 72 | `FONT_SIZE`, `src/class-style.ts` | Below 6 px a lower-case letter is about 3 px high and cannot be read at native size. 72 px is eight times the default port label; a larger name is a picture. Whole px, as the text fields of the draw.io editor. |
| Lane pitch of a shared port: 8 px, less where the box is short | `lanePitch`, `laneStep`, `src/auto/lanes.ts` | The track pitch of the orthogonal router. The router and the straight lines at a port on a frame give a link the same lane. |
| Small step of a route at a port on a frame: less than two lanes (16 px) | `smallStep`, `src/auto/port-lines.ts` | A shorter step comes from the track grid or from the lane, not from a body in the way. A preference: the whole drawing decides. The run that takes up the step stays at least one lane pitch long (8 px, from the edge of the painted name) or gets longer. |
| Parallel or square runs at a port on a frame: sine below 1e-4 | `angleTolerance`, `src/auto/port-lines.ts` | No unit. It is above the rounding of the seats over a step of 1 px, and 0.0016 px over a step of 16 px. |
| Straight lines at a port on a frame: one attempt for each candidate, then the best 6 of a family port by port; 100,000 edges for one route | `portShortlist`, `probeLimit`, `portLineBound`, `src/auto/port-lines.ts` | The pass port by port on every candidate doubled the time of a dense sheet of 24 nodes. The shortlist has the size of the refinement shortlist. |
| Screen text size: `minScreenPx` from 1 to 72, at most three decimals, warning only | `SCREEN_SIZE`, `src/class-style.ts` | Below 1 CSS px there is no text to ask for. 72 is the largest authored size, and the picture is never enlarged. Three decimals let the check count in whole thousandths. |
| Fit tolerance 1e-10, relative | `FIT_TOLERANCE`, `src/auto/viewport.ts` | An SVG side is a computed double. The room is far above its rounding error and below 8.5e-10, the least excess of a whole side that does not fit. |
| `sheet.viewport` sides: whole CSS px from 100 to 16384 | `VIEWPORT_SIDE`, `src/parse.ts` | Below 100 px no screen shows a map. 16384 is above a 16K width (15360); more is a wrong unit. |
| Screen scale at most 1 | `viewportWarnings`, `src/auto/viewport.ts` | The SVG root has its own width and height, so a warning does not count on a viewer that enlarges. |
| Node label width of 28 zeros | `DEFAULT_NODE_LABEL_WRAP`, `src/text/node-label.ts` | About six minimum node heights of text in the automatic caption font. The zeros have the size of the name, so a larger name breaks at the same words. `sheet.nodeLabelWrap: 0` keeps only authored breaks. |
| Title room beside a name box of its frame: the title and 6 px on each side, at both ends of the side | `titleRoom`, `required`, `src/auto/place.ts` | The 6 px that a group title keeps from the ends of its ledge (`clearExits`). The title takes one end; the room at the other end lets the port keep the middle of the side, under its partner. |
| Box that meets a group title: an inner half of more than 4 px | `meetsTitle`, `src/auto/place.ts` | The title stands 6 px inside the frame line and keeps 2 px round it. The half of a dot (3 px) is clear of that band, so a dot leaves the title where it was. |
| Inner room of a frame: the inner half of the deepest box of a side, less 3 px | `innerRoom`, `DOT_HALF`, `src/auto/place.ts` | The pad of a frame (16 px) already holds the inner half of a dot. A name box of a group port adds only what is deeper, and only on its own side (ADR-0033). |
| Packs of an ordinary scene: at most 5 | `PACKS`, `placeScene`, `src/auto/place.ts` | The first pack, one for each of the three passes, and one with the union of the room when the seats of the ports still move. Counted in `work.framePacks` for the scenes with inner room. |
| Starts with the pull: `free` and `grid` variants 0 and 1, and in a full search each start of one more `general` slot search within 5 000 000 work units, at variant + 600. Their own allowance: a quarter of the ordinary proposals and one refinement pass in a fast search of `free` and `grid`; `floor(3750 / work)` slots, one at least, in the slot search | `PULL`, `PULL_WORK`, `Budget.copies`, `src/auto/search.ts` | The smallest measured set that keeps three quarters of the cost gain on 60 random sheets (full search), for about a quarter more routes and 1.2 times the CPU time. A copy takes no proposal, no refinement and no place in the shortlist of the straight lines from an ordinary start, and does not start the landscape pass (`tallJudge`). A pair of neighbours weighs one cable in the edge models (`grid/model.ts`, `free/graph.ts`) and is no cable: no direction, no track; no weight is tuned. The work bound of a slot search is a stop after the last evaluation. |
| Incremental layout, work of one search: 48 complete drawings; 6 places for a new object and 4 seats for a port; no new drawing after 5 000 000 checked runs between two points, at level 1 after 10 000 000 while there is no valid one | `PROPOSALS`, `SCANS`, `src/auto/incremental/index.ts`; `SPOTS`, `SEATS`, `propose.ts` | An edit is small, so the choices are few. The run limit is some seconds on the largest sheets. A repair makes at most eleven searches more, and an object without a place beside the others one more at level 1. The first drawing can fail in several places: independent faults change together, one drawing for all (`mend.ts`). |
| Incremental layout, work of one route: 600 000 checked runs for a first route, 150 000 for a better one | `FIRST`, `EXACT`, `src/auto/incremental/wires.ts` | A dense sheet of 80 nodes needs the first number to find any route. A search that ends at the second one keeps the route that it has, and `work.exhausted` counts it. |
| Incremental layout, work of one drawing: after 5 000 000 checked runs each link keeps its first route, and after 15 000 000 the drawing fails, in the second round of its open links too. All steps of level 2 together: no new drawing after 5 000 000, only the first one of each search, and none after 45 000 000 | `CAREFUL`, `MOST`, `src/auto/incremental/propose.ts`; `REPAIR_SCANS`, `LAST_SCANS`, `index.ts` | A mesh bus that dissolves can leave a hundred links to draw. The numbers keep the largest real sheet below the time of its full layout. |
| Incremental layout, room for a label along a line: its length and 12 px, between two frame borders | `BESIDE`, `src/auto/incremental/gap.ts` | A visible piece of the line stays at each end. The ends part by one short move; the label never crosses a border. |
| Incremental layout, order of the drawings: the preferred relations that the old places hold, less motion of the standing nodes, where each moved node counts as 40 px beside its way, no linked port that goes with a side of a grown box, the old centre of a grown node, fewer new routes of old links, fewer detours of more than one size unit, fewer new objects out of every row and column, then the cost with 0.4 for each untidy place and 0.05 for each size unit of way | `calmer`, `UNTIDY`, `WAY`, `effort` with `NODE_WAY`, `src/auto/incremental/index.ts` | The reader knows the old drawing, so motion comes before beauty. The cost alone buys a crossing with a roundabout or with a node out of its row. 0.4 is about one crossing on a sheet of ten links. |
| Incremental layout, growth of a box: the same on both sides, else all on the left or upper side, all on the other one, or a quarter there | `SHARES`, `growths`, `src/auto/incremental/stage.ts`; `GROWTHS`, `keep.ts` | One rule for a node and a frame. A side with a linked port stays while another part is possible. For a port with its first link only the equal parts count, since the centre stays (I4). Such a port holds no side before it has its seat. The search compares at most five ways in whole drawings. One more way for each different shift of the box stays behind them, since a box that grows later can need it (`eligible`). A box in a required row can also grow to the height of the row, a little more than its name needs. |
| Incremental layout, gap of a new object: 36 px, else 20 px, else 12 px, or the usual gap of its row | `GAPS`, `src/auto/incremental/stage.ts`; `usualGap`, `units.ts` | The gap of an ordinary placement first. 12 px leaves room for one link with its clearance on both sides. |
| Incremental layout, nodes that level 2 may move by name: 4 that the edit touches and 4 of their neighbours in the same group | `TOUCHED`, `NEIGHBOURS`, `src/auto/incremental/relax.ts` | Readers accept a move near their edit and not elsewhere. It bounds the searches too. |
| Incremental layout, short shift: an unchanged node moves by half a size unit at most, and the longest way of a changed node gets shorter by one size unit at least | `SHIFT`, `SAVED`, `src/auto/incremental/relax.ts` | Half a size unit is about a third of the width of a usual node. Of the 246 corpus edits with a moved node in the free room, six pass; the largest shift is 0.37 units, and each limit from 0.4 to 3 units gives the same six. A saving of one or 1.5 units gives the same six too, and 0.5 units adds one that saves only 36 px. |
| Clear gain: at least 3 crossings, and 2 for each moved node; or a severe detour with one moved node at most and one crossing more at most. Never with more bends, more detours of over one size unit, more objects out of line or the loss of a preferred relation. The search tries the 4 nodes nearest to the edit one at a time, with 10 drawings each and no new drawing after 1 500 000 checked runs together | `GAIN`, `ADDED`, `TRIED`, `src/auto/incremental/gain.ts`; `GAIN_PROPOSALS`, `GAIN_SCANS`, `index.ts` | When a valid drawing with every node in place exists, a move must pay. Counted on the links of the edit only (`AuthoredEdit.wires`, `match.ts`): an old drawing that was poor gives no permission, and a removal has no such link. A careful limit: 209 of 22 856 corpus edits have a gain, which removes 1 095 crossings and 51 severe detours, and 88 of them move a further node. The owner can change it. |
| Warning of an incremental layout: at least 10 crossings more, and at least half as many more as before | `RISE`, `RISE_PART`, `src/auto/incremental/report.ts` | 115 of 22 947 corpus edits: mostly a mesh bus that dissolves, a duo of two distant nodes and a node that goes to another group. An ordinary edit adds 0 to 3 crossings. |
| Level 1 px | `level`, `src/auto/direct-lines.ts` | A link whose two ends differ by less than one pixel in height reads as level; a title turn never tilts it. Free alignment reads the same tolerance on either axis for a diagonal chord. A seat can leave half a pixel between two terminal centres. |
| Title crossing band: one title line height | `textCrossings`, `src/auto/direct-lines.ts` | A crossing this near a group or sheet title reads as on it, even behind a halo. A preference among copies of one batch, before the cost. |
| Sibling gap of a revised frame 36 px | `GAP` via `keepsFramePlace`, `src/auto/frames.ts` | A frame that a revision moves or grows keeps the placement gap to its siblings (bus bars with their tap stems included); a tighter gap never becomes tighter. The same floor as `foreign-turn`. |
| End correction ink allowance: half the short side of the painted name box, for each moved end | `inkAllowance`, `src/auto/end-exit.ts` | The visible stroke may grow by half the thickness of the name that each moved end leaves (a wire with two moved ends: the sum), no more: a small local change of the end. Owner: "allow a small length increase". |
| End correction kept text: no new contact of the painted stroke with a label chip, title or halo | `meetsNewText`, `textRegions`, `src/auto/end-exit.ts`; `labelHolds`, `labelClear`, `src/auto/link-labels.ts` | The halo region is the title box grown by `cableWidth(true)`, as SVG and PNG paint it. draw.io has no halo. A caption keeps the place rule of the label stage that it held. |
| End correction frame lines: no new contact of the painted stroke with a side of a group frame, half the stroke and half the frame line (0.5 px) away. Only when an end on a frame moves | `meetsNewFrame`, `src/auto/end-exit.ts` | A move turns the first run, and the turned run can cut the corner of a frame that the old one passed. A move of a node end alone keeps the guards that it had before group ports, so its drawing stays. |
| End correction passage: two links that look like one line through a group port. Each centre line, made longer, passes the exit of the other within the sum of the two half strokes (1.25 px for two ordinary links), in opposite directions | `straightThrough`, `src/auto/end-exit.ts`; `combinedRadius`, `src/auto/strokes.ts` | Closer than this the two strokes touch the same line, and the reader sees one cable that passes the name. A move that breaks the line is refused. Passage alignment has a narrower question: level or vertical through the centre. |
| End correction stroke clearance: half the cable width from the painted name | `grazesName`, `src/auto/end-exit.ts`; `nameOutline`, `src/auto/terminal.ts` | The stroke of a corrected end (half of `cableWidth`, px) stays clear of the painted name (the visible box grown by half its 1 px outline) beyond the point where it leaves it. A first run turned so far toward a corner of the outer edge that it grazes the corner is refused. |
| Free alignment bound: four rigid copies for each link and one pitch copy for each group; at most `1 + tried` whole-drawing checks | `bound`, `checks`, `src/auto/free-align.ts` | A link is a boundary chord of at most four blocks (its two end nodes and their two frames); each block tries one rigid slide for each distinct offset and a frame one change of pitch. `bound` bounds the copies; the checks are counted where they happen: one of the leader and one for each copy that passes the geometric guards. |
| Passage alignment slides at most the longer side of the node, in px. At most `2 × (1 + groups) × chains²` copies | `moves`, `straightenPassages`, `src/auto/passage-align.ts` | One local move of a node or its frame. Each stepped chain tries either node and its ancestors. Each successful round removes one chain. |
| Corner size of a link in draw.io: even px from 2 to 60, or sharp | `maxArcSize`, `drawioCorners`, `src/auto/smooth.ts` | draw.io has one `arcSize` for all corners of a link. The size nearest to the curve of the SVG wins among those that keep its 3 px clearance at every corner. A person who adds a corner gets the same size there, so the widest curves of the SVG are not followed: easy editing wins over the exact curve. |
| Raster cap 256 MiB of RGBA | `src/render/raster.ts` | PNG export refuses a surface it cannot allocate. |
| Fallback clearance 8 px, deadline 10 s a batch | `src/route/fallback.ts` | Hand layout only; libavoid runs in a worker that the host can end. |

When you change one of these, change this table (R8).
