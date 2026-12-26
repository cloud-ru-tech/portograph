# ADR-0033 A group declares ports on its frame

A link could end on a group, but only as an unnamed dot, and each link end made its own dot. An author could
not name the point where cables enter a site, and could not show that an outside link and an inside link meet
at one place.

## Decision

A group can declare named ports, with the same form as the ports of a node. A link can end on such a **group port**
from outside and from inside the group. Each link stays a separate link with two ends, its own ID, label and metadata.

```yaml
groups:
  core: {ports: [uplink]}
links:
  - [isp.lan, core.uplink]
  - [core.uplink, r1.up]
```

- **Model.** A group port is a `named` pin whose owner is a group. There is no new pin kind: the kind says how a
  point is identified, and the owner is already in the network and in the drawing.
- **Direction.** An end on a frame of G leaves **inward** when the other end is G or is in G at any depth, else
  **outward**. The group tree decides this, never a coordinate, and one module owns the rule. The saved layout does not
  store it. A link between two ports of one group runs inside. `evaluate` refuses an end that leaves to the other side.
- **Look.** The port is the name box of a node port, centred on the frame line. An unnamed group end stays a dot.
- **Size.** The box reserves for the larger of the two sets of links, inward and outward. One link on each side
  makes no fan, so the box stays compact.
- **Seat.** The engine chooses the side and the order; the automatic input has no side field. Outward links choose the
  side, and inward links choose it only when there is no outward link. The other end of a link aims at the seat of the port,
  not at the centre of the group.
- **Neighbours.** The item beyond an outward end and the item beyond an inward end of one group port are placement
  neighbours, also through nested frames, so a member can stand at the side of its port. This is a compared variant, not
  a preference: the search keeps its starts without it, and the ranking of the whole drawings selects. The starts
  with the pull have an allowance of their own, so each candidate of the search without them stays. A pair of
  neighbours attracts its two items and is no cable: it has no direction and asks for no room.
- **Room.** A frame grows only on the sides that hold a port, by the inner half of the name box.
- **Class.** The class of a group sets the text size and the turn of its own ports, as the class of a node does. The class of
  the port wins. Ports of the members do not change. This replaces the sentence of
  [ADR-0032](0032-let-a-class-set-the-text-size-of-names.md) that a size on the class of a group has no effect; group titles keep their size.
- **Exports.** Both binding contracts stay at version 1. In draw.io the port cell carries `pg-group` and no `pg-node`. In SVG
  `data-kind` stays `named` and `data-owner` is the group.
- **Hand layout.** A group key under `ports:` takes the same list as a node key. `P`, `align` and `auto` work for it.

A duo declares no ports. A declared port does not close the group: a link can still go through the frame to a member.

## Considered options

- **A fourth pin kind.** Old passes would skip it until someone changes them. Refused: each place that asks for a name would need the new
  kind too, and the kind would repeat the owner, which can then disagree with the drawing.
- **Separate facts in place of the kind.** The fewest wrong states, but every reader of the kind and the format of the saved layout change.
- **A waypoint on one link from node to node.** One link would keep one ID, but a port could not hold a different number of links on each side.
- **Another paint, a dot with a name, or two contacts.** Refused by the owner from drawings: a colour reads as a status, a name beside a dot reads
  as a link label, and two contacts read as two ports.
- **A box fully inside or outside the frame.** It takes its whole depth from one side, and its centre is then not on the frame.
- **Version 2 of the binding contracts.** Safer for a reader that expects a node behind each named port. Refused by the owner: it makes each reader that
  checks the version change.
- **Equal room on all four sides.** Simpler, but every group with ports grows also where no port stands.

## Consequences

- A reader of the exports that takes the owner of a named port for a node can bind to a wrong object without an error. Both contracts and
  the changelog must say that the owner can be a group.
- A sheet with no unnamed end on a group and no declared group port keeps its drawing, byte for byte. A sheet with unnamed group ends can
  change, because it had the same detours and the same disagreement about the direction. An old saved layout with such ends still replays.
- A declared group port is new input, so its sheet can change also when no link ends on the port. The box of an idle port is drawn: its
  frame has the room for it, and the rule for the authored title side holds for a frame that holds an end or a declared port.
- An older version refuses the `ports` key of a group by name.
