# Layout file

The layout file holds the answer for one input file. It gives the cell of each node, an optional rectangle for a group, and the coarse route of each link.
A model or a person writes it. Code calculates track sizes, assigns lanes and makes the geometry.

The input file is described in `docs/schema-input.md`. Terms are from `GLOSSARY.md`.

## Example

```yaml
layout: 1
nodes:
  rtr: 1 1
  x1: 1 2
  sw1: 2 1-2
groups:
  site: 1-3 1-3
links:
  ses-01: E W
  rtr~x1: E W
  rtr~sw1: S N1
  x1~sw1: E E
```

Complete examples: `docs/examples/layout/`.

| File | Sheet | Size |
|---|---|---|
| `policy-f-orf.layout.yaml` | `goldens/bgplab/policy-f-orf.yaml` | 2 nodes, 2 parallel links |
| `hybrid-platform.layout.yaml` | `goldens/real/hybrid-platform.yaml` | 20 nodes, 33 links, no `via` |
| `ntp.partial.layout.yaml` | `goldens/real/ntp.yaml` | 106 nodes, 32 of 312 links |

Paths start at the repository root. Run `portograph migrate source.yaml -o input.yaml` before using a v2 map with a hand layout.

## Root fields

| Field | Type | Meaning |
|---|---|---|
| `layout` | Integer, required | Must be `1`. |
| `nodes` | Map, required | The cell of each node. Each node of the input file must have one entry. |
| `groups` | Map | A rectangle for a group. Omit a group to get the default frame. |
| `ports` | Map | The side and order of each declared port. Required for each node or group that declares ports. See [Ports](#ports). |
| `buses` | Map | Sets of links that are drawn as one trunk with taps. See [Buses](#buses). |
| `links` | Map, required | The coarse route of each link. Each link of the input file must have one entry, except a member link of a bus. |

The file has no other fields. The parser rejects an unknown field.
The file does not name its input file. The CLI gets both files. A variant file has the name `<sheet>.<variant>.layout.yaml`.

## Grid

The sheet has one global grid. Nested groups do not have their own grids.

- Rows and columns are numbered from 1. Row 1 is at the top. Column 1 is at the left.
- The number of rows is the highest row that a node or group uses. The same applies to columns.
- Code calculates the size of each track from its content. An **empty track** (a row or column with no node cell; a cell of a span counts) has a fixed size: one unit of space, 64 px by default (the height of a node with an icon and one label line). Its channels stay. This is the way to add space: one empty row between two node rows adds one unit and one channel, two empty rows add two units and two channels. Use it to make direct links steeper, to give a group title or links more room. A span or a group label can make an empty track larger. The format has no size field for a track.
- A track that only spans cover is **not** empty: it starts at 0 px and gets only its share of the needs over it (a span wider than its other tracks, a group title wider than its frame). For example, an empty column inside a one-leaf frame, under a spine span, gets its share of the frame title width, about 11 px. This keeps a column that only centres a span narrow. Making such a track an empty unit would widen 5 of the 38 corpus sheets by up to 370 px and add label collisions to 2. To keep space under a span, put the span so that it does not cover the column, or keep the space in a row.
- The content of a track is its single-cell nodes, the spans that cover it, and the labels of the groups that cover it. A track without a single-cell node can still grow for a span or a group label.
- The highest track number is 1000. The grid has at most 1000 rows and 1000 columns.

### Cell syntax

A cell is one string: `<rows> <cols>`. Each part is a number `n` or a range `a-b` (both ends included, `a` < `b`).

| Value | Meaning |
|---|---|
| `3 2` | Row 3, column 2. |
| `3 2-4` | Row 3, columns 2 to 4. The node is centred above columns 2 to 4. |
| `2-3 1` | Rows 2 to 3, column 1. |

YAML reads `3 2-4` as a string. Do not quote it.
A range gives the end track, not a count. `2-4` is three tracks.

## Nodes

```yaml
nodes:
  spine1: 4 1-2
  leaf1: 5 1
```

- Each node of the input file has one entry. A missing node is an error. An unknown node is an error.
- Two nodes cannot use the same cell.
- Code centres the node in its cell or span. Code gives the node its size from the content (icon, label, ports). A span does not make the node larger.
- Append the word `fill` to make the node box fill its span: `leaf1c: 5 1-2 fill`. On each axis where the node spans more than one track, the box goes from the start of its first track to the end of its last track. On an axis with one track, the box keeps its content size. `fill` on a node without a span changes nothing, and the canonical writer drops it. Use it for a node that many links of one row or column enter, for example an L2 leaf below two L3 leafs. The ports on a filled side get more room, and a direct link or a one-segment link to a filled side becomes straight when its other end is inside the side (fill projection, see Point places in [Channel router](#channel-router)). This applies only to a side along the spanned axis: `N` and `S` of a span over columns, `E` and `W` of a span over rows.
- **Size words.** Append `height=<node>` or `width=<node>` (after `fill`, when it is there) to put the node in one size set with another node: `edge-sw: 2 6 height=core-sw`. Each node of a size set gets the largest content height (or width) of the set. The sets join: `a: 1 1 height=b` and `c: 1 3 height=b` make one set of `a`, `b` and `c`; the order of the entries has no effect. The box stays centred in its cell or span, and the track grows for it, as for a larger label. Each word comes at most one time in an entry. It is an error (`node-size`) when the word names the node itself or a node that is not in the layout file, and when a node of the set has `fill` over more than one track of that axis: `fill` then gives its size from the span, so the set has no one size (give the nodes the same span with `fill`, or remove one of the words). Without a size word, no node size changes.
- Use a span only to centre a node above or beside several tracks. A span blocks the channels inside it (see [Channels](#channels)). Use the smallest span that gives the centre you want.

## Groups

A group is a rectangle of cells. Nesting in the input file (`parent`) must agree with the rectangles.

- **Default frame**: a group that is not in `groups` gets the smallest rectangle that holds all its member nodes and member groups.
- **Title anchor**: `site: bottom right` keeps the default frame and places its title at the bottom right. Use `<vertical> <horizontal>`: `top` or `bottom`, then `left`, `centre` or `right`. The default is `top left`. Spell `centre` with `-re`; no abbreviations or aliases are accepted.
- **Rectangle and title anchor**: `site: 1-3 1-4 bottom centre` gives both. The rectangle comes first. A rectangle alone keeps the default title anchor. An anchor alone does not create a frame for an empty group.
- **Explicit rectangle**: `site: 1-3 1-3` uses the cell syntax. It must hold all members. Use it to make a group larger than its members, for example to align it with a neighbour or to keep empty space for links.
- **Edge words**: `core: 1 1-9 W=west E=west` puts the `W` frame line of `core` and the `W` frame line of `west` at one line, and the same for `E`. The edge words come last, after the rectangle and the title anchor: `N=<group>`, `E=<group>`, `S=<group>`, `W=<group>`, each side at most one time. See [Edge sets](#edge-sets).
- A group that has no members and no rectangle is skipped with a warning. A link that ends at this group is an error. An empty group that declares ports needs an explicit rectangle, even when its ports are idle.
- A default frame is calculated from the inside out: a member group adds its own frame (default or explicit) to the frame of its parent.

Rules for rectangles (default or explicit):

1. A node that has a cell inside the rectangle of group G must be a member of G or of a group nested in G. A span that is only partly inside also counts.
2. Two groups that are not nested in each other must have rectangles that do not share a cell.
3. A child rectangle must be inside its parent rectangle. They can share an edge.

The frame line of a group is in the channel at the edge of its rectangle. When a parent and a child share an edge, code puts both frame lines in that channel, with padding between them.
Code also reserves space for the group label inside the frame: above its top row for a `top` title, or below its bottom row for a `bottom` title. The title is inset from the chosen edge and aligned left, centre, or right within the frame. A title anchor changes neither the rectangle nor any node cell.
When several frame lines are on the same side of a channel, the innermost group is nearest to the track.

### Edge sets

A frame line is in the channel at the edge of its rectangle, at a level (its slot): a frame with a nested frame at that edge is one padding step further out. So two neighbour frames over the same tracks can have different sizes. An edge word asks for one line:

- The groups of an edge set on side `X` all have their `X` line in one channel. Each of them takes the highest slot of the set, so all their lines are at the outer line of the set. A parent of a raised group is still one step outside its child. The sets join as size sets do, and the order of the entries has no effect.
- One width is two words (`W=` and `E=`), one height is `N=` and `S=`. One word for one edge also lets a block of two frames line up with one tall frame: `core: N=east` and `dist: S=east` (campus-west-east-zones).
- An edge word changes no rectangle, no cell and no title anchor. It moves no frame line to another channel.
- Errors (`group-edge`): a word that names the group itself, a group that is not drawn, or an unknown group; two groups of a set whose lines are in different channels (the message names the channels); two groups of a set that are nested in each other (a parent line is always outside its child); sets that cannot hold, because a group would be outside and inside one line.

Rejected: a height or a width of a frame in pixels (the file holds cells), and an implicit rule that makes neighbour frames equal (it would change existing pictures).

Canonical output omits `top left`. It keeps a non-default anchor even when the rectangle equals the default frame, for example `site: bottom right`. If both the rectangle and anchor are defaults, the whole entry is omitted.

A title anchor does not move or avoid a link. A link through the title remains a label collision, including when the title is at the bottom. Rendering writes the picture and warns with both IDs. Choose another anchor or change the coarse route to correct it.

## Channels

A channel is the gutter between two adjacent tracks. It goes across the full sheet.

| Name | Position |
|---|---|
| `h0` | Above row 1 (top edge of the sheet). |
| `h<n>` | Below row `n`. `h<R>` is the bottom edge, where `R` is the last row. |
| `v0` | Left of column 1 (left edge of the sheet). |
| `v<n>` | Right of column `n`. `v<C>` is the right edge, where `C` is the last column. |

`h` channels are horizontal. `v` channels are vertical. Two channels of different letters cross at one point.

**Adjacent channel**: each side of a node or group has one adjacent channel.
For a node or group with rows `r1-r2` and columns `c1-c2`:

| Side | Adjacent channel |
|---|---|
| `N` | `h<r1-1>` |
| `S` | `h<r2>` |
| `W` | `v<c1-1>` |
| `E` | `v<c2>` |

**Blocked channel**: a span crosses the channels inside it. A node at `8 1-4` blocks `v1`, `v2` and `v3` in row 8. A link segment cannot go through a blocked part of a channel. This is an error.

**Lanes and frames**: code assigns one lane to each link segment in a channel. The model does not write lanes.
A frame line divides a channel band into levels. The level of a segment follows from the file. Code uses this rule and no other:

- A link end is *in* group G when its node is a member of G or of a group nested in G. A group end is in G when the group is G or is nested in G.
- A segment in channel `c` is *inside* G when G has a frame line in `c`, both ends of the link are in G, and the segment stays in the span of G along `c`. The span of G along `c` goes from the channel at one edge of G to the channel at the other edge, both included (half-track units from `2(start-1)` to `2·end`).
- When the segment is inside one or more groups, it goes in the level just inside the frame line of the innermost of them (the line nearest to the track). Otherwise it goes in the middle level, outside all frame lines in `c`.
- The rule has no conflicts: groups whose frame lines overlap the span of the segment are nested in each other, so one innermost group always exists.
- A route crosses a frame line wherever it must: at a stub, a turn, a jump, or where a segment goes past the end of the span of G. A crossing is not an error.

Example: `a` (row 2, column 1) and `b` (row 2, column 3) are in group `g` (`2 1-3`). The route `a~b: W E h0` is `v0 h0 v3`. The `v0` segment goes from row 2 up to `h0`, past the top of `g`, so it is in the middle level, outside the frame of `g`. The same applies to `v3`. The link leaves `g` and comes back. To keep a link inside a frame, write a route that stays in the span of the group.

## Links

```yaml
links:
  ses-01: E W
  rtr~x1: E W
  loc1ntp001~loc5ntp001: E N v4
  loc4rlb001~na-outlet1: S N v3
  backup~db: auto
```

### Link key

The key is the link id.

- If the input link has an `id`, use it.
- If not, the derived id is `<from>~<to>`. Write each end as in the input file, in its short form: `r1`, `r1.eth`, `r1.eth#2`, or a group id. Omit `#1`.
- Keep the input order of the two ends. The key `x1~rtr` does not match the link `[rtr, x1]`. The parser gives an error and names the correct key.
- If two links without an `id` have the same derived id, add `@<n>` to the second and later links, in input order: `rtr~x1`, `rtr~x1@2`.

IDs cannot contain `~`, `@`, `.` or `#`, so a derived id has one meaning.

### Link value

The value is one string: `<from side> <to side> [<channel> ...]`, `<from side> <to side> direct`, `<from side> <to side> inline`, `<from side> <to side> corner`, or the word `auto`. Each may have one trailing label fraction, for example `S N direct @0.3`.

| Value | Meaning |
|---|---|
| `S N` | Leave the `from` node on its S side. Enter the `to` node on its N side. Use the default route. |
| `E N v4` | Leave on E, enter on N, go through `v4` on the way. |
| `S N2 v3` | As above, through `v3`. The `to` end is at position 2 on its N side. |
| `S N direct` | Leave on S, enter on N, with one straight line from port point to port point. See [Direct link](#direct-link). |
| `W N corner` | Leave on W, enter on N, with one corner and no channels. See [Corner link](#corner-link). |
| `S N inline` | A direct link whose two ends are in line: one straight line across the sides. See [Inline link](#inline-link). |
| `auto` | The fallback router (libavoid) chooses a route. Declared ports keep the sides and slots in the port lists. |

Each link of the input file must have one entry. A missing link is an error. Use `auto` to give a link to the fallback router.

### Link label position

Append `@fraction` to a link value, for example `S N direct @0.3`, `E W v2 @0.7`, or `auto @0.4`. The fraction is a decimal from 0 to 1, measured from the source toward the target. It is the final token. The default is `@0.5`, which canonical output omits. Accepted decimals include `.3`, `0.30`, `1.0` and `1`. Code rounds to three decimal places and writes one decimal form without trailing zeros: `0.3`, `1`. For example, `@0.00000001` becomes `@0`, and `@0.3333333333333333` becomes `@0.333`. Scientific notation is not accepted. Write a space before `@fraction`. A link without label text may keep a fraction for later use.

For a direct link, the fraction is along its straight line. For a channel, corner or auto link, it is along its longest segment; the first segment wins a length tie. For a link on a group port, the default `@0.5` uses the longest visible segment after clipping both ends at the port boxes. Other fractions use the stored route, including the hidden leads. Zero and one put the label centre at that segment's ends; a collision there remains a defect. A facing straight route reserves more gap when an authored fraction needs it. Labels on detours can still collide.

Link labels follow the longest segment. Diagonal text reads left to right and vertical text reads bottom to top regardless of the direction of the link. Direct links use a narrow glyph halo. Channel, corner and auto links turn the background with the text. The collision check uses the actual rotated rectangle, including 4 px horizontal and 2 px vertical padding around the measured text. It does not use the larger enclosing rectangle. Border contact is allowed; positive overlap or a segment entering the rectangle is a collision, with only a `0.0000001` px numerical tolerance. A small visible overlap is still a defect; there is no percentage exemption. Code does not choose a label position. Link-end dots are also obstacles, including the label’s own end dots. Change `@fraction` to correct a collision.

### Direct link

`<from side> <to side> direct` draws the link as one straight line from the `from` port point to the `to` port point. The line can be diagonal.

- The sides stay: the points are on the given sides, and they count in `k` and in the port order like other points. A position number is permitted: `S2 N direct`.
- The link has no channels and no lanes. `direct` is the last route word (before an optional `@fraction`); a channel name with `direct` is a syntax error. The full route is empty, so the parser has no channel check for it.
- Channel sizes do not count direct links. A direct line crosses channels, lanes, other links and frame lines where it goes. A crossing is not an error.
- A direct line that goes through the box of a node is an error (`direct-through-node`) that names the link and the node. The router checks it on the pixels, because the line is not in cell space. This includes the nodes at its own ends: a line that goes back through its own node is also an error.
- Use it for a dense mesh between two adjacent rows or columns (spine and leaf, firewall and spine). For other links, a coarse route is easier to read.

### Inline link

`<from side> <to side> inline` is a direct link (see [Direct link](#direct-link)) whose two ends are in line: the line is perpendicular to both sides. Use it between two bars (two `fill` nodes): no projection moves a point on a filled side to another filled side, so `direct` gives a diagonal there.

- `inline` is the last route word (before an optional `@fraction`), in place of `direct`. A channel name with it is a syntax error.
- The layout check (`link-inline`): both ends are node ends; the sides are opposite (`S N`, `N S`, `E W`, `W E`); the `from` side faces the `to` end (for `S N`, the `to` end is fully below); and the two spans share a track along the sides (a column for `S N`).
- The places, by one rule: one end keeps its place, the other end moves into line with it. An end on a slot of a port list, or an end that `align` places, keeps its place. Else the end on the shorter box side keeps its even place, and the end on the longer side moves; on a tie, the `to` end moves. When both ends keep their places, they must already be in line.
- After this step, no fill projection, jog removal or stub shift moves the two ends. The other points of the sides keep their moves; a move that would come too near an inline end goes back, as in each projection.
- The router (`link-inline`): the moved place must be on the box side, half a pitch from its ends. After all moves, the moved end must keep the order of its side and half a pitch (or the pill distance) from its neighbours. Else it is an error that names the point in the way. Correct it with a position number on one of the two ends (`S2`), so that the inline end is on the other side of that point, or move a node. Code does not search for another place.
- The line, its label and its checks are as for `direct` (`direct-through-node`). The route output has `direct: true`.

### Corner link

`<from side> <to side> corner` draws the link with one corner: a straight line out of the `from` port point, then a straight line into the `to` port point. The corner is where the line of the `from` port meets the line of the `to` port. Example: `rr~pe1: W N corner` goes left out of RR and turns down into the top of PE1, above the port point. A route through channels must turn in a channel, so it gets a jog near a node centre; a corner link does not.

- One side must be `N` or `S`, and the other side must be `E` or `W`. Parallel sides are an error (`corner-sides`). Use a coarse route or `direct` for them.
- For corners between nodes or with only outward frame ends, the sides must face each other in cell space. Otherwise the error is `corner-sides`. For example, for `W N` between two nodes, the `to` end is fully left of the `from` end, and the `from` end is fully above the `to` end. Between a frame and a member node at any depth, the measured route gives `corner-sides` if the corner collapses or a parallel leg shares a length with the node border close enough for their strokes to touch.
- The parser checks the cells of the two legs: the first leg goes along the span of the `from` end to the far track of the `to` end, and the second leg goes along the span of the `to` end. A leg runs at its port line, which is somewhere in that span. So a foreign node is an error in cell space (`corner-blocked`) only when it covers the whole span of the leg: then it blocks each possible port line. A node that covers part of the span is checked on the measured legs by the router (`route-through-node`). Groups are not checked: a leg can cross a frame line; a leg along a frame line is `frame-line-overlap`.
- The link has no channels and no lanes. `corner` is the last route word (before an optional `@fraction`); a channel name with `corner` is a syntax error. Channel sizes do not count corner links. A leg crosses channels and other links where it goes. A crossing is not an error.
- The points are on the given sides, and they count in `k` and in the port order like other points. A position number is permitted: `W2 N corner`.
- The router checks the polyline on the pixels again (`route-through-node`).
- The label fraction is along the longest leg, as for a channel link.

### Port side

The side is `N`, `E`, `S` or `W`. The first side is for the `from` end, the second side is for the `to` end.

- For an end on a declared node or group port (`sw.p1`, `site.uplink`), write `P` in place of the side: the side and the order come from [Ports](#ports). `P` takes no position number. An end on a declared port with `N`, `E`, `S` or `W`, or an end without a port with `P`, is an error (`port-side`).

- For a bare group endpoint, the side letter names a side of the frame. Each bare group end has its own attachment point.
- A declared port is one attachment point. When several links use the same port, each of them writes `P`, and they share its one point.
- Each bare node end (`r1` without a port) is a separate attachment point.

### Port order

Add a number to a side to fix the position of that end: `N2`.

- Positions count from the left on `N` and `S`, and from the top on `E` and `W`. Position 1 is the first.
- The positions on one side go from 1 to `k`, where `k` is the number of attachment points on that side. `auto` links do not count. A number above `k` is an error. Two different points with the same number is an error.
- On a node side with a port list, the slots hold the positions 1 to `s` in list order (a gap holds one position). The other points of the side take the positions `s+1` to `k`. A number on such an end counts on the full side, so it is above `s`.
- Code puts the points without a number into the free positions (the lowest free numbers), in the order of this key:
  1. *Toward*: where the link goes along the side, seen from this end. This is the position of the next channel that the link goes along after its first channel. When the route has one segment only, it is the centre of the other end. For a corner link, it is also the centre of the other end. For a direct link, it is the place where the line from the centre of this end to the centre of the other end crosses the adjacent channel: `a0 + (a1 - a0) * d / max(out, d)`. Here `a0` and `a1` are the centres of this end and of the other end along the side, `d` is the distance from the centre of this end to its adjacent channel across the side (the span `a-b` across gives `b-a+1`), and `out` is the distance from the centre of this end to the centre of the other end in the direction of the side. Direct links of one side then go out like a fan and do not cross near the node. The key uses cell units, and the pixel size of a track depends on its content, so a sheet with very different track sizes can still get a crossing near the node.
  2. *Other*: the centre of the other end along the side.
  3. The smallest link id, in code-unit order of the strings.

  Positions are in half-track units along the side (track `t` is at `2t-1`, channel `n` is at `2n`). The centre of a span `a-b` is `a+b-1`. For a named port that several links use, *toward* and *other* are the mean over its links. A jumped channel is not a segment. Example: two parallel links `a~b: E W` and `a~b@2: E W` have the same key; `a~b` gets position 1 on both ends.
- The key is cheap and has no search. It does not count crossings. Write a number when the code order is wrong for the reader.

### Via

`via` is the list of channels after the two sides. Do not write the adjacent channels of the two ends: they come from the sides. The parser removes them if you write them, and the canonical form omits them.

## Buses

```yaml
buses:
  sync: h10 N class sync                     # all links of class sync
  core: h4 v6 S r3=N links r1~r2 r1~r3 r2~r3 # three named links, r3 taps from its N side
```

A bus draws a set of links together: one **trunk** in channels, and one **tap** from each node at an end of a member link to the trunk. It has one label. Use it for a mesh that a reader understands as one shared medium, for example the full sync mesh of 15 NTP servers: 105 links, one line.

The value is one string: `<trunk channels> <tap side> [<node>=<side> ...] <members> [@fraction]`.

- **Trunk.** One or more channel names. The letters alternate (`h4 v6 h9`), and each channel is in the trunk one time. The trunk turns at the crossing of two neighbour channels, as a channel route does. Along each channel, the trunk goes over its taps and to its neighbour channels. A channel at the end of the trunk must get a tap.
- **Tap side.** The side of each node for its tap. `<node>=<side>` gives one node another side, with an optional position: `r3=N2`. An override is one word: a node id, one `=`, and `N`, `E`, `S` or `W` with an optional position; anything else (`a=P`, `a=S=x`) is `bus-syntax`. A node that taps a declared port takes its side from the port list, so an override for it is `bus-tap`. A tap goes straight from its point on the side to the nearest trunk channel that the side faces (`N`: the nearest `h` channel above the node). It can cross empty cells, as a jump: a node in these cells is an error.
- **Members.** `class <class>` takes each link of the input file that has that class token. `links <id> <id> ...` names the links by their keys. A bus has at least two member links. Each member ends at two different nodes: not at a group, and not at the node where it starts (a link from a node to itself joins no pair).
- **`@fraction`.** The label position on the longest trunk piece (on a length tie, the first piece in trunk order). The fraction is measured from the left end of a horizontal piece and from the top end of a vertical piece, not from a source end as for a link: a bus has no source end. The syntax and the default `@0.5` are as for a link. Only a last word that starts with `@` is the label position; a derived link id with `@` (`a~b@2`) is a member id.

What the file still holds for each link: a member link is not under `links`, and the bus names it. The check proves that the taps are exactly the nodes at the ends of the member links. The rule "each link must appear" then reads: each link is under `links` or is a member of one bus.

What code does:

- A node has one tap point for each bus on a side, for all its member links. It counts in `k` and in the port order like one link end; its *toward* and *other* are the centre of the node. A node with 14 sync links is not wider than a node with one link.
- The trunk takes one lane in each of its channels, in the lane order of its level.
- Code measures the **shape** of the member links over the tap nodes. Code makes two texts from it: the **sentence**, which says exactly which pairs the input links, and the **short label** on the trunk. Each shape has one fixed form; the file cannot change it.
  - **Full mesh**: each pair of tap nodes has a member link. Sentence `<base> mesh (<n> nodes)`, for example `sync mesh (15 nodes)`. Short label `<base> mesh ×<n>`, for example `sync mesh ×15`.
  - **Complete bipartite**: the tap nodes are two sides, each node of one side has a link to each node of the other, and no link joins two nodes of one side (a fabric, a set of servers and their clients, a hub and its spokes). Short label `<base> <a> × <b>` with the counts of side A and side B, for example `flow 4 × 3`, `8 × 32`, `dashed 1 × 7`. Sentence `<base>: each of <A> to each of <B>`, for example `flow: each of 4 ntp-stratum2 to each of 3 ntp-client`, `each of 8 (AS 65100) to each of 32`, `dashed: Enterprise MPLS 1 to each of 7 router`. A side gets a name only when the name holds exactly that side among all tap nodes: the label of its one node; its count with a class that each node of the side has and no other tap node has, when the nodes of the side also have one symbol (body paint and drawn glyph) that no node of the other side has, so that the reader can see the class; or its count with the label of a group that holds each node of the side directly and no other tap node (also not in a child group). When neither side has such a name, the smaller side (side A on a tie) lists the labels of its nodes (`each of a, b to each of 2`); the other side is then the rest, and its count is enough. Side A is the side of the first tap node in input order.
  - **Names in the picture.** A name of a side must be true as text in the picture. A node label or a group label that a tap node of the other side also shows is not a name of the side. Labels compare as display text in the one-line form of the legend line: each run of white space is one space, the ends of a line are cut, CR, CRLF and LF all become one space, the text is in Unicode NFC form, and the zero-width space, the word joiner and the zero-width no-break space are removed (they draw nothing and change no glyph). Other default-ignorable code points stay: a zero-width non-joiner or joiner changes the shaping, and a direction mark or override changes the order of the glyphs. So `leaf`, `leaf `, `le\u200Baf` and the two-line `north\nleaf` against `north leaf` are the same name. A listed name that holds `, ` (a comma and a space) makes the list fail, because `, ` separates the names of a list; a comma without a space (`B,C`) is not a boundary, so it is permitted; when neither side can be listed, it is `bus-name`. Rejected for a class that has no own symbol: the class word in the sentence, because the reader cannot find the class on the nodes. When neither side can be named or listed (two tap nodes on different sides show the same label), it is an error (`bus-name`): the legend line could not say which pairs the input links. Draw these links under `links`. Rejected: a marker or an id on the nodes or the taps (a new display rule and a new legend key, for a rare input), node ids in the legend (they are not in the picture), a legend line with counts only (two different networks give the same picture).
  - **Any other set** is an error (`bus-shape`): the message names the missing pairs. A bus line claims each pair of its shape, so a set with a missing pair cannot be a bus. Draw such links under `links`.
  - `<base>` is the common label of the member links, else the class of `class <class>`, else the common class token of the member links; a mesh sentence without one is `full mesh`, and a short label without one starts with the shape. When two links join the same pair, the sentence adds `(<m> links)` and the short label adds `, <m> links`. When two buses of a sheet have the same short label, each of them adds ` (<bus id>)`, for example `dashed 1 × 7 (MPLS-1)`.
- Where each text goes:
  - The trunk shows the short label. Its box is the label box for the collision check. The short label does not name the sides; it gives only counts.
  - The legend has one line for each bus: the short label, a colon, and what it stands for. For a mesh: `sync mesh ×15: a link between each two of the 15 nodes`. For a bipartite bus: the sentence without its base, for example `flow 4 × 3: each of 4 ntp-stratum2 to each of 3 ntp-client`. The swatch is the line of the bus.
  - The SVG group of the bus has a `<title>` with the sentence (a tooltip in a browser). The draw.io cell of the bus has the short label as its value and the sentence as `tooltip`.
- **One line style.** All member links must have the same line paint (colour, dash pattern, opacity) from their classes and the input `classes`. Else it is an error (`bus-style`): one trunk cannot show which member has which style. Draw the different links under `links`, or name a set that shares one style. Rejected: a trunk for each style, or a mark on each tap (new display rules for an input that is most likely an error).
- The renderer draws the bus in the style of its member links, with a dot at each tap.

What the picture claims: the line says that the tap nodes share one medium; the short label gives the shape and the counts; the legend line says exactly which pairs the input links. For a full mesh, the line and the short label say the same. For a bipartite bus, `a × b` tells the reader that the pairs go across two sides, not inside a side, and the legend line names the sides. The legend is in the same picture, so the claim of the picture is true. This holds only for an export with the legend: `--no-legend` removes the legend lines, and then two different bipartite buses with the same counts can give the same picture. The long sentence is not on the trunk because it needs a long free stretch: in a sheet with many buses it covers taps and links.

Rejected:

- **Code that finds meshes.** Code does not group links by itself. The author writes each bus.
- **A bus value under each member link** (`a~b: bus sync`). It is 105 lines for 105 links; the class or the list in one line says the same.
- **A tap position on the trunk, or a trunk without channels.** The trunk is in channels, so lanes, frames and the checks work as for links.
- **An author label.** The layout file holds positions, not content, and an author label can claim a shape that the members do not have. The measured label cannot be wrong.
- **Taps of the two bipartite sides on opposite sides of the trunk, checked by code.** It shows the two sides without words on a trunk in one channel. But on a trunk with turns (the 8 x 32 fabric runs `h2 v0 h8`, with leaves above and below), "the other side of the trunk" has no one meaning, and the eye still sees one shared line. The label says the shape in all cases. An author can still put the two sides on two sides of the trunk.
- **A partial bus with a warning.** A warning still draws the false claim.
- **A bus to a group end.** Buses tap nodes only. Draw links to bare group ends and group ports under `links`.

## Ports

```yaml
ports:
  sw: N up1 up2 W mgmt S p1..p8 - p9..p12 E spare   # 12 access ports in two groups of 8 and 4, a gap between them
  rtr: N 100G#1..4 S 100G#5..8                       # eight ports that the input names 100G
  rail: E align p#1..12                              # each port in line with the other end of its link
  site: W uplink - spare                            # two group ports, with an empty slot between them
links:
  sw.p1~a.eth: P P direct                            # both ends on declared ports: P, no side, no position
  sw~mon: S N                                        # an end without a port keeps its side
  site.uplink~gw: P E                                # a group port gets its side and slot from ports.site
```

The input declares ports. The layout file gives each port a side and slot on its node or group, including idle ports.

SVG, PNG and draw.io show each declared group port, including idle ports and ports with only inward links. Links on a group port accept explicit routes and `auto`.

[Draw.io import](drawio-import.md) reads the side and order of group ports from their centres. On a side where every port occupies a distinct slot of the exported layout, the empty slots between ports become `-`. A gap has no cell of its own. Else the original gaps stay at their indices if the port count on the side stays the same. The side keeps `align` while it has ports. A reconnect gives a report and writes `auto` for the original link. Its direction still follows the input group tree.

- **Spelling.** One string for each node or group that declares ports: groups of `<side> <slot> <slot> ...`. A side letter starts a group; the slots that follow are on that side, in order: from the left on `N` and `S`, from the top on `E` and `W`. A side can have one group only.
- **A slot** is a port name, a range, or a gap:
  - `p1`: the port named `p1`. When a name is declared more than one time, `100G#2` is the second port with that name, as in a link endpoint; `100G` alone is `100G#1`.
  - `p1..p8`: the ports `p1`, `p2`, ..., `p8`: the same prefix, and the numbers at the end of the name from the first to the last, up by one. `100G#5..8` is `100G#5`, `100G#6`, `100G#7`, `100G#8`. The first and the last name must be the names that the range gives (so `p1..p03` is an error), with exact integers. `..` cannot be part of an ID, so a range is never a name. A range must not name a port that is not declared.
  - `-`: a gap, an empty slot of one port pitch. Use it to keep a physical gap, or to show port groups. A gap is not at the start or the end of a side.
- **Each key names a node or group of the input file.** An unknown key is a `port-unknown` error at `$.ports.<id>`.
- **Each declared port is in the list one time.** A missing port (`port-unplaced`), a name that is not declared (`port-unknown`) and a port two times (`port-repeat`) are errors.
- **A link end on a declared port** writes `P` in the link value (see [Port side](#port-side)). The place comes only from the port list, so the file says it one time. Several links on one port share its one point.
- **Other attachment points on the same side** (a bare node or group end, or a bus tap without a port) come after the slots of the list, in the order of [Port order](#port-order).
- **`align`.** On a node or group, the word `align` right after a side letter (`sw: E align p1..p8 W spare`) is per side. The writer keeps it in that place. A port named `align` is written `align#1`. On that side, the author asks that each slot is in line with the other end of its link:
  - *Target.* A slot has a target when it has a straight link: `direct`, or one channel segment without a jump or a corner, to a node end or a declared group port with a facing exit. A bare group end keeps its place by the group rule and gives no target. A link from a frame to a member leaves inward, so a `W` frame port can align with a `W` member port. The target is the place of that other end. On a side without `align`, that is its even place, and that end then does not move. On another side with `align` (a bare end there; two slots are the error *Both ends*), it is the place that the other side gets first by these rules. Two sides that wait for each other are an error. A bus tap on the slot has no target (a tap is straight to its trunk).
  - *Same place.* Two places are the same when they differ by at most 0.01 px (only float rounding is smaller). All the targets of one slot must be the same place, else it is an error that names each link and its place; a difference of 1/3 px is an error too. The slot takes the lowest of them, and each of the other ends gets that place. So the order of the links in the files does not change the result. The order, pitch and box rules below use the same 0.01 px.
  - *Slots without a target* (idle, a tap, a gap, no straight link) are evenly between the targeted slots before and after them, by slot count (gaps count). Before the first or after the last targeted slot, they are one pitch apart, from that slot outwards. The pitch is the port pitch of the side (at least the pill height and a gap).
  - *Order and gaps.* The targets must keep the written order, and two slots `j - i` apart must be at least `j - i` pitches apart. So a written gap keeps at least its gap.
  - *On the box.* Each slot must be on the box side, clear of its ends by half a pitch (and of the pills on the adjacent sides). `fill` and spans give the box length; the box does not grow for `align`.
  - *Other points of the side* (bare ends, a bare bus tap) come after the slots, evenly between the last slot and the end of the side, at least half a pitch apart.
  - *Both ends.* A straight link (as in *Target*, with facing exits) between two slots on sides with `align` is an error of the layout check (each end would follow the other, so there is no one outcome). Remove `align` from one side. A link between two perpendicular sides is not a target, so it is not this error.
  - *No target.* A side with `align` and no target keeps its even places. Each point of a side with `align` has a fixed place: no fill projection, jog removal or stub shift moves it, also a bare end.
  - It is not a search and has no winner. When the places break a rule, the side keeps its even places (fixed), and the check reports `port-align`. `render --preview` draws them. The message names the ports and tells what to change: the order or a gap in the port list, the cell of the other node, a longer side, or remove `align`.
- **Bus taps.** When the member links of a bus name a port of a node, the tap of that node is that port, on its side; all those member ends must name the same port. A tap side for that node in the bus value is an error (`bus-tap`): the side comes from the port list.

How group slots are placed

- The name box is centred on the frame. Its depth is the measured length of the name box, also on `N` and `S`, where the name turns. Each face reserves half of this depth. Coincident frame lines use the largest half-depth. Between separate lines the facing halves add. Lane intervals exclude these reservations and the title with its inset.
- A frame side with slots uses whole pitches in its tracks. The tracks grow for gaps, idle ports and bare ends too. Each port or bare end stays at least half a pitch from a channel crossing and clear of the title. A gap between aligned ports counts for order and pitch but has no box, so it can fall on a channel. Bare ends follow the slots. If the title leaves too few places, `point-capacity` names the group and side, even when there is no link. An aligned slot outside these intervals gives `port-align`.
- At a passage, one link on each face keeps the compact name box. With several ends on one face the box grows along the frame for the larger fan. The channel leads on each face are ordered by the other ends, then link ID. They join at the common centre inside the box.
- A named frame end leaves inward when its other end belongs to that group, including nested members and the group itself. Otherwise it leaves outward. This also applies to `direct` and `corner`. The router checks the first visible run beyond the name box. A hidden fan lead can reach the correct edge and still turn back there, which gives one `route-attachment` error for that end. An inward corner can turn within the span of the group, so its obstruction check also uses pixels.
- For compatibility, a hand layout accepts an unnamed group end that leaves on the wrong side without a warning.
- A group port sits on the frame line. Its label takes `fontSize` and `turn` from the group class, with each field overridden by the port class when present. Both `auto` and `always` turn the label on `N` and `S`. The legend includes the port roles used on frames.

How slots are drawn

- Each slot is one place on the side. Node slots are evenly spaced like other attachment points ([Point places](#channel-router)). An idle port has its place and its pill like a linked port.
- **A slot never moves.** Without `align`, its place comes only from the port list (side, order, gaps) and the even places of the side. No fill projection, jog removal or stub shift applies to it. So an authored gap and even physical spacing stay in the picture. A link to a declared port is straight only when its other end is at the same coordinate; else a direct link is diagonal and a channel route has a jog. When two crossing links cannot be drawn with the fixed slots, the router gives `route-overlap`; the message names both links and the port lists to change (order, gap, side), or tells to change the route.
- The geometry holds the place of each declared port (`Geometry.ports`), so a render from the geometry alone draws all pills.
- The pill of a port is centred on the box side. On `N` and `S` it is turned (the text reads from the bottom up); on `E` and `W` it is horizontal. The node grows so that each side has one port pitch (at least the pill height and a gap) for each slot, and the inner halves of the pills on opposite sides do not cover the node label. The track grows so that the outer half of each pill is in the track, not in a channel. `fill` still sets the box to the span.
- At each end of a side, the first and the last slot keep their pills clear of the inner halves of the pills on the two adjacent sides: the node grows for that. A straight link label between two pills gets the outer halves of the pills in addition to its own length.
- The writer puts the sides of a port list in the order `N`, `E`, `S`, `W`, and writes a run of three or more ports as a range when it reads back as the same ports.
- A pill shows the label of the port, or its name. A repeated name shows as declared (`100G`); give the input ports labels to tell them apart on the page.
- A link that ends on a port pill has no end dot: the pill is the end mark. A pill is drawn over the links, so the line ends at the pill. A bare node end keeps its dot. A bare group end has no dot.
- A pill takes its base colour from the class of its node or group, then its port role and status tokens (for example `admin-down` is grey and dashed). The legend swatch of a port role uses the role on the default node colour. An idle port looks like a linked port. The legend shows each port class that the sheet uses, with its pill swatch.
- The check: a link, a label or another pill that crosses a pill is a `label-collision`. Only the segment portions hidden under an attached pill are exempt. A return through the pill counts. A group port must also clear every frame line except its own side. A pill on the body of another node is a `label-collision`. The check also compares the attachments that the file asks for with the drawn records: each declared port one time, on its side, at the same place in the geometry and the routes (`port-place`); each link end on a declared port at its pill, and each tap node of a bus with one tap on its side, at its pill for a declared port (`route-attachment`).

Rejected:

- **Sides on the link ends only (the earlier format).** A port without a link had no place and was not drawn; one port in two links could get two places; the physical order of ports could not be written.
- **A map for each node, port to side (`sw: {p1: S1, p2: S2}`).** 48 lines for a 48-port switch, and the order is a second number to keep in step.
- **The side in the link value, checked against the port list.** Two places for one fact; a model must copy the side to each link. `P` says "from the port list".
- **Ranges with `-` (`p1-p8`) or patterns (`p*`).** `-` is valid in a port name, so `p1-p8` can be one name. A pattern hides the order.
- **Code that chooses the side of an idle port, or that leaves it out.** Ports are content, and the side is the author's decision.
- **A label format with the ordinal (`100G#2` on the pill).** The pill shows content from the input. An ordinal is an identifier of the file, not a label.
- **An idle look for ports without a link.** The older tool does not have it, and the port class already says the state (`admin-down`).

## How to read a route

The full route is a list of channels:

1. Start with the adjacent channel of the `from` side.
2. Add the `via` channels in their order.
3. End with the adjacent channel of the `to` side.
4. Where the same channel is two times in a row, keep one.

Rules for the full route:

- A channel can be in the route one time only, except that a self-link at one group port returns along its first channel. Its two runs stay at least two lane gaps apart. Give it a perpendicular via channel, for example `P P h1` for a `W` port in row 1. Without a turn the self-link gives `route-turn`.
- Two channels next to each other in the list are normally of different letters (one `h`, one `v`). The link turns at their crossing point.
- **Jump**: the first two channels or the last two channels can have the same letter. The link then goes straight across the tracks between them. A jump at the start goes at the coordinate of the `from` port. A jump at the end goes at the coordinate of the `to` port. All cells that the jump crosses must be empty. A jump in any other position is an error.
- The parser does not know the port coordinate, because code gives it in the geometry. It checks a jump across the full span of the end on that side: for a node at `3-4 1` with an `E` jump, the cells in rows 3 and 4 between the two channels must be empty. A segment that starts or ends at a port is checked in the same way.

The link is then drawn as follows:

1. A short stub leaves the `from` port, perpendicular to its side, to the first channel.
2. In each channel, the link goes along the channel, from the point where it came in to the point where it goes out.
3. It comes in at the `from` port coordinate (first channel), at a crossing (after a turn), or at the jump coordinate.
4. It goes out at a crossing (before a turn), at the jump coordinate, or at the `to` port coordinate (last channel).
5. A short stub enters the `to` port.

Example: `loc1ntp001~loc6ntp001: E N h7 v8`. The full route is `v2 h7 v8 h11`.

```
 loc1ntp001 (row 3, cols 1-2)
   [  ]--+ v2
         |
         | (down v2 to h7)
         +------------------+ h7, along to v8
                            |
                            | (down v8 to h11)
                            +--+ h11, along to the port
                               |
                            [  ] loc6ntp001 (row 12, col 9), N side
```

Code selects the lane in each channel. The route is the same for every lane. The coarse route has one meaning.

## Default route

When `via` is empty, the full route is the two adjacent channels (steps 1, 3 and 4 above). There are three cases:

| Adjacent channels | Route | Example |
|---|---|---|
| The same channel | One channel. Straight when the ports align, otherwise one jog. | `S N` from row 4 to row 5: `h4`. |
| One `h`, one `v` | An L: one turn at the crossing. | `W N` from row 3 to row 12: `v0`, then `h11`. |
| Two different channels of the same letter | A jump at the `from` port coordinate, then a jog in the second channel. The crossed cells must be empty. | `E W` across two empty columns: `v2`, jump, `v4`. |

When the third case crosses a node, the parser gives an error: "add a via". The code does not search for a route. A layout without the jump in the third case would need a `v` channel for every link across an empty cell.

In a layered sheet most links go between adjacent rows or along one row. They need no `via`. In `hybrid-platform.layout.yaml`, all 33 links use the default route.

## Order and canonical form

Write the entries of each section in the order of the input file: `nodes` in input node order, `groups` in input group order, `links` in input link order.
A model can then copy the skeleton of the input file and fill the values. It can see that it did not forget an entry.

The parser accepts any order. The canonical writer:

- writes the sections in the order `layout`, `nodes`, `groups`, `ports`, `buses`, `links`,
- writes the entries in input order,
- writes `groups` only for groups with a non-default rectangle or title anchor; omits a default rectangle and the default `top left` anchor,
- removes adjacent channels from `via`,
- writes a range `a-a` as `a`,
- writes the port lists of nodes first, then groups, in input order within each kind, with the sides in the order `N`, `E`, `S`, `W`; it writes a run of three or more ports as a range (`p1..p8`, `100G#5..8`) when the range reads back as the same ports, and the other ports one by one,
- writes `P` for each end on a declared port,
- writes the size words after the cell and `fill`, and the edge words after the rectangle and the anchor, in the order `N E S W`; in each size set or edge set, the first member in input order has no word, and each other member names that first member (`b: 1 2 height=a`),
- writes `inline` in place of `direct` for an inline link,
- writes `align` right after its side letter; writes a port named `N`, `E`, `S`, `W` or `align` with its `#1` (`W#1`), because the bare word starts a side group or is the word `align`; the writer checks that each side reads back as the same slots,
- writes the buses in code-unit order of their ids; it writes the default tap side that a bare tap reads, else the side of most bare taps (ties in the order `N E S W`), or `N` when each tap is on a declared port; it keeps the selector (`class` or `links`), because the two mean different things after an input edit,
- writes the position of a bare end one time, on its first end in input order,
- writes no position on a side that has one attachment point,
- puts quotes around a key that YAML would read as another value (`"01"`, `"true"`, `"null"`, `"1e3"`).

Use the canonical form for the corpus. The writer does not keep comments.

## What is an error and what code decides

The parser checks the layout file against its input file. An error stops the render. A warning does not. `render --preview` is the one exception: it writes the picture with errors and still exits with code 1. When each layout error is `port-align`, the preview draws the sides of these errors without `align` (their even places); a router error keeps the routes that the router made.

| Check | Result |
|---|---|
| Unknown root field, `layout` is not 1 | Error |
| Node missing, placed two times, or unknown | Error |
| Link missing or unknown (also a reversed key) | Error |
| Bad cell syntax, track below 1 or above 1000, `a` >= `b` in a range | Error |
| Two nodes in one cell | Error |
| Group rectangle without all its members | Error |
| A foreign node in a group rectangle | Error |
| Two groups that are not nested share a cell | Error |
| Group without members and without a rectangle (`group-empty`) | Error if it declares ports. Otherwise a warning, and the frame is skipped. |
| The input has `placement` relations (`placement-not-applied`) | Warning: the cells of the layout file decide |
| Unused text sizes or `turn: always`, `sheet.viewport` or `minScreenPx` (`size-not-applied`) | Warning. Node fonts are fixed, port labels turn on `N` and `S`, and there is no viewport check |
| A link ends at a group that is not drawn (also an `auto` link) | Error |
| Side not `N`, `E`, `S` or `W`; bad channel name; channel number or port position above 1000 | Error |
| `direct` with a channel, or not as the last word | Error |
| `corner` with a channel, or not as the last word | Error |
| `corner` with parallel sides, or with a side that does not face the other end (`corner-sides`) | Error |
| A foreign node that covers the whole span of a corner leg (`corner-blocked`) | Error |
| Bus value syntax (`bus-syntax`); bus id not an ID, or the id of a node, group or link (`bus-id`) | Error |
| Bus members: unknown link or class, fewer than two, a group end, a link from a node to itself, a link in two buses, a member also under `links` (`bus-member`). A declared port may serve a bus tap and other links: they share its point and its stub | Error |
| Bus members that are neither a full mesh nor a complete bipartite set over the tap nodes (`bus-shape`) | Error |
| A bipartite bus with two tap nodes on different sides that show the same label, so that no side has a true name (`bus-name`) | Error |
| Bus members with different line paint from their classes (`bus-style`) | Error |
| Trunk channel out of range, repeated, two letters the same next to each other, or an end channel without a tap (`bus-trunk`) | Error |
| A tap side that faces no trunk channel, or an override for a node that is not a tap node (`bus-tap`); an override that is not `<node>=<side>[n]` (`bus-syntax`) | Error |
| Member links that meet a node at two ports, or at a port and without a port; an override for a node that taps at a declared port (`bus-tap`) | Error |
| A node in the cells of a tap, or a span across the trunk (`bus-blocked`) | Error |
| Channel number above the last track | Error |
| Channel two times in one route, except the return to the same group port | Error |
| Two channels of the same letter next to each other, not at the start or end | Error |
| A jump crosses a node | Error |
| A segment goes through a blocked part of a channel | Error |
| Port list syntax: a slot before a side, a side two times, a side without ports, a gap at the start or end, a bad range, a node or group two times (`port-syntax`) | Error |
| A node or group with declared ports and no port list, or a declared port that is not in its list (`port-unplaced`) | Error |
| A port list for an unknown key or for a node or group without ports, or a slot that names no declared port (`port-unknown`) | Error |
| A port two times in a port list (`port-repeat`) | Error |
| An end on a placed declared port without `P`, or `P` on another end (`port-side`) | Error |
| A straight link between two sides with `align`; `align` not right after a side letter, or two times (`port-align`, `port-syntax`) | Error |
| On a side with `align`: two targets of one slot differ by more than 0.01 px; two sides that wait for each other; targets that break the written order or the pitch; a slot off the box side; no room for the other points after the slots (`port-align`, from the router; the check reports it) | Error |
| Port position above the number of points on that side, or used two times (also by a slot) | Error |
| A size word that names the node itself or an unknown node, or a size set with a node that has `fill` over more than one track of that axis (`node-size`); a word two times, or another word after the cell (`cell-syntax`) | Error |
| An edge word that names the group itself, an unknown or undrawn group; an edge set with lines in two channels, with nested groups, or sets that cannot hold (`group-edge`); a side two times, or an edge word before the anchor (`group-title`) | Error |
| `inline` with a group end, sides that are not opposite, a side that does not face the other end, or spans that share no track (`link-inline`) | Error |
| A link with `auto` | Warning: the link has no coarse route |

A file without errors cannot have node overlap, a child outside its group, or a link through a foreign node. The parser finds these objective checks in cell space, before the geometry.
Code still runs all six objective checks on the geometry. The sixth, `node-identity`, reports two drawn nodes
with the same measured name, description, symbol (body paint and drawn glyph), surrounding frame labels
and pill labels and paint (port role and status). The check compares display text after wrapping, with
white space folded within each line, NFC normalization and the invisible characters listed under
**Names in the picture** removed. Internal line breaks count, whether authored or added during measurement.
Only the bus legend uses the one-line convention above. Give indistinguishable nodes different labels
or descriptions so a reader can tell which node a link reaches.

Code decides, and the file does not hold:

- the size of each track, from the content,
- the size of each node, and its centre in its cell or span,
- the pixel place of each point on its side, and the port order of the points that are not slots where the file gives no number (see [Port order](#port-order)); the order of the slots comes from the port list,
- the lane of each segment, and the order of lanes in a channel,
- the level of each segment in a channel, from the rule in [Lanes and frames](#channels),
- the frame padding and the exact group-label box at the title anchor given by the file,
- the exact link-label box at the authored fraction of the longest segment,
- the route of each `auto` link (fallback router).

Rules in code, and why each one is not a layout decision (reviews 07 and 08):

**Point moves.** The list of moves of a point after its even place is closed: fill projection, jog removal and the stub shift, each for bare ends only (a link end without a declared port, a group end, a bus tap without a port). A slot of a port list never moves by code. The authored exceptions are `align` and `inline` (issue 14): the author writes them, and their places follow from the file by one rule, with an error and not a choice when the rule cannot hold. No new point-moving behaviour is added to the code after this without the owner's approval.

| Rule | Kind | Why the file still decides |
|---|---|---|
| Fill projection (Point places), bare ends only | Convention with one outcome | The author writes `fill` and the route form. Given the file, the snapshot gives one result; the input order of links has no effect. To keep a point evenly spaced, do not use `fill`, or use a route with two or more segments. A slot does not move. |
| Jog removal (Point places), bare ends only | Convention with one outcome | `S N` through one channel means "straight when the points allow, else one jog" ([Default route](#default-route)). The even places of points differ only because the sides have different point counts; a move of at most two lane gaps (a style value) corrects that measurement. Removing it gave 15 new jogs in `ntp/opus-3`. A slot does not move. |
| Projections without a winner: all moving points of a side take their targets together; when two places break the order or the distance, each moving point of the pair goes back to its even place (both, when both move); repeat until no point goes back | Convention with one outcome | No point wins over another, so the order of the points or the links has no effect. The distance between two points with pills is half of the two pill heights and half the port label gap, at least half a port pitch. |
| Stub shift (Point places): a bare point on an `N` or `W` side at the place of a stub on the facing `S` or `E` side moves `samePlace` towards its links, else away; a straight shared pair, a bus tap and a slot stay | Convention with one outcome | Without it, two crossing links whose stubs are in line at both ends cannot be drawn. It keeps the order and the distances on the side. |
| `align` on a side of a port list: each slot with a straight link is in line with the other end; the others between their neighbours or one pitch out; other points after the slots; an error (`port-align`) when the places break the order, the pitch or the box | **Authored decision** | The author writes `align` on the side. The places follow from the file by one rule; there is no search and no winner. Points on an `align` side, and the ends that its slots line up with, do not take part in the moves for bare ends. |
| `inline` on a link: one end keeps its place (a slot, an `align` end, else the end on the shorter box side, else the `from` end), the other end moves into line with it; both are then fixed; an error (`link-inline`) when the place is off the box side or breaks the order or the distance of its side after the other moves | **Authored decision** | The author writes `inline` on the link. The places follow from the file by one rule; there is no search and no winner. A position number on an end decides the order of its side. |
| Size sets (`height=`, `width=`): each node of a set gets the largest content size of the set on that axis | **Authored decision**, a measurement | The author writes the words. The size comes from the content of the nodes; the box stays centred in its cell or span. |
| Edge sets (`N=` ...): each frame line of a set takes the highest slot of the set, a parent goes out with its child | **Authored decision**, a level convention | The author writes the words. The lines stay in their channels; no rectangle changes. |
| Slot places: the slots of a side are evenly spaced with the other points of the side; a gap holds one place; an idle port has its place; a slot never moves | Convention with one outcome | The port list gives the side and the order of each port. The pixels follow from the box size. |
| Other points of a side with slots come after the slots | Convention | The author can put a bare end on another side, or give it a number above the slots. Exception: an `auto` link with a bare end gets its point from the fallback router, which can put it in the largest free length of a side, also before the first slot. |
| Bus tap point: one for each bus on a side, order key at the node centre; a tap on a declared port is that slot | Convention | The author writes the bus, the tap side and an optional position (`n=S2`), or the port list. |
| Bus tap channel: the nearest trunk channel that the side faces | Convention with one outcome | The author writes the trunk channels and the tap side; a tap cannot choose between two channels. A node that faces two trunk channels always goes to the nearer one. |
| Bus tap corridor: the cells from the full span of the node side to the trunk channel, and the span of the taps along the trunk, are checked for nodes in cell space | Convention (a restriction) | A node under one half of a wide node blocks the tap also when the measured tap is clear of it. The author moves the node or uses another trunk channel. |
| Bus trunk extent: over its taps and to its neighbour channels; one lane in its level | Measurement | The trunk channels come from the file. |
| Bus shape and label text | Measurement of the input; side names are a display convention | The file names the members; code measures their shape (mesh or complete bipartite). A side name holds exactly that side. The short label has one fixed form for each shape, with counts only; the sentence goes to the legend, the SVG title and the draw.io tooltip. Any other shape is an error, not a choice. All member links must have one line paint, else `bus-style` (see One line style); the trunk uses that paint; the first longest trunk piece holds the label. |
| Pill look: centred on the box side, turned on `N` and `S`, the label or the name, the base colour from the node class, then the port role and status, no end dot on a pill, pills over the links | Convention, copied from the older tool | The pill is content from the input. The file decides where it is. |
| Node size with ports: one port pitch for each slot (at least the pill height and a gap), room at the ends of a side for the inner halves of the pills on the adjacent sides (this pitch then holds for each slot of the side), the inner halves clear of the node label; the track holds the outer halves (the larger of the two opposite sides); a straight link label also gets the outer halves of the pills at its ends | Measurement (conservative) | The sizes come from the text of the ports. No cell or span changes. |
| Port classes in the legend: one entry for each role token of a port class (not a status such as `admin-down`), known roles first, then in order of first use | Measurement of the input, display order a convention | As in the older tool. A port without a class has no entry. |
| Track sizes: an empty track is the unit `emptyTrack`; a track that a node covers (also by a span) starts at 0; span needs go to the tracks from the smallest span; channels hold lanes, frame levels and titles; a node box is centred in its cell or span, and `fill` sets the box per spanned axis | Measurement with fixed conventions for spare space | The file gives the cells and spans; the content gives the sizes. |
| Frames and levels: an omitted frame is the bounding rectangle of the members; a segment is in the level of the innermost group that holds both ends and its extent; a bus uses the groups common to all its taps | Measurement and a level convention | The file gives the groups and the routes. |
| Route grammar: the adjacent channels are added, repeats are removed; no via gives one channel, an L or an end jump; `direct` and `corner` draw the author's line or elbow | Convention of the grammar | The author writes the sides and the channels. |
| Free point order: *toward*, *other*, link id; the mean for a shared point; node points before group points; even places over the free track length of a group | Convention | A number on the end fixes a position. |
| Lanes: exact order up to 12 segments in a level, else greedy order and up to 20 rounds of moves; the lowest free lane; channel sizes from a few fit passes | Delegated to code | The file chooses the channels; the lanes in them are code. |
| Fallback (`auto`): a declared port keeps its place; a bare node end gets one of four candidate points in the largest free lengths; a bare group end faces the other end; libavoid routes | Delegated by the author (`auto`) | Write a coarse route to decide. |
| Labels: link labels turn with the first longest segment and stay upright | Display convention | The author writes `@fraction`. |

## Design decisions

### One global grid

All nodes and groups use the same rows and columns. A group is a rectangle of cells.

- The channel router stays simple: a channel goes across the full sheet, so a link between far groups uses the same channels as a link inside a group.
- Tracks align across groups. Two groups side by side get the same row heights.
- Containment and overlap are simple checks on integer rectangles.

Local grids (one grid in each group) make it easier to move one group. But channels then stop at the group frame, a route between groups needs a channel name with a group prefix, and the router must join grids of different sizes. That breaks goal 4.

### Channel names

The glossary draft is kept: `h<n>` below row `n`, `v<n>` right of column `n`. The one change: tracks start at 1, so `h0` and `v0` are the outer channels at the top and the left. A link around the outside of the sheet needs them.
The letter gives the direction of the channel. A writer can see the turn rule (`h`, `v`, `h`) in the text.
Names such as `r2.5` or `between-2-3` were rejected: more tokens, and no gain.

### Coordinates as numbers, not a picture

A picture of the grid (CSS `grid-template-areas` style, one row of names for each row) was rejected. When a model drops one `.` in a sparse row, all nodes after it move, and the parser cannot see the error. A `via` channel also needs the column number, so the writer must count the columns in any case.
A tool can print a picture of the grid as a preview for the writer.

### Link keys, not a list in input order

A list of values in input order (`- S N`) uses fewer tokens (about 5 for each link, 16 with a key). But one missing line moves all later links to the wrong link, and the parser cannot find it. The key gives a check for each line. It costs about 3k tokens on a sheet with 300 links.

### A port list on the node, `P` on the link end

The first format put the side on each link end and had no port list: "a port list on the node is a second place for the same information". That was true only while the picture drew only linked ports. Ports are content: each declared port is drawn, and a port without a link needs a place. So the place of a declared port is in one place, the port list of its node or group, with the physical order. A link end on that port writes `P`, which repeats nothing. An end without a declared port keeps its side on the link end, as before.

## Hand tests: awkward parts and changes

The three example files were written by hand and checked with a small test script. The script uses the rules above. All three files have no errors. The ntp file has 280 missing links because it is partial.
Negative tests gave the expected errors: a jump across `loc2ntp001`, a segment through the span of `enterprise-mpls-1`, two `h` channels in the middle of a route, a jump across `network-devices`.

| Found | Change |
|---|---|
| A global grid has empty cells between groups. In ntp, `loc1ntp001` and `loc2ntp001` are in the same row with two empty columns between them. Without a jump, the straight link needs a detour through `h2`. | Added the jump at the start and the end of a route, and the third default case. |
| The draft "`h<n>` below row `n`" had no name for the channel above the first row. | Tracks start at 1. `h0` and `v0` are the outer channels. |
| I first placed the MPLS clouds at `7 1-6` and `7 7-12` to centre them. These spans blocked `v1`-`v5` and `v7`-`v11` in row 7. No sync link could go down from row 3 to row 12. | Rule: a span blocks the channels inside it. Guidance: use the smallest span. The clouds are now `7 3-4` and `7 7-8`. |
| Port order "all ends on a side or none" made the partial ntp file need a number for each sync link into `loc4ntp001`. | Numbers are optional for each end. Code fills the free positions. |
| A writer must know the adjacent channel of each side. When I wrote it by hand, I gave the wrong `h` number one time. | The adjacent channels are implicit. The writer gives only the side. |
| The converter keeps the v2 cantons (`apac`, `emea`, `na`) as groups without members. A rectangle around a canton would hold the nodes of `loc4`, which are not its members. That is an error. | A group without members and without a rectangle is a warning. See open question 7. |
| Parallel links (orf: two links between `rtr` and `x1`) | No change. Same sides and route give two lanes side by side. |
| Long node ids make the link keys long. In ntp, a link line is about 16 tokens. | Accepted. See [Link keys](#link-keys-not-a-list-in-input-order). |

## Size

Measured on `ntp.partial.layout.yaml` with the `o200k_base` tokenizer:

| Part | Tokens per line |
|---|---|
| Node line | 12 |
| Link line | 16 on average: about 15 without `via`, about 18 with 1 or 2 `via` channels |

A sheet with 100 nodes and 300 links: 100 × 12 + 300 × 16 ≈ 6,000 tokens. The input file for ntp is about 30 KB, so the layout file is smaller than its input.

## Open questions

1. **Must each link be in the file?**
   Recommendation: yes. `auto` is explicit. A missing link is then a writer error that the parser can see, not a silent fallback.
2. **Accept a reversed derived key (`x1~rtr` for `[rtr, x1]`)?**
   Recommendation: no. Give an error that names the correct key. One way to write each link helps a small model.
3. **Entry order: input order or row by row?**
   Recommendation: input order. It aligns each output line with an input line, which helps a small model learn. Add a grid preview in the CLI for spatial checks.
4. **Jump only at the start and the end of a route?**
   Recommendation: yes. A jump in the middle has no defined coordinate. The hand tests needed no other jump.
5. **Does a span block all its inner channels, or only the part under the node box?**
   Recommendation: all. The box size is known only after the geometry. The rule must be a check in cell space.
6. **Can the file set the lane side of a frame (inside or outside)?**
   Recommendation: no, not in v1. The rule in [Lanes and frames](#channels) gives one level for each segment, also for a route that leaves its own group. The route decides: a segment that stays in the span of G is inside G. An override field is added only if the owner finds a case that a route cannot express.
7. **Cantons from v2 become groups without members.**
   Resolved: the converter (issue 01) now sets `parent` from `canton`. In ntp, `apac`, `emea` and `na` hold their locations and client groups and get default frames. The warning stays for other empty groups.
8. **Where is the derived link id calculated?**
   Resolved: `src/link-id.ts` has `linkIds(document)` (all keys in input order), `linkId(document, index)` and `endpointText(end)`. The library exports them. The input parser still leaves `id` empty when the input does not give one.
9. **Alignment of a node in a span (left, centre, right)?**
   Recommendation: centre only. Add a field only if the owner asks for it.
10. **Minimum track sizes or fixed gaps?**
    Resolved: no size field and no fixed gaps. An empty track is one fixed unit of space (64 px by default); add empty tracks to get more space. A track without a single-cell node can still grow for a span or a group label.
    Gap review (issue 07): a smaller unit (for example a half track) or a size on one track is rejected. One unit keeps the space countable: a writer counts empty rows and gets the space, and two layout files with the same tracks give the same sheet. A second unit gives a second way to write the same space, and a size per track puts pixels into a file that has only cells. The cases that seemed to need less space are a group title in a full row, and a link that needs a little more room. A title anchor (`bottom right` and others) and a route through another channel solve them. The size of the unit is the style option `emptyTrack`, so a renderer can make all empty tracks smaller at one time.
11. **Glossary changes.**
    Recommendation: add these terms. *Jump*: a straight segment between two parallel channels across empty cells, at the start or the end of a route. *Adjacent channel*: the channel next to a side of a node or group. *Derived link id*: `<from>~<to>` with `@<n>` for a repeated pair. Change *Channel*: tracks are numbered from 1, and `h0` and `v0` are the outer channels at the top and the left.
12. **Corner only at a channel crossing.**
    Resolved: the `corner` link value (see [Corner link](#corner-link)). The corner is at the crossing of the two port lines, not of two channels. A corner at a named place (`via` a cell) is rejected: it is a second coordinate system in the route.
13. **Node size and span.**
    Resolved: the `fill` word after the node cell (see [Nodes](#nodes)). The writer decides; code does not make each spanned node wide. A minimum width in pixels is rejected: the file has no pixels. Issue 14 adds the size words `height=<node>` and `width=<node>` for two nodes of one size, and edge words for frames.
14. **A group whose members are not adjacent in the grid (spines above and below a leaf row).**
    Resolved: not a format gap. A group is one frame, a rectangle that holds all its members and no foreign node. A frame that wraps two places, or two frames for one group, tells the reader that the nodes between them are members, or that there are two groups. The layout writer puts the members next to each other. If the reader must see two sets, the input file must give two groups.

## Library and CLI

```sh
node bin/portograph.mjs check-layout input.yaml --layout sheet.v1.layout.yaml
node bin/portograph.mjs geometry input.yaml --layout sheet.v1.layout.yaml > geometry.json
```

`check-layout` prints one line for each error and warning: severity, code, path, message. All of them go to stdout, also a warning such as `size-not-applied`; the other hand commands write warnings to stderr. The exit code is 1 when there is an error.
It checks the syntax and the structure in cell space. The six objective checks on the geometry are not part of it.
`geometry` prints the `Geometry` object as JSON. It refuses a file with errors.
Group ports use class text settings. Node fonts stay fixed, and every port label turns on `N` and `S`.
Each hand command gives one `size-not-applied` warning for unapplied text sizes or `turn: always`,
`sheet.viewport` or `minScreenPx`. It makes no viewport check.

```ts
import { checkLayoutText, stringifyLayout } from 'portograph';

const check = checkLayoutText(input, layoutText); // { errors, warnings, resolved? }
if (check.resolved) {
  const canonical = stringifyLayout(check.resolved);
}
```

`resolved.ports` holds the port and gap slots. A slot identifies its owner with `node` or `group`, alongside its
side and order. In TypeScript, check `slot.node !== undefined` when you need the ID of a node slot as a string.

Measure the resolved layout with the topology it was checked against. If its ends, declared slots or membership change, resolve the layout again. A mismatch gives `layout-topology`.

```ts
import { computeGeometry } from 'portograph';

if (check.resolved) {
  const geometry = computeGeometry(input, check.resolved, { lanes }); // lanes is optional
}
```

The geometry step measures. It does not move a node and does not select a side or a route.
- A node box gets its size from its label, icon, attachment points per side and port labels. It is centred in its cell or span.
- A track gets the size of its largest node. A span or a group label that does not fit makes its tracks larger. An empty track starts at the fixed unit `emptyTrack` (style option, default 64 px).
- The order of declarations in the input file has no effect. Spans are sized from the smallest to the largest. Spans of the same size go from the first track, and for the same range the larger need goes first.
- A channel gets its size from its lane count and its frame lines. The lane count is an input. The default estimate is one lane for each route segment in the channel.
- A channel band has levels: one level between the track and the first frame line on each side, one level between each two frame lines, and the middle level outside all frame lines. The option `channelLanes` gives the lane count of each level. A level with no lanes keeps the frame padding. A far level of an `h` channel reserves top titles before its lanes. A near level reserves bottom titles after its lanes. `ChannelGeometry.levels` gives the start, end and lane count of each level. `FrameLine` has `side` and `slot`.
- Text size comes from one function (`measure` option). The default is an estimate from the number of characters.

### Channel router

```sh
node bin/portograph.mjs route input.yaml --layout sheet.v1.layout.yaml [--fallback-timeout <ms>] > routes.json
```

```ts
import { routeLayout } from 'portograph';

const result = await routeLayout(input, check.resolved!, { fallbackTimeoutMs: 10000 }); // { routes, geometry, channelLanes, errors, warnings }
```

The geometry and routes give each declared port a place with `{ id, node, side, at }` for a node or `{ id, group, side, at }` for a group. `route` prints `Routes` as JSON: `{ links: [{ id, points, fromSide, toSide, fallback, direct }], buses: [{ id, links, label, short, legend, labelPosition, fullMesh, trunk, taps }], ports: [...] }`, in input order. `ports` holds one point for each declared port of a port list (`id` is `owner.port#n`), also for an idle port. A tap on a declared port has `port`. A member link of a bus is not in `links`: its bus lists it. `trunk` holds the straight trunk pieces, `taps` one `{ node, side, from, to }` for each tap node. Channel routes are orthogonal outside the name boxes. A fan has short diagonals inside its box. The points are in the pixel space of the geometry, from the `from` port point to the `to` port point. For a direct link (`direct: true`) the points are its two port points. `fallback` is true for an `auto` link. Errors and warnings go to stderr. The exit code is 1 when the layout file or a route has an error; stdout is then empty.
Draw with `result.geometry`. The router grows the channels to fit their lanes, so it is not the geometry of a default `computeGeometry` call. `computeGeometry(input, resolved, { channelLanes: result.channelLanes })` gives the same geometry.

The router follows the coarse route. It does not select a side, a channel or a cell. It decides only:

- **Point places.** The points of a node side are evenly spaced, in the order of [Port order](#port-order). The points of a group side without slots are evenly spaced, in that order, over the free length of the tracks of the group: not over its inner channels, and not within `samePlace` of a point that is already on the same line (a stub into the same channel from the same side). `samePlace` is half of the smaller of the lane gap and the port pitch (5 px by default). The geometry step gives a group side one port pitch of track for each point. When the free length still gives a point less than `samePlace`, this is a `point-capacity` error; the router never moves a point out of its order. A slot of a port list keeps this even place: none of the moves below applies to it. Two projections follow for the other points, each on one side at a time. The targets come from a snapshot before any move, and all points of a side move together (see below), so the result does not depend on the order of the links in the input file. A point moves only when its target is at least half a port pitch (or half its pill height and half the port label gap) inside its box side, the order on the side stays, and the other points stay far enough away; else it stays. (1) *Fill projection*: on a side along which a `fill` node spans more than one track, a point whose one link is direct or has one segment, to a parallel side of a node without `fill`, moves into line with the other end. (2) *Jog removal*: a point on an `N` or `W` side whose one link goes through one channel to a point on the facing `S` or `E` side of that channel, at most two lane gaps away, moves into line with it. In each projection all points of the side move together. When two places break the order, or are nearer than the distance, each point of that pair that moves goes back to its even place (both, when both move), and the test runs again until no point goes back. No point wins over another. The distance is half a port pitch, or, for two points with pills, half of their two pill heights and half the port label gap when that is more. Then one more move follows (the stub shift). A bare point on an `N` or `W` side that is at the place of a point on the facing `S` or `E` side of the same channel moves `samePlace` towards its links (or, if that is not possible, away from them), except when one link joins the two points straight. The move must keep the point on its box side, keep its order and its distance to the other points on the side. When no move is possible, the point stays, and the lane order reports the overlap. Without this move, two crossing links whose stubs are in line at both ends cannot be drawn.
- **Levels.** The level of each segment comes from the rule in [Lanes and frames](#channels).
- **Lanes.** In each level, the router orders the segments. The cost of "a nearer to the start than b" is the number of crossings that this order makes, plus a high cost when an end of a and an end of b are at one place and go to opposite sides. The router takes the order with the lowest total cost: exact for up to 12 segments in one level (dynamic programming over subsets); for more segments, a greedy order (at each step the segment with the lowest cost against the segments that are left; ties: smaller start, then link id), then moves of one segment to a better place while the total cost goes down (at most 20 rounds). The result for more than 12 segments is not proved to be the lowest. Then each segment gets the lowest free lane after the segments that the order keeps before it. Two segments in one lane keep one lane gap between them.
- **Fallback.** `auto` links go to libavoid in a worker thread. The deadline is `fallbackTimeoutMs` (default 10000 ms; CLI `--fallback-timeout`). At the deadline the worker ends, and the result has one `fallback-timeout` error that names all `auto` links. libavoid avoids the node boxes. A declared port keeps its point on the side from the port list. At a group port the fallback starts on the edge of its name box, directed inward when the other end is on the same frame or within the group, outward otherwise. Links on each edge take separate places along the box in peer order, with link ID breaking ties, together with the channel links. The route keeps to the required side of each endpoint frame and avoids group titles and port name boxes for each link that uses a named group port. The router assigns pins together, so adding a group port can move other auto links on its sheet. If a parallel run comes within 3 px of an authored lane or an auto route from an earlier frame set over a shared length, the router tries again within the same deadline. It keeps a valid first route unless the replacement shares fewer lines with authored paths, earlier frame sets and other links of its own set. A route that cannot get clear gives `fallback-failed`; a line shared with another route gives `fallback-overlap`.
- **Frame clearance.** On a sheet with at least one `auto` link at a named group port, every `auto` link must stay 1.5 px clear of a frame line where they run alongside each other for more than 0.5 px. Measure between centrelines. The router retries a close run. If it cannot clear the frame, it omits the link and reports `fallback-failed`. A crossing is allowed.
- **Channel sizes.** The lane counts go back into the geometry step until each level has room for its lanes. Only tracks and channels change size.

A route that cannot be drawn is an error with the link ids. The router does not repair it, and it does not search for a route:

| Code | Meaning |
|---|---|
| `route-overlap` | Two links share a part of a line, and no lane order separates them. The message names both links, the shared line and the end points of both links. Give other positions, sides or channels. |
| `route-through-node` | A route goes through a node box. The layout check should prevent this; the router checks it again on the pixels. |
| `route-attachment` | A route misses its attachment, leaves a named group port in the wrong direction or has no length. A check after both routers. |
| `port-identity` | The links at one named port do not start at one point on one side. A check after both routers. |
| `point-capacity` | A group side has no room for its points. Give the group more tracks with content, or put links on other sides. |
| `link-inline` | The moved end of an inline link is off its box side, or it breaks the order or the distance of its side. The message names the link and the point in the way. Give an end a position number, move a node, or use `direct`. |
| `direct-through-node` | A direct line goes through the box of a node. The message names the link and the node. Give the link a coarse route, or move the node. One rule for the router and the check: a route may not touch a foreign node box at all, and may not have a part of positive length inside the open box of its own end node (a line that leaves its side at a shallow angle into the box). |
| `frame-line-overlap` | A route runs along a group frame line for a length (a crossing is valid). This applies to authored routes and to `auto` routes on sheets without an `auto` link at a named group port. Other `auto` routes use the clearance check below. Use another side, channel or route form, or change the rectangle. |
| `fallback-end` | An `auto` link ends at an object without a box or a group port without a placed pin. |
| `fallback-failed` | libavoid gave no usable route. At a group port the error can name a blocked pin or a route through a name box. When any `auto` link ends at a named group port, this also covers every `auto` link that cannot keep 1.5 px clear along a frame, including links between nodes. |
| `fallback-timeout` | libavoid did not finish before the deadline. Give the named links a coarse route in place of `auto`, or more time. |
| `fallback-overlap` | An `auto` route shares a line with another link. The message names both links and the line. Replace `auto` with a coarse route. |

Two pieces that start or end at the same attachment point can share a line: they are one port.
A bus is checked as one object under its id: its trunk pieces and taps against other links (`route-overlap`), against node boxes (`route-through-node`), its tap points against their node sides (`route-attachment`), and its label like a link label (`label-collision`, hint `buses.<id>`). The `check` info line ends with `bus <n> (<m> links)`; the `channel` count does not hold member links.
Links stay distinct: the router does not bundle links. To make a dense channel smaller, split the links over more channels with via lists, or add empty tracks.

### Post-route label geometry

`placeLabels(input, geometry, routes)` gives the final link-label boxes (including rotation), port-pill boxes, end-dot circles, content canvas, and one collision list. Both `check` and `render` use this list. Render warns and writes the picture; check turns the same records into defects. The canvas size reported by check includes the sheet title and excludes the legend. A render with missing or undeclared group ports in the geometry or supplied routes fails with `layout-topology`. Recompute the geometry and routes after editing the port list.

In draw.io, horizontal channel and corner labels stay on the edge. Direct links and rotated labels use an editable child `pg:label:<link id>` because drawio does not rotate an edge’s own label. Legend decorations use `pg:legend:<node|port|link>:<class>:<part>` IDs, and `pg:legend:bus:<bus id>:<part>` for the line of a bus. The class part is URL-encoded and is empty for content without a class, so a class named `default` has its own ID. A node class that its nodes draw with more than one icon (explicit icons included) has one entry for each icon, with `@<icon>` after the class (empty for no icon). Entries with identical paint and drawn glyph (two unknown icon names draw one star) share one entry under the first class name in sorted order. A link to a pill ends where its checked segment leaves the pill box, because drawio draws each edge above each vertex. The end is pinned to the port cell for a group port and to the node for a node port. The end moves along the checked segment, so a diagonal `direct` line keeps its checked course, and the label fraction is measured again for the shorter edge, so the label stays at its checked place. Edge labels do not wrap. Node cells use `whiteSpace=nowrap` to preserve the measured lines in the editable name. These decoration IDs are separate from input object IDs. The root cell `pg:root` carries the layout file text in the attribute `pg-layout` when the layout check and the router give no errors; `import-drawio` reads it back (see `docs/drawio-import.md`).
