# Design

The design of the engine of [ADR-0030](../adr/0030-replace-the-layout-engine.md).

- [`pipeline.md`](pipeline.md): the stages, from reading a topology to export.
- [`quality.md`](quality.md): the objective checks, the metrics, the ranking and the checklist for a render.
- [`text-measurement.md`](text-measurement.md): the Verdana table that Node and the browser share.
- [`../schema-input.md`](../schema-input.md): the input format.
- [`../schema-layout.md`](../schema-layout.md) and [`../hand-layout.md`](../hand-layout.md): the hand layout format and procedure.
- [`../drawio-binding-contract.md`](../drawio-binding-contract.md) and [`../drawio-import.md`](../drawio-import.md): draw.io export and edit import.
- [`../svg-binding-contract.md`](../svg-binding-contract.md): the attributes of the SVG export that a reader can depend on.

The pages of the previous engine are retired. They are in the git history before ADR-0030:
`canton-groups.md`, `grid-bundles.md`, `layout-optimization-research.md`, `mesh-bus.md`, `pair.md`,
`ranked-groups.md`, `routed-chords.md`, `row-wrap.md`, `schema.md` (the v2 format), `side-faces.md`,
`tier-gap-rows.md` and `turn-order.md`, and the old stage-by-stage `pipeline.md` and `quality.md`.
Read them only for the history of a decision.
