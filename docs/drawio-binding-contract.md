# draw.io binding contract

Schema version: **1**.

This document is the interface between the portograph draw.io export and the tools that read it,
for example a Grafana panel that binds cells to Prometheus series. A reader can depend on each
rule in this document. A change to a rule increments the schema version.

The automatic layout engine (ADR-0030) writes this schema. A hand layout writes the same binding with other cell ids (section 7). A file from the earlier engine and a file
from this engine give one object the same `pg-id` and the same attributes. Where the two drawings are
different, this document says what the file contains.

## 1. File format

- The export is one plain, uncompressed XML file: `<mxfile host="portograph"><diagram id="pg-diagram" name="…"><mxGraphModel>…`.
  A person who saves the file in draw.io changes `host`, so do not use it to find the kind of the file.
- Find the root cell by `id="0"` and read its `pg-schema="1"` attribute. The automatic export wraps it in an `<object>`.
  The file of a hand layout has other ids for the diagram and the root (section 7).
- A bound cell is an `<object>` element around an `<mxCell>`. The `<object>` holds the cell `id`,
  the `label` (the old `value`) and the binding attributes. The inner `<mxCell>` holds `style`,
  `vertex` or `edge`, `parent`, `source`, `target` and the geometry. It has no `id` and no `value`.
- All other cells (the sheet title, node descriptions, marks, the legend, the tile behind a Cisco cloud, the layer)
  are bare `<mxCell>` elements. A mesh bus, each of its pieces and taps, and a mark that needs a `tooltip` are an
  `<object>` with `tooltip` and no `pg-kind`; the `label` of the bus is its caption. Such an `<object>` is not a binding; a reader keys on `pg-kind`.

```xml
<object id="pg-port~sw1~eth2~1" label="eth2" pg-kind="port" pg-id="sw1:eth2"
        pg-node="sw1" pg-port="eth2" ifname="eth2">
  <mxCell style="…" vertex="1" parent="pg-node~sw1">
    <mxGeometry x="…" y="…" width="…" height="…" relative="1" as="geometry">
      <mxPoint x="…" y="…" as="offset"/>
    </mxGeometry>
  </mxCell>
</object>
```

A pill, a node icon and a node description have `relative="1"` geometry. The `x` and `y` are a
fraction of the owner's size and the offset is in px, so the cell follows its owner on resize.
Along its face a pill keeps a fixed px distance from the nearer corner. A pill
centred on its face (within 1e-6 px, `portAnchor` in `src/render/drawio-cells.ts`) keeps the centre: fraction 0.5 and an offset of minus half its
length. The geometry is not part of the binding.
The top left corner of a group frame is on the nearest whole pixel of the sheet, so it can be 0.5 px from its place in the SVG. All that
stands in or on the frame keeps its place, so the offset of a pill on such a frame includes the difference. The frame keeps its place in
the SVG, for `x` or for `y`, when the whole pixel would put a child outside it, put it outside the frame around it or bring it into contact
with another body. Its fold icon can then be harder to press.

draw.io keeps the attributes when a user edits the diagram. Its *Edit Data* dialog shows them. An
SVG or PNG export from draw.io keeps them only when it embeds the diagram XML.

The document background is `mxGraphModel/@background`, with `page="0"`: draw.io then paints the
whole canvas in it. No cell is drawn only to be a background. Every colour (the background and each
`…Color` style key) is a `light-dark(<light>,<dark>)` pair. The `auto` theme writes its two modes (a light-only author colour has the same value on both sides). A
fixed theme (`light`, `dark`, `print`, `classic`, and the export of a hand layout) writes one colour on
both sides, because draw.io in a dark UI inverts every colour that is not a pair. draw.io 26.0.0 and
later read the pair. The colours are paint, not part of the binding.

## 2. Ids

Bind to `pg-id`, not to the cell `id`. A copy and paste in draw.io gives the cell a new `id` but
keeps `pg-id`. The cell `id` follows from `pg-id` and is for convenience only.

| Thing | `pg-id` | Cell `id` |
| --- | --- | --- |
| node | the YAML node id: `sw1` | `pg-node~sw1` |
| port | `<owner>:<port>`: `sw1:eth2` or `west:uplink`; `<owner>:<port>#<n>` for the n-th port of one name, n > 1 | `pg-port~sw1~eth2~1` or `pg-port~west~uplink~1` |
| link | see section 2.1 | `pg-link~<link id>` |
| group | the YAML group id: `west`. Every group is bound | `pg-group~west` |
| group title | — (the cell has `pg-of`) | `pg-groupTitle~<group id>` |
| link label | — (the cell has `pg-of`) | `pg-linkLabel~<link id>` |
| duo | the authored duo ID | `pg-duo~<id>` |
| duo title | `pg-of` names the duo | `pg-duoTitle~<id>` |
| node icon | — (the cell has `pg-of`) | `pg-icon~<node>` |

In a cell `id`, the separator is `~`. The export writes a `%` or a `~` inside a part as `%25` or
`%7e`, so two different things cannot get the same cell `id`.

A link with an unnamed group end is one link and one cell. Its `pg-from` or `pg-to` is the group id, and the
edge attaches to the group cell (section 3.4). The export does not expand a group end into member links.

The rows for a group title and a link label give the ids of the separate cells. Look for them when text is drawn separately (section 3.1). A reader must look for them first, because a later export
can write them without a change of the schema version.

### 2.1 Link ids

1. A link with `id:` in the YAML has that id.
2. Any other link has `<from>-><to>`, in YAML direction. An end is:
   - `<node>:<port>` for a named port (`<node>:<port>#<n>` when n > 1),
   - `<group>:<port>` for a named port of a group (`<group>:<port>#<n>` when n > 1),
   - `<node>` for an anonymous port (the YAML end names a node and no port),
   - `<group>` for an unnamed group end.
3. When that id is already used, the link gets `<from>-><to>@<k>`, with the smallest free k from 2.
   Rule 2 goes through the links in YAML order.

An end never contains `>` or `@`, and a YAML id never contains `:`, `>` or `@`. Thus an id from
rule 1 never equals an id from rule 2, and two links with different ends never get the same id.
In the XML file, `>` is written `&gt;`. An XML parser gives it back as `>`.

Examples: `sw1:eth2->srv1:eth0`, `router->isp` (two anonymous ports), `router->isp@2` (a second,
parallel link).

The id does not change when you reorder the links. It changes when an end of the link changes.
Some ids can still move:

- `@k` follows YAML order. When you move a parallel link before another link with the same ends,
  the two links exchange their ids.
- An unqualified occurrence of a repeated name (`node.port` or `group.port`) selects occurrence
  one in v3. Use `#n` to select another declaration. Reordering the links keeps that selection.

Give a link an `id:` when a dashboard must bind to it through such changes.

## 3. Attributes

All attribute values are strings. A reader must parse numbers and booleans.

| Attribute | On | Value |
| --- | --- | --- |
| `pg-schema` | root cell `id="0"` | `1` |
| `pg-kind` | every bound cell | `node`, `port`, `link`, `link-label`, `node-icon`, `group`, `group-title`, `duo` or `duo-title`. The export writes all of them but `group-title` today. A hand layout also writes `bus` (section 7) |
| `pg-id` | node, port, link, group, duo | the id from section 2 |
| `pg-node` | port on a node | the node id |
| `pg-group` | port on a group | the group id |
| `pg-port` | port | the port name. For a network diagram this is the OS interface name, for example `eth2` |
| `pg-from` | link | the `from` end, in the form of section 2.1, rule 2 |
| `pg-to` | link | the `to` end, in the same form |
| `pg-class` | node, port, link, only when the YAML gives it a `class:` | the class tokens of the author, see section 3.2. Optional: it does not change the schema version |
| `pg-run`, `pg-runs` | — | reserved for a link split into runs. The export does not write them: a link is one cell (section 3.3) |
| `pg-side` | port | the face of the owner that holds the port: `top`, `bottom`, `left` or `right`. Every port cell has it: it is the resolved face, and an anonymous port or unnamed group end has no port cell. The geometry of a pill that is off centre on a side face has `y=0` or `y=1` (or `x`) by design, so read the face here, not from the geometry. Optional: it does not change the schema version |
| `pg-of` | link label, node icon, group title, duo title | the `pg-id` of the owner |
| `pg-duo` | both members and their mutual links | the ID of the containing duo (section 3.5) |
| `pg-symbol` | node, only when the node has a class that a legend shows: a declared class that sets [only text](schema-input.md#text-sizes) does not count | the text after `symbol:` in the id of the legend row of the node's class, with `%` and `~` escaped as `%25` and `%7e`. The legend cells of the class have the id `pg-legendRow~symbol:<value>`. A "symbol" is the class variant that a legend lists, not a drawn icon: a node of a class that has no icon cell has the attribute too. When one class is drawn with two icons, the value is `<class>:<icon>`. A symbol ID remains available with a hidden legend. |
| `pg-rules` | root cell `id="0"` | reserved, not written in version 1. It will hold binding rules as one YAML or JSON string, versioned with `pg-schema` |

A link from `pg-from` to `pg-to` has the YAML direction. Use it to select the counter for each
direction, for example the transmit counter of the `pg-from` port.

`pg-from` and `pg-to` are the ends at export time. They do not follow an edit in draw.io: a
reconnect of a link changes the mxCell `source` or `target` only, and `pg-from` and `pg-to` keep
the old ends. A reader that must follow such edits compares them with `source` and `target`.

`pg-from` and `pg-to` name a port cell when the end is a named port of a node or group. An
anonymous port or unnamed group end has no cell of its own. Its link ends on the owner cell.

A link end is pinned to a point of the drawn path. On a named port this is the point where the path
leaves the port box; an outer end (a corrected end, `outerEnds` in the saved layout) is pinned at the
middle of the outer edge of the port cell (0.5 on that edge). For a link that runs inside the group of a group port, that is the edge inside the frame. On an anonymous port or an unnamed group end it is the centre of the dot on the edge of
the node or the group, and the connector paints the dot (`startArrow=oval` or `endArrow=oval`). The
interior waypoints are the corners of the drawn path, and only the corners. draw.io rounds them with `rounded=1` and one
`arcSize` for the link. A link has `rounded=0` when a rounded corner has no room, when the SVG draws no curve on it, and
in the `classic` theme. So a corner can differ from the SVG, but the route and the two ends are the same. `edgeStyle` is
`none` for every link.

The `parent` of a link is the nearest group or duo that holds both ends: an end on a frame is inside it when the other end is inside too.
A link from a node to itself is a child of that node. A link whose line runs outside the frame of its two ends is still a child of that frame,
so its bends move, copy and fold with the frame. When the line or its label runs through a frame beside it, the file has that frame first,
so draw.io paints the link over it. The parent is a cell further out only when such links of two or more frames need opposite orders, and the
layer when no group or duo holds both ends. The taps of a mesh bus follow the same rule.
The waypoints are relative to the origin of that parent. To get sheet coordinates, add the positions of all parents.

### 3.1 Labels

A link label is in one of two places:

- the `label` attribute of the link `<object>` itself, or
- a separate cell with `pg-kind="link-label"` and `pg-of="<link id>"`.

To find the label of a link, look for a `link-label` cell with its `pg-of` first. If there is no
such cell, use the `label` of the link object. Horizontal labels stay on the link object. A rotated label is
an editable child vertex named `pg-linkLabel~<link id>`. The edge retains its binding and
metadata and has an empty label. The child carries the rotation, background and text. A label that the
layout gave no place has `label=""`, and its text is in the `tooltip` of the link (section 4).

The `mxGeometry` of a label has its place along the line in `x` (-1 to 1) and its distance from the line in `y`, in px at right angles
to the run, positive on the left of the way from the source to the target. The `offset` holds only what these two cannot say, and minus
half the size of a child. A label has `labelAutoRotate=1` when its text lies along its run in the drawing: each turned label, and level text
on a run that is level within 0.01 degree. draw.io turns it with its link. Level text beside a vertical or slanted run has no such key and
keeps its angle. No label has the key when a run of another angle is as near to its middle as the nearest run, within 0.001 px: draw.io could
take either angle. `rotation` on a child is the angle of the drawing, for versions of draw.io that do not know the key.
draw.io can turn a text over on an exactly vertical run, by float noise at a zoom. So under a turned label the upper end of a vertical run
stands 0.0001 px to the right of the lower one: `exitDx` or `entryDx` moves the end, or a waypoint moves. `exitX` and `entryX` do not change.

The labels are plain text: the style has `html=0`, and a label of more than one line has its
lines one newline (`&#10;`) apart. The export does not set `placeholders`, so draw.io
shows a `%name%` in a label as it is.

A group title has two forms: the `label` of the group `<object>` itself, or a separate text cell, a
child of the group, with `pg-kind="group-title"` and `pg-of="<group id>"`. To find the title of a
group, look for a `group-title` cell with its `pg-of` first. If there is none, use the `label` of the
group object. The export writes only the first form today; an earlier export gave a title that a link crosses the separate
cell. A link that crosses a title paints over the text: SVG and PNG have a halo there, draw.io has none.
The label is the drawn title: the group label or the group ID when the label is omitted.

A summary box that a consumer draws is an ordinary node. Its `pg-class` carries its class.

The `label` on a node is its authored name, falling back to the ID only when omitted. It includes authored breaks and the breaks that replaced spaces during measurement. Duplicate names need no suffix. A description goes into a separate unbound `pg-nodeDescription~<node>` text cell inside its node.

### 3.2 Classes

`pg-class` holds the `class:` of a node, a port or a link, as the author wrote it in the YAML:

- The value is a list of tokens with one space between them, in the written order. Each token is there once.
- A token that starts with `pg-` is not written. The export keeps that prefix for its own classes.
- A thing with no `class:`, or with no token left, has no `pg-class`. The attribute is never empty.
- The export adds no token: a link family (`routed`, `overlay`) is not in the value.

A reader selects cells by one token, not by the full value: `pg-class="downlink up"` is in the set
"all `downlink` ports" and in the set "all `up` ports".

```xml
<object id="pg-port~sw1~eth2~1" label="eth2" pg-kind="port" pg-id="sw1:eth2"
        pg-node="sw1" pg-port="eth2" pg-class="downlink up" ifname="eth2">…</object>
<object id="pg-link~sw1:eth3-&gt;cam1:eth0" label="" pg-kind="link" pg-id="sw1:eth3-&gt;cam1:eth0"
        pg-from="sw1:eth3" pg-to="cam1:eth0" pg-class="poe">…</object>
```

`pg-class` and `pg-symbol` are two attributes with two meanings. `pg-class` is what the author
wrote, on all three kinds. `pg-symbol` is on a node only and names the legend row that the node
shares, so two nodes with `pg-class="router"` and `pg-class="router extra"` can have one
`pg-symbol`. Use `pg-class` to select cells and `pg-symbol` to find the legend cells.

### 3.3 A link split into runs

The export writes one cell for one link, and its path is one connected line. `pg-run`, `pg-runs` and
the cell id `pg-link~<link id>~<i>` are reserved for a path with a break. A reader that binds a link
must collect the cells by `pg-id` and give all of them one state. In an earlier export the runs
use indices from zero and each `pg-runs` gives the total. The first run binds the source, the last run
binds the target and the ends at the breaks are points.

### 3.4 Shared ports, anonymous ports and group ends

Two or more links can end on one named port, including from both sides of a group frame. Each link
is one connector with its own `pg-id` and attaches to the port cell.

Every named port cell is a child of its owner cell, including idle ports. Exactly one owner
attribute is present. Resolve `pg-node` to a node's `pg-id` or `pg-group` to a group's `pg-id`.
Readers that expect `pg-node` on every named port must add support for `pg-group` in schema 1.

A link that ends on an anonymous port attaches to the node cell. A link with an unnamed group
end attaches to the group cell. The connector paints the dot of that end, so no cell stands for the end.
A node cell has a connection point (`points`) at each place where a link attaches to it, so a moved end can snap back. A port cell of a
node has one in the middle of its outer edge, and a port cell of a group has one on the outer edge and one on the inner edge. The file also
turns on the hover arrows of draw.io (`arrows="1"`), which start a new link. A group cell has no connection point (`points=[]`).
The link keeps its YAML direction, `pg-id`, `pg-from`, `pg-to`, class, metadata and label.

A dot that no link ends on is a locked mark, a child of its owner, with the id
`pg-mark~<owner>~<terminal>` and no binding.

### 3.5 A duo

A pair inside the same parent gets a dashed `duo` container carrying its ID and metadata. Its named title is a child with `pg-kind="duo-title"` and `pg-of` set to the duo ID. A person can edit its text; a drag of it moves the duo. Both member nodes are children of the frame. The members and every link between them carry `pg-duo`. Links to other devices, self-links and the frame itself do not: the frame has the duo ID in `pg-id`.

Pairs across different parents keep the original nesting. For an absent frame, `autoDrawioDiagnostics` reports `DRAWIO_DUO_DROPPED` and the affected IDs.

## 4. Author metadata

The YAML `meta:` map on a group, on a node, on a port (map form) and on a link becomes attributes of that
cell. The root `meta:` becomes attributes of the root cell (`id="0"`).

```yaml
meta: { datasource: victoriametrics }
groups:
  core: { tier: 0, meta: { map: core-site } }
nodes:
  sw1:
    group: core
    meta: { job: node-sw1, instance: sw1 }
    ports:
      - { name: eth2, meta: { ifname: eth2 } }
links:
  - from: sw1.eth2
    to: srv1.eth0
    id: sw1-uplink
    meta: { capacity: 1e9 }
```

Rules:

- A value is a string, a finite number or a boolean. The export writes it as a string. A number
  uses the JavaScript form: `1e9` becomes `1000000000`. A tab, a newline or a carriage return in a
  string is written as a character reference (`&#9;`, `&#10;`, `&#13;`), so a parser keeps it.
- A key starts with a letter or an underscore. It contains letters, digits, underscores or
  hyphens. The key goes into the attribute name with no prefix and no change.
- These keys are reserved, in any case: `id`, `label`, `placeholders`, all keys that start with
  `pg-`, and all keys that start with `xml`. The parser refuses them. The export refuses them also,
  and a value of another type, for a document that did not come from the parser.
- The `pg-` attributes come first. The meta attributes come after them, in sorted key order.
- Both exports also write `tags`, which the *Tags* dialog of draw.io lists, selects and hides. On a node or a link it is
  the value of `pg-class`. A link with no `pg-class` has `tags="default"`, whatever its legend row is. A node with no
  `pg-class` has none. An author's `tags` key, in any letter case, replaces it, but draw.io reads only the lower-case `tags`. Read the class from `pg-class`: a person can change the tags.
- `tooltip` and `link` are not reserved. draw.io shows `tooltip` when the pointer is on the cell
  and makes the cell a hyperlink with `link`. Use an HTTP, HTTPS, mailto or `#fragment` destination without whitespace or control characters.
- The export also writes generated text into `tooltip`, as the SVG writes it in `<title>`: the
  text of a link label that has no place (on the link), the caption of a dot that a link ends on (on
  the link), and the text of a mesh bus (on every piece of the bus; these pieces carry
  `tooltip` and no `pg-` attribute). draw.io shows `tooltip` as HTML: the generated text has `&`, `<`
  and `>` escaped, and author tooltips keep only attribute-free `b`, `strong`, `i`, `em`, `u` and `br` tags.
  The same author escaping applies to metadata keys beginning with `tooltip_`, case-insensitively.
  After XML decoding, these values still contain HTML escapes. Other markup and entities are displayed as text. When a
  cell also has an author `meta.tooltip`, the author text comes first, then a new line, then the
  generated text. A reader that binds by `pg-kind` ignores a
  cell with no `pg-kind`.
- Every group is a bound cell (`pg-kind="group"`, `pg-id` = the group id), with its `meta:` keys when it has any. This
  holds for a top group and for a child group. A reader can use the meta to lead a frame to its own map.
  The cell of a group holds the nodes and the child groups inside it.
- No cell inherits the root `meta:`. A reader can use it as a default for every cell.

Common keys for a network diagram: `host`, `job`, `instance`, `ifname`, `device`, `capacity`
(the link limit in bit/s), `kind`. portograph does not read them.

### 4.1 Where to write the identity of a counter

A counter belongs to an interface of a host. Write each part of its identity one time, on the
thing that owns it:

| Write on | What | Example keys |
| --- | --- | --- |
| root `meta:` | a value that is the same for the full sheet | `datasource`, `site` |
| group `meta:` | a property of the frame, for example the map it leads to | `map`, `site` |
| node `meta:` | the identity of the host | `job`, `instance`, `host` |
| port `meta:` | the identity of the interface on that host | `device`, `ifname` |
| link `meta:` | a property of the link itself, and the exceptions below | `capacity`, `bind` |

A link between named ports needs no copy of the identity. Its `pg-from` and `pg-to` name the two
ports, and each port names its owner with `pg-node` or `pg-group`. A reader gets the identity from
the port and owner at the relevant end. A copy on the link can become different from the first.

Write the identity on the link only when the ends do not give it:

- the counter is on an interface that is not a drawn port, for example a VLAN interface or a tunnel,
- the link ends on an anonymous port, which has no cell and no meta (the node meta still applies),
- one port has two or more links and each link has its own counter.

When `pg-port` is the OS interface name, the port needs no `device` or `ifname`. Write one only
where the name is different.

No cell inherits a value in the file. A reader does the lookup, and this order is recommended:
the cell itself, then for a port its owner, then the root cell. A reader states its own rule for the
end of a link that it reads.

```yaml
meta: { datasource: victoriametrics }
nodes:
  sw1:
    group: core
    meta: { job: node, instance: "sw1:9100" }
    ports:
      - eth2                                        # the device is the port name
      - { name: uplink, meta: { device: bond0 } }   # the device has another name
  srv1:
    group: servers
    ports: [eth0]                                   # no counters here
links:
  - [sw1.eth2, srv1.eth0]                           # the reader takes job, instance and eth2 from the sw1 end
  - from: sw1.uplink
    to: srv1
    meta: { device: bond0.20 }                      # an exception: the counter is on a VLAN interface
```

## 5. Not in version 1

These cells have no binding attributes:

- the strip, the bars and the taps of a mesh bus (`pg-bus~<bus>`, `pg-bus~<bus>~<i>`,
  `pg-busStub~<tap>`). A mesh bus member link has no link cell. Its `class:` forms the bus and is not
  written. Its `meta:` is dropped from the file, and `autoDrawioDiagnostics` reports
  this: when a member has a `meta:`, it gives the warning `DRAWIO_BUS_MEMBER_DROPPED` once, with the ids of those links. Put binding meta on the member ports. One tap stands for all the member links of its node, so no
  bus cell is one link. A named port of a member has its cell and its meta, and the tap of that node starts on it.
  The `tooltip` of each piece gives the caption of the bus and one line for each member: its link id and its two ends.
  The id of a bus comes from its place in `links`, which can change when you reorder the links,
- marks (section 3.4), node descriptions and the sheet title (`pg-title`),
- with `--icons cisco19`, the tile behind a cloud icon (`pg-iconTile~<node>`). The cloud on it is the `node-icon` cell,
- the layer (`pg-layer~diagram`).

A visible automatic legend is the group `pg-legend`: a drag of any part of it moves all of it. Each label uses `pg-legendRow~<key>` with a child `pg-legendSwatch~<key>`. The key starts with `symbol:`, `port:` or `line:`. With `--icons cisco19`, the row of a cloud icon also has a `pg-legendTile~<key>` behind the cloud. These cells have no `pg-kind`. Omit the legend with `--no-legend`.

A decoration (a mark, a piece of a bus) is locked to its owner: no move, edit or connect on its own, and no resize of a mark. A drag
of a piece moves the bus. When a person drags a handle of the bus, the lengths of its pieces change with it, and each tap keeps its place on the bus. A resize
that leaves the children as they are, for example with Alt, can separate the pieces.
A node description and a node icon do not move, resize or take a connector on their own, and a person can edit their text and
colour. A drag that draw.io takes as a move, on one of them or on a mark, moves the node. Near a connection point of the
node, for example on a mark at its edge, a drag can start a new link instead. A reader can ignore a decoration with no
`pg-kind`.

A person can fold a group frame. draw.io draws the fold icon 9 px wide at 100 % and scales it with the zoom, but the area that takes a click
is never smaller than 12 px on the screen. This area can cover the title or a port near the top left corner of the frame: at a low
zoom on many sheets, and also at 100 % on a sheet such as `group-port-binding`.

Known difference: draw.io draws plain text at its own line pitch, `round(size × 1.2)`, and has no
style to change it. When the measured pitch of a multi-line label differs,
its further lines can sit about 1 px a line off the SVG.
A node name, or a port label with an authored size (`classes`), has the middle of its lines at the middle of the SVG
lines. One line is at most 0.5 px off. In a label of `n` lines, a line is at most
`0.5 px + (n - 1) / 2 × (measured pitch - draw.io pitch)` off. The pitch of draw.io can be up to 2 px smaller, so two
lines can touch in draw.io, for example `g` above `Ù`. They do not touch in the SVG.
The geometry of a node has an `<mxPoint as="offset"/>` when its name is not empty and has a size other than the default
11 px (a drawing saved before `contentStyle` has none). It moves the text only, by less than 1 px, not the node.

### 5.1 An export without the topology

The library call `renderAutoDrawio(drawing, theme, document)` gets the topology as its third argument.
`autoLayout` and `restoreAutoLayout` also record the topology of each drawing they return
(`bindDrawing`), so the call with two arguments writes the same file. The CLI uses the first form.

With a normalized `InputDocument`, the exporter measures group ports again and checks the content,
ends, frame directions and measured line flags of their links. With a binding-only `BindingDocument`,
it checks identities and any labels or classes that the document states. Both forms allow updates to
metadata and CSS.
A mismatch concerning a group port raises `GROUP_PORT_DRAWING_MISMATCH`.

A drawing with no topology (for example a copy from JSON, with no third argument) still gives a
schema 1 file with the same `pg-kind`, `pg-id`, `pg-from`, `pg-to`, `pg-class`, `pg-side` and
`pg-symbol` on every cell. Four things are different:

- no cell has `meta:` attributes,
- the author stylesheet is unavailable,
- an authored link id that has the form of a derived engine id is read as a derived id,
- the declared classes are unknown, so a class that sets only text names its own legend row and
  `pg-symbol`. The PNG of such a copy keeps those rows too, unless the caller supplies the document.

## 6. Versioning

- `pg-schema` on the root cell gives the version.
- A new attribute or a new `pg-kind` value does not change the version. A reader must ignore an
  attribute or a kind that it does not know.
- A change to an id format or to the meaning of an attribute increments the version. The cell ids of a
  hand layout (section 7) are not part of the binding.
- Named ports on groups use the same schema 1 identity format as named ports on nodes.
- `pg-rules` is reserved for binding rules on the root cell. The export does not write it yet, and
  `meta:` cannot set it, because all `pg-` keys are reserved. A reader must ignore it until a later
  version defines its content.

## 7. A hand layout

`portograph render <input.yaml> --layout <layout.yaml> -o <out.drawio>` writes a file with the same
binding. A reader that keys on `pg-kind` and `pg-id` finds the same object in either file, with the
same `pg-*` keys and the same `meta:` attributes (section 4). A link has the same `pg-id`, `pg-from`
and `pg-to`. One module decides these values for both writers (`src/drawio-binding.ts`).

What is different:

- The file has `<mxfile host="app.diagrams.net">` and `<diagram id="pg:diagram">`.
- The cell ids are different. The root cell is `pg:root` and the layer is `pg:sheet`. A node or a
  group has its YAML id, a port has `pg:port:<owner>.<port>#<n>`, a link has the link id of the engine
  (`<from>~<to>`, `@<n>` for a parallel link, or the YAML `id:`), a separate link label has
  `pg:label:<link>`, a node icon has `pg:icon:<node>`, a node description has `pg:description:<node>` and the sheet title is
  `pg:title`. `import-drawio` matches the cells by these ids.
  Bind to `pg-id`, never to the cell `id` (section 2).
- The root is a `UserObject` with `pg-schema` and the root `meta:`. When the layout passes its check,
  it also carries `pg-form`, `pg-layout`, `pg-node-whitespace` and `pg-legend` for `import-drawio`.
- `pg-side` is the face that the drawing gives the port, so it can differ between the two files of one input: in
  `goldens/synthetic/drawio-hand-layout-binds-like-auto.yaml`, `router:eth0` is on the `bottom` face with the hand
  layout and on the `left` face in the automatic drawing. A reader that needs the face reads it from the file it binds.
- A group port is a child of its group. A wire attaches to the port cell of a node port or a group port, where the checked line leaves the box for the last time. A corner under the box is not in the connector.
  Any other end attaches to the node or the group. The connector paints the dot of a node end, in its own colour. A bare group end has no dot.
- For a port on a frame, `import-drawio` checks `pg-group` against the input and requires `pg-node` to be absent.
  The parent cell supplies a coordinate origin. A different parent gives a `parent` report. A missing, conflicting
  or changed owner attribute gives a `data` report and the import ignores that drag.
  The importer reads the edited side from the centre of the box on the frame. The exported `pg-side` can be stale.
  A frame uses `recursiveResize=0`, and a port keeps its fraction of the frame and its offset: the fraction is the nearest corner of its side, or the
  middle for a centred port, and the offset is a fixed distance from there in px. When a person changes only the
  size of the frame, the port follows its carried side on the next render.
  It compares `source` and `target` with the original cell ids to detect a reconnection, including a change
  between two occurrences of one name. The input keeps the link ends and decides which end leaves inward.
  The importer reports a reconnection and requests `auto` for that original link.
- A group title is the `label` of the group object. There is no `group-title` cell.
- A link label is the `label` of the link object, or a separate `link-label` cell with `pg-of` for a
  rotated label. It stands on its line, so `y` is 0, and `labelAutoRotate` and `exitDx` follow section 3.1. In a link with square corners, draw.io
  places the corners itself: a turned label on a run straight down between two corners reads from the top to the bottom there, and from the
  bottom to the top in SVG and PNG. The writer adds no generated `tooltip` to a link.
- A link has sharp corners, as in its SVG. `edgeStyle` is `orthogonalEdgeStyle` for a line with square corners only, and
  `none` for a line with no corner or with a slanted run.
- A group frame has its place in the SVG, also when that is not a whole pixel (section 1).
- A duo has no frame and no `duo` cell, and no cell has `pg-duo`.
- The legend is one cell `pg:legend`. A row in it is `pg:legend:<key>:label`, and holds `pg:legend:<key>:swatch` and
  `pg:legend:<key>:icon`.
  `pg-symbol` on a node has the same value as in section 3, but it does not name these cells.
- The binding predates group ports. On a sheet with group ports, deleted binding attributes are always data edits.
  On other sheets `import-drawio` reads a file as an export from before the binding when its root has no `pg-schema` and no cell is
  still bound. A cell is still bound when the reference export has a cell with the same id, the same bound `pg-kind`
  and the same owner key (`pg-id`, or `pg-of` for a link label or a node icon). A file with such a cell is read as new,
  and the missing `pg-schema` is a `data` report on the root.
- When the root has no `pg-schema` and a cell whose id the reference export also has carries a bound `pg-kind`, the
  import gives one `origin pg:root` report, whichever way it reads the file. A new cell with a bound `pg-kind` gives
  only its `added` report. The file can be an old export or a new file with deleted binding data, so the comparison
  can report false edits and can miss real ones.
- The cells of a mesh bus are outside this contract: one `UserObject` with the id of the bus and `pg-kind="bus"`, with a `links`
  list, the pieces of its trunk in it (`pg:bus:<bus>:trunk:<i>`), its caption in it (`pg:bus:<bus>:caption`), and the taps
  (`pg:bus:<bus>:tap:<node>`). Each trunk piece and the caption have the same generated `tooltip`.
  A reader must not depend on them. The member links of a bus have no link cell, as in section 5.
