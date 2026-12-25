# ADR-0031 Let the author require relative placement

An author can require two nodes in different groups to stand on the same row, or one
item to stand above another. A pair of local row numbers says little about the result.
A taller title or another bank of ports in one group can move just one centre. A preference
in the ranking alone also offers no help when every proposal misses the row.

The statement about intent that “none fixes a position or a size” still applies to
`role`, `peers`, `primaryPath`, `sheet.flow` and `sheet.aspect`. It no longer describes
all intent. A `placement` relation can fix a **relative** position in the automatic
drawing. The engine still chooses coordinates, sizes, port faces and routes. The
author's groups, link direction and endpoints stay intact.

## Decision

`sameRow` equates node centre heights on the sheet. `above` separates vertical extents,
including port boxes. A member above its own group stands above the other members,
including those in nested groups. The reverse order puts the member below them.
Generated duo frames and mesh bars are outside this comparison and may stand
higher than the member. All four `sheet.flow` directions are supported and leave
the meaning of each relation unchanged.
The [relative placement design](../design/relative-placement.md) defines the boxes,
expansion and checks.

A relation is required unless marked preferred. Required relations join the checks of
[ADR-0030](0030-replace-the-layout-engine.md) for every candidate, revision and replay.
Each missed preference costs the same fixed amount in the comparison of whole
drawings. A proven conflict with requirements gives only a warning. Both strengths
get dedicated grid proposals when grid is enabled. Other engines can still win.

The price of a miss is 2 (`missWeight`). The owner chose it on 2026-12-25 from measured
pairs of drawings, among 0.25, 0.5, 1 and 2. The owner accepts more bends and crossings
so that a preference holds more often. In the measured sheets without a core map, 9 % of
the preferences that need no extra crossing still lose at 2, and 27 % at 1. A row across
a whole core map that doubles the crossings (527 to 1032) still loses at 2. There the
author writes `required`. A higher price is no substitute, because it would accept the
same trade on every other sheet.

A pass that replaces the leader outside cost ranking must preserve every preference the
leader held, whatever the price of a miss. The owner confirmed this veto with the same
pairs.

## Failure and compatibility

If the required heights contradict one another or containment, no routing or larger
canvas can make them hold. Reject the input and show the conflicting statements.
If the heights admit a solution but the counted search finds no valid drawing, fail
the layout and name the requirements. This second failure says only what the search
tried. Returning a near miss in either case would make a requirement unreliable.

A topology without relations keeps its existing search and saved layout. A saved
layout with relations must pass them again without a search. A hand layout takes its
positions from the layout file and reports that automatic placement was not applied.
