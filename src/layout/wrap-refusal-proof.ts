import { authoredSide } from './grid-chains.js';
import { near } from '../geometry/planar.js';
import { bundleOrderProofHolds } from './wrap-bundle-order.js';
import { equal } from '../model/json-equality.js';
import type { PortRef } from '../model/document.js';
import type { LayoutLink, LayoutModel, WrapOverlayClaim, WrapOverlayTrial, WrapProofRun, WrapRefusalProof } from '../model/layout.js';
import type { Rect } from '../model/geometry.js';
import { compareId, portId, portIdName } from './skeleton-graph.js';
import { linkVisible } from '../score/model.js';
import { wrapCanton } from './read/lines.js';
import { strictCrossing } from './read/crossings.js';
import { segmentHitsArea } from '../score/geometry.js';
import { linkStrokeWidth, pillPaintReach } from '../theme/geometry.js';
import { checkedWrapBarTrial, checkedWrapOverlayTrial } from './mutation.js';
import { publishedOverlayPath, sharedBlockers } from './overlay-paths.js';
import { stemPairProofHolds } from './wrap-face-geometry.js';

export type WrapDrop = { link: LayoutLink; own: PortRef; far: PortRef; end: 'from' | 'to'; side: 'top' | 'bottom' };
type BarCrossing = Extract<WrapRefusalProof, { kind: 'overlay-beyond-bar' }>['crossings'][number];
type BarApproach = BarCrossing & { beside: boolean };
const crossingId = ({ link, bar }: BarCrossing): string => JSON.stringify([link, bar]);
// Bar id is the last key when one link crosses two bars.
const crossingOrder = (a: BarCrossing, b: BarCrossing): number => compareId(a.link, b.link) || compareId(a.bar, b.bar);

/** An installed bar port only fails its slot when its anchor stands away from the member port. */
export const displacedBarSlot = (wanted: number, given: number): boolean => !near(wanted, given);

/** An overlay feed has exactly one end in the named member. Its other end can share a head. */
export function wrapOverlayFeed(model: LayoutModel, group: string, link: LayoutLink): boolean {
  if (link.layer !== 'overlay' || link.technique === 'stub' || link.meshBus !== undefined || !link.attachments) return false;
  const { from, to } = link.attachments, cell = (node: string) => model.document.nodes[node]?.group;
  return (cell(from.node) === group) !== (cell(to.node) === group);
}

function wrapOverlayPill(model: LayoutModel, group: string, link: LayoutLink, node: string): boolean {
  const ends = link.attachments;
  if (ends === undefined || link.layer !== 'overlay' || link.technique === 'stub' || link.meshBus !== undefined
    || ends.from.node === node || ends.to.node === node) return false;
  return [node, ends.from.node, ends.to.node].some(id => model.document.nodes[id]?.group === group);
}

export function crossedWrapFeeds(model: LayoutModel, group: string, one: LayoutLink, a: WrapProofRun, other: LayoutLink, b: WrapProofRun): boolean {
  return wrapOverlayFeed(model, group, one) && wrapOverlayFeed(model, group, other) && strictCrossing(a, b);
}

export function wrapHitsPill(model: LayoutModel, group: string, link: LayoutLink, run: WrapProofRun, ref: PortRef, box: Rect): boolean {
  const stroke = linkStrokeWidth(link);
  return ref.anonymous !== true && wrapOverlayPill(model, group, link, ref.node)
    && linkVisible(model, link) && stroke > 0 && segmentHitsArea({ ...run, owner: link.owner }, box, pillPaintReach(stroke));
}

/** Read the resolved routed drops in stable own-port order. Resolve checks row eligibility separately. */
export function wrapDropsOf(model: LayoutModel, group: string): WrapDrop[] {
  const tier = model.groups[group]!.tier;
  const drops: WrapDrop[] = [];
  for (const link of model.links) {
    if (link.layer !== 'routed' || link.attachments === undefined) continue;
    for (const end of ['from', 'to'] as const) {
      const own = link.attachments[end], far = link.attachments[end === 'from' ? 'to' : 'from'];
      if (model.document.nodes[own.node]?.group !== group) continue;
      const farGroup = model.document.nodes[far.node]?.group;
      const farTier = farGroup === undefined ? undefined : model.groups[farGroup]?.tier;
      if (tier === undefined || farTier === undefined || tier === farTier) continue;
      drops.push({ link, own, far, end, side: farTier < tier ? 'top' : 'bottom' });
    }
  }
  // An eligible face has one link per port. Link id is the last key when probing a bad record.
  return drops.sort((a, b) => compareId(portId(a.own), portId(b.own)) || compareId(a.link.id, b.link.id));
}

/** Resolved owners of approaches that may need room across a bar feeding the row. */
export function overlayBarApproaches(model: LayoutModel, group: string, drops: readonly WrapDrop[]): BarApproach[] {
  const tier = model.groups[group]!.tier!;
  const bars = [...new Set(drops.map(drop => model.document.nodes[drop.far.node]!.group))]
    .filter(id => model.document.groups[id]?.shape === 'bar').sort(compareId);
  if (!bars.length) return [];
  const crossings: BarApproach[] = [];
  for (const link of model.links) {
    if (link.layer !== 'overlay' || link.technique === 'stub' || !link.attachments) continue;
    const [a, b] = [link.attachments.from, link.attachments.to].map(ref => model.document.nodes[ref.node]!.group);
    if (a === b || (a !== group && b !== group)) continue;
    const target = (a === group ? b : a)!;
    const far = model.groups[target]?.tier;
    if (far === undefined) continue;
    for (const bar of bars) {
      const between = model.groups[bar]!.tier!;
      const beside = between === far && target !== bar;
      if (beside || (between > Math.min(tier, far) && between < Math.max(tier, far))) crossings.push({ link: link.id, bar, beside });
    }
  }
  return crossings.sort(crossingOrder);
}

const barSlotText = {
  transit: 'The drop needs a transit lane.',
  prediction: 'The slot does not stand at the member port.',
  installed: 'The installed slot does not stand at the member port.',
  path: 'The path is not a fixed vertical drop across the reserved interval.',
} as const;

/** Two or more authored merge members require a counted trunk and thus turns. */
export function countedBundleMerge(model: LayoutModel, bundle: string): boolean {
  return model.links.filter(link => link.bundle === bundle && model.document.links[link.sourceIndex]?.route === 'merge').length > 1;
}

export function wrapRefusalText(proof: WrapRefusalProof): string {
  switch (proof.kind) {
    case 'face-pitch': return proof.node + '.' + proof.side + ' gives ' + proof.links.join(' and ')
      + ' ' + proof.pitch + ' px pitch. They need ' + proof.need + ' px.';
    case 'stem-pair': return proof.node + ' gives ' + proof.top + ' (top) and ' + proof.bottom
      + ' (bottom) ' + proof.distance + ' px between stems. They need ' + proof.need + ' px.';
    case 'far-face': return proof.link + ' needs facing ports ' + portIdName(proof.own) + ' and ' + portIdName(proof.far) + '.';
    case 'stem-blocked': {
      const { kind, id } = proof.blocker, name = kind === 'bar-name' ? 'the name on bar' : kind;
      return proof.link + ' does not clear ' + name + ' ' + (kind === 'port' ? portIdName(id) : id) + '.';
    }
    case 'overlay-beyond-bar': return 'No reserved overlay approach for '
      + [...proof.crossings].sort(crossingOrder).map(({ link, bar }) => link + ' beyond bar ' + bar).join(', ') + '.';
    case 'bundle-order': return proof.node + '.' + proof.side + ' orders '
      + proof.ports.map(portIdName).join(', ') + ' across ' + proof.bundles.join(', ') + '.';
    case 'bundle-bent': {
      const subject = proof.bundle + ' at ' + portIdName(proof.port);
      if (proof.why === 'counted-merge') return subject + ' cannot keep ' + proof.link + ' straight with a counted merge.';
      if (proof.why === 'bar-member') return subject + ' wants x=' + proof.wanted + ', got x=' + proof.given + '.';
      return subject + ' cannot keep the neighbouring drop ' + proof.displaced.link + ' straight. '
        + portIdName(proof.displaced.port) + ' wants x=' + proof.displaced.wanted + ', got x=' + proof.displaced.given + '.';
    }
    case 'bar-slot': return proof.link + ' at ' + portIdName(proof.port) + ' wants x=' + proof.wanted
      + ', got x=' + String(proof.given ?? 'none') + '. ' + barSlotText[proof.why];
    case 'overlay-crossed': return proof.links.join(' and ') + ' still cross when the row wraps.';
    case 'overlay-pill': return proof.link + ' does not clear the painted pill ' + portIdName(proof.port) + '.';
    case 'label-side': return proof.link + ' has no side for its label beside ' + proof.blockers.join(', ') + '.';
  }
}

export function provedRefusal(proof: WrapRefusalProof) {
  return { refusal: proof.kind, text: wrapRefusalText(proof), proof };
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const pieceNumber = (index: number): boolean => Number.isSafeInteger(index) && index >= 0;

/** Find both path pieces or the pill on the checked trial. A claim carries IDs and indices, not coordinates. */
function overlayWrapProofHolds(model: LayoutModel, group: string, proof: WrapOverlayClaim & { trial: WrapOverlayTrial }): boolean {
  const keys = proof.kind === 'overlay-crossed' ? ['kind', 'trial', 'links', 'pieces'] : ['kind', 'trial', 'link', 'port', 'piece'];
  if (Object.keys(proof).some(key => !keys.includes(key)) || wrapCanton(model, model.groups[group]) === undefined) return false;
  if (proof.kind === 'overlay-crossed' && (!Array.isArray(proof.links) || proof.links.length !== 2
    || proof.links.some(id => typeof id !== 'string') || compareId(proof.links[0], proof.links[1]) >= 0
    || !Array.isArray(proof.pieces) || proof.pieces.length !== 2 || !proof.pieces.every(pieceNumber))) return false;
  if (proof.kind === 'overlay-pill' && (typeof proof.link !== 'string' || typeof proof.port !== 'string' || !pieceNumber(proof.piece))) return false;
  const ids = proof.kind === 'overlay-crossed' ? proof.links : [proof.link];
  if (!Array.isArray(proof.trial?.paths) || proof.trial.paths.length !== ids.length
    || proof.trial.paths.some((entry, index) => entry?.link !== ids[index])) return false;
  const trial = checkedWrapOverlayTrial(model, group, proof.trial.layout);
  if (trial === undefined) return false;
  const blockers = sharedBlockers(trial);
  const pathPiece = (id: string, index: number) => {
    const link = trial.links.find(item => item.id === id);
    const path = proof.trial.paths.find(item => item.link === id)?.path;
    if (link?.layer !== 'overlay' || link.technique === 'stub' || link.removed === true
      || link.meshBus !== undefined || link.attachments === undefined || path === undefined
      || !equal(path, publishedOverlayPath(trial, link, blockers))) return undefined;
    const piece = path.segments[index];
    return piece === undefined ? undefined : { link, piece };
  };
  if (proof.kind === 'overlay-crossed') {
    const one = pathPiece(proof.links[0], proof.pieces[0]), two = pathPiece(proof.links[1], proof.pieces[1]);
    return one !== undefined && two !== undefined && crossedWrapFeeds(trial, group, one.link, one.piece, two.link, two.piece);
  }
  const one = pathPiece(proof.link, proof.piece);
  const port = Object.values(trial.nodes).flatMap(node => node.ports).find(port => portId(port.ref) === proof.port);
  return one !== undefined && port?.pill !== undefined && wrapHitsPill(trial, group, one.link, one.piece, port.ref, port.pill.bounds);
}

/**
 * A stem or installed-slot refusal holds only if the row-wrap check, run on its own checked checkpoint, raises the same proof there.
 * The blocker, the stem corridor, the wanted x and the installed x are then read from that geometry, not from the record (R5).
 */
function barTrialProofHolds(model: LayoutModel, group: string, proof: Extract<WrapRefusalProof, { kind: 'stem-blocked' | 'bar-slot' }>): boolean {
  const { trial, ...claim } = proof;
  if (trial === null || typeof trial !== 'object' || Object.keys(trial).some(key => key !== 'layout')) return false;
  if (claim.kind === 'bar-slot' && claim.why !== 'installed') return false;
  const raised = checkedWrapBarTrial(model, group, trial.layout);
  return raised !== undefined && raised.some(item => equal(item, claim));
}

/** Check the topology of the recorded owners, without trying to replay the failed placement. */
export function wrapProofHolds(model: LayoutModel, group: string, proof: WrapRefusalProof): boolean {
  if (proof.kind === 'overlay-crossed' || proof.kind === 'overlay-pill') {
    return overlayWrapProofHolds(model, group, proof);
  }
  const drops = wrapDropsOf(model, group);
  if (proof.kind === 'overlay-beyond-bar') {
    const expected = new Map(overlayBarApproaches(model, group, drops).map(item => [crossingId(item), item]));
    if (!Array.isArray(proof.crossings) || !proof.crossings.length) return false;
    if (!proof.crossings.every(crossing => crossing && expected.delete(crossingId(crossing)))) return false;
    // An intervening tier always lacks an approach reservation. Only a sibling
    // on that tier can clear on the placed x span and be absent from the refusal.
    return [...expected.values()].every(item => item.beside);
  }
  if (proof.kind === 'face-pitch') {
    if (!Array.isArray(proof.links) || proof.links.length !== 2 || proof.links[0] === proof.links[1]
      || !finite(proof.pitch) || !finite(proof.need) || proof.pitch < 0 || proof.need <= proof.pitch) return false;
    return proof.links.every(id => drops.some(drop => drop.link.id === id && drop.own.node === proof.node && drop.side === proof.side));
  }
  if (proof.kind === 'stem-pair') return stemPairProofHolds(model, proof, drops);
  if (proof.kind === 'bundle-order') return bundleOrderProofHolds(model, drops, proof);
  if ((proof.kind === 'stem-blocked' || proof.kind === 'bar-slot') && proof.trial !== undefined) return barTrialProofHolds(model, group, proof);
  const drop = drops.find(item => item.link.id === proof.link);
  if (drop === undefined) return false;
  switch (proof.kind) {
    // A blocker is another drop of the row on the same face; the label is authored (`labelSideFault`).
    case 'label-side': return (model.document.links[drop.link.sourceIndex]?.label ?? '') !== '' && Array.isArray(proof.blockers)
      && proof.blockers.length > 0 && new Set(proof.blockers).size === proof.blockers.length
      && proof.blockers.every((id, at) => typeof id === 'string' && id !== drop.link.id && (at === 0 || compareId(proof.blockers[at - 1]!, id) < 0)
        && drops.some(item => item.link.id === id && item.side === drop.side));
    case 'far-face': return proof.own === portId(drop.own) && proof.far === portId(drop.far);
    case 'bundle-bent': {
      if (typeof proof.bundle !== 'string' || drop.link.bundle !== proof.bundle || proof.port !== portId(drop.far)) return false;
      if (proof.why === 'counted-merge') return model.document.links[drop.link.sourceIndex]?.route === 'merge' && countedBundleMerge(model, proof.bundle);
      if (proof.why === 'bar-member') return finite(proof.wanted) && finite(proof.given) && !near(proof.wanted, proof.given)
        && model.document.groups[model.document.nodes[drop.far.node]!.group]?.shape === 'bar';
      if (proof.why !== 'bar-neighbour' || !proof.displaced || typeof proof.displaced !== 'object'
        || !finite(proof.displaced.wanted) || !finite(proof.displaced.given) || near(proof.displaced.wanted, proof.displaced.given)
        || proof.port === proof.displaced.port || model.document.groups[model.document.nodes[drop.far.node]!.group]?.shape !== 'bar') return false;
      const neighbour = model.links.find(link => link.id === proof.displaced.link);
      const ends = neighbour?.attachments;
      if (neighbour?.layer !== 'routed' || neighbour.groupLink !== undefined || neighbour.technique === 'stub' || !ends
        || (neighbour.bundle !== undefined && countedBundleMerge(model, neighbour.bundle))) return false;
      const own = [ends.from, ends.to].find(ref => ref.node === drop.far.node && portId(ref) === proof.displaced.port);
      if (!own) return false;
      const other = own === ends.from ? ends.to : ends.from;
      const portIds = [portId(own), portId(other)];
      if (model.links.some(link => link.id !== neighbour.id && link.attachments !== undefined
        && [link.attachments.from, link.attachments.to].some(ref => portIds.includes(portId(ref))))) return false;
      const outside = model.document.nodes[other.node]!.group, bar = model.document.nodes[own.node]!.group;
      if (outside === group || model.document.groups[outside]?.shape === 'bar') return false;
      const fromTier = model.groups[outside]!.tier!, toTier = model.groups[bar]!.tier!;
      if (fromTier === toTier || Object.values(model.groups).some(group => group.tier !== undefined
        && group.tier > Math.min(fromTier, toTier) && group.tier < Math.max(fromTier, toTier))) return false;
      const toward = fromTier < toTier ? 'top' : 'bottom';
      const barSide = authoredSide(model, own), otherSide = authoredSide(model, other);
      return (barSide === undefined || barSide === toward)
        && (otherSide === undefined || otherSide === (toward === 'top' ? 'bottom' : 'top'));
    }
    // The installed slot is measured on the rejected checkpoint, so its record must keep that checkpoint (above).
    case 'bar-slot': return proof.why !== 'installed' && proof.port === portId(drop.far) && finite(proof.wanted)
      && (proof.given === null || finite(proof.given)) && Object.hasOwn(barSlotText, proof.why)
      && model.document.groups[model.document.nodes[drop.far.node]!.group]?.shape === 'bar';
    // Only the stage-5 plan raises a stem refusal before a checkpoint exists: a near-line member of the same row blocks the far-line stem.
    // Every corridor and bar-crossing blocker is found on a checkpoint and keeps it (above).
    case 'stem-blocked': {
      const blocker = proof.blocker;
      return blocker !== null && typeof blocker === 'object' && blocker.kind === 'node' && typeof blocker.id === 'string'
        && blocker.id !== drop.own.node && blocker.id !== drop.far.node && model.document.nodes[blocker.id]?.group === model.document.nodes[drop.own.node]?.group;
    }
    default: return false;
  }
}
