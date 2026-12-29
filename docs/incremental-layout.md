# Keep the drawing after a topology edit

An incremental layout draws an edited topology on the previous drawing. The reader of the map finds
each object where it was. Use it for a small edit of a map that people know.

`--previous` alone does less. It runs an ordinary search and lets the saved drawing break close
calls, so any object can move.

## Use it

```sh
portograph layout site.yaml -o site.layout.json
# Edit a copy of site.yaml, here edited.yaml.
portograph render edited.yaml --previous site.layout.json --incremental -o edited.svg
```

The render writes `edited.layout.json` beside the image. Give that file as `--previous` for the next
edit. It also replays with `--layout` and exports to SVG, PNG and draw.io:

```sh
portograph render edited.yaml --layout edited.layout.json -o edited.drawio
```

The command only reads the previous file. A render must not write its saved layout to that file, so
give the output a new name or set `--save-layout`.

`-` reads the edited topology from stdin, and the output goes to stdout without `-o`. A render to
stdout writes no saved layout, so set `--save-layout` to keep the chain of edits.

## What stays

- A node that was in the previous drawing and that the edit does not change keeps its place. A node that grows
  for its own longer name can get another centre.
- A group frame keeps its place. After a removal the gap stays, and no frame shrinks. A removal alone moves
  no node, frame or port, and no box grows for it, while a valid drawing of that kind exists. The title of a
  frame that grew goes back to the middle when it stood there before and the place is free.
- A port with a link keeps its side and place.
- A link that the edit does not touch keeps its route. It keeps its colour when the colour rule
  permits it.
- The coordinates are the old ones. The canvas can grow on each side, so `x` and `y` can become
  negative. It never shrinks. The sheet title keeps its place unless the drawing reaches it.

## What can change

- A new node or group takes free space near its neighbours. When no place there is free and meets the required
  relations, it takes any other free room in its group.
- A node that the edit puts in another group, or in a new group or duo, stays when its old place is good there.
  Else it looks for a place as a new node does. When that place is only in the free room of the group, a drawing
  of level 2 comes first if it has less motion and leaves alone all that the edit does not change: no such node,
  frame, bus or port with a link moves, and it keeps
  the preferred relations of the first drawing. A frame can still grow round its old place.
- An unchanged node can move a very short way when this saves a changed node a long one. This applies only when the
  changed nodes would else go to the free room of the group, and level 2 has no drawing with less motion that leaves alone
  all unchanged objects and keeps the preferred relations. The unchanged
  node moves by half a size unit at most (about a third of the width of a usual node), with its linked ports. The longest way
  of a changed node gets shorter by at least one size unit, and the motion in total is less. The drawing has no more crossings,
  bends, clear detours or objects out of line (nodes and group frames), and it keeps the same preferred relations. No unchanged frame or bus moves.
- A new port takes a free place on its node. The node box can grow for it. An idle port, one without
  a link, can give its place to it.
- A frame grows when this moves no sibling.
- A port that gets its first link can change its side or place. The node box can grow for it. The
  centre of the node and the ports with links stay. Until then the port has no link, so it holds no side of a
  box that grows in the same edit.
- A node grows when its new name, or a longer name of one of its ports, no longer fits. A frame grows when its
  longer title has no free place. Both follow one rule: the box grows on the sides without linked ports, the
  same on both sides when it can, so that the centre stays. When boxes of a required `sameRow` grow in
  one edit, their centres stay level, so one of them can get a little higher than its name needs. A linked port
  moves with its side, or a neighbour moves, only when there is no valid drawing without that.
- A changed class or colour changes that object only. So does a changed label when it has room.
- A link gets a new route when it is new, when it changed, or when a new or changed object stands on
  its old route.
- Other objects near the edit move when no valid drawing exists with all of them in place. The layout takes the
  first of these steps that gives a valid drawing:
  1. A box grows together with its linked ports. No node moves.
  2. The two ends of a link part until its label has room between them. The end that moves takes the
     objects behind it along, a frame with all that is in it.
  3. One node near the edit takes another place, or the nodes beside a new or grown box shift aside, or
     the frames beside a frame that grows shift too. All in such a frame keeps its relative place. The
     shortest moves win, and neighbours make room to their own side, so the order of a row stays.
- One node near the edit can also move, or its ports take other sides, for a clear gain.

<!-- CLEAR-GAIN-LIMIT -->
A move is a clear gain in two cases only:

- It removes at least 3 crossings, and at least 2 for each moved node. New sides for the ports of a node
  that stays count as no moved node.
- It removes a severe detour, moves one node at most, and adds one crossing at most. A severe detour is
  longer than the straight way by two size units and by half the length of the link, whichever is more.

In both cases the drawing has no more bends, no more links that go round a node, and no more objects out of
their row and column than the one with every node in place.

Only crossings and detours of the links of the edit count: a new or changed link, or a link of a new or
changed node or group. A link that only needs a new route, for example after its mesh bus lost a member, is not
a link of the edit. So a removal never gives a gain, and a drawing that was hard to read before the edit stays
as it was. The result keeps each preferred [placement relation](design/relative-placement.md) that the drawing with
every node in place keeps. Only a node that the edit touches or a neighbour in the same
group can move. The field `gain` of the report has the numbers.

## Levels

The report gives the level of the result.

| Level | Meaning |
|---|---|
| `0` | Each box, port and route stays. Only texts and the direction of a link can differ. The same topology gives the same saved layout, byte for byte. |
| `1` | Each node that the edit does not change stays in place. A node with a longer name can grow there, and a node in another or a new group can move. |
| `2` | Objects near the edit moved, or only their linked ports, because no drawing at level 1 was valid or for a clear gain. Or level 1 had a drawing only in the free room of a group. Then only objects of the edit moved, and less than at level 1, or an unchanged node also moved a very short way, which saved a changed node a long one. |
| `full` | No incremental drawing was valid, and `--allow-full` made an ordinary layout. |

Each result is a complete drawing that passed the same checks as an ordinary layout, the required
[placement relations](design/relative-placement.md) too. The same previous drawing and the same edit
give the same bytes. Another order of the keys in the YAML gives the same geometry. The bytes of the saved
layout can then differ, because it holds the topology in the order of the author.

## Which object is which

The layout reuses the old geometry of an object only when it can tell that it is the same object.

- A node or group is the same when its `id` and kind are the same.
- A port is the same when its owner and name are the same. A repeated name such as `eth#2` counts
  only when the owner has as many ports of that name as before.
- A link is the same when its `id`, both ends and direction are the same. Parallel links without an
  `id` are told apart by their class, label and metadata. When nothing tells them apart, they count
  only when there are as many as before. Give such links an `id`. A new parallel link that comes first in the
  file takes the derived id `a~b`: the report then calls that id new, and the old link keeps its route under
  its next number.
- A renamed node is one removed node and one added node.

The report lists each name that it did not reuse in `unreliable`.

## When it fails

The command ends with status 3 and the diagnostic code `INCREMENTAL_FAILED`. The message gives the
reasons, for example a new node with no free place, a link with no free route, or a required
placement relation that the old places miss. A failed incremental layout writes no file: an existing
output and its sidecars stay as they were, and `--alternatives` makes no directory.

Then do one of these:

- Add `--allow-full`. The command makes an ordinary layout with the previous drawing as
  `--previous`, and each object can move. It warns with `INCREMENTAL_FALLBACK` and the reasons.
- Change the edit so that the reason goes away, for example remove the relation or add the node to
  another group.

## Options

| Option | Effect |
|---|---|
| `--incremental` | Needs `--previous`. |
| `--allow-full` | Needs `--incremental`. Permits a full layout when the incremental one fails. |
| `--engine` | Needs `--allow-full` here. It restricts the full layout only. |
| `--fast`, `--parallel` | Accepted. They apply only to the full layout of `--allow-full`. |
| `--alternatives` | An incremental result is one drawing. After a full layout the directory has its alternatives. |

`--incremental` takes a topology YAML. It does not work with a saved JSON input, with `--layout` or
with a hand layout. A wrong combination ends with status 2.

## Report

In text mode the command writes one line to stderr:

```text
portograph: info: INCREMENTAL_LAYOUT at edited.yaml: Moved nodes: 0, rerouted links: 0, new links: 2, crossings: 1 before, 2 after
```

With `--diagnostics json` it writes one JSON line instead, with `"kind": "incremental"`, the input
in `source` and these fields:

| Field | Content |
|---|---|
| `level` | `0`, `1`, `2` or `"full"`. |
| `added`, `removed` | The ids of `nodes`, `groups`, `ports` and `links`: in the edited topology for `added`, in the previous one for `removed`. |
| `movedNodes` | `id`, the old centre `from`, the new centre `to` and `distance` in px. A node that grew on one side is here too. |
| `resized` | `id`, `kind` and the sizes `from` and `to`. A moved group or bus is here too. |
| `movedPorts` | `id`, `from` and `to` with `side`, `x` and `y`, and `cause`: `spare` for the first link of an idle port, `edited` when the edit changed the port, its link or its node, `grown` for an idle port on a box that grew, `yielded` for an idle port that gave its place to a linked one, or `relaxed` for another linked port, at level 2 only. A port that only went with its node is not here. |
| `reroutedLinks` | `id` and `cause`: `new`, `edited`, `obstructed` or `relaxed` for a link of a moved object. New links are in this list. A link in a mesh bus is here when a tap of its two nodes changed. A link whose picture is the same is not here, also when it turned round. |
| `unreliable` | `kind`, `id` and `reason` for each name that the layout did not reuse. |
| `crossings` | `before` and `after`. |
| `gain` | Only after a move for a clear gain: how many `crossings` and severe `detours` it removed. |
| `warning` | Only when the crossings rose much: the text of `INCREMENTAL_CROSSINGS`. |
| `fallback` | The reasons, only with level `"full"`. |
| `work` | Counts of the comparison: `proposals`, `refused`, `wires`, `scans` and `exhausted`, the route searches that ended at their limit. |

An edit can break the form of a map: when a full mesh loses one link, or one of its links gets
a label, its bus becomes many single links. When an
incremental drawing has at least 10 crossings more than the previous one, and at least half as many more as the
previous one had, the command writes the warning `INCREMENTAL_CROSSINGS` with both numbers. The drawing is valid. A
full layout can be clearer: run the command without `--incremental` and compare.

With level `"full"` the fields compare the previous drawing with the full layout, and the counts in
`work` are zero.

## Library

```js
import { parse, autoLayout, saveAutoLayout, IncrementalLayoutError } from 'portograph'

const before = parse(oldYaml), after = parse(newYaml)
const previous = saveAutoLayout(before, autoLayout(before).recommended.drawing)
try {
  const result = autoLayout(after, { previous, incremental: true })
  console.log(result.incremental.level, result.incremental.movedNodes)
} catch (error) {
  if (!(error instanceof IncrementalLayoutError)) throw error
  console.log(error.reasons)
}
```

`incremental` is `true` or `{ allowFull: true }` and needs `previous`. `autoLayoutParallel` and
`layout` accept the same options. `layout` returns no report. The browser entry has the option too,
and it runs on the main thread.
