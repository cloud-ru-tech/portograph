import type { Side } from '../../model/geometry.js';
import type { LayoutModel, PassSeat, PeerSeat } from '../../model/layout.js';
import { isGridGroup } from '../grid.js';

/**
 * The fact the stage-5 face vote reads for one peer of node `id`: the sub-tiers for a peer in another tier, the flank side for a flank, the
 * packed boxes inside a grid, the row order inside a row group, and the centres between two groups of one tier.
 */
export function peerSeat(model: LayoutModel, id: string, peer: string): PeerSeat {
  const node = model.nodes[id]!, group = model.groups[model.document.nodes[id]!.group]!;
  const other = model.nodes[peer]!, otherGroup = model.groups[model.document.nodes[peer]!.group]!;
  if (otherGroup.tier! > group.tier! || otherGroup.tier! < group.tier!) return { kind: 'tier', own: group.tier!, far: otherGroup.tier! };
  if (otherGroup.flank && !group.flank) return { kind: 'flank', end: 'far', align: otherGroup.flank.align };
  if (group.flank && !otherGroup.flank) return { kind: 'flank', end: 'own', align: group.flank.align };
  // Inside a grid a peer may stand above or below as well as beside, so the vote reads the
  // packed geometry. A `row` group has only one row and keeps the row-order answer.
  if (otherGroup.id === group.id && isGridGroup(model, group.id)) return { kind: 'grid', own: node.bounds!, far: other.bounds! };
  if (otherGroup.id === group.id) return { kind: 'row', order: group.rowOrder! };
  return { kind: 'centre', own: node.bounds!.x + node.bounds!.width / 2, far: other.bounds!.x + other.bounds!.width / 2 };
}

/** The face of node `id` that peer `peer` votes for, from the seat fact alone. */
export function seatSide(seat: PeerSeat, id: string, peer: string): Side {
  switch (seat.kind) {
    case 'tier': return seat.far > seat.own ? 'bottom' : 'top';
    case 'flank': return seat.end === 'far' ? seat.align : seat.align === 'left' ? 'right' : 'left';
    case 'grid': {
      // A peer that shares this node's row votes left or right, one that does not votes top or bottom.
      const { own, far } = seat;
      return Math.min(own.y + own.height, far.y + far.height) > Math.max(own.y, far.y)
        ? (far.x < own.x ? 'left' : 'right') : (far.y < own.y ? 'top' : 'bottom');
    }
    case 'row': return seat.order.indexOf(peer) < seat.order.indexOf(id) ? 'left' : 'right';
    case 'centre': return seat.far < seat.own ? 'left' : 'right';
  }
}

/**
 * The face of node `id` that one peer votes for at stage 5. The side writer of stage 5 and the duo `pass` predicate read this one function (R1).
 */
export function peerSide(model: LayoutModel, id: string, peer: string): Side {
  return seatSide(peerSeat(model, id, peer), id, peer);
}

/**
 * Whether the far end `far` of a link from duo node `own` stands past the partner: the seat votes the face of `own` that faces the partner. The
 * stage-5 writer of the `pass` refusal, the validator of a kept duo and every restore of the refusal record read this one predicate (R1).
 */
export function seatPassesPartner(duo: { left: string; right: string }, own: string, far: string, seat: PeerSeat): seat is PassSeat {
  const facing = own === duo.left ? 'right' : own === duo.right ? 'left' : undefined;
  return facing !== undefined && (seat.kind === 'flank' || seat.kind === 'row' || seat.kind === 'centre') && seatSide(seat, own, far) === facing;
}
