import { authoredSide } from './grid-chains.js';
import { near } from '../geometry/planar.js';
import { bundleOrderProofHolds } from './wrap-bundle-order.js';
import { orderedNodeIds } from '../model/model.js';
import type { PortRef } from '../model/document.js';
import type { LayoutLink, LayoutModel, WrapProofRun, WrapRefusalProof } from '../model/layout.js';
import type { Rect } from '../model/geometry.js';
import { compareId, portId, portIdName } from './skeleton-graph.js';
import { groupHasEndpoint } from '../score/model.js';
import { wrapCanton } from './read/lines.js';
import { strictCrossing } from './read/crossings.js';
import { segmentHitsArea } from '../score/geometry.js';
import { linkStrokeWidth, pillPaintReach } from '../theme/geometry.js';

export type WrapDrop = { link: LayoutLink; own: PortRef; far: PortRef; end: 'from' | 'to'; side: 'top' | 'bottom' };

/** An installed bar port only fails its slot when its anchor stands away from the member port. */
export const displacedBarSlot = (wanted: number, given: number): boolean => !near(wanted, given);

/** An overlay fan through the named member has one remote head and separate wrapped ends. */
export function wrapOverlayHead(model: LayoutModel, group: string, link: LayoutLink): string | undefined {
  if (link.layer !== 'overlay' || link.technique === 'stub' || link.meshBus !== undefined || !link.attachments) return undefined;
  const { from, to } = link.attachments, cell = (node: string) => model.document.nodes[node]?.group;
  if (cell(from.node) === group && cell(to.node) !== group) return to.node;
  if (cell(to.node) === group && cell(from.node) !== group) return from.node;
  return undefined;
}

export function wrapOverlayPill(model: LayoutModel, group: string, link: LayoutLink, node: string): boolean {
  const ends = link.attachments;
  if (ends === undefined || link.layer !== 'overlay' || link.technique === 'stub' || link.meshBus !== undefined
    || ends.from.node === node || ends.to.node === node) return false;
  return [node, ends.from.node, ends.to.node].some(id => model.document.nodes[id]?.group === group);
}

export const paintedWrapContact = (link: LayoutLink, run: WrapProofRun, box: Rect): boolean =>
  segmentHitsArea({ ...run, owner: link.owner }, box, pillPaintReach(linkStrokeWidth(link)));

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
    case 'far-face': return proof.link + ' needs facing ports ' + portIdName(proof.own) + ' and ' + portIdName(proof.far) + '.';
    case 'stem-blocked': {
      const { kind, id } = proof.blocker, name = kind === 'bar-name' ? 'the name on bar' : kind;
      return proof.link + ' does not clear ' + name + ' ' + (kind === 'port' ? portIdName(id) : id) + '.';
    }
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
    case 'overlay-crossed': return proof.links.join(' and ') + ' still cross in the wrapped fan.';
    case 'overlay-pill': return proof.link + ' does not clear the painted pill ' + portIdName(proof.port) + '.';
  }
}

export function provedRefusal(proof: WrapRefusalProof) {
  return { refusal: proof.kind, text: wrapRefusalText(proof), proof };
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const finiteRun = (run: WrapProofRun | undefined): run is WrapProofRun => run !== undefined
  && finite(run?.from?.x) && finite(run?.from?.y) && finite(run?.to?.x) && finite(run?.to?.y);

/** Check the topology of the recorded owners, without trying to replay the failed placement. */
export function wrapProofHolds(model: LayoutModel, group: string, proof: WrapRefusalProof): boolean {
  if (proof.kind === 'overlay-crossed' || proof.kind === 'overlay-pill') {
    if (wrapCanton(model, model.groups[group]) === undefined) return false;
    if (proof.kind === 'overlay-crossed') {
      if (!Array.isArray(proof.links) || proof.links.length !== 2 || compareId(proof.links[0], proof.links[1]) >= 0
        || !Array.isArray(proof.runs) || proof.runs.length !== 2 || !finiteRun(proof.runs[0]) || !finiteRun(proof.runs[1])
        || !strictCrossing(proof.runs[0], proof.runs[1])) return false;
      const links = proof.links.map(id => model.links.find(link => link.id === id));
      const heads = links.map(link => link === undefined ? undefined : wrapOverlayHead(model, group, link));
      return heads[0] !== undefined && heads[0] === heads[1];
    }
    const link = model.links.find(item => item.id === proof.link);
    const box = proof.box;
    return link !== undefined && finiteRun(proof.run) && finite(box?.x) && finite(box?.y) && finite(box?.width) && finite(box?.height)
      && box.width > 0 && box.height > 0 && paintedWrapContact(link, proof.run, box)
      && Object.values(model.nodes).some(node => wrapOverlayPill(model, group, link, node.id)
      && node.ports.some(port => port.ref.anonymous !== true && portId(port.ref) === proof.port));
  }
  const drops = wrapDropsOf(model, group);
  if (proof.kind === 'face-pitch') {
    if (!Array.isArray(proof.links) || proof.links.length !== 2 || proof.links[0] === proof.links[1]
      || !finite(proof.pitch) || !finite(proof.need) || proof.pitch < 0 || proof.need <= proof.pitch) return false;
    return proof.links.every(id => drops.some(drop => drop.link.id === id && drop.own.node === proof.node && drop.side === proof.side));
  }
  if (proof.kind === 'bundle-order') return bundleOrderProofHolds(model, drops, proof);
  const drop = drops.find(item => item.link.id === proof.link);
  if (drop === undefined) return false;
  switch (proof.kind) {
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
    case 'bar-slot': return proof.port === portId(drop.far) && finite(proof.wanted)
      && (proof.given === null || finite(proof.given)) && Object.hasOwn(barSlotText, proof.why)
      && (proof.why !== 'installed' || (proof.given !== null && displacedBarSlot(proof.wanted, proof.given)))
      && model.document.groups[model.document.nodes[drop.far.node]!.group]?.shape === 'bar';
    case 'stem-blocked': {
      const blocker = proof.blocker;
      if (blocker === null || typeof blocker !== 'object' || typeof blocker.id !== 'string') return false;
      switch (blocker.kind) {
        case 'node': return blocker.id !== drop.own.node && blocker.id !== drop.far.node && Object.hasOwn(model.document.nodes, blocker.id);
        // The corridor sees a port only through its routed pill or its label, never its anchor.
        case 'port': return blocker.id !== portId(drop.own) && blocker.id !== portId(drop.far)
          && Object.values(model.nodes).some(node => node.ports.some(port => port.ref.anonymous !== true
            && port.layer !== 'overlay' && portId(port.ref) === blocker.id));
        case 'group': return (Object.hasOwn(model.groups, blocker.id) || Object.hasOwn(model.document.frames ?? {}, blocker.id))
          && !groupHasEndpoint(model, blocker.id, drop.link);
        case 'link': return blocker.id !== drop.link.id && model.links.some(link => link.id === blocker.id && link.layer === 'routed');
        case 'bundle': return model.bundles.some(bundle => bundle.id === blocker.id && !bundle.members.includes(drop.link.id));
        case 'bar-name': {
          const barGroup = model.document.nodes[drop.far.node]!.group, bar = model.document.nodes[blocker.id];
          if (bar?.group !== barGroup || model.document.groups[barGroup]?.shape !== 'bar' || bar.label === '') return false;
          const order = orderedNodeIds(model.document), crossed = order.indexOf(blocker.id), target = order.indexOf(drop.far.node);
          return drop.side === 'top' ? crossed > target : crossed < target;
        }
        default: return false;
      }
    }
    default: return false;
  }
}
