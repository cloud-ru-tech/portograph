# portograph glossary

Portograph turns a topology of nodes, ports, links and groups into a laid-out drawing.
This glossary gives short definitions. One term has one meaning: use these words in code, documents, issues and test names.

[CONTEXT.md](CONTEXT.md) gives the detailed meanings and the invariants.
[ADR-0030](docs/adr/0030-replace-the-layout-engine.md) is the decision behind the current engine.

## Files

**Sheet**:
One diagram. One input file gives one sheet.

**Input file**:
The YAML that describes the content of a sheet: groups, nodes, ports, links and intent. It has no coordinates.
New files use `portograph: 3`; the reader also accepts `portograf: 1`. See [docs/schema-input.md](docs/schema-input.md).

**Topology**:
The nodes, ports, links and optional context that describe a network independently of their positions.

**Drawing**:
One arrangement of a topology, including group frames, port positions, cable paths and labels.

**Saved layout**:
A drawing retained for exact replay of the same topology. It carries its topology and two digests.
A previous drawing can also guide the layout of an edited topology.

**Previous drawing**:
A saved layout given with `--previous`. It is read only. It breaks close calls between candidates; it is never drawn. On a sheet with `placement` it also adds candidates, so the result can differ by more than a close call.

**Layout file**:
An authored YAML description of node cells, port lists and coarse routes for one sheet (hand layout).
See [docs/schema-layout.md](docs/schema-layout.md).

## Content

**Node**:
A diagram element with zero or more ports. A node may belong to a group or stand on its own.
_Avoid_: device, component outside their profile vocabulary.

**Port**:
A named attachment point on a node or group. `name#n` tells apart ports with the same name. `name` alone is `name#1`.
_Avoid_: interface outside the network profile.

**Unnamed port**:
The separate attachment point that a link end gets when it names only a node.

**Group endpoint**:
A link end on the frame of a group, with no implied member node.

**Group port**:
A named attachment point that a group declares on its frame.

**Inward / outward**:
An end on a frame leaves inward when the other end is on the same frame or within the group at any depth.
It leaves outward otherwise.

**Passage**:
A group port with both an inward and an outward link.

**Link**:
A connection with two ends. Each end identifies a named port, a bare node or a bare group frame.
_Avoid_: edge, connection, wire.

**Group**:
An optional container for nodes and other groups. A group has at most one parent. It is drawn as a frame.
_Avoid_: container, cluster, zone, location.

**Class**:
A style and kind label for a node, port or link. A profile gives it paint, an icon or a line style.

**Intent**:
A field that gives meaning, not position: role, peers, primary path, flow, aspect.

**Placement relation**:
A statement about relative heights: `sameRow` or `above`. It is required or preferred. It gives no coordinate.

**Role**:
The function of a node or group in the network: `core`, `aggregation`, `access` or `external`.

**Peers**:
Two or more nodes with the same function, for example a redundant pair.

**Primary path**:
An ordered, continuous walk of named links that the reader must see first.

**Flow**:
The preferred main direction of the sheet: `TB`, `BT`, `LR` or `RL`. A preference, not a rule.

**Aspect**:
The preferred width-to-height ratio of the sheet. A preference, not a rule.

**Overlay link**:
A link whose class (`sync`, `signal`, `flow`) marks a logical relationship. A complete set of them can draw as a mesh.

**Mesh**:
A logical bus drawn as one measured box for a complete, equivalent set of overlay links.

**Tap**:
The line from one member node of a mesh to its bus. It stands for all the member links of that node, not for one link.

## Layout

**Engine**:
The local automatic layout of ADR-0030. Its placement families are `free`, `grid` and `general`.

**Network**:
The measured model of a topology: items, pins and cables with their sizes. Measurement comes before placement.

**Item**, **pin**, **cable**:
The engine's names for a node or group, a port, and a link in the network model. Placed, they are a **body**, a **terminal** and a **wire**.

**Frame**:
The visible boundary of a group, enclosing its nodes and child frames. A child frame lies inside its parent frame.

**Proposal**:
One placement with its routes, made by one engine, variant and strategy.

**Candidate**:
A complete drawing of a sheet that passes every objective check, with its metrics.

**Refusal**:
A proposal that failed a check, kept with its errors for diagnostics.

**Revision**:
A change to a candidate after routing (for example `regional`, `joint`, `crossing`, `clearance`, `compact`). Each revision is checked again in full.

**Recommended drawing**:
The candidate that ranks first. The other distinct candidates are **alternatives**.

**Budget**:
The number of complete proposals and refinements a search may make. A budget counts work, never time.

**Router**:
The local orthogonal cable router (`src/auto/route.ts`). Each cable end gets its own lane.

**Hand layout**:
A layout file that an author writes, checked and rendered by `check` and `render --layout`.

**Channel router**, **fallback router**:
The hand-layout routers: the first changes coarse routes into geometry; the second (libavoid, in a Node worker) routes an `auto` link.

## Quality

**Objective check**:
A check in code for a defect that is not a matter of taste, for example overlap, containment, attachment, a link through a foreign box, or a label collision.

**Defect**:
A failure of an objective check. A drawing with a defect is never a candidate.

**Metrics**:
The measured values of a candidate: crossings, bends, length, area, aspect, flow and peer distance. The ranking reads them.

**Stability cost**:
How far a candidate moves the unaffected groups and surviving ports of a previous drawing. Lower is better.

**Taste**:
All quality that is not an objective check. The owner decides it.

**Owner**:
The person who reviews renders and gives the final decision.

**Profile**:
The vocabulary, conventions, theme and icons for a kind of diagram. The network profile ships first.

**Theme**:
A named paint set (`light`, `dark`, `print`, `classic`, or `auto`). It changes paint, never sizes, positions or routes.

**Legend**:
The generated key to the classes and line styles present in a hand-layout render.

## Avoid

- **Diagram** for one drawing: use *sheet*.
- **Edge**, **connection**, **wire** for the domain object: use *link* (*wire* is a placed cable inside the engine).
- **Container**, **cluster**: use *group*.
- **Tier**, **rank**, **canton**, **band**, **bar**, **bundle**: terms of the previous engine. They name no current object. Use *role* for meaning.
- **Rule**, **constraint**, **hint** for a position: use *placement relation* for a relative height; the input has no other. Use *intent* for meaning and *objective check* for defects.
