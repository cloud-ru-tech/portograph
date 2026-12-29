# Changelog

All notable changes to portograph are in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the versions follow
[Semantic Versioning](https://semver.org/).

An entry says what a user sees or must do, in two sentences at most. The details are in [`docs/`](docs/).

The draw.io binding contract ([`docs/drawio-binding-contract.md`](docs/drawio-binding-contract.md))
has its own schema version in `pg-schema`. An entry says so when a contract rule changes. A new
optional attribute does not change the schema version. It is still 1.

A version bump in `package.json` must add its section here, in the same commit. The release
workflow uses the section as the text of the GitHub release, and it stops a bump that has none.

## [Unreleased]

## [0.8.3] - 2026-12-29

### Changed

- With `--incremental`, an unchanged node can move a very short way when this keeps a changed node near its old place. Before, the changed node went to free room far away.

## [0.8.2] - 2026-12-29

### Added

- Add `--incremental` (API: `incremental`) to draw an edited topology on the `--previous` drawing, where the other objects keep their places as far as possible. When it finds no valid drawing, it writes no file; `--allow-full` permits a full layout.

## [0.8.1] - 2026-12-28

### Added

- Declare named group ports for links from inside and outside the frame in automatic and hand layouts. SVG, PNG and draw.io draw them, and `import-drawio` reads their positions from hand exports.
- Both binding contracts stay at version 1. Read the group owner from SVG `data-owner` or draw.io `pg-group`, which replaces `pg-node` on group ports.

### Changed

- On a sheet with `placement`, the members of a group also follow their links to nodes outside the group. Many of these drawings have fewer crossings.
- A group class sets the text size and turn of its ports, with overrides from the port class. Hand layouts apply the size to group ports and turn every top and bottom port label.
- Frames make room on the sides that carry group ports. Automatic layout can bring members closer to the group ports they use.
- Automatic layout can straighten passages and give shared links separate lanes. A slanted link can meet a group port at the midpoint of the name box edge on its side of the frame.
- Drawings with an unnamed link end on a group can change, including links between ends on the same frame that now run inside it. Earlier saved layouts still replay.
- `--previous` favors the old side and order of each group port. The search can still change either.
- In TypeScript, `node` can be `undefined` on `ResolvedPortSlot` and on entries in `Geometry.ports` and `Routes.ports`, and `link` on `RouteIssue`. Group-owned ports use `group`.
- Hand layouts can route `corner` links between group frames and their members. A collapsed corner or a parallel leg whose stroke touches the member's border gives `corner-sides`.
- Draw.io exports are easier to edit: links follow their groups, groups fold, class names are tags, and icons take new colours. `import-drawio` of 0.8.0 and older cannot read a new hand-layout file; see `docs/drawio-editing.md`.

### Fixed

- Replay of a saved layout with an invalid field under a correct digest now names the field.

## [0.8.0] - 2026-12-25

### Added

- `classes.<name>` accepts `title: {fontSize}` and `portLabel: {fontSize}`, 6 to 72 pixels; `line` is optional, and a text-only class stays out of legends and `pg-symbol`. Hand layouts warn with `size-not-applied` and skip sizes.
- `sheet.viewport` and `minScreenPx` in `title` and `portLabel` give a warning when names are too small on that screen. The drawing does not change.
- `classes.<name>.portLabel` accepts `turn: always`: port names on top and bottom sides are always turned by 90 degrees, and names on left and right sides stay upright. The default, `auto`, leaves the choice to the layout.
- `placement` in the input fixes relative heights: `sameRow` for nodes, `above` for nodes or groups, each `required` or `preferred`. The layout fails when it finds no valid drawing that keeps the required relations.
- On a sheet with `placement`, `--previous` also adds candidates in which nodes keep their old form. The result can differ from a layout without `--previous` by more than a close call.
- Each missed preferred relation has a fixed cost in the ranking and a warning. `score`, `ranking.json`, `--diagnostics json` and `placementReport` give the result of each relation.

### Changed

- `ClassStyle` is now a union type, and `line` is optional. In TypeScript, extend `ClassFields` instead and check `line` before use.
- A saved layout that does not belong to the input now names the first input path that differs.
- The layout check now refuses a node name or a port name that does not fit its box; port names in the default 9 px regular font are exempt. Drawings and saved layouts of 0.7.3 do not change.

## [0.7.3] - 2026-12-21

### Changed

- The placement trial also runs for a single link with a long roundabout. `work.placementTrial` records these cases (`sight`) and their checks (`screens`).
- **An authored `sheet.aspect` guarantees less: the placement trial may take a drawing farther from it to remove a long roundabout.** The trial never makes the canvas area, or the height on a 16:9 display, larger.
- Full automatic layout slides a node or a group with free room beside it until its diagonal links become level or vertical; the canvas, node sizes and ports stay. `work.freeAlign` records the pass.

## [0.7.2] - 2026-12-21

### Changed

- When a full layout keeps a long roundabout on one of several links between two nodes, it tries direct lines on other placements that are not larger. `work.placementTrial` records the trial; fast layouts skip it.
- SVG exports no longer draw a background `<rect>`: the root `<svg>` carries `style="background:…"`, so a browser paints the whole window. A viewer that does not read it (for example resvg) shows a transparent background.
- The draw.io exports write each colour of a fixed theme as `light-dark(c,c)`, so draw.io in a dark UI no longer inverts it. The hand layout export has no page (`page="0"`), and the importer reads `#c` and `light-dark(#c,#c)` as one colour.
- A named port with one link can start its wire at the middle of the outer edge of its name. The saved layout records this in `outerEnds`; older saved layouts replay as before.
- Routing and refinement are faster. The drawings do not change.

## [0.7.1] - 2026-12-20

### Changed

- Full automatic layout tries direct lines on the winning placement. A direct line may add crossings, but no shallow crossing, crowded bend or frame pass.
- A group title can move to the other side of its frame when that side has fewer links through it, or stand over a straight wire with a halo.
- Direct lines seat their ends again: two links of one node do not cross at its face. A named port with one link can move along its face or to another face.
- A link that stays bent after direct lines gets a shorter route. A detour can turn at a frame corner without running along the frame border.
- The checks of an automatic drawing, also of a saved drawing before it renders, reject a port whose box leaves its face at a corner.
- A lone group member with a bent link can move to a free slot on a nearer row or column.
- Long node names wrap at spaces by default (28 zeros wide), also in v2 inputs. In v3, set [`sheet.nodeLabelWrap`](docs/schema-input.md#node-drawing-style) to change the width, or `0` to keep only authored breaks; saved automatic drawings keep their lines.
- Hand draw.io exports keep the measured line breaks and mark the root cell with `pg-node-whitespace="nowrap"`. The [importer](docs/drawio-import.md) reads a file without this marker with the earlier wrap.

### Fixed

- A draw.io export with a hand layout (`render --layout`) binds its cells with the same `pg-*` and `meta:` attributes as the automatic export ([#27](https://github.com/cloud-ru-tech/portograph/issues/27)). The cell ids do not change, and the schema version stays 1.

## [0.7.0] - 2026-12-16

### Added

- Automatic SVG exports follow [binding contract schema 1](docs/svg-binding-contract.md): the root carries `data-pg-schema="1"`, and each node, group, duo, port, link, label and bus carries `data-pg-kind`. A bus in a group now carries `data-parent`; the library exports `SVG_BINDING_SCHEMA`.
- Automatic SVG exports can write selected user `meta` keys as `data-meta-<key>` attributes: use `--meta zone,category` or `render(model, {meta: [...]})`. `renderAutoSvg` takes the topology as an optional fourth argument; PNG and draw.io exports refuse a selection.
- XML attributes write U+0085, U+2028 and U+2029 as character references, so a parser keeps them intact.

### Fixed

- A cable label follows its cable also on a short free stretch, sits above a level cable or on the left of a vertical one, and keeps away from other cables. A saved layout keeps its label places.

## [0.6.0] - 2026-12-14

### Changed

- Automatic placement reorders ports to reduce crossings and shortens routes that double back around a device. Cable labels follow the angle of their segment, stay upright, and stay editable in draw.io.
- The draw.io importer checks cell ancestry, XML structure and compressed page size. Exports allow only HTTP, HTTPS, mailto and fragment links, and simple tooltip markup.
- Automatic layout compares landscape options for tall drawings and prefers left-to-right reading for clear multistage pipelines. Authored flow preferences still win.
- Compact port pills, stacked icons, secondary descriptions, duo frames, authored labels and automatic legends are back. Router, switch and server icons have distinct shapes.
- Automatic exports support custom paint styles, native Cisco icons in draw.io, and options to hide the title and the legend.
- A new layout engine replaces the whole pipeline. The library now returns a document and a drawing, and scores report drawing metrics and validation errors.
- New maps use `portograph: 3`, and the header is optional for automatic layout. v2 and Portograf v1 maps still load, and `migrate` also reads legacy diagram files.
- Automatic draw.io exports use schema 1 and keep user metadata. See the [binding reference](docs/drawio-binding-contract.md) for mesh members and duo frames.

### Added

- Save and replay self-contained geometry, reuse previous geometry after edits, review alternatives, and run search families in parallel on Node.
- Browser ESM and UMD builds, PNG export on Node, hand-authored YAML layouts, and import of edits to their draw.io exports.

### Removed

- **Breaking change.** The old solver, its factories, internal entry, layout records, stage options and scores are gone. Back up the original YAML before you regenerate 0.5.x layout and score files; see the [migration guide](README.md#upgrading-from-05x).

## [0.5.1] - 2026-12-09

### Changed

- Moved the repository to [github.com/cloud-ru-tech/portograph](https://github.com/cloud-ru-tech/portograph) and updated package metadata, links, and copyright holder to Cloud.ru. No code or layout changes.

## [0.5.0] - 2026-12-04

### Added

- **Group `lines: N`** puts the members of a row, also of a canton member, on up to `N` lines. A row that cannot wrap keeps one line, with a warning that names the reason.
- **Group `lines: auto`** chooses the line count from `layout.maxWidth`. Without a budget, the row keeps one line and gives a note.
- **`duos`** declares two nodes in a row as one framed unit; their links run straight across a reserved strip. A duo that cannot be placed lays out as two nodes, with the warning `DUO_REFUSED`.
- Draw.io exports each kept duo as a frame. Both nodes and each duo link carry the duo ID in `pg-duo`.
- A named port can declare `junction: true`: its routed links share one stem, then each takes a straight chord to its far port. Draw.io binds each chord to the joint and its far end.
- **Group `titleSide`** puts the title on the `top` or `bottom` edge in SVG and draw.io. Where placement cannot, it uses the automatic side and gives `GROUP_TITLE_SIDE_UNHOSTED`.
- **`score()`** reports five scene-defect counters in `snapshot.counters` (`linkOverForeignPill`, `linkOverForeignName`, `pillOverNodeName`, `pillOverPill`, `nodeOutsideFrame`), with the link ids in `snapshot.advisories`. They do not change `passed`, `Q` or the layout.
- **`score()`** adds `snapshot.counters.rowWraps` (`rows`, `lines`, `farLineEnds`, `bentOverlay`) when a group writes `lines`.

### Changed

- Wrapped canton members keep room for routed feeds and keep the order and sides of their ports.
- Restore checks saved layouts more strictly: each frame must agree with its cells, and a recorded refusal must match the check that gives it.
- A wrapped row keeps one line when a labelled drop has no free side for its label (refusal `label-side`). An overlay label that leaves a wrapped row stands in the gap outside the row.
- `linkOverForeignName` no longer counts an overlay line under the body that carries the name.
- A free wrapped row can reorder its members to reduce overlay chord crossings.
- A plain group that stands on a straight overlay chord can move aside, and the sheet grows wider within `layout.maxWidth`, when this gives fewer bent links. The layout JSON records `chordRoom`, with the notes `CHORD_ROOM_TAKEN`, `CHORD_ROOM_DECLINED`, `CHORD_ROOM_TRIAL_SKIPPED` and `CHORD_ROOM_SIZE_CAPPED`.
- Overlay routing is faster. The drawings do not change.
- Placement can exchange two port slots to remove a crossing between straight links. A body can grow by at most one port pitch (12 px) for this.

### Fixed

- A bar group of four or more bars, each with links to the same leaves, no longer stops the layout with `Bar group ... contradicts declaration-order geometry`. Also in 0.4.1.
- A complete set of links between a bar group and a row takes straight bar drops. Before, the bars stood on a diagonal and the router removed links. Also in 0.4.1.
- Draw.io exports give each member of a group link its own cell ID, with the same link binding ID.
- Two rows can fall back to one line in the same pass.
- Draw.io cuts an overlay stroke only where its full width is inside a node body, also a body with no fill. Group fills no longer hide overlay wires or their labels.
- Chord routing tests direct family chord candidates together when their fallback legs refuse them one by one.
- A row keeps one line when an overlay link needs an approach across one of its feeding bars. The refusal names the link and the bar.
- Placement keeps 10 px of visible clearance between routed ends on one face.
- Layout saves keep declaration order in arrays, so `score` and `render` read a save after a JSON writer sorts its object keys.
- The overlay course round keeps the reference wall publication unless a separately bounded no-wall trial beats it.

## [0.4.1] - 2026-12-01

### Added

- **`--deadline <s>`** (all verbs) sets the command deadline in seconds, from the start of the command. The default stays 120.
- **`--progress`** (`layout`, and `render` of a YAML input) prints the stage lines of `PORTOGRAPH_PROGRESS=1` with the attempt and the elapsed time. With `--diagnostics json`, they are JSON objects.
- A text output ends with one summary line for each repeated code, for example `portograph: summary: ROUTE_TITLE_DETOUR occurred 14 times`. `--diagnostics json` has no summary line.
- The README describes the library form of the deadline: `createBudget` and `LayoutOptions.budget`.
- **`counters.removedLinkIds`** in the score JSON lists the ids of the links that the router removed, in the order of `links`.
- **`createNodeWarmElkFactory()`** in `portograph/node` keeps one ELK worker warm for a batch of layouts. Pass it as `createElkAttempt` to each `layout()` call, and call `close()` at the end.

### Changed

- A `label` that YAML reads as a number, such as `label: 008`, shows as the number text (`8`) with the warning `LABEL_COERCED`, not the error `INVALID_TYPE`. Quote the label to keep its text.
- **draw.io binding, additive (schema version 1):** every group is a bound cell with `pg-kind="group"` and `pg-id`. A port cell has `pg-side`, and a separate group title cell has `pg-kind="group-title"` and `pg-of`.

### Fixed

- A group with an empty or white-space `label` draws no title and reserves no title band. A group without the `label:` key still takes its id as the title.
- The draw.io export no longer gives a false `DRAWIO_CSS_UNMAPPED` warning for a `css:` dash on a link class when a link of that class ends on a bare node.

## [0.4.0] - 2026-11-22

### Added

- **`--fail-on-removed`** (`layout`, `render`, `score`) exits with 1 when the router removed a link, and still writes all files. The warnings `ROUTE_GAP_REJECTED` and `ROUTE_CHECKPOINT_SKIPPED` now name the link ends and its place in `links`.
- **`meta:` on a group**: the draw.io export writes such a group as a bound cell with `pg-kind="group"`, `pg-id` and the meta keys. The schema version of the binding contract stays 1.

### Changed

- A `layout:` key on a group gives the warning `GROUP_LAYOUT_IGNORED`. No stage ever read it, and every file that rendered before still renders.
- **Breaking: Node.js 26 or newer is required (was 22).** `engines.node` is `>=26`.

### Fixed

- A layout no longer fails with `The placement input flatBlockGaps: …` on some values of `layout.aspect`.
- `render` and `score` of a saved layout JSON refuse a `meta` key or value that the YAML reader refuses, with exit code 2. Before, the draw.io file was not valid XML.
- A canton whose member holds a child group no longer fails with `Lane … crosses occupied group …`.
- A link that the router ran through a rank cell of its own frame is no longer always removed. It is routed once more, around the rank cells.
- A layout no longer fails with `Removed link … stores an answer … that no router gives`. The router removes the link with the warning `ROUTE_GAP_REJECTED`.

## [0.3.0] - 2026-11-19

### Changed

- **`layout.moveBeforeGrow` is now on by default, and most layouts change:** to align ports, a node first moves in its row and grows less. Write `layout: { moveBeforeGrow: false }` to keep the 0.2.x behaviour; see [ADR-0027](https://github.com/cloud-ru-tech/portograph/blob/v0.3.0/docs/adr/0027-alignment-moves-a-node-before-it-grows-one.md).
- When a sheet does not write the option, a run that leaves an alignment short or fails also tries it off and keeps the better run (`MOVE_BEFORE_GROW_CHOICE`, `MOVE_BEFORE_GROW_FALLBACK`). Such a sheet is laid out twice.
- The layout JSON records the effective mode in `document.layout.moveBeforeGrow` and the run in `moveBeforeGrowRun`. `restoreFinalLayout` refuses a record that does not agree.
- The new default has known defects, for example more crossings or a wider sheet on some sheets. ADR-0027 lists them.
- Wide leaf rows, group lifts and grids aim at the aspect of the sheet (`layout.aspect`), not at a square.

### Added

- `layout.moveBeforeGrow` (boolean): see Changed.
- `layout.aspect`: a quoted string `"W:H"` (default `"16:9"`), the sheet shape that wide rows, group lifts and grids aim at. It is a soft aim, not a gate.
- A solid block that is wider than its cap stays straight and becomes flatter, and its links stand as one sheaf.
- A child row stands under its parents' ports, members with several links can use two lines, and sibling frames face each other with their linked ends.
- The far-end order round reads the order from the final positions. The notes `FAR_END_ORDER_TAKEN`, `FAR_END_ORDER_DECLINED` and `FAR_END_ORDER_UNSETTLED` say what happened, and the layout ledger records `farEndDecision`.

## [0.2.2] - 2026-11-13

### Added

- `LayoutOptions.checkCaches` accepts `'all'` and `'sampled'` in addition to `true`. `createWarmRouteFactory` reuses a warm libavoid worker across routing sessions.

### Changed

- Layout is faster on large and multi-round diagrams. The output does not change.

## [0.2.1] - 2026-11-12

### Added

- The draw.io export warns `DRAWIO_BUS_MEMBER_DROPPED` when a member link of a mesh bus has a `meta:`, which the export drops. Put the binding meta on the member ports.

### Changed

- Contract (schema version 1): the `class:` of a mesh bus member forms the bus and is not written; its `meta:` is dropped and reported.

## [0.2.0] - 2026-11-11

### Added

- The draw.io export writes `pg-class` on node, port and link cells with the `class:` tokens of the author, in order. It does not write a token that starts with `pg-`; the schema version stays 1.
- Contract section 3.3 describes a link split into runs: each run carries the full binding with its own `pg-run`, and one run carries the label. See [`docs/assets/split-link.drawio`](https://github.com/cloud-ru-tech/portograph/blob/v0.2.0/docs/assets/split-link.drawio).
- Contract section 4.1 says where to write the identity of a counter: the sheet in the root `meta:`, the host on the node, the interface on the port.

### Changed

- Contract (schema version 1): `pg-from` and `pg-to` are the link ends at export time and do not follow a reconnect in draw.io. To follow such an edit, compare them with `source` and `target`.

## [0.1.0] - 2026-11-10

First release.

### Added

- The command `portograph` with the verbs `render`, `layout`, `score` and `migrate`: it reads YAML or layout JSON, and writes SVG, draw.io, layout JSON and score JSON. Exit codes: 0 done, 1 hard gate failed, 2 input error, 3 processing failure.
- The library, as ESM and CommonJS with types: `parse`, `parseWithDiagnostics`, `layout`, `score`, `render`, `drawio`, `migrate`, the layout JSON functions, and `portograph/node` for the solver workers in Node.js.
- The YAML format version 2: nodes with ports on their sides, groups on tiers, and links that attach to ports. `portograph migrate` converts the older d3-fd format.
- The draw.io export (`--format drawio`) with the binding contract, schema version 1: `pg-*` attributes, stable ids, and the author's `meta:` as attributes. Themes (light, dark, print) and the draw.io Cisco glyphs are options.
- Diagnostics with the file, line and column of the YAML, as text or as JSON lines.

[Unreleased]: https://github.com/cloud-ru-tech/portograph/compare/v0.8.3...HEAD
[0.8.3]: https://github.com/cloud-ru-tech/portograph/compare/v0.8.2...v0.8.3
[0.8.2]: https://github.com/cloud-ru-tech/portograph/compare/v0.8.1...v0.8.2
[0.8.1]: https://github.com/cloud-ru-tech/portograph/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/cloud-ru-tech/portograph/compare/v0.7.3...v0.8.0
[0.7.3]: https://github.com/cloud-ru-tech/portograph/compare/v0.7.2...v0.7.3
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
