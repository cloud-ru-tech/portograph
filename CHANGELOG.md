# Changelog

All notable changes to portograph are in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the versions follow
[Semantic Versioning](https://semver.org/).

The draw.io binding contract ([`docs/drawio-binding-contract.md`](docs/drawio-binding-contract.md))
has its own schema version in `pg-schema`. An entry says so when a contract rule changes. A new
optional attribute does not change the schema version. It is still 1.

A version bump in `package.json` must add its section here, in the same commit. The release
workflow uses the section as the text of the GitHub release, and it stops a bump that has none.

## [Unreleased]

### Changed

- The placement trial also opens for a single link with a clear detour: a visible roundabout of two size units or more where a node of the same group as one end stands on its straight line (a link between different parents), or where its route leaves the rectangle of its two ends by more than one size unit although its own straight line passes the chord screen, the text guard and every check. Such a trial does not ask for all straight links. The acceptance changes for both triggers: a drawing with no crossings keeps none, and the distance from the aspect may now rise, as crossings and the peak per link may. **This changes what an authored `sheet.aspect` guarantees: the placement trial may take a drawing farther from the authored aspect when that removes a long roundabout, also where the drawing before it met the aspect.** The trial never takes a drawing with a larger canvas area or a larger height on a 16:9 display; within those, width and height may change. One sheet that authors 8:1 goes from 1211x601 (2.01) to 890x586 (1.52). The trial drawing must also keep no straight-seatable link with a roundabout of two size units or more, whether or not that link opened the trial. For a roundabout on a pair of links alone, every link must still be straight; for a single link, the summed roundabout must be smaller and the longest one no longer. `work.placementTrial` records the single-link cases (`sight`), their checks (`screens`), and for each run its seat attempts and its whole-drawing checks, counted where they happen.

## [0.7.2] - 2026-12-21

### Changed

- When the recommended drawing of a full layout keeps a severe roundabout on one of two or more links between the same two nodes, every other placement of the search that is not larger (canvas area and height on a 16:9 display) and has no bent link that direct lines cannot straighten (a frame end, a shared port, a self-link) gets a direct-lines trial. A trial drawing is accepted only when every link is straight, no two links of one node pair cross, and no measure that the ranking reads (shallow crossings, crowded bends, bends, length, canvas area, the distance from the authored or default aspect, links against the flow, peer distance) nor the height on a 16:9 display is worse; crossings and the peak per link may rise. With a previous drawing, the stability may not get worse. The ordinary ranking chooses among the accepted drawings. The earlier drawing stays the first alternative. `work.placementTrial` records the trial. Fast layouts skip it.
- Output format: the document background. The SVG exports (automatic and hand layout) no longer draw a background `<rect>`; the root `<svg>` carries `style="background:…"`, so a browser paints the whole window in the theme background. For `--theme auto`, the media rules change it for a dark colour scheme and for print. A viewer that does not read a root CSS background (for example resvg) shows a transparent background. The draw.io exports write every colour of a fixed theme (`light`, `dark`, `print`, `classic`, and the hand layout export) as `light-dark(c,c)`, so draw.io in a dark UI no longer inverts a dark sheet to light; the hand layout export has no page now (`page="0"`), so its background fills the whole canvas. For `--theme auto`, a light-only author colour is `light-dark(c,c)` too, as the SVG keeps it in a dark scheme. The draw.io import reads `#c` and `light-dark(#c,#c)` as the same colour, in any spacing and hex case. Every SVG to PNG path (the PNG exports and `npm run png`) takes the background from the root of the SVG; the PNG exports do not change.
- A named port with one link whose wire leaves its name through the top or bottom of a side pill (or a side of a top or bottom pill) now starts the wire at the middle of the outer edge of the name, when the whole drawing stays valid and no metric is worse. The visible wire may grow by at most half the short side of each name whose end moves, and its stroke stays clear of the corners of the name. Bodies, ports, the other bends, labels, title halos, trace colours and the canvas stay; a move that would change one of them is not made. The saved layout records the choice per link end (`outerEnds`); older saved layouts replay as before, and a saved or previous layout with an outer end on a dot or a shared port is refused. A port that several links share keeps its ends.
- The track router skips an A* relaxation of an open state when the edge cost alone cannot beat the recorded cost; the router refuses a negative or NaN bend, cross, lane or conflict charge. The refinement skips the crossing test of a foreign segment when both chord ends lie strictly on one side of its line or its box lies beyond both ends; a site gets these masks only after one chord with that site as an end took the plain scan. Both skips are exact: no drawing changes.

## [0.7.1] - 2026-12-20

### Changed

- Full automatic layout tries direct lines on the winning placement. A direct line may add crossings, but never a shallow crossing, a crowded bend, a frame pass or a lost rounded turn. A complete solid block and the links between the same two nodes become direct as one. A group title moves to the other side of its frame (top or bottom) when that side has fewer links through it; where no side is clear, a group title can stand over a straight wire with a halo. Link labels stay clear of other links.
- Direct lines seats the ends of a new direct line again. Two links of one node do not cross at its face: a new end stands on the side that the other link of that face leaves toward. A direct line between two nodes that stand apart on both axes can leave one node on a side face and reach the other on its top or bottom face. A named port with one link can move along its face or to another face of its node. Where a new direct line has no room in that order, the other direct lines of that face move with it.
- A link that stays bent after direct lines gets its shortest bent route once more, with every free seat of its ends; the route keeps every guard. The first bend of a link, close beside its node, no longer counts as a crowded bend when it stands beside another link that leaves the same node there. A detour can turn at a frame corner without running along the frame border (the corner points stand 6 px out, not 5 px).
- The checks of an automatic drawing (before it is chosen, and before a saved drawing renders) reject a port whose box leaves its face at a corner; before, only its centre had to be on the face.
- A lone group member with a bent link can move to a free slot on a nearer row or column when the drawing improves.
- Long node names now wrap at spaces by default in automatic and hand layouts. The default width is 28 zeros in the label font. It also applies to v2 inputs. In v3, set [`sheet.nodeLabelWrap`](docs/schema-input.md#node-drawing-style) to change the width or use `0` to keep only authored breaks. Migrate v2 sheets to v3 to set this option. Saved automatic drawings retain their original lines.
- Hand draw.io exports keep the measured line breaks. When the file carries a hand layout, its root cell records `pg-node-whitespace="nowrap"`. The [importer](docs/drawio-import.md) uses the earlier sizing and wrap style for files without this marker so it can distinguish edits from changes in the default.

### Fixed

- A draw.io export with a hand layout (`render --layout`) binds its cells as the automatic export does ([#27](https://github.com/cloud-ru-tech/portograph/issues/27)). Each group, node, port and link cell is an `<object>` with the same `pg-kind`, `pg-id`, `pg-from`, `pg-to` and `meta:` attributes; a separate link label and a node icon carry `pg-of`. The root `pg:root` always carries `pg-schema="1"` and the root `meta:`. The cell ids do not change, so `import-drawio` reads the file as before. The cells of a mesh bus are still outside the contract (section 7). The schema version stays 1.

## [0.7.0] - 2026-12-16

### Added

- Automatic SVG exports follow a documented binding contract, [schema 1](docs/svg-binding-contract.md). The root carries `data-pg-schema="1"`, and each node, group, duo, port, link, link label, bus and bus tap carries `data-pg-kind`. The attributes that 0.6.0 writes keep their names and values. A bus now carries `data-parent` when it is inside a group. The library exports `SVG_BINDING_SCHEMA`.
- Automatic SVG exports can carry selected user `meta` keys as `data-meta-<key>` attributes on nodes, ports, groups, duos, links and the root. Select the keys with `--meta zone,category` or `render(model, {meta: [...]})`. The export is off by default, and the drawing is the same with and without it. A bus carries the metadata of its member links in `data-member-meta`. `renderAutoSvg` takes the topology as an optional fourth argument. `autoSvgDiagnostics` reports a duo that has no element for its metadata and a selected key that no object has. The PNG and draw.io exports refuse a selection that is not empty.
- XML attributes write U+0085, U+2028 and U+2029 as character references, so a parser that treats them as line ends returns them intact.

### Fixed

- A cable label now follows its cable where only a short stretch of the cable is free, for example the room between two group frames. The placement tested six fixed positions on a cable and left the label horizontal when each one was blocked.
- A cable label now sits on its cable: the feet of its letters point to the cable. The label is above a level or a leaning cable and on the left of a vertical cable, where that place is clear. The placement took the side of the reserved place, so a label could hang below its cable or stand on the right of a vertical cable. The reading direction does not change. A saved layout keeps its label places.
- A cable label prefers a place 11 px or more from the cables of other links. A label whose sitting place is between its cable and a near cable of another link moves along its cable or takes the other side, so that it does not read as the label of the other cable.

## [0.6.0] - 2026-12-14

### Changed

- Automatic placement reorders ports to reduce crossings and shortens routes that double back around a device. Cable labels follow the angle of the adjacent segment and stay upright. Rotated labels remain editable in draw.io.
- The draw.io importer checks cell ancestry, XML structure and compressed page size. Exports restrict hyperlinks to HTTP, HTTPS, mailto and fragment destinations and limit tooltip markup to simple formatting.
- Automatic layout now compares landscape options for tall drawings and favors left-to-right reading for clear multistage pipelines. Explicit flow preferences still take precedence.
- Restored compact port pills, stacked icons, secondary descriptions, duo frames, authored labels and automatic legends. Router, switch and server icons have distinct shapes, and cable labels keep a consistent background inside and outside groups.
- Automatic exports support custom paint styles, native Cisco icons in draw.io and options to hide the title and legend for embedding.

- Replaced the whole layout pipeline with local competing placements and shared port assignment, routing and refinement. The library now returns a document and a drawing. Scores report actual drawing metrics and validation errors.
- New maps use `portograph: 3`. The header is optional for automatic layout. Existing v2 and Portograf v1 maps load directly. The migrate command also accepts legacy diagram files and reports unsupported fields.
- Automatic draw.io exports use schema 1 and retain user metadata. See the [binding reference](docs/drawio-binding-contract.md) for logical mesh members and duo frames.

### Added

- Save and replay self-contained geometry, use previous geometry after edits, review alternatives, or run search families in parallel on Node.
- Browser ESM and UMD builds, PNG export on Node, hand-authored YAML layouts and import of edits to their draw.io exports.

### Removed

- **Breaking change.** The old solver, its factories, internal entry, layout records, stage options and scores are gone. Back up the original YAML before regenerating 0.5.x layout and score files from it. See the [migration guide](README.md#upgrading-from-05x).

## [0.5.1] - 2026-12-09

### Changed

- Moved the repository to [github.com/cloud-ru-tech/portograph](https://github.com/cloud-ru-tech/portograph) and updated package metadata, links, and copyright holder to Cloud.ru. No code or layout changes.

## [0.5.0] - 2026-12-04

### Added

- **Group `lines: auto`** uses `layout.maxWidth` to choose a row's line count. If no count fits, an extra line must save more width than the height it adds. No budget or more than 72 units keeps one line and gives a note.
- **`duos`** declares two nodes in a row as one unit. Their links run straight across a reserved strip. The strip grows so that each link label stands whole on its line, and the line is cut under the text. Weight changes only the pitch, not the order. A duo that cannot be seated, whose strip a fixed lane needs, or with a routed link from one node past its partner in the row, leaves its nodes to lay out separately, and the warning `DUO_REFUSED` names the reason.
- A wrapped row takes each kept duo as one slot. Both members stay side by side, with the duo frame clear of the other units and their stems.
- A wrapped duo keeps the stroke clearance of its drops before routing. If it cannot keep the clearance or adds overlay cost over one line, the row keeps one line and names the reason. A sync link inside a duo keeps its fixed overlay path.
- Draw.io exports each kept duo as a frame with its optional title. Both nodes and each duo link carry the duo ID in `pg-duo`. Link ends stay bound to the same pills or nodes.
- Each kept duo draws a frame with 10 px of padding. A labelled duo puts its title on the edge with fewer routed link ports, or on its authored `titleSide`. Placement holds the frame and title band before routing.
- A named port can declare `junction: true`. Its routed links share one stem past the source frame and each takes a straight chord to its far port. Placement holds the chord clearances and label room. SVG and draw.io keep each chord's weight and label. Draw.io binds each chord to the joint and its far endpoint, with stable cell IDs for expanded members.
- **Group `titleSide`** puts the title band on the requested `top` or `bottom` edge in SVG and draw.io. If a rank-cell frame has no own cell on that edge, placement gives `GROUP_TITLE_SIDE_UNHOSTED` and uses the automatic side.
- **Scene-defect counters in `score()`** (`snapshot.counters` and `snapshot.advisories`): five counters computed on the final layout model — `linkOverForeignPill`, `linkOverForeignName`, `pillOverNodeName`, `pillOverPill` and `nodeOutsideFrame` — using painted stroke reach (`linkStrokeWidth`), `linkVisible` visibility, drawn mesh-bus pieces (bar, stubs, riser, trunk joins) and stable advisory link ids (`linkIds`). Counters only: no gate, no change of `passed`, `Q` or layout geometry. Added as trailing printed-only columns (`linkPill`, `linkName`, `pillName`, `pillPill`, `nodeFrame`) to the corpus TSV and `gate:compare` (`-` when unavailable on an older base).
- **Group `lines: N`** places row members on up to `N` lines. With `layout.overlayOverBodies: true`, overlay links can leave a wrapped member and take no course or side hint. A mesh that includes a wrapped member keeps its individual links. Routed drops can reach adjacent bars above and below the same wrapped row. Both faces keep their reserved ports. Bar drops keep fixed vertical paths and clear the names on intervening bars. An overlay without a clear approach past a feeding bar keeps the row on one line. Far-line labels stand in the gap outside the wrapped row. Group titles use a free span or keep a halo over the drops they name. A row that cannot wrap keeps one line, with a warning that names the reason.
- **Wrapped canton members.** A member of a canton can write `lines: N` and wraps as a plain row does. The canton frame grows with the taller member, and the tiers below move down. The decline reason `unbuilt-canton` is gone.
- **Row wrap counters.** `score()` adds `snapshot.counters.rowWraps` (`rows`, `lines`, `farLineEnds`, `bentOverlay`) when a group writes `lines`. A sheet without the key has no such field. The note `ROW_WRAP_CHORD_BENT` counts bends with `pathBends`, so a path of collinear pieces is no bent chord.
- **Plain hubs on wrapped rows.** A far-line drop to a plain hub stays vertical to the row edge, then takes a straight drop or a stepped part. A wrapped feed does not grow the hub. A route that cannot keep the stem takes one line and names the reason. A wrapped row can shift to align ordinary drops and near-line bundles with existing hub slots. Layout saves keep the protected hub slots and the evidence for a refused wrap.
- **Bundled drops on wrapped rows.** Parallel links from one row member to an adjacent bar stay in one block on the held face. The bar slots follow the reserved ports. Authored port order that splits a block keeps the row on one line and names the ports and bundles. A label on a far-line member stands in the gap outside the wrapped row, and placement reserves its room.

### Changed

- **Wrapped canton members keep feed room and sibling order.** A member with no routed end (it can have overlay links) holds its one-line span when a routed feed passes its tier. A free overlay head can move within its canton without changing the order or sides of its ports. If placement cannot clear crossing overlay feeds or a painted foreign pill contact, the member keeps one line and names the owners.
- Saved layouts check that each frame agrees with its cells. A saved overlay refusal checks the named path pieces and pill against its rejected placement. A blocked-stem refusal and an installed bar-slot refusal keep the rejected checkpoint of their stage boundary. Restore checks that checkpoint and accepts the refusal only if the same row-wrap check raises it there, so a record cannot name a blocker off the stem or give its own coordinates. Stage 5 leaves a blocked stem to the check at the sides-two publication.
- **Labels on wrapped rows.** A labelled drop of a wrapped row needs a free side for its label. If the drops of the lines leave no side, the row keeps one line, with the refusal `label-side`. The label of an overlay link that leaves a wrapped row stands in the gap outside the row, not over the bodies its chord passes. Placement opens that gap, and when several labels share it, it opens the least gap in which all of them stand whole.
- **`linkOverForeignName`** no longer counts an overlay line under the body that carries the name. The counter tests the stroke against the part of the name outside that body. A line over a name in open space still counts.
- A free wrapped row can put its members in different slots to reduce overlay chord crossings. It keeps the far port order, canvas and bends. The change cannot raise a scene counter. A tie keeps the row order.
- **Room in x for the straight chord.** A straight overlay chord between two tiers keeps the tiers between free of nodes. Before, a group moved off a chord only inside the box of the sheet (all moves together added at most 5 % to the canvas width), and a group of the anchor tier never moved. Now, when a plain group with no routed link still stands on a chord that is straight without it, the command lays the sheet out once more with room: such a group moves whole to the nearest x where it stands on no chord, on any tier, and the sheet grows as wide as that needs. The run with room publishes only when the whole sheet is better (fewer bent links over both layers, then fewer turns, then fewer crossings), with no removed link and no new error-gate finding, so no sheet gets more bent links. It also publishes only when it puts no more links on a foreign port pill or node name, no more pills on a name or a pill, no more nodes outside their frame, and adds no crossing of an overlay link and a routed link. Two such groups on one tier are placed together, so the result does not depend on the order they are written in. `layout.maxWidth` still bounds the sheet: a room that passes the budget is declined, and a sheet that misses the budget does not get wider. A sheet with dense overlay sessions over a middle row becomes wider and has fewer bent links; a sheet with no such group does not change. New info notes: `CHORD_ROOM_TAKEN`, `CHORD_ROOM_DECLINED`, `CHORD_ROOM_TRIAL_SKIPPED`, `CHORD_ROOM_SIZE_CAPPED`. A layout that took the room has the record `chordRoom` in its layout JSON. A `layout()` call makes at most one more pipeline run for the choice, and none for a sheet of more than 150 nodes and links. When the time budget runs out during that run, the sheet without room publishes with `CHORD_ROOM_TRIAL_SKIPPED`.
- Stage 7f uses a sorted index to find duplicate chord step candidates. The candidate order and drawings stay the same.
- Overlay detour hull queries skip covered blockers and read the extent of fully matching subtrees.
- Overlay track-room scans reuse separated tracks until placement changes. Drawings stay the same.
- Settled chord trials reuse overlay window reads when their geometry inputs match exactly.
- Placement can exchange two existing port slots to remove a crossing between straight links, including across routed and overlay layers. It keeps the exchange only when the drawing adds no crossings, including mesh buses and drawn merge trunks, and retains protected port seats. A different body can grow by at most one port pitch (12 px) to fit its ports.

### Fixed

- A bar group of four or more bars, each with its own links to the same leaves, no longer stops the layout with `Bar group ... contradicts declaration-order geometry`. The side from which a link meets a bar now comes from the tier order, not from a leaf position that moves later. Also in 0.4.1.
- A complete set of links between a bar group and a row (stage 1 records it as a group-link) now takes straight bar drops, as single links do. The bars stack in declaration order, each member drops straight, and the span of a bar moves so that no drop crosses a bar name or icon. Before, the bars stood on a diagonal and the router removed links. A set that the drops cannot serve (a flank, one sub-tier, a transit tier or lane, a sibling bar stack, a label, a side or opposite-face port) keeps its routed links, and the layout records the reason. Saved layouts without the record still open. Also in 0.4.1.

- Draw.io exports group links with a separate cell ID for each member. The members keep the same link binding ID and attach to their own ends. A single-member expansion keeps its existing cell IDs.
- Layout restore checks a refused stem, bar slot or bar bundle against the rejected row. A refusal after the freeze also keeps its preceding publication. Two rows can fall back to one line in the same pass.
- Draw.io cuts overlay strokes where their full width fits inside a node body, even when the body has no fill. Partly overlapping strokes stay visible. Group fills do not hide overlay wires or their labels. End dots stay whole. Routed links and edge bindings do not change.
- Stage 7f tests direct family chord candidates together when their fallback legs refuse them. The final paths still pass the same clearance checks.
- A row keeps one line when an overlay link needs an approach across one of its feeding bars. This includes an approach to a separate group on the bar's tier. The refusal names the link and bar. Restore derives the pitch and port order of opposite-stem refusals and checks the original seats of free overlay ports on held faces.
- Placement reserves 10 px of visible clearance between routed ends on the same face. Sizing uses the stroke floor before the skeleton when the sides are known. Restore checks the pitch even after a route removal.
- Layout saves keep declaration order in arrays. `score` and `render` can read a save after a JSON writer sorts its object keys.
- Stage 1 also uses the stored order when it reads the saved document alone. Invalid order records name the missing, duplicate or unexpected ID.
- Early layout saves keep canton member order after JSON key sorting, including frames with numeric IDs.
- The overlay course round keeps the reference wall publication unless a separately bounded no-wall trial beats it. The no-wall trial and its omission retry use one judge and one baseline. Placement reserves separate rows for competing overlay arms in that trial, and restore checks the recorded rows. Diagnostics name the affected routed links and the omitted offer or unresolved batch.

## [0.4.1] - 2026-12-01

### Added

- **`--deadline <s>`** (all verbs): sets the command deadline in seconds. The default stays 120. The time counts from the start of the command, and also covers the read of stdin. It wins over the `PORTOGRAPH_COMMAND_DEADLINE_MS` test hook. A value that is not a positive number, or is more than 2147483, is a usage error.
- **`--progress`** (`layout`, `render` of a YAML input; a layout JSON, `score` and `migrate` refuse it): the same output as `PORTOGRAPH_PROGRESS=1`. Each stage line now also gives the attempt number and the elapsed time, for example `(attempt 1, 0.1 s elapsed)`. With `--diagnostics json`, the progress lines are JSON objects, and the output of a crashed compute process comes as `child-output` objects. The deadline also stops a command whose compute process leaves a descendant with an open stderr, and a command that has no time left after the library load does not start a compute process.
- A text output with a code that occurs more than once ends with one summary line for that code, for example `portograph: summary: ROUTE_TITLE_DETOUR occurred 14 times`. Every diagnostic line stays. `--diagnostics json` has no summary line.
- README: the library form of the deadline, `createBudget` and `LayoutOptions.budget`.
- **`counters.removedLinkIds`** in the score JSON: the ids of the links the router removed, in the order of `links`. `counters.removedLinks` stays and is the length of the list. The key is always present; the corpus columns do not change. No layout change.
- **`createNodeWarmElkFactory()`** in `portograph/node`: one warm ELK worker for a batch of layouts in one Node process. Pass it as `createElkAttempt` to each `layout()` call and call `close()` at the end. Each layout is the same as with a cold worker. See the README, "Library". No layout change.

### Changed


- A `label` (group, node, link) that YAML reads as a finite number, such as `label: 008`, is now shown as the text of that number (`8`) and gives the warning `LABEL_COERCED` at the key (in the compact link form `[a, b, {label: 8}]`, at `[2].label`). Before, it was `INVALID_TYPE`. The leading zeros are lost in the parser, so quote the label to keep the text. A boolean or null label, and every id and reference, stay strict. No layout change.
- **draw.io binding, all additive (schema version 1):** every group is now a bound cell, `pg-kind="group"` with `pg-id`, also with no `meta:` (before, only a group with `meta:` was; a reader had to handle two forms). A port cell has `pg-side` (`top`, `bottom`, `left` or `right`). The separate title cell of a non-swimlane group has `pg-kind="group-title"` and `pg-of` (the group id). No geometry, style or layout change.

### Fixed

- A group with an empty or white-space label (`label: ''`, `label: '  '`) draws no title and reserves no title band; a canton too. Before, `''` kept a band of 8 px with an empty title (in draw.io a swimlane with `startSize=8`), and white space kept a full band of 23 px. A group without the `label:` key still takes its id as the title. Such a group gives no title vote to a mesh bus, so on a tie the bus takes the bottom. Only sheets with such a label change their layout.
- The draw.io export no longer gives a false `DRAWIO_CSS_UNMAPPED` warning for a `css:` dash on a link class (`.link-line.stub { stroke-dasharray: 2 3 }`) when a link of that class ends on a bare node. The connector always had the dash. The dot at the bare end is solid in the SVG and in draw.io, so the rule is carried. An `!important` dash on the dot itself still gives the warning, because it dashes the SVG dot; `stroke-dasharray: none !important` or a list of zeros only on the dot gives no warning. A stroke opacity on the dot that the connector's `opacity` shows gives no warning. In the default adaptive export, a dark-only rule that gives the dot its own stroke, opacity or dash now gives the warning.

## [0.4.0] - 2026-11-22

### Added

- **`--fail-on-removed`** (`layout`, `render`, `score`): the command exits with 1 when the router removed a link, and still writes all its files. The warning of each removed link (`ROUTE_GAP_REJECTED`, `ROUTE_CHECKPOINT_SKIPPED`) now names the two ends of the link and its place in `links`. Without the flag, a removal still gives exit code 0.
- **`meta:` on a group** (a plain tier group, a flank, a canton, a canton member and a child group): same key rules as on a node. The draw.io export writes a group that has `meta:` as a bound cell with `pg-kind="group"` and `pg-id` (the group id) and the meta keys. A group with no `meta:` is unchanged. No layout change. The schema version of the binding contract stays 1 (a new kind and no changed rule).

### Changed

- A `layout:` key on a group now gives the warning `GROUP_LAYOUT_IGNORED`, at the key. No stage ever read it; the key is still accepted, so every file that rendered before still renders, and the layout does not change.
- **Breaking: Node.js 26 or newer is required (was 22).** `engines.node` is `>=26`. CI and the release run on Node 26. On an older Node, npm warns at install, and portograph is not tested there.

### Fixed

- A layout no longer fails with `The placement input flatBlockGaps: the flat block gap of … names no flat block` on some values of `layout.aspect`. A placement trial that makes a flat solid block steep again is now refused by name, and the layout keeps its earlier placement.
- `render` and `score` from a saved layout JSON now refuse a `meta` key or value that the YAML reader refuses, with the path of the field and exit code 2. Before, such a file gave a draw.io file that was not valid XML.
- A canton whose member holds a child group no longer fails with `Lane … crosses occupied group …`. A lane that a member holds is now reserved before a lane that the canton holds and that crosses the member.
- A link that the router ran through a rank cell of its own frame, where it does not end, is no longer always removed. Stage 8 routes it once more after the other links, with the rank cells as walls, and draws it when the route is usable.
- A layout no longer fails with `Removed link … stores an answer … that no router gives: it meets both ends of its gap, honours its checkpoints and is not orthogonal`. libavoid gives such an answer when it cannot reach a point after it passed every checkpoint. Stage 8 removes the link with the warning `ROUTE_GAP_REJECTED`, and restore now accepts that removal.

## [0.3.0] - 2026-11-19

### Changed

- **`layout.moveBeforeGrow` is now on by default. Most layouts change.** A sheet that does not write `layout.moveBeforeGrow` now runs with it on. To put a port over the port it links to, alignment first moves the node inside the free room of its row, and grows the node only by what no move gives, up to 5 times the width the node needs for itself. In 0.2.x the node grew in place, up to 12 times its width. To keep the 0.2.x behaviour, write `layout: { moveBeforeGrow: false }`. See [`docs/adr/0027-alignment-moves-a-node-before-it-grows-one.md`](https://github.com/cloud-ru-tech/portograph/blob/v0.3.0/docs/adr/0027-alignment-moves-a-node-before-it-grows-one.md).
- The option has three modes:
  - Not written (the default): on. When that run leaves an alignment short, the command also tries the option off and keeps the better run (the growth choice, below). When that run fails, it uses the option-off run (the fallback, below).
  - `true`: on and strict. A failure of the run is the error of the command, and there is no second run.
  - `false`: off, the 0.2.x rule. There is no second run.
- **The growth choice** (default mode only):
  - **When it runs:** the option-on run leaves an alignment short, either a row it could not seat, or a link that it could not align and that stays bent.
  - **What it does:** the command lays the sheet out once more with the option off. It keeps the option-off run only when that run is better on the whole sheet: fewer bent links, then fewer turns, then fewer crossings. The option-off run must also draw every link that the option-on run draws, and add no error-gate finding. A tie keeps the option-on run.
  - **When it keeps the option-off run:** the layout carries the info note `MOVE_BEFORE_GROW_CHOICE` with both tallies.
  - **When the second run throws, or the command budget runs out:** the option-on run stays, with the note `MOVE_BEFORE_GROW_TRIAL_SKIPPED`. The note is info for a spent budget or a placement refusal, and a warning for anything else.
- **The fallback** (default mode only):
  - **When it runs:** the option-on run fails for a placement reason and the command budget has time left.
  - **What it does:** the command lays the whole sheet out once more with the option off, on what is left of the budget.
  - **The result:** that layout carries the warning `MOVE_BEFORE_GROW_FALLBACK`, which names the first failure.
  - **What never falls back:** an input error, a deadline, a worker failure, or a bug. A failure of the second run is the error of the command.
- **The layout JSON:**
  - In the default mode, `document.layout.moveBeforeGrow` holds the mode the run had: `true`, or `false` after a kept growth choice or a fallback.
  - The record `moveBeforeGrowRun` gives the requested mode, the effective mode, the first failure of a fallback, and the tallies of a kept growth choice.
  - `restoreFinalLayout` refuses a record that does not agree with the document and the notes.
- **Time:** a sheet whose option-on run leaves an alignment short is laid out twice. On the project's test corpus, the default takes about 1.7 times as long as one option-on run. A sheet that writes `true` or `false` runs once.
- **Known defects of the new default** (measured on the project's test corpus against the option off: better on 37 sheets, worse on 20):
  - On some sheets the default keeps fewer bent links and pays for them with more crossings, more turns or a wider sheet, because the growth choice ranks bent links first.
  - The growth choice can miss a sheet where the option-on run has an extra bent link but no alignment that it left short.
  - With the option on, a face that holds a straight chord and a link leg can break the parallel clearance (gate G6).
  - With the option on, some port-order cases can keep a port-order finding (gate G5) or end the round unsettled.
  - With the option on, an end leg can run past the length its plan gives it.
  - With the option on, an overlay chord can lose its straight corridor when a row moves under it.
  - Accepted trades of the option-on run:
    - A port-order finding (G5) can be cleared at a cost of 2 to 4 more crossings and a sheet 4 to 8 percent wider.
    - A vertical link can make a tier gap taller or the sheet wider.
- Wide leaf rows, group lifts and grids aim at the aspect of the sheet (`layout.aspect`, below), not at a square.

### Added

- `layout.moveBeforeGrow` (boolean): see Changed.
- `layout.aspect`: a quoted string `"W:H"` (default `"16:9"`). It is the shape of sheet that a wide row on two lines, a group lift and a grid aim at, where they have a free choice. It is a soft aim, never a gate.
- **Flat solid blocks:** a solid block that is wider than its cap stays straight and becomes flatter, and its links stand as one sheaf. The gap of a flat block is chosen on the complete placement, toward the aspect aim. It is chosen once more on the finished sheet, and a `layout.maxWidth` that the run met still holds.
- **Placement:**
  - A child row stands under its parents' ports as one seated set.
  - Members with several links can stand on two lines.
  - The pitch of each pair of neighbour ports is reserved, and a face holds the sum.
  - Sibling frames face each other with their linked ends.
  - A u-turn course is planned in its tier gap.
  - A group with links to both the tier above and the tier below ranks its members between the two (two poles).
- **The far-end order round:**
  - It reads the order from the final positions.
  - When it declines a trial on the whole-sheet measure, it records the decision in the layout ledger (`farEndDecision`, with its reason). A later run and the restore read the decision and do not decide again.
  - The notes `FAR_END_ORDER_TAKEN`, `FAR_END_ORDER_DECLINED` and `FAR_END_ORDER_UNSETTLED` say what happened.

## [0.2.2] - 2026-11-13

### Added

- `LayoutOptions.checkCaches` now accepts `'all'` and `'sampled'` in addition to `true`, and `createWarmRouteFactory` reuses a warm libavoid worker across sequential routing sessions.

### Changed

- Faster layout on large and multi-round diagrams, with identical output across the golden corpus: indexed gap-plan graph traversal and value memoization, registered `linkById` and `linkByEnds` caches, per-reading parent-stand feed memoization, structural sharing of unchanged frozen documents in `protect()`, skipped redundant `centre-flag` reads during stage 7f, and a stage 7e course preflight that refuses course trials whose corridor demotes a kept straight chord into an unroutable stem gap before running stage 7f.

## [0.2.1] - 2026-11-12

### Added

- The draw.io export warns `DRAWIO_BUS_MEMBER_DROPPED` when a member link of a mesh bus has a `meta:`. A member of a mesh bus has no link cell, so its `meta:` was dropped without a message. The warning comes once for each export and lists the ids of the links. Put the binding meta on the member ports.

### Changed

- Contract (schema version 1): the rule for a mesh bus member now says that its `class:` forms the bus and is not written, and that its `meta:` is dropped and reported.

## [0.2.0] - 2026-11-11

### Added

- The draw.io export writes the attribute `pg-class` on the cell of a node, a port and a link, when the YAML gives the thing a `class:`. The value is the tokens of the author, in the written order, with one space between them. A reader selects the cells by one token. A token that starts with `pg-` is not written, and the export adds no token of its own. The attribute is optional, so the schema version stays 1. See section 3.2 of the contract.
- Contract section 3.3 describes a link that is split into runs: every run carries the full binding, only `pg-run` and the cell id differ, and one run carries the label. The new example [`docs/assets/split-link.drawio`](https://github.com/cloud-ru-tech/portograph/blob/v0.2.0/docs/assets/split-link.drawio) shows it.
- Contract section 4.1 says where to write the identity of a counter: the value for the full sheet in the root `meta:`, the host on the node, the interface on the port. A link needs a copy only when its ends do not give the identity.

### Changed

- Contract (schema version 1): `pg-from` and `pg-to` are the ends of a link at export time. They do not follow a reconnect in draw.io, which changes only the `source` and the `target` of the cell. A reader that must follow such an edit compares the attributes with `source` and `target`.

## [0.1.0] - 2026-11-10

First release.

### Added

- The command `portograph` with the verbs `render`, `layout`, `score` and `migrate`. It reads YAML (or the layout JSON) and writes SVG or draw.io, the layout JSON and the score JSON. The exit codes are 0 (done), 1 (a hard gate failed), 2 (an input error) and 3 (a processing failure).
- The library, as ESM and CommonJS with types: `parse`, `parseWithDiagnostics`, `layout`, `score`, `render`, `drawio`, `migrate`, the layout JSON functions, and `portograph/node` for the solver workers in Node.js.
- The YAML format version 2: nodes with ports on their sides, groups on tiers, and links that attach to ports and are routed per region. `portograph migrate` converts the older d3-fd format.
- The draw.io export (`--format drawio`) with the binding contract, schema version 1: the `pg-*` attributes on the cells, stable ids, and the `meta:` of the author as attributes. Themes (light, dark, print) and the Cisco glyphs of draw.io are options.
- Diagnostics with the file, line and column of the YAML, as text or as JSON lines.

[Unreleased]: https://github.com/cloud-ru-tech/portograph/compare/v0.7.2...HEAD
[0.7.2]: https://github.com/cloud-ru-tech/portograph/compare/v0.7.1...v0.7.2
[0.7.1]: https://github.com/cloud-ru-tech/portograph/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/cloud-ru-tech/portograph/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/cloud-ru-tech/portograph/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/cloud-ru-tech/portograph/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/cloud-ru-tech/portograph/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/cloud-ru-tech/portograph/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/cloud-ru-tech/portograph/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/cloud-ru-tech/portograph/compare/v0.2.2...v0.3.0
[0.2.2]: https://github.com/cloud-ru-tech/portograph/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/cloud-ru-tech/portograph/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/cloud-ru-tech/portograph/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/cloud-ru-tech/portograph/releases/tag/v0.1.0
