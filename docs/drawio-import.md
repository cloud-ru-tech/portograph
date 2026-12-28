# Drawio import

The owner can edit a layout in drawio. `import-drawio` reads the edited file and writes a layout file. This command needs a draw.io export of a hand-authored YAML layout. An automatic draw.io export is editable too, but it has no hand layout, so its edits cannot come back.

[Edit the export in draw.io](drawio-editing.md) tells you how to do the edits in the editor. This page tells you what the import reads.

Terms are from `GLOSSARY.md`. The layout file format is in `docs/schema-layout.md`.

## Procedure

1. Export the sheet:

   ```sh
   node bin/portograph.mjs render input.yaml --layout sheet.v1.layout.yaml -o sheet.drawio
   ```

   The layout file must have no errors, and the router must give no errors. Else the drawio file does not carry the layout (also with `--preview`), and the import refuses it.
2. Open `sheet.drawio` in drawio and edit it. See [What you can edit](#what-you-can-edit).
3. Save the file in drawio. A compressed page is also accepted. Each compressed page read by the importer must expand to at most 16 MiB before URI decoding. Each XML document is limited to 100,000 elements and 256 nesting levels. Cell IDs must be unique and parent chains must be acyclic with at most 256 cells.
4. Import the file:

   ```sh
   node bin/portograph.mjs import-drawio input.yaml sheet.drawio -o sheet.v2.layout.yaml
   ```

   Use the same input file as in step 1.
5. Read the lines on stderr. A line `report ...` names an edit that the layout file does not give as drawn (see [Reports](#reports)). A line `error ...` is an error of the router. The exit code is 1 when there is a report or an error. The command writes the layout file also then; it always passes `check-layout`. When you accept the reports, run the command again with `--accept-reports`: the exit code is then 0 when the router gives no error.
6. Render the new layout file and look at it. Correct the layout file by hand where the import did not do what you wanted.

## What you can edit

The import reads the edits in this list, and only these. The guarantee: every edit on the allow list is read or reported; edits to positions, sizes and lines of nodes, frames, ports and links are reported when the result differs (see [The final comparison](#the-final-comparison)). Some properties are outside the comparison (see [Not checked](#not-checked)).

| Edit in drawio | Result in the layout file |
|---|---|
| Move a node | The node snaps to the grid (see [Snap](#snap)). |
| Resize a node to the size of its span, with or without `fill` | The node keeps its span, with or without `fill`. Another size takes the tracks that the box covers by at least half; the comparison reports a size that the result does not give. |
| Move a group frame | The members move with it and snap to the grid. See [Group ports](#group-ports) for the comparison of a whole move with the result. |
| Resize a group frame to track boundaries | Each dragged edge snaps to the nearest track boundary (the middle of the channel between two tracks); an edge that you did not drag keeps its carried place. The group gets an explicit rectangle (`groups: <id>: <rows> <cols>`, see "Explicit rectangle" in `docs/schema-layout.md`); a rectangle that equals the frame from the members is not written. The members stay in their cells: drawio keeps the relative place of a child when you drag the left or top edge, and the import compares the child with the carried place of the frame. |
| Title anchor: `verticalAlign` top or bottom, `align` left, center or right, or a drag of the title to an anchor place | The title anchor (`top`/`bottom`, `left`/`centre`/`right`). A drag goes to the nearest anchor place; more than 8 px from each one, or another alignment (for example `middle`), is a `title` report. |
| Port pill, its side and order | The port list of the node or group. A pill with relative geometry is read where drawio draws it. A node pill that you drop in another cell jumps away: it then keeps its carried side, with a `parent` report, until you put it back on its node. A drop away from the sides of the node, or a drag that keeps the order and misses the place of the port, gives a `port` report. On a node that you make smaller, pills can really cross. You did not move a port, so the list stays as it was. See [Group ports](#group-ports). |
| Link: the sides of its ends | The side of each bare end (`P` for a declared port). |
| Link: waypoints on channels, a straight line, a corner | The channels of the link, `direct`, `corner` (see [Link routes](#link-routes)). |
| Fold a group frame | The import reads the frame at its open size, and a `folded` report names it: the layout file holds no fold state, so the next export opens the frame. |
| Delete a port | The port keeps its place in the port list, with a `missing` report. A link that ended on it keeps its route. |
| Size words (`height=`, `width=`), edge words (`N=` ...) | drawio has no field for them: they stay as carried. A resize of a node in a size set, or of a frame edge in an edge set, that the result does not give is a `size` or a frame-edge report of the final comparison. When an edit makes a word an error (for example `fill` on a node of a size set, or a frame edge in another channel), the node or the frame keeps its carried value, with a `revert` report. |
| A straight line of an `inline` link | It stays `inline` while the line is one straight line between two opposite sides that face each other: the two pins and each waypoint are on one line, with any connector style. Another line makes it `direct` (for example both ends on `E`: `E E direct`) or a channel route. |

Each other edit stays out of the layout file. The final comparison names these edits: text, style, a moved decoration (icon, description, legend, sheet title), a moved bus or tap, a link label, an end offset (`exitDx`), a line that doubles back, an added or a deleted cell, a cell in another parent group, and other ends of an edge. The input file holds the content: edit it there.

A click on a port selects its node or its frame first. Hold Alt (Option on a Mac) and click the port to select it. Then drag it. Keep the pointer on the node until you release the button, or the port leaves its node. For more steps in the editor, see [Edit the export in draw.io](drawio-editing.md).

### Group ports

Export the [hand example](hand-layout.md#group-port-example) as `core.drawio`. After saving it in draw.io,
run this from the repository root to read the port positions into a layout file.

```sh
node bin/portograph.mjs import-drawio test/fixtures/group-ports/frame-port-label-room.yaml \
  core.drawio -o core.layout.yaml
```

A group port must keep its `pg-group` and have no `pg-node`. If that changes, a `data` report identifies the edit and the port keeps its carried side. A new parent changes where draw.io draws the box. It cannot change the declared owner.

- When you resize a frame in draw.io, each port keeps its distance from the nearest corner of its side, and a port in the middle of the side stays in the middle. You can leave the ports there. The importer keeps their sides and order and the next render places them on the new frame. A port that you drag is a separate edit.
- Place the centre on the frame line within half a pixel, or within one pixel when the port has relative geometry, because drawio writes its offset in whole pixels. The limit is included. A drop off the line or that near to a corner keeps the carried side and gives a `port` report. An overlap or a drag along a side that stays at the same rank but misses its resulting slot also gives a `port` report. The import measures a drag on the frame as you left it, so you can resize or move the frame first.
- A side where you dragged no port, and that no port left or came to, keeps its list exactly, gaps included. This is also true after a new size of the frame, even when two ports then cross.
- On another side, each port that you did not touch keeps its slot. A port that you dragged takes a free slot at its place, and the empty slots between ports become gaps. This lets you move a port into a gap. The limit is one pixel for a port with relative geometry and half a pixel for another one, and it is included. In a resized frame, each slot is at its distance from the nearest corner, as a port is.
- When there is no free slot at that place, the importer reads the order of the centres. If the side has the same ports as before, the gaps stay at their places in the list. If a port left or came, the gaps between two ports that you did not touch stay, and a port that you put between them takes the nearest gap. A side that still has ports keeps its `align`.
- A group port is the terminal cell of its links. A reconnect changes `source` or `target`. The importer reports it and writes `auto` for the original link. The router uses the original endpoints and the updated port lists. If it cannot route the link, the import gives the router error by name. A moved or missing pin cannot change which way the end leaves the frame. The input group tree determines that direction, even after a member moves.

On a sheet with at least one group port, including an idle one, these checks apply to every frame.

- **Move.** The importer compares the translated centre of the original rows and columns with the nearest span of the same length. A `frame` report names a move that snapped back, changed the number of tracks or missed the nearest span. A frame's margins can extend into a neighbouring track.
- **Resize.** Only a resized axis gets an edge check. Each dragged edge must reach the channel of the resulting frame line. A drag into the outer channel can reach the last track anywhere in that channel. If the edge snaps back to its old track and misses the drawn position by more than a pixel in the result grid, the report names that edge, even after other tracks changed numbers. To move and resize a frame along the same axis, import the move before resizing the frame, or move its members too.
- **Cross a frame.** The input keeps the membership of a node or frame. A drag across a boundary gives one `place` report naming the dragged item and the crossed frames. A changed parent or a rejected move gets that information in the `parent` or `revert` report. A child travels with its parent when the parent moves and the child's local box stays put. If the child crosses a boundary or overlaps a node during the move, the report names the dragged frame.

On a sheet with group ports, when no layout value changes the importer returns the carried layout text byte for byte, including comments. An edited layout uses the canonical form.

## How the import works

The export puts the layout file text on the root cell `pg:root` of the drawio file, in the attribute `pg-layout`, and the export options in `pg-legend` (`1` with the legend, `0` with `--no-legend`). drawio shows them under Edit Data with no selection. The import reads them only from that cell. An older export has no `pg-legend`: the legend option is then unknown. The import renders with the legend when the file has legend cells, and a missing legend cell is not a report (a deleted legend and an export without the legend look the same). The cells keep the ids of the input file: a node and a group cell have the id of the node or group, a link edge has the link id, and a port pill has the id `pg:port:<owner>.<port>#<n>`.

The root also records `pg-form`, the form of the cells. A file without it came from 0.8.0 or earlier, and the import compares it
with an export in that earlier form. A file with a form that the import does not know is refused.
When the cells show the other form, the import reads the file in the form of the cells, and the first report is `origin`. This
needs two or more independent facts, for example the group of the legend, a bus that holds its line, and the connection points of all nodes. One changed
style does not select a form. A small sheet can have too few facts, so the import does not find each deleted `pg-form`.

The root also records `pg-node-whitespace="nowrap"` when the export fixes the measured lines of each
node name. When this attribute is absent, the import assumes a 0.7.0 or earlier export. It measures
only authored line breaks and uses the old `whiteSpace=wrap` style throughout the comparison.
This keeps the original grid and routes as the reference without changing the input file.
Enabling wrapping in a new file produces a style report.
Unmarked files from the unreleased wrapping prototype have no separate import mode.

The import renders the carried layout again with the same options (the original export, O) and compares each cell with the edited file (E) by id. A cell that did not change keeps its value from the carried layout: its cell, span, `fill`, size words, rectangle, title anchor, edge words, port list with gaps and `align`, sides, positions, channels, `inline` and label fraction. An edge compares by its ends, pinned points, edge style and line. The line is the same when its waypoints are the same in its frame, which you can move, or on the sheet: drawio changes the parent of an edge on its own. A changed cell is read by the rules below. So an import without an edit gives the same layout file and no report, with or without the legend.

The import uses no new convention for a point place (see the "Rules in code" table in `docs/schema-layout.md`). It writes only cells, sides, port lists, channels, rectangles and anchors; the router places the points as for any layout file.

### The final comparison

A report about a link’s path leaves other edits visible. For example, changing its text and adding an unsupported waypoint produces both reports. If draw.io drops a named attachment, the `end` report identifies the declared port that the layout retains.

After the import builds the result layout, it exports the result with the same options (R) and compares R with the edited file, cell by cell, by id. Each property that the owner changed (E differs from O) must be in R as drawn in E; else it is a report with the cell id and what differs. A property that the owner did not change is not compared: the result can move it as a consequence of an edit (for example the links of a moved node).

| Property | Compared as |
|---|---|
| Node place | The centre of the drawn box must be in the cell (or span) of the result: track and channel bands, not pixels. A drag in the cell is quiet, but when the drawn box overlaps another node and the result boxes do not, it is a `place` report. |
| Node size | The drawn size against the size in R, 1 px. |
| Frame | After a resize each drawn edge must be in the channel where R draws that frame line. On sheets with [group ports](#group-ports) the comparison checks dragged edges on a resized axis and the nearest span on a translated axis. |
| Pill | Its side and its order among the pills of the side, on the box of its declared node or frame. See [Group ports](#group-ports) for gaps and drag reports. drawio can put a dragged pill in the group of the node: that is a `parent` report, and the pill compares against the declared node. |
| Link ends | On sheets with group ports, and for an end on a port, the comparison measures changes to the pin on the same terminal box, so resizing the box alone does not count as a link edit. The effective pinned point in pixels (`exitX`, `exitY`, `exitDx`, `exitDy`): it must be on a side of the node, and on the side of R. An end on a port of a node has the side of that port, and a new pin there gives an `end` report. The size of a port is no edit of its links. An end without a pin (a floating end, as drawio makes it when you drop a link end on the node body) gets the side that faces the other end or the next waypoint, and an `end` report: the layout does not keep the exact point. |
| Link line | Its sides and the channels it goes along, in order (a sample every 2 px; a lane in a channel does not count). A straight line of a `direct` link compares by its sides. When these are the same, the drawn line also compares in pixels with the line of R: the line as drawio draws it (with the corners of a square edge style), moved into the grid of R by the same fraction of each track and channel, must stay within a quarter of the middle track size on each axis (or in the same channel) along the line of R, in order. A part that goes back is a report. A line with corners against a line with a slanted part is a report. This compare runs when the edge style, the waypoints or the ends differ from the export. The comparison draws only `edgeStyle=none`, `orthogonalEdgeStyle` and `elbowEdgeStyle`: another changed connector style (for example `sideToSideEdgeStyle`, `isometricEdgeStyle`) is a `path` report "connector style <name> is not read". |
| Link label | Its place on the line: a moved label is a report. drawio also changes the fraction of the label when you drag a run, so a link without a label gives no report for that. |
| Text, style keys, data attributes | Each changed key against R. On a link the end and form keys, and on a group the title keys, are compared by what they draw (above). |
| Parent | The parent of a vertex against R. A bus has no parent in the input file, so a bus in another cell is a `moved` report only. |
| Other cells (decorations, legend, bus and taps, sheet title) | The geometry, the points and the free ends of a line, against R, 1 px. |
| Added or deleted cells | Each is a report. |

### Snap

A moved node keeps the number of rows and columns of its span (except after a resize, see above). The tracks are the tracks of the exported geometry.

- A node in one track on an axis goes to the track whose band holds the centre of its box. A centre between two tracks (in a channel) gets a new track there: so a node dropped between two rows gets its own row, and the order of the centres stays.
- A span goes to the span whose centre is nearest to the centre of the box.
- Outside the grid, the import adds tracks with the pitch of one empty track and one channel. The tracks between the grid and the node are also added, as empty tracks, so that the distance stays.
- A new track outside the grid is at the centre of the node that takes it. When a moved node is on another node after the snap, the import adds new tracks next to that other node, on the side of the centre of the moved node, at the place of that centre (before the next exported track). So several nodes dropped on one node, or on one new track, keep the order of their centres. The axis is the axis where the two centres are farther apart (relative to the size of the other node); the other axis is tried next. The final comparison reports the node, because it is not where it is drawn.
- Nodes that did not move keep their tracks. The import numbers all tracks again, in pixel order. Channel names in routes and bus trunks get the new numbers.

A track that a moved node left can become empty. An empty track keeps its fixed size (one unit of space). Remove it by hand when you do not want the space.

### Link routes

A changed edge gets its route from drawio:

- **Sides.** The side of an end is the side of the node box that is nearest to the pinned end point (`exitX`, `exitY`, `entryX`, `entryY`), or the side of the port on which the end is. An end without a pinned point gets the side that faces the waypoint next to it (or the other end). An end on a declared port writes `P`: the side comes from the port list.
- **No waypoints.** A straight edge (`edgeStyle=none`) is `direct`. Exception: a horizontal or vertical line between two parallel sides of a link that had a channel route stays a channel link without via. An orthogonal edge without waypoints gets the default route of its two sides.
- **A line without an edge style** is drawn as written: each part must be horizontal or vertical, and the first and the last part must leave and enter across their sides. Else the link gets `auto` and a report.
- **One waypoint** at the crossing of the two port lines, between two sides that are not parallel, is `corner`. On an orthogonal edge, another single waypoint must be in the channel of the part across the stub; else `auto` and a report.
- **Waypoints at the corners.** Each part between two waypoints must be in one channel band of the exported geometry. The channels in their order are the full route; the parser removes the adjacent channels.
- **drawio segment handles.** When the parts between the waypoints are not horizontal or vertical, each waypoint gives the place of one part: the first part goes across the stub, and the parts turn at each waypoint.
- A waypoint that is not in a channel gives `auto`, and a report.

A link whose edge did not change, but whose end node, group or port list changed, keeps its route when the layout check accepts it. Else it gets the default route of its sides (no via, no position, no `direct` or `corner`), and then `auto`. Each other link can also step to `auto` when the check rejects it. A step that takes away via channels, positions or the line form is a `route` report; a step to `auto` is an `auto` report.

### Checks

The import checks the result with the layout check. In each pass, each rejected link takes its next value (see above), up to `auto`, and each carried rectangle that the moved nodes break becomes the default rectangle; the passes go on while a step is left. On sheets with group ports the importer retries a rejected frame before giving up a port edit. When the check still rejects the result, the nodes, port lists and frames that the errors name keep their carried values (a `revert` report), and the import runs again; then all changed frames, and then all moved nodes and changed port lists, step back. When no step gives a valid layout, the layout file is the carried layout (`revert pg:root`). So the import always writes a file, and it always passes `check-layout`. Then the import runs the router and gives its errors.

## Not checked

These properties are outside the comparison. An edit to them is not read and not reported, and the next render does not keep it:

- Visibility: a hidden layer or a hidden cell (`visible="0"`).
- Page properties: the background, the grid, the page size.
- Colours that draw the same: `#c` and `light-dark(#c,#c)` are one value, with any spacing in the pair and in either hex case, so a file exported before fixed colours were pairs imports with no style report.
- Text offsets: the label offset of a vertex, and the title spacing of a group (`spacingLeft` and the other `spacing` keys).
- The size of a port pill. On a group frame, resizing a pill from one edge also moves its centre. That movement counts as a port edit.
- Decoration geometry that drawio draws other than written: for example a deleted `relative="1"` on a decoration with the same numbers.

## Reports

Each report is one line `<kind> <cell id>: <what differs>`.

| Kind | From | Meaning |
|---|---|---|
| `auto`, `route` | The steps back | The link gets `auto`, or loses via channels, positions or its line form. Write a coarse route by hand. |
| `frame` | The steps back, the comparison | A carried rectangle that the moved nodes break comes from the members; a drawn frame edge is not in the channel of the result. |
| `title` | Reading | A dragged title more than 8 px from each anchor place, or an alignment without an anchor. |
| `revert` | The steps back | The edit breaks the layout check; the node, port list or frame keeps its carried value. `revert pg:root`: the file is the carried layout. |
| `missing` | Reading, the comparison | The drawio file has no such cell. It keeps its value. |
| `place`, `size` | The comparison | A node that is not in the cell where it is drawn, a node box drawn on another node, or a node not at its drawn size. |
| `port` | Reading, the comparison | A pill that misses its drawn side or order, a drag that the layout cannot reproduce (see [Group ports](#group-ports)), or a port whose geometry is missing or is not a number. |
| `end`, `path`, `ends`, `label` | The comparison | A link end off its side, on another side, at a new place on its port or without a pin, a connector style that the comparison does not draw, a line through other channels or another drawn line (a line that doubles back, an elbow style on a straight line), other ends, a moved label. |
| `folded` | The comparison | A folded group frame. The next export opens it. |
| `text`, `style`, `data`, `parent` | The comparison | Content: edit the input file. |
| `moved` | The comparison | A decoration, the legend, a bus or a tap. |
| `added` | The comparison | A new cell. |
| `origin` | Reading, the comparison | `origin pg:root`: the root has no `pg-form`, or one that does not fit the cells. The import reads the file in the form of its cells (see [How the import works](#how-the-import-works)). Or the root has no `pg-schema`, but a cell whose id the reference export also has carries a bound `pg-kind` (a new cell gives only `added`). The file can be an old export or a new file with deleted binding data, so the comparison can report false edits and can miss real ones. |
| `pages` | Reading | A file with more than one page. |

## Limits

- Only the first page of the drawio file is read. A file with more pages gives a `pages` report.
- The import does not read the label position of a link from drawio. The label fraction of the carried layout stays, and a moved label is a `label` report.
- The comparison compares places as grid bands: a node anywhere in its cell (when it overlaps no other node), and a line in any lane of a channel, is as drawn.
- The drawn line of a square edge style is an approximation of the drawio router: the corners that drawio adds next to the ends (`jettySize`) are not modelled. A quarter track is the tolerance.
- The waypoints are compared with the channel bands of the exported geometry, before the snap. A route through a place where the snap added a track gets the channel next to it.
- The reference render uses the code of the import. When the code changed after the export, some cells can differ without an edit, and they give reports. Export the sheet again before you edit it.
