import type { PortRef, Side } from '../../model/index.js';
import type { LayoutGroup, LayoutModel } from '../../model/layout.js';
import { keptDuos } from '../../resolve/duos.js';
import { groupShape } from '../grid.js';
import { portId } from '../skeleton-graph.js';

type Facing = 'left' | 'right';
type Duo = ReturnType<typeof keptDuos>[number];

export function duoFace(duo: Duo, node: string): Facing | undefined {
  return node === duo.left ? 'right' : node === duo.right ? 'left' : undefined;
}

export function duoFaces(model: LayoutModel): ReadonlyMap<string, Facing> {
  return new Map(keptDuos(model).flatMap(({ left, right }) => [[left, 'right'], [right, 'left']] as const));
}

export function duoPorts(model: LayoutModel): ReadonlySet<string> {
  const ids = new Set(keptDuos(model).flatMap(duo => duo.links));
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

/** A natural vote into the strip goes to the horizontal face toward the peer. */
export function duoVote(facing: Facing | undefined, side: Side, below: boolean): Side {
  return facing === side ? below ? 'bottom' : 'top' : side;
}

/** The kept duo may bypass `freeRow` only within its own single row or frame cell. */
export function duoSeatGroup(model: LayoutModel, duo: Duo): LayoutGroup | undefined {
  const id = model.document.nodes[duo.left]?.group;
  if (id === undefined || model.document.nodes[duo.right]?.group !== id) return undefined;
  const group = model.groups[id];
  return group !== undefined && group.flank === undefined && groupShape(model, id) === 'row'
    && group.nodes.includes(duo.left) && group.nodes.includes(duo.right) ? group : undefined;
}

export function duoGroups(model: LayoutModel): ReadonlySet<string> {
  return new Set(keptDuos(model).flatMap(duo => {
    const group = duoSeatGroup(model, duo);
    return group === undefined ? [] : [group.id];
  }));
}
