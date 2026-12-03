import { portPitch } from '../geometry/index.js';
import { belowClearance, near } from '../geometry/planar.js';
import type { LayoutLink, LayoutModel, LayoutNode, WrapRefusalProof, WrapStemPairGeometry } from '../model/layout.js';
import { linkStrokeWidth } from '../theme/geometry.js';
import { measurePortPill } from '../text/index.js';
import { fanPitch } from './bundle-geometry.js';
import { routedFaceFloors, routedPairFloor, routedPortStrokes } from './face-pitch.js';
import { authoredSide } from './grid-chains.js';
import { transitTiers, laneSource, laneWidth } from './lanes.js';
import { faceSlots } from './node-geometry.js';
import { portEndInsets } from './port-insets.js';
import { oppositeStemClearance } from './row-wrap.js';
import { assignInitialSides, portKey, SIDE_TIE_ORDER } from './sides-one.js';
import { sizeNode, sizeNodes } from './size.js';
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

/** A bundle copies a scalar floor. Each possible floor must have a resolved source in the connected bundles. */
function bundlePitchSources(model: LayoutModel, initial: LayoutModel, owner: string) {
  const members = new Map<string, LayoutLink[]>(), incident = new Map<string, Set<string>>();
  for (const link of model.links) {
    if (link.bundle === undefined || link.attachments === undefined) continue;
    const list = members.get(link.bundle) ?? [];
    list.push(link); members.set(link.bundle, list);
    for (const end of Object.values(link.attachments)) {
      const set = incident.get(end.node) ?? new Set<string>();
      set.add(link.bundle); incident.set(end.node, set);
    }
  }
  const pitches = new Set<number>(), floors = new Map<string, number>(), nodes = new Set([owner]);
  // Set traversal visits each owner added to the connected bundle component once.
  for (const node of nodes) for (const id of incident.get(node) ?? []) {
    if (floors.has(id)) continue;
    const links = members.get(id)!;
    const floor = fanPitch(links);
    floors.set(id, floor);
    pitches.add(floor);
    for (const link of links) for (const end of Object.values(link.attachments!)) nodes.add(end.node);
  }
  const routed = routedPortStrokes(model);
  for (const id of nodes) {
    const node = initial.nodes[id]!;
    for (const pitch of Object.values(node.sidePitch!)) pitches.add(pitch);
    for (const port of node.ports) if (port.ref.anonymous !== true) pitches.add(portPitch([measurePortPill(port.ref.name)]));
    const strokes = node.ports.flatMap(port => routed.get(portKey(port.ref)) ?? []);
    for (const [at, one] of strokes.entries()) for (let next = at + 1; next < strokes.length; next++) {
      const pitch = routedPairFloor(one, strokes[next]!);
      if (pitch !== undefined) pitches.add(pitch);
    }
  }
  for (const link of model.links) if (transitTiers(model, link).length && nodes.has(laneSource(model, link).node)) {
    pitches.add(laneWidth(model, link));
  }
  return { pitches, floors };
}

/** Check a possible local stage-5 seat, using resolved ports and sizing rules but no skeleton or row placement. */
function witnessedNode(model: LayoutModel, proof: StemProof, drops: readonly WrapDrop[]): LayoutNode | undefined {
  const source = model.nodes[proof.node]!, geometry = proof.geometry;
  if (!geometry || !positive(geometry.width) || !positive(geometry.height) || !geometry.faces
    || Object.keys(geometry.faces).length !== SIDE_TIE_ORDER.length) return undefined;
  const initial = initialSeatModel(model), measured = initial.nodes[proof.node]!;
  const node: LayoutNode = { ...measured, ports: [], sidePitch: {} };
  delete node.portCorners;
  const earlySides = new Map(measured.ports.map(port => [portId(port.ref), port.side]));
  const unused = new Map(source.ports.map(port => [portId(port.ref), port]));
  const ownDrops = drops.filter(drop => drop.own.node === node.id);
  const dropSide = new Map(ownDrops.map(drop => [portId(drop.own), drop.side]));
  const bundleOf = new Map(ownDrops.map(drop => [portId(drop.own), drop.link.bundle]));
  for (const side of SIDE_TIE_ORDER) {
    const face = geometry.faces[side];
    if (!face || !Array.isArray(face.ports) || !positive(face.pitch) || Object.keys(face).length !== 2) return undefined;
    let order = -Infinity;
    let activeBundle: string | undefined;
    const seenBundles = new Set<string>();
    for (const [engineOrder, id] of face.ports.entries()) {
      const port = unused.get(id);
      if (!port) return undefined;
      const fixed = authoredSide(model, port.ref) ?? dropSide.get(id) ?? earlySides.get(id);
      if (fixed !== undefined && side !== fixed) return undefined;
      const bundle = bundleOf.get(id);
      if (bundle !== activeBundle && bundle !== undefined) {
        if (seenBundles.has(bundle)) return undefined;
        seenBundles.add(bundle);
      }
      activeBundle = bundle;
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
  const strokes = new Map([...routedFaceFloors({ ...model, nodes: { [node.id]: node } })].map(({ side, floor }) => [side, floor]));
  const pills = (ports: LayoutNode['ports']) => ports.flatMap(port => port.ref.anonymous === true ? [] : [measurePortPill(port.ref.name)]);
  const shared = ownDrops.some(drop => drop.link.bundle !== undefined) ? bundlePitchSources(model, initial, node.id) : undefined;
  for (const side of SIDE_TIE_ORDER) {
    const onFace = node.ports.filter(port => port.side === side), pitch = node.sidePitch![side]!;
    const transit = ownDrops.filter(({ link }) => transitTiers(model, link).length && laneSource(model, link).node === node.id)
      .filter(drop => drop.side === side).map(({ link }) => laneWidth(model, link));
    const bundles = ownDrops.filter(drop => drop.side === side && drop.link.bundle !== undefined);
    const localPitch = Math.max(portPitch(pills(onFace)), strokes.get(side) ?? 0, measured.sidePitch![side]!, ...transit,
      ...bundles.map(drop => shared!.floors.get(drop.link.bundle!)!));
    if (!near(pitch, localPitch) && (!bundles.length || belowClearance(pitch, localPitch) || !shared?.pitches.has(pitch))) return undefined;
  }
  // Use the writer's resize on this body alone. A larger claimed body can bring
  // two opposing clusters into alignment, so a lower bound on its size is not enough.
  sizeNode({ ...initial, stage: 'skeleton', nodes: { [node.id]: node } }, node.id);
  const { width, height } = node.size!;
  if (!near(width, geometry.width) || !near(height, geometry.height)) return undefined;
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
