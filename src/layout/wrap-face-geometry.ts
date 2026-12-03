import { portPitch } from '../geometry/index.js';
import { belowClearance, near } from '../geometry/planar.js';
import type { LayoutModel, LayoutNode, WrapRefusalProof, WrapStemPairGeometry } from '../model/layout.js';
import { NODE_CONTENT_GEOMETRY } from '../theme/content.js';
import { linkStrokeWidth } from '../theme/geometry.js';
import { measurePortPill } from '../text/index.js';
import { fanPitch } from './bundle-geometry.js';
import { routedFaceFloors } from './face-pitch.js';
import { authoredSide } from './grid-chains.js';
import { transitTiers, laneSource, laneWidth } from './lanes.js';
import { faceSlots } from './node-geometry.js';
import { portEndInsets, portSideCapacity, reservePortCorners } from './port-insets.js';
import { oppositeStemClearance } from './row-wrap.js';
import { SIDE_TIE_ORDER } from './sides-one.js';
import { contentInsets, measureNodeContent } from './size.js';
import { portId } from './skeleton-graph.js';
import type { WrapDrop } from './wrap-refusal-proof.js';

type StemProof = Extract<WrapRefusalProof, { kind: 'stem-pair' }>;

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
    faces[side] = { ports: faceSlots(node, side).ports.map(port => portId(port.ref)), pitch: node.sidePitch![side]! };
  }
  return { width, height, faces };
}

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

/** Check a possible local stage-5 seat, using resolved ports and sizing rules but no skeleton or row placement. */
function witnessedNode(model: LayoutModel, proof: StemProof, drops: readonly WrapDrop[]): LayoutNode | undefined {
  const source = model.nodes[proof.node]!, geometry = proof.geometry;
  if (!geometry || !positive(geometry.width) || !positive(geometry.height) || !geometry.faces
    || Object.keys(geometry.faces).length !== SIDE_TIE_ORDER.length) return undefined;
  const node: LayoutNode = { ...source, ports: [], bounds: { x: 0, y: 0, width: geometry.width, height: geometry.height }, sidePitch: {} };
  delete node.portCorners;
  // Neither a duo, a course nor a solid block owns a drop of the row to a bar.
  delete node.pairPitch;
  const unused = new Map(source.ports.map(port => [portId(port.ref), port]));
  const ownDrops = drops.filter(drop => drop.own.node === node.id);
  const dropSide = new Map(ownDrops.map(drop => [portId(drop.own), drop.side]));
  for (const side of SIDE_TIE_ORDER) {
    const face = geometry.faces[side];
    if (!face || !Array.isArray(face.ports) || !positive(face.pitch) || Object.keys(face).length !== 2) return undefined;
    let order = -Infinity;
    for (const [engineOrder, id] of face.ports.entries()) {
      const port = unused.get(id);
      if (!port) return undefined;
      const fixed = authoredSide(model, port.ref) ?? dropSide.get(id);
      if (fixed !== undefined && side !== fixed) return undefined;
      if (port.authorOrder !== undefined) {
        if (port.authorOrder < order) return undefined;
        order = port.authorOrder;
      }
      unused.delete(id);
      node.ports.push({ ...port, side, engineOrder });
    }
    node.sidePitch![side] = face.pitch;
  }
  if (unused.size) return undefined;
  const authored = model.document.nodes[node.id]!, content = measureNodeContent(authored, model.document, contentInsets(node.ports, port => port.side));
  const { width, height } = geometry;
  // The row body takes its width before the corner choice. An x corner is chosen
  // only when the centred face already holds it. A y corner changes no width.
  reservePortCorners(node, width);
  if (belowClearance(width, Math.max(NODE_CONTENT_GEOMETRY.minWidth, authored.size?.width ?? 0, content.width))
    || belowClearance(height, Math.max(NODE_CONTENT_GEOMETRY.minHeight, authored.size?.height ?? 0, content.height))) return undefined;
  const strokes = new Map([...routedFaceFloors({ ...model, nodes: { [node.id]: node } })].map(({ side, floor }) => [side, floor]));
  const pills = (ports: LayoutNode['ports']) => ports.flatMap(port => port.ref.anonymous === true ? [] : [measurePortPill(port.ref.name)]);
  const allPills = portPitch(pills(node.ports));
  // A bundle can propagate the largest scalar reservation in its component. It cannot
  // invent a new floor above the room from pills, strokes, bundles and transit lanes.
  const bundleLimit = (): number => {
    const routed = model.links.filter(link => link.layer === 'routed');
    return Math.max(fanPitch(routed),
      ...Object.values(model.nodes).map(member => portPitch(pills(member.ports))),
      ...routed.filter(link => transitTiers(model, link).length).map(link => laneWidth(model, link)));
  };
  const sharedLimit = ownDrops.some(drop => drop.link.bundle !== undefined) ? bundleLimit() : 0;
  for (const side of SIDE_TIE_ORDER) {
    const onFace = node.ports.filter(port => port.side === side), pitch = node.sidePitch![side]!;
    const minPitch = Math.max(portPitch(pills(onFace)), strokes.get(side) ?? 0);
    const transit = ownDrops.filter(({ link }) => transitTiers(model, link).length && laneSource(model, link).node === node.id)
      .filter(drop => drop.side === side).map(({ link }) => laneWidth(model, link));
    const bundled = ownDrops.some(drop => drop.side === side && drop.link.bundle !== undefined);
    // Phase-one size estimates can carry a pill pitch to another face. Bundle pitch can
    // also carry a far face's pitch. A plain face with one routed port supplies no stroke pitch.
    const limit = Math.max(minPitch, allPills, ...transit, bundled ? sharedLimit : 0);
    if (belowClearance(pitch, minPitch) || belowClearance(limit, pitch)
      || (onFace.length && belowClearance(side === 'top' || side === 'bottom' ? width : height,
        portSideCapacity(node, side, onFace.length, pitch)))) return undefined;
  }
  return node;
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
