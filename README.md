# Portograph

[![CI](https://github.com/cloud-ru-tech/portograph/actions/workflows/ci.yml/badge.svg)](https://github.com/cloud-ru-tech/portograph/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/portograph)](https://www.npmjs.com/package/portograph)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

Write nodes, ports and links in YAML. Portograph lays out the map locally and exports SVG, editable draw.io or PNG. It tries several placements, checks the actual cables and recommends one drawing. You can compare the alternatives or save exact geometry for later.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/example-dark.svg">
  <img alt="A management server, two providers, two core routers and two access switches" src="docs/assets/example-light.svg">
</picture>

[Source map](docs/assets/example.yaml) · [Input reference](docs/schema-input.md) · [How placement works](docs/design/pipeline.md)

## Quick start

Use Node.js 26 or newer. Install with `npm install -g portograph`, run with `npx portograph`, or run `npm ci && npm run build` in a checkout and use `node bin/portograph.mjs`.

Save this as `site.yaml`. The version header is optional for automatic layout.

```yaml
portograph: 3
nodes:
  edge: [wan, lan]
  switch: [up, down, spare]
  server: [eth0]
links:
  - [edge.lan, switch.up]
  - [switch.down, server.eth0]
```

```sh
portograph render site.yaml --output site.svg
portograph render site.layout.json --output site.drawio
portograph score site.layout.json
```

The first command writes the image, a self-contained `site.layout.json` and a `site.score.json` with validation errors and measurements. The second uses that same geometry. You can move the saved JSON to another machine without the source YAML. Keep the YAML for editing.

Named ports have separate boxes, including unused ports. For repeated port names use `edge.wan#2` to select the second occurrence. A bare node endpoint gets its own anonymous terminal. Supplied groups keep their nesting. Optional peers, roles, primary paths, flow and aspect help the engine choose a placement.

Declare a named connection on a group frame with `ports` in the group and reference it as `group.port` from either side of the frame. Automatic layout picks its side and order. To place it yourself, give the group a port list in a hand layout. You can import the edited positions from that layout's draw.io export. To end a link on the frame without a port, write the group ID alone. [Group port syntax](docs/schema-input.md#groups) · [Hand example](docs/hand-layout.md#group-port-example) · [Draw.io import](docs/drawio-import.md#group-ports)

Each physical cable remains individual. A complete, equivalent logical mesh of class `sync`, `signal` or `flow` can appear as one labelled bus with a tap per member. The snapshot keeps the original connections. For large networks use the scalable SVG or draw.io file and zoom in to read port labels.

## Appearance

Automatic diagrams stack a device icon above the name and put its description in smaller type. Set `sheet: {nodeContent: card}` to place the icon beside the text. An explicit `icon: ""` hides the class icon. Names stay as authored, including repeated names. Repeated port names keep their occurrence numbers.

A named `duos` pair inside one parent gets a dashed frame. Groups and duos can use `titleSide: top` or `titleSide: bottom`. Omit it to let the engine look for a clear title position. See [author paint rules](docs/schema-input.md#author-paint) for custom colours and line patterns.

Cable labels use a solid background in every theme so they remain visible both inside and outside groups. The default router, switch and server icons use a circular routing symbol, opposing arrows and an upright chassis, respectively.

The automatic legend explains device symbols, port roles and line styles when the diagram uses several. For dashboard embeds, hide the legend or sheet heading without changing any coordinates. In draw.io the icons are vector shapes that you can recolour. Use `--icons cisco19` for the Cisco shapes of draw.io.

```sh
portograph render site.yaml --icons cisco19 -o site.drawio
portograph render site.layout.json --no-title --no-legend -o panel.svg
```

The same options are available to `render(model, {legend: false, title: false})` and `drawio(model, {icons: 'cisco19'})`.

An SVG carries no user `meta` by default. Select the keys that a viewer needs, and each one becomes a `data-meta-<key>` attribute on its node, port, group or link. The drawing does not change.

```sh
portograph render site.yaml --meta zone,category -o site.svg
```

In the library use `render(model, {meta: ['zone', 'category']})`.

## CLI

| Command | Input | Result |
|---|---|---|
| `render` | map YAML or saved JSON | SVG, draw.io or PNG |
| `layout` | map YAML | self-contained layout JSON |
| `score` | saved JSON | checks and drawing metrics |
| `migrate` | v2, v3, Portograf v1 or legacy `diagram:` | v3 YAML |

Use `-` for stdin. Output defaults to stdout. Only an automatic file render writes the two sidecars. Use `--save-layout PATH` to choose another layout destination. The output suffix selects the format, or set `--format svg|drawio|png`. These rules are for automatic layouts. With a hand layout, `render` reads files only, has no `--format` and needs `-o PATH`; the suffix selects the format. A PNG is 2× the drawing size by default; set another factor with `--scale`, for example `--scale 1`. Available themes are `auto`, `light`, `dark`, `print` and `classic`. The fonts are Verdana, DejaVu Sans and the viewer's sans-serif fallback. Installing Verdana gives the closest match to the measured widths.

```sh
portograph layout site.yaml -o first.json --alternatives choices
portograph render site.yaml --layout first.json -o print.png --theme print
portograph render edited.yaml --previous first.json --parallel -o edited.svg
cat site.yaml | portograph render - --format drawio > site.drawio
portograph migrate old.yaml --diagnostics json -o upgraded.yaml
```

- **Exact replay** uses a saved JSON as the input, or `--layout saved.json` beside unchanged YAML. A mismatched topology or damaged geometry fails validation.
- **After an edit** use `--previous saved.json` to favor familiar positions and port order when readability is close. Add `--incremental` to [keep the drawing](#edit-a-map). Without `--previous` the search starts fresh. On a sheet with `placement`, the saved drawing also adds candidates in which nodes keep their old form. The result can then differ from a fresh layout by more than a close call.
- **Alternatives** go into a new directory with numbered SVG and JSON files and `ranking.json`. `--engine free|grid|general` restricts the search. `--fast` reduces the work budget and retries the full search if needed. `--parallel` runs independent search families in local Node workers.
- **Diagnostics** go to stderr. Use `--diagnostics json` for one event per line and `--progress` when laying out a map. `--timings` adds elapsed time. The 120-second computation deadline includes stdin and can be set with `--deadline SECONDS`. Use `--force` for maps above 1,000 nodes. This too is for automatic layouts: the hand-layout commands do not take these options, and `check-layout` writes its warnings on stdout.
- **Exit status** is 0 for success, 2 for invalid input or usage and 3 for processing failures, including the deadline and a failed incremental layout. The separate hand-layout commands also use 1 for issues that need review.

Run `portograph --help` for the full command list.

## Edit a map

Readers know where each object of a map is. After a small edit, draw it on the previous drawing:

```sh
portograph render edited.yaml --previous site.layout.json --incremental -o edited.svg
```

Objects that the edit does not touch keep their places and routes. Nearby nodes move only when no valid drawing keeps them in place, or for a clear gain. When there is no valid drawing of that kind, the command writes no file and ends with status 3. `--allow-full` then permits a full layout. [What stays, what can move and the report](docs/incremental-layout.md).

## Library

```js
import { parse, layout, render, drawio, score, serializeLayoutModel, restoreFinalLayout } from 'portograph'

const doc = parse('nodes: {a: [p], b: [q]}\nlinks: [[a.p, b.q]]')
const model = layout(doc)
const svg = render(model, { theme: 'light' })
const xml = drawio(model)
const { errors, metrics } = score(model)
const saved = serializeLayoutModel(model)
const replay = restoreFinalLayout(saved)
```

Node ESM and CommonJS (`require('portograph')`) expose the same functions. Use `parseWithDiagnostics` or `migrateWithDiagnostics` to see conversion warnings. For individual candidates call `autoLayout(doc)` or `await autoLayoutParallel(doc)`. Each returns `recommended`, `alternatives`, `refused` and `work`. Pass a candidate's `drawing` to `renderAutoSvg`, `renderAutoDrawio` or `renderAutoPng`. To draw an edited topology on a saved layout, pass `{previous, incremental: true}`. The result then has a report in `incremental`, and [a failure throws `IncrementalLayoutError`](docs/incremental-layout.md#library).

### Browser

Import the same synchronous example from `portograph/browser`, serve `dist/browser.js` as a standalone ES module or load `dist/portograph.umd.cjs` as a classic script with JavaScript MIME type and use the global `portograph`. No server-side layout service or additional solver files are needed. For a large map run synchronous layout inside a Web Worker to keep the page responsive. PNG, the parallel Node runner and hand-layout tools use Node.

### SVG and draw.io contracts, and hand layouts

Automatic SVG exports use [SVG binding schema 1](docs/svg-binding-contract.md). Select by `data-pg-kind` and `data-id`. Read the owner of a port from `data-owner`, and the two ends of a link from `data-from` and `data-to`. Do not depend on element types, `class` tokens or paint order. User `meta` is in the file only for the keys that you select with `--meta` or the `meta` option.

Automatic draw.io exports use [binding schema 1](docs/drawio-binding-contract.md). Bind by `pg-kind` and `pg-id`. A draw.io export of a hand layout has the same binding with other cell ids ([section 7](docs/drawio-binding-contract.md#7-a-hand-layout)). User `meta` travels with the corresponding cells. A bus member or a duo with no frame has no individual cell. The CLI reports those limitations. In the library use `autoDrawioDiagnostics(model.drawing, model.document)`.

For explicit placement use a [hand layout](docs/hand-layout.md) with a [layout YAML](docs/schema-layout.md). A hand export embeds the information needed to [import edits](docs/drawio-import.md). You can edit an automatic export in draw.io too, but portograph cannot import those edits. [Edit the export in draw.io](docs/drawio-editing.md) tells you how to move, fold, connect and restyle its parts.

```sh
portograph check input.yaml --layout sheet.layout.yaml
portograph render input.yaml --layout sheet.layout.yaml -o sheet.drawio
portograph import-drawio input.yaml sheet.drawio -o revised.layout.yaml
```

## Upgrading from 0.5.x

**0.6.0 replaces the solver and saved geometry format.** Existing `portograph: 2` maps render directly. The converter resolves v2 port allocation before layout and reports unsupported fields such as tier positioning and routing overrides. Review the [conversion table](docs/schema-input.md) before saving migrated YAML. The old `diagram:` format requires `migrate`. Portograf v1 input remains readable.

Regenerate old layout and score sidecars with `portograph render original.yaml -o new.svg`. The new layout model holds `document` and `drawing`. The former stage APIs, factory hooks, internal package entry, solver flags and G1–G9 scores are retired. Compare current scores using crossings, bends, cable lengths and the other [drawing metrics](docs/design/quality.md). The old scores have no direct numerical equivalent.

## Contributing

See [contributing](CONTRIBUTING.md), [regression checks](docs/gates.md) and [security reporting](SECURITY.md). Licensed under [Apache-2.0](LICENSE).
