import type { LayoutLink, LayoutModel, LayoutPort, PortRef, Side } from '../model/index.js';
import { facePairPitches } from './pair-pitch.js';
import { facingPairs, parallelSets } from './parallel-sets.js';
import { compareId, portId } from './skeleton-graph.js';
import { faceKey } from './turn-order.js';
import { farEndOwner, type FarEndFace } from './far-end-order.js';
import { alongOf, facePositions, farAnchorIndex, routedLinksOf, wrongPairs } from './far-end-faults.js';
import { findPort } from './row-paths.js';
import { PLACEMENT_EPS } from './tolerance.js';
import { faceCrossingId, type FaceCrossing } from './read/face-crossings.js';

export interface FaceOrderOffer extends FarEndFace {
  /** All incident links and the target pairs of this face, by id. */
  links: readonly string[];
  matches: readonly string[];
}

const parts = (model: LayoutModel, node: string, side: Side): LayoutPort[] =>
  (model.nodes[node]?.ports ?? []).filter(port => port.side === side).sort((a, b) => a.engineOrder! - b.engineOrder!);

/** Reservations owned elsewhere are not inputs of this round. A free port has exactly one incident link. */
function protection(model: LayoutModel) {
  const attached = new Map<string, LayoutLink[]>(), ownedLinks = new Set(model.courses?.map(course => course.link));
  const ownedFaces = new Set((model.reservations ?? []).flatMap(entry =>
    entry.kind === 'farEndOrder' || entry.kind === 'farEndDecision' ? [faceKey(entry.payload.node, entry.payload.side)] : []));
  for (const lane of model.lanes) if (lane.owner.kind === 'link') ownedLinks.add(lane.owner.id);
  for (const entry of model.reservations ?? []) if (entry.kind === 'corridorSide' || entry.kind === 'spanChord') ownedLinks.add(entry.payload.link);
  const sideOf = (ref: PortRef) => findPort(model, ref)?.side;
  for (const set of [...parallelSets(model, sideOf), ...facingPairs(model, sideOf)]) for (const link of set.links) ownedLinks.add(link.id);
  const wrapped = new Set([
    ...(model.staggerRows ?? []).map(row => row.group),
    ...(model.wrapRequests ?? []).flatMap(wrap => wrap.state === 'wrap' ? [wrap.group, ...wrap.cells] : []),
  ]);
  const ownedGroup = (node: string) => {
    const group = model.groups[model.document.nodes[node]!.group]!;
    return group.flank !== undefined || wrapped.has(group.id);
  };
  for (const link of model.links) {
    if (link.attachments === undefined) continue;
    const { from, to } = link.attachments;
    if (link.bundle !== undefined || link.meshBus !== undefined || from.node === to.node || ownedGroup(from.node) || ownedGroup(to.node)) ownedLinks.add(link.id);
    for (const key of new Set([portId(from), portId(to)])) {
      const list = attached.get(key) ?? [];
      list.push(link);
      attached.set(key, list);
    }
  }
  return {
    whole: (node: string, side: Side) => ownedFaces.has(faceKey(node, side)) || ownedGroup(node)
      || farEndOwner(model, node, side) !== undefined || facePairPitches(model.nodes[node]!, side).length > 0,
    port: (port: LayoutPort) => {
      const links = attached.get(portId(port.ref));
      return port.authorOrder !== undefined || port.courseHint === true || links?.length !== 1 || ownedLinks.has(links[0]!.id);
    },
    attached,
  };
}

/** One order per face. Try each match once, by port and link id. Each port can take part in one exchange. */
export function proposeFaceOrders(model: LayoutModel, matches: readonly FaceCrossing[]): FaceOrderOffer[] {
  const protectedBy = protection(model), index = farAnchorIndex(model, routedLinksOf(model));
  const faces = new Map<string, FaceCrossing[]>();
  for (const match of matches) {
    const key = faceKey(match.node, match.side), list = faces.get(key) ?? [];
    list.push(match);
    faces.set(key, list);
  }
  const proposals: FaceOrderOffer[] = [];
  for (const group of faces.values()) {
    const { node, side } = group[0]!;
    if (protectedBy.whole(node, side)) continue;
    const standing = parts(model, node, side), ports = [...standing], at = alongOf(side);
    const positions = facePositions(model.nodes[node]!, side, index), before = new Set(wrongPairs(positions).map(pair => JSON.stringify(pair)));
    const moved = new Set<LayoutPort>(), picked: string[] = [];
    const preservesG5 = (): boolean => {
      const slots = new Map(ports.map((p, i) => [p, standing[i]!.anchor![at]]));
      return wrongPairs(positions.map(p => ({ ...p, own: slots.get(p.port)! }))).every(pair => before.has(JSON.stringify(pair)));
    };
    for (const match of group) {
      const [{ port: a }, { port: b }] = match.ends;
      if ([a, b].some(port => moved.has(port) || protectedBy.port(port))) continue;
      const i = ports.indexOf(a), j = ports.indexOf(b);
      ports[i] = b; ports[j] = a;
      if (!preservesG5()) { ports[i] = a; ports[j] = b; continue; }
      moved.add(a).add(b);
      picked.push(faceCrossingId(match));
    }
    if (picked.length) proposals.push({
      node, side, ports: ports.map(port => port.ref), matches: picked,
      links: [...new Set(ports.flatMap(port => (protectedBy.attached.get(portId(port.ref)) ?? []).map(link => link.id)))].sort(compareId),
    });
  }
  return proposals;
}

/** The trial must seat the recorded order in the same relative slots, on a body of the same size. */
export function faceOrderSeatHolds(base: LayoutModel, trial: LayoutModel, face: FarEndFace): boolean {
  const a = base.nodes[face.node]?.bounds, b = trial.nodes[face.node]?.bounds, at = alongOf(face.side);
  const close = (u: number, v: number) => Math.abs(u - v) <= PLACEMENT_EPS;
  if (!a || !b || !close(a.width, b.width) || !close(a.height, b.height)) return false;
  const before = parts(base, face.node, face.side), after = parts(trial, face.node, face.side);
  return before.length === face.ports.length && after.length === face.ports.length && after.every((port, i) =>
    portId(port.ref) === portId(face.ports[i]!) && port.anchor !== undefined && before[i]!.anchor !== undefined
    && close(port.anchor[at] - b[at], before[i]!.anchor![at] - a[at]));
}
