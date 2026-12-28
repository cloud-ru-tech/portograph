# Edit the export in draw.io

A `.drawio` file from portograph is an ordinary draw.io drawing. You can move, rename, recolour and connect its parts.
This page tells you how to do the usual edits, and where draw.io does something that you do not expect.

The steps are for draw.io 33.0.9. The keys are for a Mac. On Windows and Linux, press Ctrl for Cmd.
On a small Mac keyboard, Home is Fn+Left Arrow and End is Fn+Right Arrow.

## Before you start: can the edits come back?

| Your file comes from | Can portograph read your edits? |
|---|---|
| `portograph render site.yaml -o site.drawio` (automatic layout) | **No.** There is no import. The YAML does not get your edits, and the next export is a new file without them. |
| `portograph render site.yaml --layout sheet.layout.yaml -o sheet.drawio` (hand layout) | **Places, sizes and routes: yes**, with [`import-drawio`](drawio-import.md). Text, colours, new links and new nodes: no. The import reports them, and you make these changes in the YAML. |

Do not edit an automatic export when you must export the sheet again. Change the YAML, or use a [hand layout](hand-layout.md).

## Move a node or a group

- **Move a node.** Drag it by its body, its name or its icon. Its ports, icon and links go with it. A straight link becomes slanted. Near the edge of a node, a drag can start a new link. Press Cmd+Z and drag from the middle.
- **Move a node into another group.** Drop it on an empty place in that group. If you drop it on an icon or on a link, it can stay outside all groups. Drag it again.
- **Move a group.** Drag its frame or its empty area. All that is in the group moves, also the links between its nodes.
- **Links that leave a moved group.** The end in the group moves. The other corners of the link stay in place. Click the link and drag each corner.
- **Resize a group.** Drag a handle on the right or the bottom edge: the nodes stay in place. The handles on the left and the top edge move the nodes too.
- **Change the path of a link.** Click the link and drag a corner. A drag on the line between two corners adds a corner.
- **Delete a node with its links.** Press Cmd+Delete. Delete alone leaves the links with loose ends.

## Fold and open a group

Click the small icon in the top left corner of the frame. You can also click the group title and press Cmd+Home to fold, or Cmd+End to open.

Links can cover the icon of a folded group, and a click then selects a link. To open the group:

1. Press Cmd+Shift+I to select all shapes.
2. Press Cmd+End.

This opens **every** folded group on the sheet.

On a few frames the icon does not answer on all of its area. Click its lower right part, zoom in, or use the keys.

A pair frame, the legend and a bus do not fold.

## Edit a port

**Select it first.** A click on a port selects its node, or its group for a port on a group frame. To select the port, click an empty place, then hold Alt (Option on a Mac) and click the port. For most ports a second click also works. It does not work for a port in the middle of a side, because a handle of the node covers it.

Then:

- **Rename it.** Press F2 and type. A double-click also opens the text, but on a port in the middle of a side it opens the name of the node.
- **Make it wider.** The box does not grow with the text. Drag the handle at the end of the box. The handle is a few pixels outside the box. A drag on the edge of the box itself moves the port.
- **Move it along its side.** Press the half of the box that is inside the node, and keep the pointer on the node until you release the button. The arrow keys move the port by one pixel and are safer.

If you release the button when the pointer is outside the node, the port leaves its node and jumps to another place. Press Cmd+Z.

## Add a link that looks like the others

A new link in draw.io is black, has square corners and an arrow. Do these steps one time in each session:

1. Click a link of the export that has the look that you want.
2. Press Cmd+Shift+D. This makes its look the default for new links.

Then put the pointer on a node. Arrows appear around it. Drag from one of them to the other node. To end the link on a port, release it near the outer end of the port. On the half inside the node, the link ends on the node.

- A new link has no tag. To show, hide and select it with the others, select it, press Cmd+M, type `tags`, click **Add property**, and type the tag, for example `default`.
- Sometimes a link does not hold on to the node on which you release it. Move the node a little: if the end does not follow, drag the end onto the node again.
- The new link is only in the drawing. It is not in your YAML.

## Show, hide or restyle one kind with tags

Press Cmd+K to open the **Tags** window. The tags are the words of `class:` in the YAML. A link without a class has the tag `default`. A node without a class has no tag. When the YAML gives `tags` in `meta:`, the file has those.

- Click the eye to hide or show one kind.
- Click the check mark to select one kind. Then set the line, the colour or the width in the **Style** panel for all of it.

When you hide a kind of **node**, a link that ends on a named port of that node goes too. A link that ends on the node itself stays on the sheet, with nothing at its end. To hide it, use the tag of the link.

The legend does not change when you hide or restyle a kind.

## Change text, icons and colours

- **Text.** Double-click a name, a description, a group title, the title of a pair, a link label or the sheet title. A node does not grow with its text. Drag its handle.
- **A link label.** It turns with its link and keeps its distance from the line. On a line drawn straight down it reads from top to bottom in draw.io, and from bottom to top in SVG and PNG. Level text beside a vertical or slanted line keeps its angle: select its link, and set **Rotate with edge** in the **Text** panel.
- **A turned link label.** Its background does not grow with a longer text.
- **An icon.** Click it two times, with a short pause: the first click selects the node, the second one selects the icon. Then change **Fill** in the **Style** panel. Icons and legend symbols are vector shapes, so the colour works and they stay sharp at each zoom.
- **Light and dark.** Each colour has one value for light and one for dark. **Fill** shows both.

A group title is ordinary text. When a link crosses it, draw.io draws the line over the text. In SVG and PNG the line stops at the title.

## The legend and a bus

- **The legend** moves as one object. You cannot drag one row out of it.
- **A bus** moves as one object, and the links to its nodes follow. Drag a handle to change its length. On a bus that is shorter than its caption, the caption lies over the bar.

## Copies and dashboards

A dashboard finds a cell by `pg-id`. A copy in draw.io keeps the `pg-id` of the original, so a dashboard sees two cells with one name. Select the copy, press Cmd+M and give it another `pg-id`, or delete the attribute.

Some data does not follow your edits. When you connect a link to another node, `pg-from` and `pg-to` keep the old ends. When you move a port to another side, `pg-side` keeps the old side. The [binding contract](drawio-binding-contract.md) has the details.

## Limits

- An edited automatic export cannot come back into portograph. Only a hand-layout file has an import.
- portograph 0.8.1 and older cannot import a hand-layout file from a newer version. Use the version that exported the file, or a newer one. A newer version reads the older files.
- The import opens a folded group again and reports it.
- An edited export is not checked. draw.io lets you put a link across a node or a label.
