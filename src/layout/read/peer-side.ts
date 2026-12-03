import type { Side } from '../../model/geometry.js';
import type { LayoutModel } from '../../model/layout.js';
import { isGridGroup } from '../grid.js';

/**
 * The face of node `id` that one peer votes for at stage 5: the tier for a peer in another tier, the flank side for a flank, the packed
 * geometry inside a grid, the row order inside a row group, and the centres between two groups of one tier. The side writer of stage 5
 * and the duo `pass` predicate read this one function (R1).
 */
export function peerSide(model: LayoutModel, id: string, peer: string): Side {
  const node = model.nodes[id]!, group = model.groups[model.document.nodes[id]!.group]!;
  const other = model.nodes[peer]!, otherGroup = model.groups[model.document.nodes[peer]!.group]!;
  if (otherGroup.tier! > group.tier!) return 'bottom';
  if (otherGroup.tier! < group.tier!) return 'top';
  if (otherGroup.flank && !group.flank) return otherGroup.flank.align;
  if (group.flank && !otherGroup.flank) return group.flank.align === 'left' ? 'right' : 'left';
  // Inside a grid a peer may stand above or below as well as beside, so the vote reads the
  // packed geometry: a peer that shares this node's row votes left or right, one that does not
  // votes top or bottom. A `row` group has only one row and keeps the row-order answer.
  if (otherGroup.id === group.id && isGridGroup(model, group.id)) {
    const own = node.bounds!, box = other.bounds!;
    return Math.min(own.y + own.height, box.y + box.height) > Math.max(own.y, box.y)
      ? (box.x < own.x ? 'left' : 'right') : (box.y < own.y ? 'top' : 'bottom');
  }
  if (otherGroup.id === group.id) return group.rowOrder!.indexOf(peer) < group.rowOrder!.indexOf(id) ? 'left' : 'right';
  return other.bounds!.x + other.bounds!.width / 2 < node.bounds!.x + node.bounds!.width / 2 ? 'left' : 'right';
}
