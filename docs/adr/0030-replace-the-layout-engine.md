# ADR-0030 Replace the layout engine in Portograph

Portograph owns and ships the complete local layout engine developed in Portograf. In blind comparisons, different placements won on different networks and after a single link changed. The engine therefore compares whole drawings, checks the geometry of each revision and recommends one drawing while keeping alternatives available.

This supersedes the ELK placement requirement in ADR-0001, the regional routing rules in ADR-0003 and the mandatory tier structure in ADR-0006. A topology needs only nodes, ports and links. Supplied groups retain their nesting. Placement, port ordering and routing can change together while preserving endpoints.

## Compatibility

The package and command remain `portograph`. Existing v2 maps go through conversion, which reports unsupported fields. Both input forms use the same engine. The release replaces the old stage APIs and scoring model. Incompatible saved geometry must produce an actionable error directing the user to regenerate a layout from its topology. Git history retains the previous implementation.

New YAML uses `portograph: 3`. The header is optional for simple maps. The reader also accepts `portograf: 1`, and migration writes v3 from v2 or the older `diagram:` format.

Browser users can lay out a topology locally and export SVG or editable draw.io. Node users can import the library through ESM or CommonJS and use PNG export and worker threads. Draw.io exports preserve the [schema 1 binding contract](../drawio-binding-contract.md) and author metadata so existing Grafana bindings still identify the same objects.

The CLI retains render, layout, score and migrate, including stdin, file output, diagnostics and deadlines. A saved layout carries its topology so rendering and scoring can replay it without a second file. Hand-authored layouts and draw.io edit import remain optional. Verification checks the actual drawing for connectivity, geometry, binding identity and deterministic replay. Historical placement scores and solver-specific tests describe a different model and cannot establish compatibility.
