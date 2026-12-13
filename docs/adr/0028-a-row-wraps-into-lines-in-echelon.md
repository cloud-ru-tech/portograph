# ADR-0028: A row wraps into lines in echelon

Status: Accepted (owner rulings of 2026-12-01, field ticket 10).

**Superseded by [ADR-0030](0030-replace-the-layout-engine.md) (2026-12):** this rule belongs to the previous engine (ELK skeleton, tier bands, region rules). The current engine does not implement it, and its spec page is retired (git history). The text stays as the record of that decision.

## Context

A wide row can use more height to reduce its width. A grid with shared columns leaves no clear
vertical for a routed link from a far line. A jog in the line gap would add bends and require new
routing room. The owner ruled that the drops must stay straight.

## Decision

The author writes `lines: N` or `lines: auto` on a row group. A number sets the line count, up to
the number of wrap units. `lines: 1` keeps one line. An automatic request uses `layout.maxWidth` to
try the fewest useful lines. With no budget it keeps one line and reports `ROW_WRAP_NO_BUDGET`.
The command reports `WIDTH_BUDGET_UNMET` if its narrowest valid result exceeds the budget.

Stage 5 fills one wrap unit per line of each period. Only the last period can be short. For routed
ends, each further line has a shift in x. Each far-line end stays on the top or bottom face that
looks toward its far node. The ports of that face stand in one cluster at the end of the face.
Each cluster has a reserved stem corridor. The far-line stem is part of the link's one vertical.
No link runs along a line gap. The wrap does not widen a body to fit its ports.

A kept duo is one wrap unit. Its two nodes stay side by side, with the duo links in the duo strip
(ADR-0029). A routed link between different wrap units declines the row with `link-inside`.

With `layout.overlayOverBodies: true`, overlay links can run as chords over bodies. They take no
stem corridor. A row with only overlay links out of it can use shared columns. With the option
off, an overlay link out of a wrap unit declines the row with `overlay-option-off`.

Resolve reports `ROW_WRAP_DECLINED` with the first applicable reason and its owners. Other named
declines are `ranks`, `one-unit`, `same-tier-link`, `end-face`, `shared-port`, `group-link` and
`bundle-order`. A chord family or complete solid block into a selected wrap is declined as a
family. A placement proof that fails reports `ROW_WRAP_REFUSED` with its cause, such as
`face-pitch`, `bar-slot`, `stem-blocked`, `stem-shape` or `bundle-bent`. The row keeps one line.
See row wrap, Section 10 (`docs/design/row-wrap.md`, retired; git history before ADR-0030), for the full
list and the owners that each reason names.

## Consequences

The placed wrap reserves its geometry before routing. Publication and restore check the same
reservation. A later rule cannot move an individual member or cut its corridor. The shift and
stroke clearance set a width floor. More lines do not always make the sheet narrower.

An authored wrap is separate from the stagger in ADR-0024. Sheets without `lines` keep their
existing placement path. A row wrap cannot wrap the groups of a tier.
