import type { PortRef, Side } from '../../model/index.js';
import type { LayoutGroup, LayoutModel } from '../../model/layout.js';
import { keptDuoLinkIds, keptDuos } from '../../resolve/duos.js';
import { groupShape } from '../grid.js';
import { portId } from '../skeleton-graph.js';
import { orderTools } from './row-order.js';

type Facing = 'left' | 'right';
type Duo = ReturnType<typeof keptDuos>[number];

export function duoFace(duo: Duo, node: string): Facing | undefined {
  return node === duo.left ? 'right' : node === duo.right ? 'left' : undefined;
}

export function duoFaces(model: LayoutModel): ReadonlyMap<string, Facing> {
  return new Map(keptDuos(model).flatMap(({ left, right }) => [[left, 'right'], [right, 'left']] as const));
}

export function duoPorts(model: LayoutModel): ReadonlySet<string> {
  const ids = keptDuoLinkIds(model);
  return new Set(ids.size ? model.links.flatMap(link => ids.has(link.id) && link.attachments !== undefined
    ? [portId(link.attachments.from), portId(link.attachments.to)] : []) : []);
}

/** A duo end cannot move. Other ends can move to any face that the duo does not own. */
export function duoMoveRefusal(model: LayoutModel, port: PortRef, side?: Side): 'duo' | undefined {
  if (model.duos === undefined) return undefined;
  const facing = duoFaces(model).get(port.node);
  if (facing === undefined) return undefined;
  return facing === side || duoPorts(model).has(portId(port)) ? 'duo' : undefined;
}

/** A lateral winner into the strip takes the top. Only peers in this sub-tier vote laterally. */
export function duoNaturalSide(facing: Facing | undefined, side: Side): Side {
  return facing === side ? 'top' : side;
}

/** A duo needs a free row or the one authored frame cell that holds both nodes. */
export function duoSeatGroup(model: LayoutModel, duo: Duo): LayoutGroup | undefined {
  const id = model.document.nodes[duo.left]?.group;
  if (id === undefined || model.document.nodes[duo.right]?.group !== id) return undefined;
  const group = model.groups[id];
  if (group === undefined || group.flank !== undefined || groupShape(model, id) !== 'row'
    || !group.nodes.includes(duo.left) || !group.nodes.includes(duo.right)) return undefined;
  if (group.frame === undefined) return orderTools(model).freeRow(group) ? group : undefined;
  return model.document.groups[id]?.frame === group.frame && model.document.frames?.[group.frame]?.cells.includes(id) ? group : undefined;
}

export function duoGroups(model: LayoutModel): ReadonlySet<string> {
  return new Set(keptDuos(model).flatMap(duo => {
    const group = duoSeatGroup(model, duo);
    return group === undefined ? [] : [group.id];
  }));
}
