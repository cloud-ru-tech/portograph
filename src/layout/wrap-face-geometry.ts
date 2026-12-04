import { near } from '../geometry/planar.js';
import type { PortRef } from '../model/document.js';
import type { Side } from '../model/geometry.js';
import type { LayoutModel, LayoutNode, WrapRefusalProof, WrapStemPairGeometry } from '../model/layout.js';
import { orderedGroupIds } from '../model/model.js';
import { linkStrokeWidth } from '../theme/geometry.js';
import { seatWrapBundleBlocks, seatWrapBundleReferences, wrapBundleReferences } from './bundle-geometry.js';
import { authoredSide } from './grid-chains.js';
import { faceSlots, placeFaceFromSlots } from './node-geometry.js';
import { portEndInsets } from './port-insets.js';
import { oppositeStemClearance } from './row-wrap.js';
import { assignInitialSides, SIDE_TIE_ORDER } from './sides-one.js';
import { faceSortKey, orderFace, portPeers, reserveStageFiveFacePitches, seatAuthored, type FaceSort } from './sides-two.js';
import { sizeNode, sizeNodes } from './size.js';
import { compareId, portId, SKELETON_SPACING } from './skeleton-graph.js';
import type { WrapDrop } from './wrap-refusal-proof.js';

type StemProof = Extract<WrapRefusalProof, { kind: 'stem-pair'; node: string }>;

/** Stage 5 holds the whole face at its insets. Keep this formula with its restore readers. */
export function heldSlots(node: LayoutNode, side: 'top' | 'bottom') {
  const { ports, slots } = faceSlots(node, side);
  const inset = portEndInsets(node, side);
  const dx = side === 'top' ? node.bounds!.width - inset.high - slots.at(-1)! : inset.low - slots[0]!;
  return { ports, offsets: slots.map(offset => offset + dx) };
}

/** Record only the local dimensions and face inputs, never the positions of the failed placement. */
export function stemPairGeometry(node: LayoutNode): WrapStemPairGeometry {
  const { width, height } = node.bounds!;
  const faces = {} as WrapStemPairGeometry['faces'];
  for (const side of SIDE_TIE_ORDER) {
    const ids = faceSlots(node, side).ports.map(port => portId(port.ref));
    faces[side] = { ports: side === 'top' || side === 'bottom' ? ids : ids.sort(compareId), pitch: node.sidePitch![side]! };
  }
  return { width, height, faces };
}

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

/** Recover the size the body carries into stage 5. Read source ports and stage-2 votes, not the failed skeleton. */
function initialSeatModel(model: LayoutModel): LayoutModel {
  const nodes = Object.fromEntries(Object.entries(model.nodes).map(([id, source]) => {
    const node: LayoutNode = { ...source, ports: source.ports.map(port => {
      const clean = { ...port }, authored = authoredSide(model, port.ref);
      if (authored === undefined) delete clean.side; else clean.side = authored;
      delete clean.sizingSide; delete clean.engineOrder; delete clean.anchor; delete clean.pill;
      delete clean.sideHint; delete clean.laneHint; delete clean.courseHint; delete clean.naturalSide;
      return clean;
    }) };
    delete node.bounds; delete node.size; delete node.sizeFloor;
    delete node.sidePitch; delete node.pairPitch; delete node.portCorners;
    return [id, node];
  }));
  const initial: LayoutModel = { ...model, stage: 'resolve', nodes };
  assignInitialSides(initial);
  initial.stage = 'sides-one';
  return sizeNodes(initial);
}

/** Reference coordinates for a held face, from measured ports in source order. No failed skeleton is needed. */
function stemReferenceModel(initial: LayoutModel): LayoutModel {
  const reference = { ...initial };
  delete reference.reservations;
  delete reference.farEndOrder;
  const tierX = new Map<number, number>();
  for (const id of orderedGroupIds(reference.document)) {
    const group = reference.groups[id]!, tier = group.tier!;
    let x = tierX.get(tier) ?? 0;
    for (const id of group.nodes) {
      const node = reference.nodes[id]!;
      node.bounds = { x, y: 0, ...node.size! };
      x += node.bounds.width + SKELETON_SPACING.padding;
      for (const port of node.ports) port.side ??= port.sizingSide!;
      for (const side of SIDE_TIE_ORDER) {
        const ports = seatAuthored(node.ports.filter(port => port.side === side));
        ports.forEach((port, index) => { port.engineOrder = index; });
        placeFaceFromSlots(node, side);
      }
    }
    tierX.set(tier, x);
  }
  return reference;
}

/** Stage 5 and restore sort the held faces with the same far keys, idle seats, and authored bundle blocks. */
function readStemOrder(reference: LayoutModel, target: LayoutNode, drops: readonly WrapDrop[]) {
  // Stage 1 has not yet oriented the bundles when it checks a saved refusal.
  const hub = new Map(drops.flatMap(({ far, link }) => link.bundle === undefined ? [] : [[link.bundle, far.node] as const]));
  const bundles = reference.bundles.filter(bundle => hub.has(bundle.id)).map<LayoutModel['bundles'][number]>(bundle =>
    hub.get(bundle.id) === bundle.nodes[0] ? bundle : { ...bundle, nodes: [bundle.nodes[1], bundle.nodes[0]] });
  const refs = wrapBundleReferences(reference, bundles);
  const far = faceSortKey(reference, portPeers(reference));
  const noTurns = new Map(), sort: FaceSort = { faceKey: (ref: PortRef, side: Side) =>
    refs.get(portId(ref))?.far ?? far(ref, side), planned: noTurns, plainTurns: noTurns, buses: new Set<string>(), reads: {} };
  const draft = { ...reference, nodes: { ...reference.nodes, [target.id]: target } };
  const bundleOf = new Map(drops.flatMap(({ own, link }) => link.bundle === undefined ? [] : [[portId(own), link.bundle] as const]));
  return (side: 'top' | 'bottom') => {
    const { ordered } = orderFace(draft, sort, target.id, side);
    return seatWrapBundleBlocks(seatWrapBundleReferences(ordered, refs), bundleOf);
  };
}

/** A local stem-pair proof can only matter when body height alone is not enough. Hold its reference order before testing clearance. */
export function orderOppositeStemSeats(model: LayoutModel, drops: readonly WrapDrop[]): void {
  let reference: LayoutModel | undefined;
  for (const id of new Set(drops.map(drop => drop.own.node))) {
    const node = model.nodes[id]!, own = drops.filter(drop => drop.own.node === id);
    const widest = (side: 'top' | 'bottom') => Math.max(...own.filter(drop => drop.side === side).map(drop => linkStrokeWidth(drop.link)));
    const top = widest('top'), bottom = widest('bottom');
    if (!Number.isFinite(top) || !Number.isFinite(bottom)
      || oppositeStemClearance({ x: 0, y: 0 }, { x: 0, y: node.bounds!.height }, top, bottom).clears) continue;
    const order = readStemOrder(reference ??= stemReferenceModel(initialSeatModel(model)), node, own);
    for (const side of ['top', 'bottom'] as const) order(side).forEach((port, index) => { port.engineOrder = index; });
  }
}

/** Check the face identities, then derive pitch, body size and seat order without installing a saved index. */
function witnessedNode(model: LayoutModel, proof: StemProof, drops: readonly WrapDrop[]): LayoutNode | undefined {
  const geometry = proof.geometry;
  if (!geometry || !positive(geometry.width) || !positive(geometry.height) || !geometry.faces
    || Object.keys(geometry.faces).length !== SIDE_TIE_ORDER.length) return undefined;
  const reference = stemReferenceModel(initialSeatModel(model)), measured = reference.nodes[proof.node]!;
  const node: LayoutNode = { ...measured, sidePitch: { ...measured.sidePitch! }, ports: measured.ports.map(port => ({ ...port })) };
  delete node.portCorners;
  const own = drops.filter(drop => drop.own.node === node.id);
  const dropSide = new Map(own.map(drop => [portId(drop.own), drop.side]));
  const unused = new Map(node.ports.map(port => [portId(port.ref), port]));
  for (const side of SIDE_TIE_ORDER) {
    const face = geometry.faces[side];
    if (!face || !Array.isArray(face.ports) || !positive(face.pitch) || Object.keys(face).length !== 2) return undefined;
    for (const id of face.ports) {
      const port = unused.get(id);
      if (!port) return undefined;
      const fixed = authoredSide(model, port.ref) ?? dropSide.get(id) ?? (port.sizingSide === undefined ? port.side : undefined);
      if (fixed !== undefined ? side !== fixed : side !== 'left' && side !== 'right') return undefined;
      unused.delete(id);
      port.side = side;
    }
  }
  if (unused.size) return undefined;
  // Copy the sizing inputs by face. The writer reserves on these same concrete endpoint pairs.
  const pitchModel = { ...reference, nodes: { ...reference.nodes, [node.id]: node }, stage: 'skeleton' as const };
  reserveStageFiveFacePitches(pitchModel);
  sizeNode(pitchModel, node.id);
  const { width, height } = node.size!;
  if (!near(width, geometry.width) || !near(height, geometry.height)) return undefined;
  for (const side of SIDE_TIE_ORDER) if (!near(node.sidePitch![side]!, geometry.faces[side].pitch)) return undefined;
  const order = readStemOrder(reference, node, own);
  for (const side of SIDE_TIE_ORDER) {
    const ordered = side === 'top' || side === 'bottom' ? order(side)
      : node.ports.filter(port => port.side === side).sort((a, b) => compareId(portId(a.ref), portId(b.ref)));
    if (ordered.some((port, at) => portId(port.ref) !== geometry.faces[side].ports[at])) return undefined;
    ordered.forEach((port, index) => { port.engineOrder = index; });
  }
  return { ...node, bounds: { x: 0, y: 0, width, height } };
}

/** Rebuild the two anchors from the local seat witness and apply the placement predicate. */
export function stemPairProofHolds(model: LayoutModel, proof: StemProof, drops: readonly WrapDrop[]): boolean {
  const top = drops.find(drop => drop.own.node === proof.node && drop.link.id === proof.top && drop.side === 'top');
  const bottom = drops.find(drop => drop.own.node === proof.node && drop.link.id === proof.bottom && drop.side === 'bottom');
  if (!top || !bottom || !positive(proof.distance)) return false;
  const node = witnessedNode(model, proof, drops);
  if (!node) return false;
  const seat = (drop: WrapDrop): number => {
    const { ports, offsets } = heldSlots(node, drop.side);
    return offsets[ports.findIndex(port => portId(port.ref) === portId(drop.own))]!;
  };
  const value = oppositeStemClearance({ x: seat(top), y: 0 }, { x: seat(bottom), y: node.bounds!.height },
    linkStrokeWidth(top.link), linkStrokeWidth(bottom.link));
  return !value.clears && near(proof.distance, value.distance) && proof.need === value.need;
}
