import { equal } from '../model/json-equality.js';
import { assignInitialSides } from './sides-one.js';
import { resolveWithSavedDuos } from '../resolve/index.js';
import { bundleOrderConflicts } from './wrap-bundle-order.js';
import { orderedNodeIds } from '../model/model.js';
import type { PortRef } from '../model/document.js';
import type { LayoutLink, LayoutModel, WrapRefusalProof } from '../model/layout.js';
import { compareId, portId, portIdName } from './skeleton-graph.js';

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
    case 'far-face': return proof.link + ' needs facing ports ' + portIdName(proof.own) + ' and ' + portIdName(proof.far) + '.';
    case 'stem-blocked': {
      const { kind, id } = proof.blocker, name = kind === 'bar-name' ? 'the name on bar' : kind;
      return proof.link + ' does not clear ' + name + ' ' + (kind === 'port' ? portIdName(id) : id) + '.';
    }
    case 'bundle-order': return proof.node + '.' + proof.side + ' orders '
      + proof.ports.map(portIdName).join(', ') + ' across ' + proof.bundles.join(', ') + '.';
    case 'bundle-bent': return proof.bundle + ' at ' + portIdName(proof.port) + ' cannot keep ' + proof.link + ' straight with a counted merge.';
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
  if (proof.kind === 'bundle-order') {
    // Reproduce the first side assignment without installing any refusal or asking stage 2 to retry.
    // A selected row has no attached side hint, course or mesh bus.
    const preview = resolveWithSavedDuos(model.document, model.duos,
      model.groupLifts === undefined ? {} : { groupLifts: model.groupLifts });
    assignInitialSides(preview);
    return bundleOrderConflicts(preview, wrapDropsOf(preview, group), 'assigned').some(fault => equal(fault, proof));
  }
  const drop = drops.find(item => item.link.id === proof.link);
  if (drop === undefined) return false;
  switch (proof.kind) {
    case 'far-face': return proof.own === portId(drop.own) && proof.far === portId(drop.far);
    case 'bundle-bent': return proof.why === 'counted-merge' && typeof proof.bundle === 'string' && drop.link.bundle === proof.bundle
      && proof.port === portId(drop.far) && model.document.links[drop.link.sourceIndex]?.route === 'merge'
      && countedBundleMerge(model, proof.bundle);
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
