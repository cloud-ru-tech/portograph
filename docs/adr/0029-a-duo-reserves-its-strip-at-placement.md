# ADR-0029: A duo reserves its strip at placement

Status: Accepted

**Superseded by [ADR-0030](0030-replace-the-layout-engine.md) (2026-12):** this rule belongs to the previous engine (ELK skeleton, tier bands, region rules). The current engine does not implement it, and its spec page is retired (git history). The text stays as the record of that decision.

## Context

A duo keeps two bodies, their facing ports, their links and their link labels together. Two independent face seats can put opposite ends of a link at different heights. A general label pass can also take a narrow gap to be final and omit a label.

## Decision

Stage 5 reserves the gap in the row pack and seats both ends of each link at one height. The strip takes the ordinary node and pill floors. It takes the straight `rowLabelNeed` floor for each on-line label, the same function that reserves the label of any facing link of a row. Each label stands on its link, and the line is cut under the text. Only a named guard that refuses the on-line width puts a label above its link, with the above-label pitch. No stage-5 guard does so today; a test-only record reaches that path, and the first real guard is expected with a width budget on a wrapped row.

The free stack takes the order that the face-order round reserved on a facing face, else the parser's port order, and the stable link identity last. Weight sets no order.

`freeze.placedDuos` records each strip in coordinates relative to the left facing edge. It names each stable link, its slot, pitch and label place. The coordinate origin follows a common translation without another seat decision. The move and growth guards keep the two facing edges and the span of the strip fixed relative to one another.

Stage 7a excludes the strip from lane placement. If a fixed lane cannot move away, the lane writer names the duo and the lane owner. A routed level link from a duo node past its partner has no reservation for its run over or under the partner, so stage 5 refuses the duo with `pass` and names the link. Each retry removes at least one new duo, which bounds the number of retries by the number of authored duos. A later stage reads the label place and does not choose it again.

Each duo link takes one horizontal row path between the ends that the shared path-end rule gives. Stage 8 receives that path fixed. Publication and restore check the same record against the geometry and ignore diagnostics. No-duo layouts keep their original path through the pipeline.

## Scope

D5 adds duo frames, titles and their checks. D6 extends wrapped rows. D7 binds duos in draw.io.
