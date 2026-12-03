import { courseLaneIds, spanLaneId } from '../lane-kind.js';
import { nodeTierIfAny, transitTiers } from './tier.js';
import { seatPassesPartner } from './peer-side.js';
import { rectOverlap } from '../../geometry/planar.js';
import type { Rect } from '../../model/geometry.js';
import { stageReached, type Course, type DuoStripWitness, type PeerSeat, type LayoutDuo, type LayoutLink, type LayoutModel } from '../../model/layout.js';
import { effectiveLayer } from '../../score/model.js';

export function readableStripBox(box: Rect | undefined): box is Rect {
  return box != null && [box.x, box.y, box.width, box.height, box.x + box.width, box.y + box.height].every(Number.isFinite)
    && box.width > 0 && box.height > 0;
}

/**
 * The ledger facts a lane owner needs. An absent ledger holds no evidence: a saved model of any stage, also of stage 1, carries the ledger of
 * its run, and the live run gives `resolve` its ledger before the duo input is read (R5).
 */
function ledgerOf(model: LayoutModel): { courses: readonly Pick<Course, 'link' | 'kind' | 'runs'>[]; spans: Set<string>; laneOwners: Set<string> } {
  const entries = (Array.isArray(model.reservations) ? model.reservations : []) as readonly { kind: string; payload: Record<string, unknown> }[];
  const links = (kind: string, read: (payload: Record<string, unknown>) => unknown): Set<string> =>
    new Set(entries.filter(entry => entry.kind === kind).map(entry => read(entry?.payload ?? {})).filter((id): id is string => typeof id === 'string'));
  const courses = entries.filter(entry => entry?.kind === 'course').map(entry => (entry.payload ?? {})['course'] as Partial<Course> | undefined)
    .filter((course): course is Course => course != null && typeof course.link === 'string' && typeof course.kind === 'string' && Array.isArray(course.runs));
  return { courses, spans: links('spanChord', payload => payload.link), laneOwners: links('laneOwner', payload => payload.link) };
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
    return id === spanLaneId(link.id, tier ?? NaN) && transits && ledger.spans.has(link.id) ? undefined : `invalid span lane owner ${owner.id}`;
  }
  // A course lane: one of the ids that a course of the link in the ledger owns (`courseLaneIds`; a gap index other than 0, or 1 of a bypass, has no writer).
  if (id.startsWith('gap-lane:') || id.startsWith('perimeter:')) {
    return ledger.courses.some(course => course.link === link.id && courseLaneIds(course).includes(id)) ? undefined : `invalid course lane owner ${owner.id}`;
  }
  if ((match = /^side-lane:(.+)$/.exec(id)) !== null) {
    return match[1] === link.id && ledger.laneOwners.has(link.id) ? undefined : `invalid side lane owner ${owner.id}`;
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
 * Why the stored seat of a `pass` refusal contradicts the document, or `undefined`. The seat is the stage-5 fact the face vote read for the far
 * end (`peerSeat`); the retry has no such seat, so restore checks that the fact can stand in this document, and nothing that the allocator decides.
 * A row seat is an order of the one row that holds both ends, with the duo side by side, left first (the stage-4 seat). A flank seat names the
 * far end's flank side. A centre seat has two finite centres of two other groups, neither a flank.
 */
function passSeatFault(model: LayoutModel, duo: Pick<LayoutDuo, 'left' | 'right'>, own: string, far: string, seat: unknown): string | undefined {
  if (seat == null || typeof seat !== 'object') return 'unreadable pass seat';
  const fact = seat as Partial<Record<string, unknown>>;
  const group = (id: string) => model.groups[model.document.nodes[id]?.group ?? ''];
  const ownGroup = group(own), farGroup = group(far);
  if (ownGroup === undefined || farGroup === undefined || ownGroup.flank !== undefined) return 'pass seat contradicts the document';
  switch (fact.kind) {
    case 'row': {
      const order = fact.order;
      if (!Array.isArray(order) || order.some(id => typeof id !== 'string') || new Set(order).size !== order.length) return 'unreadable pass seat';
      const members = ownGroup.nodes;
      const fits = ownGroup === farGroup && order.length === members.length && order.every(id => members.includes(id as string))
        && order.indexOf(duo.right) === order.indexOf(duo.left) + 1;
      return fits && Object.keys(fact).length === 2 ? undefined : 'pass seat contradicts the row';
    }
    case 'flank':
      return fact.end === 'far' && farGroup.flank !== undefined && fact.align === farGroup.flank.align && Object.keys(fact).length === 3
        ? undefined : 'pass seat contradicts the flank';
    case 'centre':
      return ownGroup !== farGroup && farGroup.flank === undefined && typeof fact.own === 'number' && typeof fact.far === 'number'
        && Number.isFinite(fact.own) && Number.isFinite(fact.far) && Object.keys(fact).length === 3 ? undefined : 'pass seat contradicts the groups';
    default:
      return 'unreadable pass seat';
  }
}

/**
 * A `pass` refusal names a routed link with one end on its duo (no duo link) that exists, and the stage-5 seat that proves the far end stands past
 * the partner: the seat must fit the document (`passSeatFault`) and pass the same predicate as the writer (`seatPassesPartner`). From stage 4 on,
 * when the sub-tiers are final (a group lift can change them after stage 1), the link must also be level (`duoLevelLink`).
 */
export function duoPassFault(model: LayoutModel, duo: LayoutDuo, entry: { link?: unknown; seat?: unknown }): string | undefined {
  const link = entry.link;
  const found = typeof link === 'string' ? model.links.find(item => item.id === link) : undefined;
  if (found?.attachments === undefined || effectiveLayer(found) !== 'routed') return `invalid pass link ${String(link)}`;
  const ends = [found.attachments.from.node, found.attachments.to.node].filter(id => id === duo.left || id === duo.right).length;
  if (ends !== 1) return `invalid pass link ${String(link)}`;
  if (stageReached(model.stage, 'skeleton') && duoLevelLink(model, duo, found) === undefined) return `pass link ${String(link)} is not level`;
  const { from, to } = found.attachments;
  const [own, far] = from.node === duo.left || from.node === duo.right ? [from.node, to.node] : [to.node, from.node];
  const fault = passSeatFault(model, duo, own, far, entry.seat);
  if (fault !== undefined) return `${fault} (pass link ${String(link)})`;
  if (!seatPassesPartner(duo, own, far, entry.seat as PeerSeat)) return `pass link ${String(link)} does not pass the partner`;
}
