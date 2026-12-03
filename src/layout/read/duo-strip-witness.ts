import { spanLaneId } from '../lane-kind.js';
import { nodeTierIfAny, transitTiers } from './tier.js';
import { rectOverlap } from '../../geometry/planar.js';
import type { Rect } from '../../model/geometry.js';
import { stageReached, type DuoStripWitness, type LayoutDuo, type LayoutLink, type LayoutModel } from '../../model/layout.js';
import { effectiveLayer } from '../../score/model.js';

export function readableStripBox(box: Rect | undefined): box is Rect {
  return box != null && [box.x, box.y, box.width, box.height, box.x + box.width, box.y + box.height].every(Number.isFinite)
    && box.width > 0 && box.height > 0;
}

/** The ledger facts a lane owner needs, or `undefined` before stage 1 has the ledger (`resolve` reads the input first). */
function ledgerOf(model: LayoutModel): { courses: Set<string>; spans: Set<string>; laneOwners: Set<string> } | undefined {
  if (model.reservations === undefined && !stageReached(model.stage, 'sides-one')) return undefined;
  const entries = (model.reservations ?? []) as readonly { kind: string; payload: Record<string, unknown> }[];
  const links = (kind: string, read: (payload: Record<string, unknown>) => unknown): Set<string> =>
    new Set(entries.filter(entry => entry.kind === kind).map(entry => read(entry.payload)).filter((id): id is string => typeof id === 'string'));
  return { courses: links('course', payload => (payload.course as { link?: unknown } | undefined)?.link),
    spans: links('spanChord', payload => payload.link), laneOwners: links('laneOwner', payload => payload.link) };
}

/**
 * Whether the lane `id` can be the lane of `owner` in the duo's sub-tier: the id names its owner and its kind, and restore can read the one
 * fact behind that kind (R5, R11). A transit or span lane: the link transits the duo's sub-tier (a span also needs its span reservation). A gap
 * or perimeter lane: the link has a course. A side lane: the link owns a lane hint. A riser or trunk lane: the mesh bus exists (a riser in the
 * duo's sub-tier).
 */
function laneOwnerFault(model: LayoutModel, duo: LayoutDuo, id: string, owner: { kind: string; id: string }): string | undefined {
  const tier = nodeTierIfAny(model, duo.left), ledger = ledgerOf(model);
  const bus = (name: string): boolean => owner.kind === 'mesh-bus' && owner.id === name && model.meshBuses?.some(item => item.id === name) === true;
  let match: RegExpExecArray | null;
  if ((match = /^riser:(.+):(\d+)$/.exec(id)) !== null) return bus(match[1]!) && Number(match[2]) === tier ? undefined : `invalid riser lane owner ${owner.id}`;
  if ((match = /^trunk:(.+)$/.exec(id)) !== null) return bus(match[1]!) ? undefined : `invalid trunk lane owner ${owner.id}`;
  const link = owner.kind === 'link' ? model.links.find(item => item.id === owner.id) : undefined;
  if (link?.attachments === undefined) return `invalid lane owner ${owner.id}`;
  const { from, to } = link.attachments;
  if ((from.node === duo.left && to.node === duo.right) || (from.node === duo.right && to.node === duo.left)) return `duo link ${owner.id} cannot obstruct its own strip`;
  // The command can read the certificate before it has built the bands of the new placement.
  const read = model.tierBands.length || tier === undefined ? model : { ...model, tierBands: [{ tier, groups: [] }] };
  const transits = tier !== undefined && transitTiers(read, link).includes(tier);
  if ((match = /^lane:(".*"):(\d+)$/.exec(id)) !== null) {
    let named: unknown;
    try { named = JSON.parse(match[1]!); } catch { named = undefined; }
    return named === link.id && Number(match[2]) === tier && transits ? undefined : `invalid transit lane owner ${owner.id}`;
  }
  if (id.startsWith('span:')) {
    return id === spanLaneId(link.id, tier ?? NaN) && transits && (ledger === undefined || ledger.spans.has(link.id)) ? undefined : `invalid span lane owner ${owner.id}`;
  }
  if ((match = /^gap-lane:(.+):(\d+)$/.exec(id)) !== null || (match = /^perimeter:(.+)$/.exec(id)) !== null) {
    return match[1] === link.id && (ledger === undefined || ledger.courses.has(link.id)) ? undefined : `invalid course lane owner ${owner.id}`;
  }
  if ((match = /^side-lane:(.+)$/.exec(id)) !== null) {
    return match[1] === link.id && (ledger === undefined || ledger.laneOwners.has(link.id)) ? undefined : `invalid side lane owner ${owner.id}`;
  }
  return `unknown lane ${id}`;
}

/** A refusal must name a lane that could occupy this duo's strip: the lane's owner can cause it (`laneOwnerFault`). The retry has no such strip. */
export function duoWitnessFault(model: LayoutModel, duo: LayoutDuo, witness: DuoStripWitness): string | undefined {
  const { strip, blocker } = witness;
  if (!readableStripBox(strip) || blocker == null || typeof blocker.id !== 'string' || !readableStripBox(blocker.bounds)
    || !rectOverlap(strip, blocker.bounds)) return 'unreadable strip obstruction';
  const owner = blocker.owner;
  if (owner == null || typeof owner !== 'object' || !('id' in owner) || typeof owner.id !== 'string') return 'unreadable strip obstruction owner';
  if (blocker.kind !== 'lane') return 'unknown strip obstruction kind';
  const fault = laneOwnerFault(model, duo, blocker.id, owner);
  if (fault !== undefined) return fault;
  // The retry still reserves the lane: its owner needs it without the duo too.
  if (stageReached(model.stage, 'lanes') && !model.lanes.some(lane => lane.id === blocker.id && lane.owner.kind === owner.kind && lane.owner.id === owner.id)) {
    return `lane ${blocker.id} is not reserved in the retry`;
  }
}

/**
 * A routed link from a duo node to a node of its own sub-tier (or a flank beside it) that is no duo link: a level link, and the node of the
 * duo it leaves. The `pass` refusal can name only such a link. Restore reads this without the seat of the refused duo (R5).
 */
export function duoLevelLink(model: LayoutModel, duo: Pick<LayoutDuo, 'left' | 'right'>, link: LayoutLink): string | undefined {
  if (link.attachments === undefined || effectiveLayer(link) !== 'routed') return undefined;
  const { from, to } = link.attachments;
  const members = [duo.left, duo.right];
  if (members.includes(from.node) === members.includes(to.node)) return undefined;
  const [own, far] = members.includes(from.node) ? [from.node, to.node] : [to.node, from.node];
  const group = (id: string) => model.groups[model.document.nodes[id]?.group ?? ''];
  const flank = (id: string): boolean => group(id)?.flank !== undefined;
  const tier = group(own)?.tier;
  const level = flank(own) !== flank(far) || (!flank(far) && tier !== undefined && tier === group(far)?.tier);
  return level ? own : undefined;
}

/**
 * A `pass` refusal names a routed link with one end on its duo (no duo link) that exists. From stage 4 on, when the sub-tiers are final (a group
 * lift can change them after stage 1), the link must also be level (`duoLevelLink`).
 */
export function duoPassFault(model: LayoutModel, duo: LayoutDuo, link: unknown): string | undefined {
  const found = typeof link === 'string' ? model.links.find(item => item.id === link) : undefined;
  if (found?.attachments === undefined || effectiveLayer(found) !== 'routed') return `invalid pass link ${String(link)}`;
  const ends = [found.attachments.from.node, found.attachments.to.node].filter(id => id === duo.left || id === duo.right).length;
  if (ends !== 1) return `invalid pass link ${String(link)}`;
  if (stageReached(model.stage, 'skeleton') && duoLevelLink(model, duo, found) === undefined) return `pass link ${String(link)} is not level`;
}
