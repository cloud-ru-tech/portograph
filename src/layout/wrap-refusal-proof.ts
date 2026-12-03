import { authoredSide } from './grid-chains.js';
import { belowClearance, near, EPS, horizontal, vertical, visibleClearance } from '../geometry/planar.js';
import { bundleOrderProofHolds } from './wrap-bundle-order.js';
import { orderedNodeIds } from '../model/model.js';
import type { PortRef } from '../model/document.js';
import type { LayoutLink, LayoutModel, WrapRefusalProof } from '../model/layout.js';
import { compareId, portId, portIdName } from './skeleton-graph.js';
import { linkStrokeWidth, PARALLEL_LINK_CLEARANCE } from '../theme/geometry.js';
import { NODE_CONTENT_GEOMETRY } from '../theme/content.js';
import { nodeTierIfAny } from './read/tier.js';
import { nudgingDistance } from './bands.js';
import { wrapClearanceHolds } from './row-wrap.js';

export type WrapDrop = { link: LayoutLink; own: PortRef; far: PortRef; end: 'from' | 'to'; side: 'top' | 'bottom' };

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
    case 'stem-pair': return proof.node + ' gives ' + proof.top + ' (top) and ' + proof.bottom
      + ' (bottom) ' + proof.distance + ' px between stems. They need ' + proof.need + ' px.';
    case 'far-face': return proof.link + ' needs facing ports ' + portIdName(proof.own) + ' and ' + portIdName(proof.far) + '.';
    case 'stem-blocked': {
      const { kind, id } = proof.blocker;
      const name = kind === 'bar-name' ? 'the name on bar' : kind === 'node-label'
        ? (proof.blocker.role === 'node' ? 'the name on node' : 'the description on node') : kind;
      return proof.link + ' does not clear ' + name + ' ' + (kind === 'port' ? portIdName(id) : id) + '.';
    }
    case 'bundle-order': return proof.node + '.' + proof.side + ' orders '
      + proof.ports.map(portIdName).join(', ') + ' across ' + proof.bundles.join(', ') + '.';
    case 'bundle-bent': {
      const subject = proof.bundle + ' at ' + portIdName(proof.port);
      if (proof.why === 'counted-merge') return subject + ' cannot keep ' + proof.link + ' straight with a counted merge.';
      if (proof.why === 'bar-member' || proof.why === 'plain-path') return subject + ' wants x=' + proof.wanted + ', got x=' + proof.given + '.';
      return subject + ' cannot keep the neighbouring drop ' + proof.displaced.link + ' straight. '
        + portIdName(proof.displaced.port) + ' wants x=' + proof.displaced.wanted + ', got x=' + proof.displaced.given + '.';
    }
    case 'stem-shape': {
      const w = proof.witness;
      const shape = w.shape === 'transit' ? 'a transit lane on sub-tier ' + w.tier
        : w.shape === 'foreign-lane' ? 'a residual across the lane of ' + w.link + ' on sub-tier ' + w.tier
        : w.shape === 'residual' ? 'a residual (' + w.reason + ')'
        : w.shape === 'connector' ? 'a router connector (' + proof.link + '#' + w.part + ')'
        : w.shape === 'jog' ? 'a jogged drop, offset ' + w.dx + ' px'
        : w.shape === 'unfit' ? 'an unfit gap (' + w.available + ' px, needs ' + w.needed + ' px)'
        : w.shape === 'missing' ? 'no part of the installed gap plan' : 'a ' + w.shape + ' part';
      return proof.link + ' at ' + portIdName(proof.own) + ' to ' + portIdName(proof.far) + ' has ' + shape + '.';
    }
    case 'bar-slot': return proof.link + ' at ' + portIdName(proof.port) + ' wants x=' + proof.wanted
      + ', got x=' + String(proof.given ?? 'none') + '. ' + barSlotText[proof.why];
  }
}

export function provedRefusal(proof: WrapRefusalProof) {
  return { refusal: proof.kind, text: wrapRefusalText(proof), proof };
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Check the topology of the recorded owners, without trying to replay the failed placement. */
export function wrapProofHolds(model: LayoutModel, group: string, proof: WrapRefusalProof): boolean {
  const drops = wrapDropsOf(model, group);
  if (proof.kind === 'face-pitch') {
    if (!Array.isArray(proof.links) || proof.links.length !== 2 || proof.links[0] === proof.links[1]
      || !finite(proof.pitch) || !finite(proof.need) || proof.pitch < 0 || proof.need <= proof.pitch) return false;
    return proof.links.every(id => drops.some(drop => drop.link.id === id && drop.own.node === proof.node && drop.side === proof.side));
  }
  if (proof.kind === 'stem-pair') {
    const top = drops.find(drop => drop.own.node === proof.node && drop.link.id === proof.top && drop.side === 'top');
    const bottom = drops.find(drop => drop.own.node === proof.node && drop.link.id === proof.bottom && drop.side === 'bottom');
    if (!top || !bottom || !finite(proof.distance)) return false;
    const halfStrokes = (linkStrokeWidth(top.link) + linkStrokeWidth(bottom.link)) / 2;
    // Both anchors are on one body. Its height is a lower bound on their finite stem distance.
    const heightFloor = Math.max(NODE_CONTENT_GEOMETRY.minHeight, model.document.nodes[proof.node]!.size?.height ?? 0);
    return !belowClearance(proof.distance, heightFloor) && proof.need === PARALLEL_LINK_CLEARANCE + halfStrokes
      && !wrapClearanceHolds(proof.distance, { minimum: PARALLEL_LINK_CLEARANCE, halfStrokes });
  }
  if (proof.kind === 'bundle-order') return bundleOrderProofHolds(model, drops, proof);
  const drop = drops.find(item => item.link.id === proof.link);
  if (drop === undefined) return false;
  switch (proof.kind) {
    case 'stem-shape': return stemShapeWitnessHolds(model, drop, proof);
    case 'far-face': return proof.own === portId(drop.own) && proof.far === portId(drop.far);
    case 'bundle-bent': {
      if (typeof proof.bundle !== 'string' || drop.link.bundle !== proof.bundle || proof.port !== portId(drop.far)) return false;
      if (proof.why === 'counted-merge') return model.document.links[drop.link.sourceIndex]?.route === 'merge' && countedBundleMerge(model, proof.bundle);
      if (proof.why === 'plain-path') return finite(proof.wanted) && finite(proof.given) && !near(proof.wanted, proof.given)
        && model.document.groups[model.document.nodes[drop.far.node]!.group]?.shape !== 'bar';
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
        case 'node-label': {
          const node = Object.hasOwn(model.document.nodes, blocker.id) ? model.document.nodes[blocker.id] : undefined;
          const text = blocker.role === 'node' ? node?.label : blocker.role === 'description' ? node?.description : undefined;
          return text !== undefined && text.trim().length > 0 && model.nodes[blocker.id]?.layer !== 'overlay'
            && finite(blocker.distance) && blocker.distance >= 0
            && belowClearance(visibleClearance(blocker.distance, linkStrokeWidth(drop.link) / 2), 0);
        }
        case 'group': return blocker.id !== group && blocker.id !== model.document.nodes[drop.far.node]!.group
          && (Object.hasOwn(model.groups, blocker.id) || Object.hasOwn(model.document.frames ?? {}, blocker.id));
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

/** The skipped resolved band, including when the save precedes the skeleton. */
function crossesTier(model: LayoutModel, link: LayoutLink, tier: number): boolean {
  if (!Number.isInteger(tier) || link.layer !== 'routed' || link.junctionEnd !== undefined || !link.attachments) return false;
  const from = nodeTierIfAny(model, link.attachments.from.node), to = nodeTierIfAny(model, link.attachments.to.node);
  return from !== undefined && to !== undefined && tier > Math.min(from, to) && tier < Math.max(from, to)
    && Object.values(model.groups).some(group => group.tier === tier);
}

/** Check an installed failure against the resolved attachments and its saved measurements. */
function stemShapeWitnessHolds(model: LayoutModel, drop: WrapDrop, proof: Extract<WrapRefusalProof, { kind: 'stem-shape' }>): boolean {
  const w = proof.witness, hub = model.document.nodes[drop.far.node]!.group;
  const row = model.document.nodes[drop.own.node]!.group, members = model.groups[row]!.nodes, order = proof.rowOrder;
  if (!Array.isArray(order) || order.length !== members.length || new Set(order).size !== order.length
    || order.some(id => !members.includes(id))) return false;
  const lines = Math.min(Number(model.document.groups[row]!.lines), members.length);
  const ownAt = order.indexOf(drop.own.node);
  if (!Number.isInteger(lines) || lines < 2 || ownAt < 0 || ownAt % lines === (drop.side === 'top' ? 0 : lines - 1)) return false;
  if (proof.own !== portId(drop.own) || proof.far !== portId(drop.far) || model.document.groups[hub]!.shape === 'bar'
    || !w || typeof w !== 'object') return false;
  if (w.shape === 'transit') return crossesTier(model, drop.link, w.tier);
  if (drop.link.bundle !== undefined || Object.values(model.groups).some(group => group.tier !== undefined && crossesTier(model, drop.link, group.tier))) return false;
  if (w.shape === 'jog') return finite(w.dx) && w.dx > EPS && w.dx < nudgingDistance(model) - EPS;
  if (w.shape === 'foreign-lane') {
    const link = model.links.find(item => item.id === w.link && item.id !== drop.link.id);
    const interval = (x: unknown): x is [number, number] => Array.isArray(x) && x.length === 2
      && finite(x[0]) && finite(x[1]) && x[0] <= x[1];
    return link !== undefined && crossesTier(model, link, w.tier)
      && interval(w.span) && interval(w.wall) && w.wall[0] < w.wall[1]
      && w.span[1] > w.wall[0] - EPS && w.span[0] < w.wall[1] + EPS;
  }
  if (w.shape === 'residual') return w.reason === 'leg-blocked' || w.reason === 'row-cycle' || w.reason === 'crosses-shared-run';
  if (w.shape === 'unfit') return finite(w.needed) && finite(w.available) && w.available > 0 && belowClearance(w.available, w.needed);
  if (w.shape === 'connector') return Number.isInteger(w.part) && w.part >= 0 && w.part <= 3;
  if (w.shape === 'missing') return true;
  if (!Array.isArray(w.points) || !w.points.every(p => p && finite(p.x) && finite(p.y)) || !finite(w.edge)) return false;
  if (w.shape === 'z' || w.shape === 'u') {
    return w.points.length === (w.shape === 'z' ? 6 : 4)
      && w.points.slice(1).every((to, i) => (i % 2 === 0 ? vertical : horizontal)({ from: w.points[i]!, to, owner: drop.link.owner }));
  }
  if (w.shape !== 'short-leg' || w.points.length !== 4) return false;
  const turn = w.points[drop.end === 'from' ? 1 : 2]!;
  return drop.side === 'top' ? w.edge < turn.y - EPS : w.edge > turn.y + EPS;
}
