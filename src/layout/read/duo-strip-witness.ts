import { spanLaneId } from '../lane-kind.js';
import { nodeTierIfAny, transitTiers } from './tier.js';
import { rectOverlap } from '../../geometry/planar.js';
import type { Rect } from '../../model/geometry.js';
import type { DuoStripWitness, LayoutDuo, LayoutModel } from '../../model/layout.js';

export function readableStripBox(box: Rect | undefined): box is Rect {
  return box != null && [box.x, box.y, box.width, box.height, box.x + box.width, box.y + box.height].every(Number.isFinite)
    && box.width > 0 && box.height > 0;
}

/** A refusal must name a lane that could occupy this duo's strip: its owner exists and is no link of the duo. The retry has no such strip. */
export function duoWitnessFault(model: LayoutModel, duo: LayoutDuo, witness: DuoStripWitness): string | undefined {
  const { strip, blocker } = witness;
  if (!readableStripBox(strip) || blocker == null || typeof blocker.id !== 'string' || !readableStripBox(blocker.bounds)
    || !rectOverlap(strip, blocker.bounds)) return 'unreadable strip obstruction';
  const owner = blocker.owner;
  if (owner == null || typeof owner !== 'object' || !('id' in owner) || typeof owner.id !== 'string') return 'unreadable strip obstruction owner';
  if (blocker.kind !== 'lane') return 'unknown strip obstruction kind';
  if (owner.kind === 'mesh-bus' && model.meshBuses?.some(bus => bus.id === owner.id)) return undefined;
  const link = model.links.find(link => link.id === owner.id);
  if (owner.kind !== 'link' || link?.attachments === undefined) return `invalid lane owner ${owner.id}`;
  if (blocker.id.startsWith('span:')) {
    const tier = nodeTierIfAny(model, duo.left);
    // The command can read the certificate before it has built the bands of the new placement.
    const read = model.tierBands.length || tier === undefined ? model : { ...model, tierBands: [{ tier, groups: [] }] };
    if (!transitTiers(read, link).some(tier => spanLaneId(link.id, tier) === blocker.id)) return `invalid span lane owner ${owner.id}`;
  }
  const { from, to } = link.attachments;
  if ((from.node === duo.left && to.node === duo.right) || (from.node === duo.right && to.node === duo.left)) return `duo link ${owner.id} cannot obstruct its own strip`;
}
