# Input schema

The input file contains network content, semantic intent and optional [placement relations](#placement-relations). It does not contain a layout.
Use YAML 1.2. The parser also accepts JSON, which is a subset of YAML.

```yaml
portograph: 3
title: Small site
sheet: {flow: TB, aspect: "16:9"}
groups:
  site: {label: Site}
  core: {parent: site, role: core}
  access: {parent: site, role: access}
nodes:
  r1: {group: core, class: router, ports: [uplink, downlink]}
  r2: {group: core, class: router, ports: [uplink]}
  sw1: {group: access, ports: [uplink]}
links:
  - [r1.uplink, r2.uplink, {id: peer, label: Sync}]
  - [r1.downlink, sw1.uplink, {id: feed}]
peers: [[r1, r2]]
primaryPath: [peer, feed]
```

For automatic layout, `parse`, `parseWithDiagnostics`, and `parseTopology` accept headerless topologies as complete input:

```yaml
nodes:
  switch: [eth, eth, spare]
  server: {}
links:
  - [switch.eth, server]
  - [switch.eth#2, server]
```

A list after a node ID is shorthand for its `ports`. Each bare device endpoint gets a separate unnamed terminal. Reusing an explicit port attaches multiple cables to that same box. A group ID ends a cable directly on its frame. Idle declared ports remain visible. Omit `group` on any root-level device; the parser represents that absence internally as an empty group ID and serialization omits the field.

## Schema versions and entry points

All input forms normalize to the internal `InputDocument` (`portograf: 1`) so automatic layout and hand-written layouts share one model.

| Input header | `parse` / `parseWithDiagnostics` / `parseTopology` | Strict `parseInput` (hand-written layouts) | `migrate` / `migrateWithDiagnostics` |
|---|---|---|---|
| `portograph: 3` | Accepted natively | Accepted natively | Emits canonical `portograph: 3` |
| Omitted (headerless) | Accepted natively (automatic topology) | Rejected (`VERSION`) | Emits canonical `portograph: 3` |
| `portograf: 1` | Accepted natively | Accepted natively | Emits canonical `portograph: 3` |
| `portograph: 2` | Accepted via v2 conversion (with warnings) | Rejected (`UNSUPPORTED_VERSION`) | Converts and emits `portograph: 3` |
| `diagram:` (legacy d3-fd) | Rejected (`LEGACY_DIAGRAM`) | Rejected | Imports legacy wiring, converts, emits `portograph: 3` |

Specifying both `portograph` and `portograf` in one file is an error (`VERSION_CONFLICT`).

### Strict requirements for hand-written layouts

The `parseInput` reader used by hand-written layout commands (`check`, `check-layout`, `geometry`, `route`, `render --layout <layout.yaml>`, `import-drawio`) enforces stricter rules than automatic layout:

- An explicit `portograph: 3` or `portograf: 1` header is required (`portograph: 2` must be migrated or converted first).
- Top-level `groups` is required (an empty map `{}` is valid).
- Every node must declare `group` naming an existing group.
- Node port-list shorthand (`nodes: {sw: [eth]}`) is not accepted; use `{group: g, ports: [eth]}`.

Both strict and automatic readers validate supplied groups, nesting, references, roles, metadata, duos, peers, and primary paths. Automatic layouts and hand layouts both measure icon and text boxes before placing links.

## Root fields

| Field | Type | Meaning |
|---|---|---|
| `portograph` | Integer | `3` for current format (`2` triggers automatic v2 conversion on automatic entry). Mutually exclusive with `portograf`. |
| `portograf` | Integer | `1` (hand-layout / v1 compatibility alias). Mutually exclusive with `portograph`. |
| `title` | String | Sheet title. |
| `css` | String | Optional author CSS stylesheet preserved verbatim (on v2 conversion, compatible flat `.link-line.<class>` dash rules are also imported into `classes` without warning on preserved CSS). |
| `meta` | Map | Flat map of user metadata scalars for draw.io bindings; see [Metadata](#metadata). |
| `sheet` | Map | Optional `flow`, `aspect`, `nodeContent`, `nodeLabelWrap` and `viewport`; see [Screen size](#screen-size). |
| `classes` | Map | Optional line styles, text sizes and label turns of classes; see [Line styles](#line-styles) and [Text sizes](#text-sizes). |
| `groups` | Map | Groups keyed by ID. Required for `parseInput`; optional for automatic entry. |
| `nodes` | Map, required | Nodes keyed by ID. An empty map is valid. |
| `duos` | Map | Optional named two-node duos for bindings and peer grouping; see [Duos](#duos). |
| `links` | List | Links. The default is an empty list. |
| `peers` | List of ID lists | Each list names two or more peer nodes, including redundant pairs. |
| `primaryPath` | List of link IDs | An ordered, continuous path through named links. |
| `placement` | List | Relative heights that the automatic layout must or should keep; see [Placement relations](#placement-relations). |

The geometric preferences are `sheet.flow` and `sheet.aspect`. Only `placement` fixes a position, and only relative to another item.
`flow` accepts `TB`, `BT`, `LR`, or `RL` (top-to-bottom, bottom-to-top, left-to-right, right-to-left).
`aspect` is a quoted `"W:H"` string of two positive finite decimals.
The parser trims spaces around the parts and separator (for example `" 16 : 9 "` becomes `"16:9"`).
These fields are preferences and do not fix any object's position or size. A full layout ends with a placement trial ([pipeline](design/pipeline.md#placement-trial)): it may take a drawing farther from an authored `sheet.aspect` when that removes a long detour, also where the drawing before it met the aspect; it never takes a drawing with a larger canvas area or a larger height on a 16:9 display. If you omit both, the engine can try additional landscape placements for a tall drawing. Set `sheet.flow` or `sheet.aspect` to express a particular preference, including a vertical pipeline or a portrait sheet.

## IDs, references, and labels

An ID matches `^[A-Za-z0-9][A-Za-z0-9_-]*$`.
Node and group IDs share one namespace. Automatic layouts keep link and duo IDs in separate namespaces. Hand layouts require explicit link IDs to differ from node and group IDs.
Quote an ID when YAML would otherwise read it as a number or boolean in a value; numeric IDs preserve declaration order through parsing and serialization.

Labels are free text and need no ID syntax:

- **Numeric labels**: an unquoted finite number in `label` (on a group, node, port, duo, or link) is coerced to its string text with a `LABEL_COERCED` warning (for example `label: 008` becomes `"8"`). Quote numeric labels such as `label: "008"` to keep exact text without warnings. Booleans, `null`, and non-scalars remain `INVALID_TYPE`.
- **Empty and blank labels**: omitting `label` uses the object's ID as its default display text. Writing an explicit empty or whitespace-only label (`label: ""`, `label: "  "`) on a group or node suppresses the ID fallback and renders a blank caption in automatic layout; multiple explicitly blank captions remain blank without `[id]` disambiguation. On a duo, a blank label leaves `duo.label` absent.
- **Duplicate captions** remain as authored. Bind by ID. Roles and peer sets guide placement without becoming part of the name. Repeated port names keep their occurrence suffixes.

Limit: invisible format characters in labels are not checked for identity. Checks compare labels as display text: NFC form, white space folded, and zero-width space, word joiner, and zero-width no-break space removed. Other format characters stay in the text even when they draw nothing in context (for example a left-to-right mark inside a Latin word). Do not use invisible format characters to tell nodes apart.

The parser rejects unknown fields, duplicate YAML keys, unknown references, and group parent cycles.
YAML anchors and merge keys are supported with bounded alias expansion (`maxAliasCount: 100`).

## Metadata

`meta:` is an optional flat map of scalar values (`string`, finite `number`, or `boolean`) carried on the document root, groups, nodes, ports (map form), duos, and links. Empty `meta: {}` maps are omitted.

Metadata never affects layout geometry; the draw.io export writes entries as cell attributes under schema 1 (`docs/drawio-binding-contract.md`).

The SVG export writes no metadata by default. Select the keys with `--meta zone,category` or `render(model, {meta: ['zone', 'category']})`; each selected key of an object becomes a `data-meta-<key>` attribute on its element ([SVG binding contract](svg-binding-contract.md#5-author-metadata)). The selection accepts only keys that are valid here; the export refuses any other key.

Validation rules (matching draw.io binding contract schema 1):

- Keys must start with a letter or underscore and contain only letters, digits, underscores, or hyphens (`^[A-Za-z_][A-Za-z0-9_-]*$`; otherwise `BAD_META_KEY`).
- Reserved keys are rejected case-insensitively (`RESERVED_META_KEY`): `id`, `label`, `placeholders`, any key starting with `pg-`, and any key starting with `xml`.
- Values must be a string, finite number, or boolean (`INVALID_TYPE` for null, NaN/Infinity, arrays, or nested maps).
- `meta.link` accepts HTTP, HTTPS, mailto and `#fragment` destinations without whitespace or control characters.
- Tooltips allow simple formatting tags without attributes (`b`, `i`, `em`, `strong`, `u`, `br`). Other markup appears as text.

## Groups

Groups use a flat map. A group's `parent` names its containing group.
Groups can nest to any depth, and a group can contain both nodes and child groups.

| Field | Type | Meaning |
|---|---|---|
| `parent` | Group ID | Containing group. Omit for a root group. |
| `label` | String (or coerced number) | Display text. Omit to use the ID; use `""` for an untitled group. |
| `class` | String | Space-separated class tokens. |
| `role` | Role | One of `core`, `aggregation`, `access`, or `external`. |
| `titleSide` | `top` \| `bottom` | Optional side of the group's title band. Omit for automatic placement. |
| `ports` | List | Named attachment points on the frame. See [Nodes and ports](#nodes-and-ports) for the full port form. |
| `meta` | Map | Optional user metadata scalars; see [Metadata](#metadata). |

Omitting `ports` and writing `ports: []` both give a group with no named attachment points.
The readers and writer omit the empty list.

```yaml
portograph: 3
groups:
  core:
    ports: [uplink, {name: uplink, label: Transit, class: boundary, meta: {channel: 2}}]
nodes:
  street: [out]
  relay: {group: core, ports: [in]}
links:
  - [street.out, core.uplink]
  - [core.uplink, relay.in]
```

Both links use the first `uplink`. The idle second occurrence can be addressed as `core.uplink#2`.
Automatic layout chooses the side and order. When you edit the topology, `--previous` favors the old side
and order and can change either.

The v3 and v1 readers accept group ports. Automatic and hand layouts draw them in SVG, PNG and draw.io.
Automatic layout saves and replays the drawing. [Place a group port by hand](hand-layout.md#group-port-example)
or [read its position from a hand export](drawio-import.md#group-ports).

The port is a name box centred on the frame line. A link from outside the group meets its outer edge.
A link to the same group, or to a node or group inside it at any depth, meets its inner edge. A port without a link is drawn too.
Automatic layout draws an unnamed group end as a dot.

Roles form a closed list. Both nodes and groups accept only these values:

| Role | Meaning |
|---|---|
| `core` | Provides the network backbone. |
| `aggregation` | Combines traffic from access devices or networks. |
| `access` | Connects endpoint devices to the network. |
| `external` | Represents a network or provider outside the sheet's managed network. |

Leave `role` absent when none of these meanings applies. Classes can retain other device kinds.
The parser rejects other roles, including `left-column`, `row-2`, and `top`.
A node does not inherit its group's role in the parsed data.

## Nodes and ports

| Node field | Type | Meaning |
|---|---|---|
| `group` | Group ID | The node's containing group. Required for `parseInput`; optional for automatic entry. |
| `label` | String (or coerced number) | Display text. Omit to use the ID; use `""` for a blank caption. |
| `class` | String | Space-separated class tokens. |
| `role` | Role | One of the four roles above. |
| `description` | String | Visible secondary text below the node label; line breaks are preserved. |
| `icon` | String | Explicit icon name; an empty string hides the class icon. Omit to use the network class default. |
| `ports` | List | Port names or maps. The default is an empty list. |
| `meta` | Map | Optional user metadata scalars; see [Metadata](#metadata). |

A node or group port map accepts `name`, `label`, `class`, and `meta`. `name` is required and uses ID syntax.
The string `eth` is short for `{name: eth}`.
A port name can repeat. Its ordinal is its occurrence among ports with that name, starting at one.
For example, `[eth, wan, eth]` defines `eth#1`, `wan#1`, and `eth#2`.
The ordinal identifies content. It does not set a port's side or visual order.

Classes are content tags on groups, nodes, ports, and links.
Optional author stylesheets are carried at the root `css` field; the optional `classes` map declares portable link line styles, the text sizes of names and the turn of port labels below.

### Node drawing style

`sheet.nodeLabelWrap` sets the width of a node name in units of the digit `0` in the label font.
The default is 28 (about 219 px in automatic layout). Use a non-negative safe integer.
The digits have the size of the name: with a [text size](#text-sizes), a larger name breaks at the same
words, and its lines are wider in proportion.
For example, `sheet: {nodeLabelWrap: 40}` allows wider names. Use `sheet: {nodeLabelWrap: 0}`
to keep only authored line breaks. Booleans and numeric strings are invalid.

Each authored line wraps independently when its measured width exceeds the limit.
A break replaces the last ordinary space in a run between words. Any earlier spaces
in the run stay on the preceding line. Tabs never supply a break. A long word such as `core-sw-01.example.net`
stays whole and can widen the node. Other text, including descriptions, group titles, port
labels and link labels, keeps its existing breaks. The topology retains the authored label.
Saved automatic drawings replay the lines they recorded, including drawings made before wrapping.
Hand layout files store the arrangement and measure labels again when rendered.

**The default also applies to v2 inputs.** The v2 converter drops `layout.nodeLabelWrap`
and reports a warning. To turn wrapping off, first migrate the sheet to v3.

```sh
portograph migrate old.yaml --output site.yaml
```

In `site.yaml`, set `sheet.nodeLabelWrap` to `0`. If there is no `sheet` section, add
`sheet: {nodeLabelWrap: 0}`.

`sheet.nodeContent` accepts `stacked` (default) or `card`. It is a sheet field, not a render option, because it changes node sizes: the check, the geometry, and all exports must use the same value. In stacked drawing, the icon, label, and description form a centred column. In card drawing, the icon sits to the left of a left-aligned label and description block; the icon and text block are centred together in the available node body. Both measurement and drawing use the same boxes.

Automatic diagrams use bold 12 px group headings, bold 11 px device names and regular 9 px descriptions, port labels and cable labels. A class can change the size of device names and port labels ([Text sizes](#text-sizes)). The stacked tile measures 16 px and the card tile 24 px. The draw.io option `--icons cisco19` uses native router, switch and server badges plus the editor's solid cloud. Every other glyph is a vector shape that a person can recolour, as without the option. The option changes only the shapes of the icons.

### Author paint

Automatic renderers interpret `css` as paint, preserving the original string during migration and in saved topologies. They apply the same safe class rules to SVG, PNG and draw.io. Use class compounds, descendant and child selectors, and `@media` for screen, print or light and dark schemes. Supported properties are `fill`, `stroke`, `opacity`, `fill-opacity`, `stroke-opacity` and `stroke-dasharray`. Geometry changes, external resources and unsupported syntax are excluded. The CLI reports unsupported rules as `CSS_UNMAPPED`. For different dash patterns or opacity by theme, use a fixed draw.io theme. Its adaptive mode can switch colours only.

```yaml
css: |
  .node-body.router { fill: #f0ebff }
  @media (prefers-color-scheme: dark) { .node-body.router { fill: #34224e } }
  .node.router .pill { stroke: #5270a0 }
  .link-line.backup { stroke-dasharray: 6 3 }
```

The box of a group port is a `.pill` in `.group`, as the box of a node port is a `.pill` in `.node`. Other paint targets include `.group-box`, `.group-label`, `.duo-box`, `.node-label`, `.node-description`, `.pill-label` and `.link-label`. A legend appears for multiple symbol, line or port variants, or for a port role alongside a symbol or line. The sample of a port role is in `.node` when a node uses the role, else in `.group`. The legend occupies an extra strip below the drawing. `--no-legend` and `--no-title` suppress those elements on automatic export.

### Hand layout text

In the hand-written renderer, node labels are 12 px bold in a 16 px line band, descriptions are 10 px regular in a 13 px line band with a 2 px gap below the label, and the icon is 24 px (8 px gap in card drawing; 32 px icon band in stacked drawing). SVG, PNG, and draw.io show the description.

Network class icon defaults are: `provider`, `internet`, `wan` → `cloud`; `router`, `backbone`, `core` → `router`; `tbr` → `switch`; `rr` → `server`. Other classes have no default icon; set `icon` explicitly (or `""` to hide a class default). An unknown explicit icon name uses the generic star glyph.

## Duos

`duos` declares named two-node units (for example HA or MLAG pairs) so bindings and titles stay intact while feeding peer intent into the layout engine.

```yaml
duos:
  core-pair: {nodes: [r1, r2], label: Core Pair, meta: {rack: r01}}
```

| Field | Type | Meaning |
|---|---|---|
| `nodes` | List of 2 node IDs, required | Two distinct existing node IDs (`DUO_NODES`). A node can belong to at most one duo (`DUO_MEMBER`). |
| `label` | String (or coerced number) | Optional duo title. Empty or whitespace-only text is omitted. |
| `titleSide` | `top` \| `bottom` | Optional side of the duo's title band. Omit for automatic placement. |
| `meta` | Map | Optional user metadata scalars; see [Metadata](#metadata). |

An automatic drawing puts two members with the same parent inside a dashed frame. The root counts as a shared parent. A pair that spans different groups stays in those groups. In this case draw.io reports `DRAWIO_DUO_DROPPED` because it cannot attach the pair metadata to a shared frame.

Every duo's `[left, right]` pair is automatically merged into `peers` if that node pair is not already present (regardless of order), without creating duplicate peer relations. An empty `duos: {}` map is omitted.

## Line styles

```yaml
classes:
  stub: {line: short-dashed}
  unverified: {line: long-dashed}
links:
  - [r1, r2, {class: stub}]
```

A class key is one ID token that starts with a letter (keys such as `"2"` are rejected so declaration order stays stable). Its value has at least one of the fields `line`, `title` and `portLabel`. `line` is from this closed list:

| Value | Dash and gap in geometry pixels |
|---|---|
| `solid` | No dash pattern |
| `dotted` | `1 3` |
| `short-dashed` | `2 3` |
| `dashed` | `4 4` |
| `long-dashed` | `6 4` |

The declaration changes the line pattern, not the profile colour or opacity, and applies to links, buses, and legend swatches across SVG, PNG, and draw.io. When several class tokens on a link have declarations, the last matching entry in `classes` with a `line` wins, independent of token order.

## Text sizes

```yaml
classes:
  provider: {title: {fontSize: 14}, portLabel: {fontSize: 16, turn: always}}
  quiet: {portLabel: {fontSize: 9}}
nodes:
  handoff-a: {class: provider, ports: [north, {name: spare, class: quiet}]}
```

| Field | Applies to | Default |
|---|---|---|
| `title.fontSize` | The name of a node with this class | 11 px bold |
| `portLabel.fontSize` | The label of a port with this class, or of each port of a node or group with this class | 9 px regular |
| `portLabel.turn` | The turn of the same labels: `auto` or `always` | `auto` |

`fontSize` is a whole number of pixels from 6 to 72. The weight and the padding are fixed. `portLabel` has at least one of its three
fields, and each one is enough alone: `fontSize`, `turn`, or `minScreenPx` (see [Screen size](#screen-size)).

`turn: always` turns the label of a named port on a top or bottom side by 90 degrees, so it reads from the bottom
up and takes less width. On a left or right side the label stays upright. With `auto` the layout compares drawings
with upright and with turned labels on the top and bottom sides. One sheet can have both. `turn` does not select the
side of a port.

- When several classes of one element set the same field, the last such token in its `class` text wins:
  with `class: provider big`, a size in `big` wins. The order in `classes` has no meaning here.
  A `turn: auto` in the last token or in the class of a port puts back the default.
- The class of a port wins over the class of its node or group. The class of a group applies to its own ports only,
  not to the ports of its members.
- The boxes grow with the text before placement. They never become smaller than for the default size.
- `title` in a class of a group, and each text field in a class of a link, has no effect. Group titles, descriptions and link labels keep their size.
- A declared class that sets only text (`title`, `portLabel`, no `line`) does not show in a legend: `dc` and
  `dc big` are one row `dc`, and a node with only `big` is in the row of a node without a class. In draw.io,
  `pg-symbol` follows the row. Its `pg-class` and the CSS classes stay as written. Such a class
  never changes the paint, and a bus label and its legend line do not name it.
- A class stays in the legend as written when it is not declared, sets `line`, is a built-in class (for example
  `router` or `uplink`), or has a CSS rule. A node with a profile class (`provider`, `router`, `tbr`, `rr`)
  keeps its profile row.
- A hand layout applies `portLabel` to group ports. Node fonts stay fixed. Both turn settings turn top and bottom port labels.
  Hand commands report `size-not-applied` once for unapplied sizes and `turn: always`.
- A changed `fontSize` or `turn` changes the topology: lay the sheet out again, if necessary with `--previous`.

### Screen size

```yaml
sheet:
  viewport: {width: 2350, height: 940}
classes:
  provider: {portLabel: {fontSize: 16, minScreenPx: 10}}
```

`sheet.viewport` is the screen that shows the drawing, in CSS px: whole numbers from 100 to 16384.
`title.minScreenPx` and `portLabel.minScreenPx` are the smallest size of the name on that screen, from 1 to 72, with at most three decimals.
They resolve as `fontSize` does: the last class token that sets the field, and the class of a port before the class of its node or group.

- The fields only give warnings. The drawing is the same with and without them, and adding, changing or removing one keeps a saved layout valid.
- The scale is the smaller of viewport width / SVG width and viewport height / SVG height, with the legend. It is at most 1: the SVG has its own size, so a viewer need not enlarge it. A PNG `--scale` has no effect.
- `VIEWPORT_TEXT_SMALL`: one warning for each class and field with a name below the size. It gives the number of names below the size, the smallest font among them and its reached size, the limit (`width`, `height` or `fontSize`), and the drawing size that is enough, or both the `fontSize` and the drawing size after that change.
- `VIEWPORT_MISSING`: a class declares `minScreenPx`, used or not, and there is no `sheet.viewport`.
- `layout`, `render` and replay print them on stderr. The library function is `viewportWarnings(drawing, document, options)`.
- A hand layout makes no check. Its one `size-not-applied` warning says so, with the sizes and `turn: always`.

## Links

Use `[from, to]`, `[from, to, options]`, or `{from, to, ...options}`.
Options accept `id`, `label`, `class`, and `meta`. Each link ID must be unique among links.
Use an explicit ID for a link that appears in `primaryPath`.

| Endpoint | Meaning |
|---|---|
| `r1` | A link end on the node without a named port. |
| `r1.eth` | The first port named `eth`. |
| `r1.eth#2` | The second port named `eth`. |
| `core` | An unnamed link end on the frame of the group with that ID. |
| `core.uplink` | The first group port named `uplink` on that frame. |
| `core.uplink#2` | The second group port named `uplink` on that frame. |
| `{node: r1, port: eth, ordinal: 2}` | Structured form of `r1.eth#2`. |
| `{node: r1}` | Structured form of an unnamed node link end. |
| `{group: core}` | Structured form of an unnamed group link end. |
| `{group: core, port: uplink, ordinal: 2}` | Structured form of `core.uplink#2`. |

A named endpoint can serve more than one link. Self-links and parallel links are allowed.
An omitted ordinal always means one. Link list order does not allocate named ports.
Only the v2 converter accepts wildcards (`*`) and resolves them into explicit node endpoints before output.
Each bare node endpoint represents a separate unnamed link end.
A structured endpoint names exactly one owner using `node` or `group`. An `ordinal` requires a `port`.
Duos have no ports and cannot be link endpoints.
`from` and `to` retain the author's endpoint direction. With no `sheet.flow`, the engine
prefers left-to-right reading for a clear multistage pipeline when the same drawing can be
reflected horizontally. Individual links can run in any direction. Use `sheet.flow: RL`
to request right-to-left flow.

## Intent relations

A peer list in `peers` must contain at least two distinct, existing node IDs. Group peers are not supported.
Duplicate relations are errors, even when their members appear in a different order.
A relation does not imply physical adjacency, common ancestry, or a visible link.

`primaryPath` must contain at least one existing link ID and cannot repeat a link.
The links must form one continuous walk in the given order; traversal is permitted in either direction using each endpoint's node or group regardless of port.

## Placement relations

`placement` says which items stand on one row or above one another in the automatic drawing
([ADR-0031](adr/0031-relative-placement.md), [design](design/relative-placement.md)):

```yaml
placement:
  - {sameRow: [a, b]}
  - {above: [a, west]}
  - {above: [b, east], strength: preferred}
```

- `sameRow` takes two or more nodes, also from different groups. Their centres get one height on the sheet, within 0.5 px.
- `above` takes two IDs, each a node or a group. The first item, with its ports, stands over all of the second. The boxes can touch. They need not share a column.
- When one item is inside the other, `above: [a, west]` puts `a` over every other member of `west` at any depth, and `above: [west, a]` puts them all over `a`. The frames that hold `a` are not compared. A new member joins without an edit.
- `strength` is `required` (the default) or `preferred`. A drawing that misses a required relation is refused. A preferred relation never refuses a drawing: each miss has one fixed cost in the comparison of the drawings, about as much as one more crossing for every two links of the map. So a preference holds when it costs some bends or a few crossings, and a much clearer drawing wins without it. Write `required` when the position must hold at any price, for example one row across a whole core map.
- Use plain IDs: no port, label, link or duo name. The order of the entries and of the members of a row has no meaning. An empty list means the same as no list.
- `sheet.flow` and the direction of the links do not change the meaning.

A contradiction is an input error (`PLACEMENT_CONTRADICTION`) that names the smallest set of statements which cannot hold together.
A preferred relation that contradicts the required ones gives a warning (`PLACEMENT_CONFLICT`).
When the heights are possible but the search finds no valid drawing, the layout fails with `PLACEMENT_EXHAUSTED`: it names what was tried and each required relation. That is no proof that a drawing does not exist.
A required relation needs the grid engine: `--engine free` or `--engine general` alone is an error (`PLACEMENT_ENGINE`).

The layout, its replay and `portograph score` report each relation on the final drawing. The text on stderr names only the preferences that the drawing misses (`PLACEMENT_MISSED`, with the line of the statement in a YAML input) and the conflicts.
`--diagnostics json` also names each relation that holds (`PLACEMENT_HELD`) and adds one line `{"kind": "placement", "source", "statements"}` with all records. `score.json` and each drawing of `ranking.json` have the same records in `placement`.
A record has `path`, `operator`, `ids`, `strength` and `held`. A row has the `range` of its node centres in px, `above` has the smallest `gap` in px (negative for an overlap), and `limiting` names the two items that make it. `conflict` names the requirements that make a preference impossible.
From code, read `placementReport(document, drawing)`, `score(model).placement` or `autoLayout(document).placement`.

A saved layout must meet its relations again when it is replayed. A changed relation needs a new layout (`PLACEMENT_MISMATCH`).
A hand layout checks the syntax and the IDs only, keeps the cells of the layout file and prints the warning `placement-not-applied`.
A v2 document cannot have `placement` (`PLACEMENT_VERSION`): migrate it to v3 first.

## Diagnostics

`parseWithDiagnostics` and `migrateWithDiagnostics` never throw on input errors; they return `{ok: true, document|yaml, diagnostics}` or `{ok: false, diagnostics}`.

Each diagnostic has:

```ts
interface InputDiagnostic {
  code: string;
  message: string;
  path: string;
  severity: 'error' | 'warning' | 'info';
  line?: number;   // 1-based YAML line when locatable
  column?: number; // 1-based YAML column when locatable
}
```

`parse` and `migrate` throw `ParseError` (exposing `.diagnostics`) when any error diagnostic occurs. `parseInput`, `parseTopology`, and `convertV2` throw `InputError` (exposing `.path`, `.code`, and optional `.line`/`.column`).

Common diagnostic codes:

- **Syntax and headers**: `INVALID_YAML`, `YAML_WARNING` (warning), `VERSION`, `UNSUPPORTED_VERSION`, `VERSION_CONFLICT`, `LEGACY_DIAGRAM`.
- **Schema and references**: `UNKNOWN_KEY`, `INVALID_TYPE`, `BAD_IDENTIFIER`, `BAD_ENDPOINT`, `UNKNOWN_REFERENCE`, `NAMESPACE_COLLISION`, `DUPLICATE_LINK_ID`, `GROUP_CYCLE`, `DUPLICATE_MEMBER`, `DUPLICATE_RELATION`, `DISCONNECTED_PATH`, `LINK_ENDPOINTS`, `CYCLIC_ALIAS`.
- **Placement relations**: `PLACEMENT_CONTRADICTION`, `PLACEMENT_VERSION`, `PLACEMENT_CONFLICT` (warning). The layout adds `PLACEMENT_ENGINE`, `PLACEMENT_EXHAUSTED`, `PLACEMENT_VIOLATION`, `PLACEMENT_MISMATCH`, `PLACEMENT_FILTERED` (warning), `PLACEMENT_MISSED` (warning) and `PLACEMENT_HELD` (information, JSON only). The CLI exits with 3 for `PLACEMENT_EXHAUSTED` and `PLACEMENT_VIOLATION`, and with 2 for the other errors.
- **Screen size** (warnings): `VIEWPORT_MISSING`, `VIEWPORT_TEXT_SMALL`.
- **Metadata and duos**: `BAD_META_KEY`, `RESERVED_META_KEY`, `DUO_NODES`, `DUO_MEMBER`.
- **Coercion and conversion warnings**: `LABEL_COERCED`, `V2_FIELD_DROPPED`.
- **Legacy `diagram:` migration**: `MIGRATION_IGNORED` (warning), `MIGRATION_DUPLICATE_ID`, `MIGRATION_ENDPOINT`, `MIGRATION_INTERFACE_EXHAUSTED`.

## Library and CLI

```ts
import {
  parse,
  parseWithDiagnostics,
  migrate,
  migrateWithDiagnostics,
  ParseError,
  parseInput,
  parseTopology,
  convertV2,
  stringifyInput,
} from 'portograph';

const parsed = parseWithDiagnostics(yamlText);
if (!parsed.ok) throw new ParseError(parsed.diagnostics);

const v3Yaml = migrate(oldYamlText);
const canonical = stringifyInput(parse(v3Yaml));
```

`stringifyInput(doc, options?)` emits short forms for ports and links with flow maps/sequences (target line width 120). It emits `portograph: 3` by default. Pass `{ header: 'portograf' }` for a v1 reader.

CLI migration commands:

```sh
# Migrate legacy diagram:, v2, v1, or headerless YAML to portograph: 3 (supports stdin - and stdout)
portograph migrate old.yaml --output site.yaml
portograph migrate old.yaml --diagnostics json

# Convert v2 directly to portograph: 3 (refuses in-place overwrite, prints dropped fields to stderr)
portograph convert v2.yaml -o input.yaml
```

For saved layouts from pre-ADR-0030 releases, regenerate geometry from the topology YAML:

```sh
portograph layout site.yaml --output site.layout.json
```

## V2 conversion and legacy migration

### Portograph v2 (`portograph: 2`)

Existing v2 maps work directly in `portograph render`, `portograph layout`, `parse`, `parseWithDiagnostics`, and `parseTopology`, or can be permanently upgraded with `portograph migrate`:

- **Preserved**: IDs (including numeric declaration order), `title`, root `css`, labels (with numeric coercion and explicit empty labels), `class` tags, user `meta` (on root, groups, nodes, ports, duos, links), `groups.<id>.titleSide` (`top` | `bottom`), `duos` (including `label`, `titleSide`, and `meta`, retained on `doc.duos` and merged into `doc.peers`), node `description` and `icon`, explicit `parent` nesting, `canton: X` → `parent: X`, `layout.aspect` → `sheet.aspect`, and valid `layout.nodeContent` (`stacked` | `card`) → `sheet.nodeContent`.
- **Canonical v2 port allocation**: numbered ports (`n.p#k`), unnumbered port names (`n.p`), wildcards (`n.*`), and bare ends are allocated in four passes in v2's canonical link order (keeping `route`, `weight`, `label`, and `meta` sort keys during allocation) and emitted as explicit ordinals in original source link order. Exhausted wildcards become unnamed node endpoints.
- Automatic layout and migration preserve link IDs even when they match a node or group ID. The draw.io cell ID includes the object kind.

#### Tier to role

A numeric `tier` is a position, not a semantic role. For a group with an authored `tier`, the converter inspects word tokens from the group's ID, `label`, and `class` (case-insensitive, split on non-letters) and assigns a `role` only when all recognized words agree on one role:

| Recognized words | Role |
|---|---|
| `core`, `backbone` | `core` |
| `aggregation`, `aggregate`, `agg`, `distribution` | `aggregation` |
| `access` | `access` |
| `external`, `provider`, `providers`, `internet`, `wan` | `external` |

Mixed or unrecognized words leave `role` absent. Member node classes are not used to infer a group role.

#### CSS preservation and line-style import

The root `css` string is preserved verbatim in v2 conversion, v3 input, and serialization with no drop warnings. For line-style compatibility across renderers, v2 conversion also scans flat rules of the exact form `.link-line.<class> { stroke-dasharray: <pattern>; }` (where `<class>` starts with a letter and `<pattern>` is `none`, `1 3`, `2 3`, `4 4`, or `6 4`, spaces or commas) and imports them into `classes.<class>.line` in source order (last rule wins). Comments are stripped; quoted strings, escapes, and top-level semicolon statements (such as `@layer base;`) do not disrupt later rules. Other CSS rules remain in `css` without emitting `V2_FIELD_DROPPED` warnings.

#### Dropped v2 fields

Every dropped field (and each child of a dropped map or list) is reported without echoing source values (`V2_FIELD_DROPPED` in `parseWithDiagnostics` / `migrateWithDiagnostics`, or `dropped` in `convertV2`):

| Location | Dropped fields |
|---|---|
| Root | `profile` (must be `network` if present), `theme`, `render`, `overlays`, unknown keys |
| `layout` | `maxWidth`, `autoArrange`, unsupported `nodeContent` values, `feedOrder`, `farEndPull`, `corridorRowOrder`, `overlayOverBodies`, `moveBeforeGrow` |
| Group | `tier` (mapped to `role` when unambiguous), `align`, `of`, `shape`, `lines`, `canton` ("Moved to parent"), `collapsed`, `layout` |
| Node | `size` |
| Duo | unknown keys |
| Port wrapper | `side`; the `list` contents become `ports` |
| Port | `side`, `order`, `junction` |
| Link | `route`, `weight` |

`align` and `of` describe flank placement and are removed without creating parent relationships.

### Legacy d3-fd (`diagram:`)

`portograph migrate` (and `migrate` / `migrateWithDiagnostics`) supports legacy d3-fd `diagram:` files in one step:

1. Imports `locations` → groups, `nodes` (`location`, `class`, `description`, `icon`, `interfaces`) → nodes and ports, and `links` (`source`, `target`, `class`, `description` → `label`), resolving `"node ifname"` strings strictly in d3-fd's per-name consumption order into explicit `node.ifname#n` endpoints (`MIGRATION_ENDPOINT`, `UNKNOWN_REFERENCE`, or `MIGRATION_INTERFACE_EXHAUSTED` on failure; `MIGRATION_IGNORED` warnings for unsupported legacy keys).
2. Runs v2 conversion (preserving root `css`, importing supported flat `.link-line.*` dash rules into `classes`, and reporting dropped port `side`).
3. Emits canonical `portograph: 3` YAML validated through `parseTopology`.

### Practical migration checklist

1. Run `portograph migrate old.yaml --output site.yaml` and inspect warnings on stderr (or `--diagnostics json`).
2. Check any dropped `tier`, `align`/`of`, `shape`, `lines`, or `route` fields; add explicit `role`, `sheet.flow`, `sheet.aspect`, `classes`, `peers`, or `primaryPath` where semantic intent matters.
3. Quote any unquoted numeric labels flagged by `LABEL_COERCED`.
4. If migrating to hand-written layouts (`parseInput`), ensure every node has a `group` and top-level `groups` is present.
5. Regenerate any old saved `.layout.json` files from the YAML source using `portograph layout`.
