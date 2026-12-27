# Hand layout: lay out one sheet by hand

You are the author of a layout file for one sheet. Your aim is the best picture of the network, not the first valid file.
A person who draws well makes choices: the story of the sheet, the flow axis, which nodes are a pair, where a mesh needs air, where a long link goes around.
This file leads you to those choices. It works the same for every model. Terms are from `GLOSSARY.md`.

Read before you start: `GLOSSARY.md`, then this file. Use `docs/schema-layout.md` when you need a detail of the format.

## 1. Tools

Run all commands from the repository root.

```sh
npm run build                                                          # one time, before the first check
node bin/portograph.mjs check  <input.yaml> --layout <layout.yaml>        # defects by code + one info line; --max <n>
node bin/portograph.mjs check  <input.yaml> --layout <layout.yaml> --json # defects as JSON, info on stderr
node bin/portograph.mjs render <input.yaml> --layout <layout.yaml> -o <out.png>   # also .svg or .drawio; --scale <n>, default 2
```

- `check` runs the parser and the six objective checks on the geometry. Exit code 0 means zero defects. The first line counts the defects by code: `defects 7 | label-collision 5 | route-overlap 2`. Then each code gets its defect lines, `code | ids | location | message | hint`, at most 30 for each code. `... 12 more label-collision` tells you that lines are hidden: use `--max 0` (all) or `--json`. Correct the codes with few defects first; one cause often makes many lines.
- The last line is the info line: `info | canvas W x H px | aspect | bends | crossings | direct | channel | auto | corner | bus <n> (<m> links)`. Use it to compare rounds and variants. It is not a score. Fewer crossings is not always better.
- `check` takes about 0.1 s on a mid sheet. Run it after each edit. It costs nothing.
- A `placement` list in the input does not apply here: the cells of the layout file decide. Each command prints one warning, `placement-not-applied`. It is no defect.
- Group ports use the `portLabel` settings of the group class. The port class wins field by field. Node fonts stay fixed. All port labels turn on `N` and `S`. Unapplied sizes and `turn: always` give one `size-not-applied` warning.
- `render` writes the picture even when a label collision exists, and warns. Do not trust a render that has defects.
- An error of the layout check or of the router stops `render` (exit code 1, no file). With `--preview`, `render` writes the picture all the same, and the exit code stays 1. On sheets with group ports the preview names and omits each link without a route or with zero length. Use it to look at a `port-align` error: the sides of that error show their even places (a layout-check `port-align` removes `align` from its two sides for the picture only).
- The renderer draws a legend of the node, link and port classes below the sheet (`--no-legend` hides it), and a small dot at each bare node end. A bare group end has no dot. Nothing in the layout file controls them. Keep this in mind for the canvas size and the aspect.
- To look at the PNG, open it with your image tool. The PNG is 2 px for each canvas px. For a big sheet, use `--scale 1`.

### Group port example

Under `ports:` in the layout file, `core: W a-long-uplink-name S spare` places the active port on the
west side and the idle port on the south. The outside link uses `E P` and the inside link uses `P W`.
The `P` in each route takes its side from the group's port list.

```sh
node bin/portograph.mjs render test/fixtures/group-ports/frame-port-label-room.yaml \
  --layout test/fixtures/group-ports/frame-port-label-room.layout.yaml -o core.drawio
```

The port list also accepts `align`. For `auto` links, the router uses the side and slot from the list.
To bring edits back to the hand layout, follow the [group port import example](drawio-import.md#group-ports).

## 2. The loop

Do these steps for each variant. One render is one round. Stop when you are satisfied, or after 6 rounds.

1. **Read the input file.** List the groups and their nesting, the nodes in each group, the peers, the primary path, the link classes and labels. Count the links between each two groups.
2. **Plan on paper** (in your notes, before the first line of YAML):
   - The story: one sentence. What must the reader see first? Example: "WAN feeds a spine pair; three closets hang below; closet 3 has its own tier."
   - The flow: which axis carries the hierarchy (top-down or left-right). Use `sheet.flow` if the input gives it.
   - Rows and columns: draw an ASCII grid with the row and column numbers. Mark the empty tracks that you add for air.
   - Groups: which groups are blocks side by side, which are nested.
   - Meshes: where are the dense meshes (pair to many). They need air.
   - Long links: which links go between far groups, and which way they go around.
3. **Write the layout file.** Copy the skeleton from the input: `nodes` in input order, `links` in input order, with the correct link keys. Fill the values.
4. **Run `check`. Correct every defect before you render.** A render with defects wastes a round.
5. **Render the PNG and look at it.** Look at the full picture first, then at each part.
6. **Write down what is wrong in the picture.** Be specific: "the spine-to-IDF3 diagonals are long and flat", "the title IDF3_AGG is crowded", "the sheet is heavy on the right". Do not write "looks fine" before you have looked for faults.
7. **Correct** the faults in order of size. Go back to step 4.
8. **Stop** when you would show the picture to a network engineer without excuses, or after 6 rounds.

After the first variant, make a second variant with a **different idea**, not a small edit of the first. See [Variants](#7-variants).

## 3. Layout format: short reference

Full detail: `docs/schema-layout.md`.

```yaml
layout: 1
nodes:
  spine1: 2 4            # row 2, column 4
  wan: 1 4-5             # row 1, centred over columns 4 to 5 (a span)
  l2leaf: 5 4-5 fill     # the box fills columns 4 to 5
  edge-sw: 5 6 height=l2leaf  # same height as l2leaf (the larger of the two)
groups:
  core: 2 3-6 top right  # explicit rectangle and title anchor
  edge: bottom centre    # default frame, title at the bottom centre
  lab: W=edge E=edge     # W and E frame lines at the lines of edge: one width
ports:
  spine1: N up1 up2 S e1..e8 - mgmt   # each declared port one time: side, then the ports in order
buses:
  sync: h10 N class sync # all class-sync links: one trunk in h10, a tap from the N side of each node
links:
  wan~spine1.up1: S P    # P: an end on a declared port; the side comes from ports
  spine1.e1~leaf1: P N direct
  core~edge: S N         # sides only: default route
  ses-01: E N v4         # via list: go through channel v4
  spine1~leaf1: S N direct   # one straight line, can be diagonal
  spine1~leaf2: S N direct @0.3  # label at 0.3 of the line, from the source
  rr~pe1: W N corner     # one corner where the two port lines meet; no channels
  feed~rtr: S N inline   # one straight line, the two ends in line (two bars)
  backup~db: auto        # fallback router (libavoid)
```

- **Cells.** `<rows> <cols>`, each a number or a range `a-b`. Row 1 is at the top, column 1 is at the left. Do not quote.
- **Spans.** A span centres a node over several tracks. It does **not** make the node wider, unless you add `fill`: then the box covers the span. It blocks the channels inside it in its rows.
- **Equal sizes.** `height=<node>` and `width=<node>` after a cell put two nodes in one size set: each node of the set gets the largest content size. Not with `fill` on the same axis (`node-size`). `N=<group>` (also `E=`, `S=`, `W=`) after a group value puts two frame lines of one channel at one line, the outer one. Two words give one width (`W=west E=west`) or one height (`N=` and `S=`). The lines must be in the same channel, and the groups must not be nested (`group-edge`).
- **Inline links.** `S N inline` is a direct link whose ends are in line. Use it between two bars (`fill` nodes) that share columns. The end on the shorter side keeps its place, the other end moves over it; a port slot or an `align` end never moves. When the moved end breaks the order of its side, the router gives `link-inline`: give one end a position number (`S2`) that puts it on the other side of the point in the way.
- **Empty tracks are space.** A row or column without a node is one unit (64 px). This is the only way to add space: there is no smaller unit and no track size. One empty row between two node rows gives one unit and one more channel.
- **Narrow tracks.** A column that holds only parts of spans has no single-cell node, so it is narrow (an empty column under a spine span gets about 11 px). A title or a jump over it has less room than you think. Keep title space in a column that no span covers, or in a row.
- **Groups.** Omit a group to get the default frame (the smallest rectangle around its members). A rectangle must hold all members and no foreign node. Two groups that are not nested cannot share a cell. A child is inside its parent.
- **Title anchor.** `top|bottom` then `left|centre|right` (spell `centre`). The anchor moves only the title. Code reserves room for it inside the frame, above the top row or below the bottom row. It does not move a link. A link through a title is a defect (`label-collision`).
- **Channels.** `h<n>` is below row n, `v<n>` is right of column n. `h0` and `v0` are the outer channels at the top and the left.
- **Link key.** The input `id`, or `<from>~<to>` in input order, with the port (`r1.eth`, `r1.eth#2`). A repeated pair gets `@2`, `@3`. A reversed key is an error. The error names the correct key.
- **Ports.** Each node or group that declares ports in the input has a port list: `<side> <slot> ...` groups. A slot is a name, `name#n` for a repeated name, a range `p1..p8` or `100G#5..8`, or a gap `-` between ports. Each declared port is in the list one time (`port-unplaced`, `port-unknown`, `port-repeat`). Every declared port is drawn, also without a link. An end on a declared port is `P` in the link value, with no number; any other end keeps its side. Other points of a side come after its slots. **Port slots are fixed:** without `align`, a slot is at its even place on the side and never moves to line up with a link (no fill projection, no jog removal for a port). With `align` after the side letter, each slot with a straight link is in line with the other end: `sw: E align p1..p8` gives eight straight drops to nodes in the next column (see "Ports" in section 4).
- **Link value.** `<from side> <to side> [via ...]`, `<from side> <to side> direct`, `<from side> <to side> corner`, or `auto`. Sides: `N E S W`. A number fixes the position on a side: `N2`. A last word `@fraction` (0 to 1, from the source) moves the label: `S N direct @0.3`. The default is `@0.5`.
- **Default route** (no via). The two adjacent channels: one channel (a straight line or one jog), an L, or a jump across empty cells.
- **Via.** The channels between the two adjacent channels. The letters alternate (`h`, `v`, `h`). A corner of a channel route is always at the crossing of two channels.
- **Jump.** A straight part across empty cells, only as the first or the last step, at the port coordinate.
- **`direct`.** A straight line from port point to port point. It ignores channels and lanes. It must not cross a node box, including its own node.
- **`corner`.** One side `N`/`S` and the other `E`/`W`. The two port lines meet at a corner without using channels. Wrong sides give `corner-sides`. Between a frame and a member node, a collapsed corner or a parallel leg whose stroke touches the node border also gives `corner-sides`. A node in the way can give `corner-blocked`.
- **Labels.** A label is at `@fraction` of a direct line, or of the longest segment of other routes. The default `@0.5` on a link to a group port uses the longest visible segment. Labels follow the line and stay upright. Code does not move a label: change `@fraction` to correct a `label-collision`.
- **Bus.** `<trunk channels> <tap side> [<node>=<side> ...] class <class>` or `... links <id> ...`, optional `@fraction`. A member link is not under `links`. One tap point for each node; the trunk takes one lane. Code measures the shape and makes a short label for the trunk: `sync mesh ×15` for a full mesh, `flow 4 × 3` for a complete bipartite set. The legend line gives the full sentence, for example `flow 4 × 3: each of 4 ntp-stratum2 to each of 3 ntp-client`. All member links must have one line style (see "One line style" under Bus in `docs/schema-layout.md`). Errors: `bus-member`, `bus-shape`, `bus-name`, `bus-style`, `bus-trunk`, `bus-tap`, `bus-blocked`.
- **`auto`.** libavoid chooses the route and can choose a side for bare node ends. A declared port keeps its side and slot. The fallback can time out on large sheets.

### Traps that authors hit

- **A link into the top of a node crosses the title of its group.** The default title is at the top left. Move the anchor, or make the frame wider than its nodes, before you render.
- **A wide span blocks routes.** A node at `7 1-6` blocks `v1`–`v5` in row 7. Use the smallest span that gives the centre you want.
- **The adjacent channel comes from the side.** Do not write it in the via. `W` of a node in column 3 is `v2`, `E` is `v3`, `N` of row 4 is `h3`, `S` is `h4`.
- **Use each channel once.** A self-link on one group port returns through its starting channel. Give it a turn, for example `P P h1` at a `W` port in row 1.
- **A jump must cross empty cells only,** over the full span of the end node.
- **A declared port is `P`.** Its side is in the port list, not in the link value. To move the port, edit the port list; all its links follow.
- **A pill at a corner or a busy side makes the node larger.** Put many ports on the long side of a node; spread a 48-port switch over `N` and `S`.
- **A bare end comes after the slots of its side.** If it must be before them, put it on another side. (An `auto` bare end is the exception: the fallback router can put it anywhere on the side.)
- **Labels in one channel collide.** Three labelled links in one short channel give three `label-collision` defects. Spread them over sides or channels. In a labelled mesh, give the direct links different fractions (`@0.3`, `@0.7`).
- **A group end has limited room** (`point-capacity`). Give the group more tracks, or put links on other sides.
- **`auto` next to channel routes** can overlap them (`fallback-overlap`). Give the link a coarse route.

## 4. Drawing guidance

This is advice from the proof runs, not rules. Your eye decides.

### Story and balance

- Find the story first. If the input or its source names a reference drawing, keep its orientation: the reader knows it.
- Put the biggest branch under the centre of the sheet, and the small branches as wings. A tree with one deep branch at the side leaves an empty corner.
- Centre a pair above the centre of the row below it. Count in half-tracks: the centre of `a-b` is `(a+b)/2`.
- Two similar blocks (two DCs, two sites): mirror one of them, so that the nodes that connect the blocks face each other.

### Meshes: `direct` or channel routes

- Use `direct` for a mesh between two adjacent rows (spine to leaf, aggregation pair to access, firewall pair to spine pair). The diagonals read as a fabric. A channel route for the same mesh gives a stack of lanes and jogs.
- Use `direct` for a short link from one node to a node that is a little to the side (WAN to a spine pair, L3 leaf pair to the L2 leaf under them). It gives a clean V instead of a step.
- Do not use `direct` for a link that skips a row with nodes in it, for a long link between groups, or for a link that must stay inside a frame. Use a channel route.
- Give a mesh air: one empty row between the two rows for a narrow mesh, two empty rows when the far ends are more than about 3 columns to the side. Flat diagonals are hard to follow.
- The crossings in a full pair-to-many mesh are natural. Do not spend rounds on them.

### Buses

- Use a bus for a mesh that the reader sees as one medium: a full sync mesh, a shared segment, a full mesh of peers in one row. A full mesh of 15 nodes is 105 lines and 105 labels; a bus is one line, one label, and one point on each node.
- Put the tap nodes in one row (or one column), and the trunk in a channel next to that row. Taps that face the trunk need no other channel. A second channel in the trunk (`h10 v12 h14`) reaches a node in another row.
- The trunk crosses each link that goes between the tap row and the row on the other side of the trunk. Choose the side of the row with fewer such links.
- A bus is a full mesh or a complete bipartite set (a fabric, servers to their clients, a hub to its spokes); any other set is `bus-shape`, which names the missing pairs. The trunk shows only the short label (about 50 to 150 px); the sides are named in the legend. Give the label a free stretch of trunk of that length, and put the two sides on the two sides of the trunk when you can.
- Put the label with `@fraction` in a part of the trunk without taps.

### Ports

- **Group ports.** Write `site: W align uplink E spare` under `ports` and use `P` for each link end on `site.uplink`. An outside link and a link to a member meet at the same place. To align the inward link, use the same physical side on the member, here `W`. Keep the title clear of the slots. Use explicit routes or `auto` and inspect with `check` and `render`. SVG, PNG and draw.io show even an idle port or one with only inward links.
- **Editing in draw.io.** Hold Alt and click a group port to select it. Drag its centre onto the frame line, clear of the corners and other ports. To swap ports, exchange their places. To move a gap, drag a port into the empty slot. Keep the `pg-group` attribute. You can resize a frame without dragging its ports. A reconnect gives the original link an `auto` route and a report. Run [`import-drawio`](drawio-import.md) and check the reports. Change membership, names and link ends in the input file.

- Copy the physical order of the device: uplinks on one side, access ports in order on the opposite side, a gap (`-`) between port groups.
- Put the side of a port towards the node at the other end of its link. Order the ports on a side in the order of their far ends, so that the links do not cross near the node.
- Idle and `admin-down` ports are drawn too. Put them at the end of a side, or on a side without links.
- **Slots are fixed.** The place of a port is its order on the side, evenly spaced over the box side, with gaps counted. `fill` changes the box size, and so the places, but it does not move a port into line with its link. A gap you write stays in the picture.
- **Straight drops from a wide device: write `align`.** `sw: E align p1..p8 W spare` puts each port of `E` in line with the other end of its link (`direct`, or one channel segment, to the opposite side of the other node). Steps:
  1. Give the device a span over the rows (or columns) of its peers, with `fill`, so its side is long enough: `sw: 1-7 1 fill`.
  2. Put one peer in each row (column) next to it, with its port on the facing side: `a: 1 2`, `a: W eth`.
  3. Write the ports in the order of the peers. Idle ports and gaps go between or after them; an idle port after the last linked port takes one pitch.
  4. Write `align` on the side. If check reports `port-align`, read the message: change the order, remove a gap, move a peer to another cell, make the span longer, or remove `align`.
  - Do not write `align` on both ends of one link: there is no one outcome (error). The peer keeps its even place, and the device follows it.
  - Without `align` the rules below hold.
- **A straight link to a port needs the same coordinate at both ends.** The even places give it in these cases:
  - Cells: a node with one port on the side, over a node with one port on the facing side, in the same column (or the same span with the same box width): both ports are at the centre.
  - Order: two nodes with the same box width, the same column span and the same number of points on the facing sides: port `i` lines up with port `i`.
  - Fill and gaps: a filled node over a row of single-port nodes, one per column, lines up only nearly. With `n` ports over `n` columns, write a gap between each two ports (`N p1 - p2 - p3`): each port is then near the centre of its column (on the 12-node rail, within 11 px instead of 54 px). It is not exact, because channels and pill margins also take room.
  - Else the link is a diagonal (`direct`) or a channel route with a jog. Do not fight for exact verticals: choose the order so that the links do not cross.
- If two crossing links cannot be drawn at fixed slots, the router gives `route-overlap` and names the port lists to change: swap the order of the two ports, add a gap, or put one port on another side.
- Put idle ports at the end of a side or on a free side, so that they do not push the linked ports apart.

### Titles

- Before the first render, look at each group: which sides get links? Put the title on a side that has no links, or at a corner far from the links.
- A frame wider than its nodes keeps a title free: add an empty column inside the rectangle and anchor the title over it (`4 7-10 top right`). The cost is one full unit (64 px).
- A title over a narrow column (a column with only span parts) overflows into the next column. Anchor it over a wide column.
- A bottom title is good for a group whose links all come in from the top (access leaves).
- Two neighbour frames look better with one width or one height. A frame with a nested frame at its edge is one padding step larger. Write edge words (`core: W=west E=west`) in place of an empty track inside the frame. For a block of two frames beside one tall frame, give the top frame `N=<tall>` and the bottom frame `S=<tall>`.

### Pairs and alignment

- Put the two nodes of a pair in adjacent cells, with the peer link `E W` between them. Put an empty column between two different pairs: the reader then sees the pairs.
- Put a node that serves a pair centred under the pair (`5 4-5`). Its two links are a V. That is good with `direct`. For two parallel straight links, write `5 4-5 fill`: the box fills the span, and each direct link goes straight down.
- Two nodes side by side with different content heights look uneven. Write `height=` on one of them (`edge-sw: 2 6 height=core-sw`); do not use a span over two rows for it.
- A direct link between two bars is a diagonal: no projection moves an end on a filled side to another filled side. Write `inline` (`f2~a-r1: S N inline`).

### Long links

- Before you spend rounds, ask: is the crossing forced? Draw the cycle of nodes around the link. If every way out crosses something, choose the shortest crossing at a right angle, or route round the outside of the sheet.
- A long link goes in a channel at the edge of the blocks, not through the middle of a mesh.
- A channel route turns only at channel crossings, so a link from the W side of a node to the N side of a node below it gets a jog. Write `W N corner`: it turns once, above the port of the target.

### `auto`

- A group port keeps the side and slot from its port list. The link leaves inward when its other end is on the same frame or within the group. Otherwise it leaves outward. Links sharing an edge of the same name box use separate places in peer order, including links with authored channels.
- The router keeps an `auto` link on the correct side of each endpoint frame and routes around group titles and port name boxes for each link that uses a named group port. It tries once more if the route runs too close alongside an authored lane or an auto route from an earlier frame set. Adding a group port can move other auto links on the sheet because pins are assigned together. A blocked path reports `fallback-failed`. A wrong exit on the first visible run reports `route-attachment` with the link and port. Change its port side or give it a coarse route.
- `auto` is for one or two awkward links on a small or mid sheet. On a mid sheet (26 links) it routes in about 0.1 s but gives many bends.
- On a large sheet (`ntp`, 280 `auto` links) it does not finish in 10 s. Do not use `auto` for many links.

## 5. Large sheets (about 100 nodes, 300 links)

Do the work in stages. Run `check` after each stage.

1. **Groups as blocks.** Give each top group a block of rows and columns on paper. Leave one or two empty tracks between blocks for the links between groups. Write the explicit rectangles of the top groups.
2. **Nodes in each group.** Place the nodes of one group at a time. In this stage, write each link with the sides that face the other end and no via, and use `check` only for node and group errors.
3. **Links class by class.** First the primary path, then the dense meshes (`direct` where it reads better), then the links between groups (via lists in the empty tracks), then the rest. Check after each class.
4. Render only when the check of stage 3 is clean. On a large sheet, look at the PNG at `--scale 1` first, then look at one block at a time.

## 6. Done

A variant is done when:

- `check` gives zero defects, and
- you would show the picture to a network engineer without excuses.

If round 6 ends with defects, record the variant as failed in its notes. Do not hide it.

## 7. Variants

Give 1 or 2 variants. Each variant has a different layout idea, for example:

- flow top-down against flow left-right,
- biggest branch in the centre against branches in input order,
- two blocks side by side against two blocks stacked and mirrored.

Write one line that describes the idea of each variant.

## 8. Output

```
layouts/<sheet>/<model>-<n>.layout.yaml
layouts/<sheet>/<model>-<n>.png
layouts/<sheet>/<model>-<n>.notes.md
```

`<sheet>` is the name of the folder in `testset/`. `<model>` is your short model name. `<n>` is the variant number. Do not overwrite the files of another model.

The notes file has these lines:

```markdown
# <sheet> / <model>-<n>

- Idea: <one line>
- Rounds: <n> render rounds (<what each round changed>)
- Check: <0 defects, or the defects that are left>
- Info: `<the info line of the last check>`
- Tokens: <tokens used, or an estimate>
- Still dislike: <what is still wrong in the picture>
- Against the baseline: <better, equal or worse, and why>
```

## 9. Worked examples

Proof runs of this procedure, with notes on each round:

| Sheet | Variant | Idea |
|---|---|---|
| `bgp-bird-rr` | `layouts/bgp-bird-rr/opus-1` | Transit chain left to right, RR above CORE. |
| `campus-avd` | `layouts/campus-avd/opus-2` | Biggest branch under the spine pair, small branches as wings, `direct` meshes. |
| `dc-avd-dual-l3ls` | `layouts/dc-avd-dual-l3ls/opus-1` | Two mirrored fabrics side by side, border pairs face each other. |
| `dc-avd-dual-l3ls` | `layouts/dc-avd-dual-l3ls/opus-2` | Two fabrics stacked and mirrored; each DCI is one straight line. |
