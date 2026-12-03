import { groupShape } from '../grid.js';
import { spanLaneId } from '../lane-kind.js';
import { nodeTierIfAny, transitTiers } from './tier.js';
import { rectOverlap } from '../../geometry/planar.js';
import type { Rect } from '../../model/geometry.js';
import type { DuoStripWitness, LayoutDuo, LayoutModel } from '../../model/layout.js';

export function readableStripBox(box: Rect | undefined): box is Rect {
  return box != null && [box.x, box.y, box.width, box.height, box.x + box.width, box.y + box.height].every(Number.isFinite)
    && box.width > 0 && box.height > 0;
}

/** A refusal must name geometry that could occupy this duo's strip. The retry has no such strip. */
export function duoWitnessFault(model: LayoutModel, duo: LayoutDuo, witness: DuoStripWitness): string | undefined {
  const { strip, blocker } = witness;
  if (!readableStripBox(strip) || blocker == null || typeof blocker.id !== 'string' || !readableStripBox(blocker.bounds)
    || !rectOverlap(strip, blocker.bounds)) return 'unreadable strip obstruction';
  const owner = blocker.owner;
  if (owner == null || typeof owner !== 'object' || !('id' in owner) || typeof owner.id !== 'string') return 'unreadable strip obstruction owner';
  if (blocker.kind === 'flank' || blocker.kind === 'box') {
    const group = model.groups[owner.id];
    const kind = group === undefined ? undefined : groupShape(model, group.id);
    if (owner.kind !== 'group' || blocker.id !== owner.id || group === undefined
      || (blocker.kind === 'flank' ? group.flank === undefined : kind !== 'grid' && kind !== 'bar')
      || group.nodes.includes(duo.left) || group.nodes.includes(duo.right)) return `invalid ${blocker.kind} owner ${owner.id}`;
  } else if (blocker.kind === 'lane' || blocker.kind === 'fan') {
    if (owner.kind === 'mesh-bus' && blocker.kind === 'lane' && model.meshBuses?.some(bus => bus.id === owner.id)) return undefined;
    const link = model.links.find(link => link.id === owner.id);
    if (owner.kind !== 'link' || link?.attachments === undefined) return `invalid ${blocker.kind} owner ${owner.id}`;
    if (blocker.kind === 'lane' && blocker.id.startsWith('span:')) {
      const tier = nodeTierIfAny(model, duo.left);
      // The command can read the certificate before it has built the bands of the new placement.
      const read = model.tierBands.length || tier === undefined ? model : { ...model, tierBands: [{ tier, groups: [] }] };
      if (!transitTiers(read, link).some(tier => spanLaneId(link.id, tier) === blocker.id)) return `invalid span lane owner ${owner.id}`;
    }
    const { from, to } = link.attachments;
    if ((from.node === duo.left && to.node === duo.right) || (from.node === duo.right && to.node === duo.left)) return `duo link ${owner.id} cannot obstruct its own strip`;
  } else return 'unknown strip obstruction kind';
}
