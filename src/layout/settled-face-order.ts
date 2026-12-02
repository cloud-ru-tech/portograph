import type { LayoutLink, LayoutModel, LayoutNode, LayoutPort, PortRef, Rect, Side } from '../model/index.js';
import { portPitch } from '../geometry/index.js';
import { portEndInsets } from './port-insets.js';
import { facePairPitches } from './pair-pitch.js';
import { facingPairs, parallelSets } from './parallel-sets.js';
import { compareId, portId } from './skeleton-graph.js';
import { faceKey } from './turn-order.js';
import { farEndOwner, type FarEndFace } from './far-end-order.js';
import { alongOf, facePositions, farAnchorIndex, routedLinksOf, wrongPairs } from './far-end-faults.js';
import { findPort } from './row-paths.js';
import { PLACEMENT_EPS } from './tolerance.js';
import { faceCrossingId, type FaceCrossing } from './read/face-crossings.js';

export interface FaceOrderSubject {
  node: string;
  side: Side;
  links: readonly string[];
}
export interface FaceOrderOffer extends FarEndFace, FaceOrderSubject {
  /** The target pairs of this face, by id. */
  matches: readonly string[];
}
export interface FaceOrderSkip extends FaceOrderSubject { why: string }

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
  const wrappedMembers = new Set(model.rowWraps?.flatMap(wrap => wrap.units.flat()));
  const memberHold = (node: string): string | undefined => {
    if (wrappedMembers.has(node)) return 'a wrapped seat';
    const group = model.groups[model.document.nodes[node]!.group]!;
    return group.flank !== undefined || wrapped.has(group.id) ? 'a flank or wrapped seat' : undefined;
  };
  for (const link of model.links) {
    if (link.attachments === undefined) continue;
    const { from, to } = link.attachments;
    if (link.bundle !== undefined || link.meshBus !== undefined || link.junctionEnd !== undefined || from.node === to.node || memberHold(from.node) !== undefined || memberHold(to.node) !== undefined) ownedLinks.add(link.id);
    for (const key of new Set([portId(from), portId(to)])) {
      const list = attached.get(key) ?? [];
      list.push(link);
      attached.set(key, list);
    }
  }
  return {
    whole: (node: string, side: Side): string | undefined => {
      if (ownedFaces.has(faceKey(node, side))) return 'a far-end reservation';
      const held = memberHold(node);
      if (held !== undefined) return held;
      const owner = farEndOwner(model, node, side);
      if (owner !== undefined) return `the ${owner} order`;
      if (facePairPitches(model.nodes[node]!, side).length > 0) return 'a reserved pair pitch';
      return undefined;
    },
    port: (port: LayoutPort): string | undefined => {
      const links = attached.get(portId(port.ref));
      if (port.authorOrder !== undefined) return 'authored order';
      if (port.courseHint === true) return 'a course';
      if (links?.length !== 1) return 'a port without one exclusive link';
      if (ownedLinks.has(links[0]!.id)) return 'a reserved link';
      return undefined;
    },
    attached,
  };
}

/** One order per face. Try each match once, by port and link id. Each port can take part in one exchange. */
export function proposeFaceOrders(model: LayoutModel, matches: readonly FaceCrossing[]): { offers: FaceOrderOffer[]; skipped: FaceOrderSkip[] } {
  const protectedBy = protection(model), index = farAnchorIndex(model, routedLinksOf(model));
  const faces = new Map<string, FaceCrossing[]>();
  for (const match of matches) {
    const key = faceKey(match.node, match.side), list = faces.get(key) ?? [];
    list.push(match);
    faces.set(key, list);
  }
  const offers: FaceOrderOffer[] = [], skipped: FaceOrderSkip[] = [];
  for (const group of faces.values()) {
    const { node, side } = group[0]!;
    const skippedLinks = new Map<string, Set<string>>();
    const skip = (match: FaceCrossing, why: string): void => {
      const links = skippedLinks.get(why) ?? new Set<string>();
      match.ends.forEach(end => links.add(end.link.id));
      skippedLinks.set(why, links);
    };
    const locked = protectedBy.whole(node, side);
    const standing = parts(model, node, side), ports = [...standing], at = alongOf(side);
    const positions = facePositions(model.nodes[node]!, side, index), before = new Set(wrongPairs(positions).map(pair => JSON.stringify(pair)));
    const moved = new Set<LayoutPort>(), picked: string[] = [];
    const preservesG5 = (): boolean => {
      const slots = new Map(ports.map((p, i) => [p, standing[i]!.anchor![at]]));
      return wrongPairs(positions.map(p => ({ ...p, own: slots.get(p.port)! }))).every(pair => before.has(JSON.stringify(pair)));
    };
    for (const match of group) {
      const [{ port: a }, { port: b }] = match.ends;
      const owner = locked ?? protectedBy.port(a) ?? protectedBy.port(b);
      if (owner !== undefined) { skip(match, `protected by ${owner}`); continue; }
      if (moved.has(a) || moved.has(b)) { skip(match, 'a port has another proposed exchange'); continue; }
      const i = ports.indexOf(a), j = ports.indexOf(b);
      ports[i] = b; ports[j] = a;
      if (!preservesG5()) { ports[i] = a; ports[j] = b; skip(match, 'would add a routed far-end reversal'); continue; }
      moved.add(a).add(b);
      picked.push(faceCrossingId(match));
    }
    if (picked.length) offers.push({
      node, side, ports: ports.map(port => port.ref), matches: picked,
      links: [...new Set(ports.flatMap(port => (protectedBy.attached.get(portId(port.ref)) ?? []).map(link => link.id)))].sort(compareId),
    });
    for (const [why, links] of skippedLinks) skipped.push({ node, side, why, links: [...links].sort(compareId) });
  }
  return { offers, skipped };
}

const unchanged = (a: number, b: number): boolean => Math.abs(a - b) <= PLACEMENT_EPS;

/** Owner ruling, 2026-12-03: at most one base port pitch of room for the settled seats. */
export const FACE_ORDER_GROWTH_LIMIT = portPitch([]);

interface GeometryChange { node: string; links: string[]; reason: string }
export interface FaceOrderGrowth { node: string; links: string[]; width: number; height: number }

/** The settled anchor plus the face end inset would not fit in the old extent at this body position. */
function needsPortRoom(node: LayoutNode, bounds: Rect, axis: 'x' | 'y', oldExtent: number): boolean {
  return node.ports.some(port => {
    const { anchor, side } = port;
    if (anchor === undefined || side === undefined || alongOf(side) !== axis) return false;
    const pitch = node.sidePitch?.[side];
    return pitch !== undefined && anchor[axis] - bounds[axis] + portEndInsets(node, side, pitch).high > oldExtent + PLACEMENT_EPS;
  });
}

/** Read body changes and protected positions by identity. The offered faces still keep their own slots. */
export function readFaceOrderGeometry(base: LayoutModel, trial: LayoutModel): { faults: GeometryChange[]; growth: FaceOrderGrowth[] } {
  const locked = protection(base), faults: GeometryChange[] = [], growth: FaceOrderGrowth[] = [];
  const incident = (ports: readonly LayoutPort[]) =>
    [...new Set(ports.flatMap(port => (locked.attached.get(portId(port.ref)) ?? []).map(link => link.id)))].sort(compareId);
  for (const old of Object.values(base.nodes).sort((a, b) => compareId(a.id, b.id))) {
    const next = trial.nodes[old.id], a = old.bounds, b = next?.bounds;
    if (a === undefined || b === undefined || next === undefined) {
      faults.push({ node: old.id, links: incident(old.ports), reason: `does not keep the body of ${old.id}` });
      continue;
    }
    const delta = { width: 0, height: 0 };
    for (const [dimension, axis] of [['width', 'x'], ['height', 'y']] as const) {
      if (unchanged(a[dimension], b[dimension])) continue;
      const change = b[dimension] - a[dimension];
      const fault = (reason: string): void => { faults.push({ node: old.id, links: incident(old.ports), reason }); };
      if (change < 0) fault(`shrinks ${old.id} ${dimension} from ${a[dimension]} to ${b[dimension]}`);
      else if (change > FACE_ORDER_GROWTH_LIMIT + PLACEMENT_EPS)
        fault(`grows ${old.id} ${dimension} by ${change} px, past one port pitch (${FACE_ORDER_GROWTH_LIMIT} px)`);
      else if (!needsPortRoom(next, b, axis, a[dimension]))
        fault(`grows ${old.id} ${dimension} without a port that needs the extra room`);
      else delta[dimension] = change;
    }
    if (delta.width > 0 || delta.height > 0) growth.push({ node: old.id, links: incident(old.ports), ...delta });
    const newPorts = new Map(next.ports.map(port => [portId(port.ref), port] as const));
    for (const port of [...old.ports].sort((a, b) => compareId(portId(a.ref), portId(b.ref)))) {
      if (port.side === undefined || (locked.whole(old.id, port.side) ?? locked.port(port)) === undefined) continue;
      const other = newPorts.get(portId(port.ref)), from = port.anchor, to = other?.anchor;
      if (from && to && port.side === other?.side && unchanged(from.x - a.x, to.x - b.x) && unchanged(from.y - a.y, to.y - b.y)) continue;
      const name = port.ref.name ?? `#${port.ref.ordinal}`;
      faults.push({ node: old.id, links: incident([port]), reason: `moves protected port ${old.id}.${name} on ${port.side}` });
    }
  }
  for (const node of Object.keys(trial.nodes).sort(compareId)) if (base.nodes[node] === undefined)
    faults.push({ node, links: [], reason: `adds a body for ${node}` });
  return { faults, growth };
}

/** The trial must seat the recorded order in the same relative slots, on a body of the same size. */
export function faceOrderSeatHolds(base: LayoutModel, trial: LayoutModel, face: FarEndFace): boolean {
  const a = base.nodes[face.node]?.bounds, b = trial.nodes[face.node]?.bounds, at = alongOf(face.side);
  if (!a || !b || !unchanged(a.width, b.width) || !unchanged(a.height, b.height)) return false;
  const before = parts(base, face.node, face.side), after = parts(trial, face.node, face.side);
  return before.length === face.ports.length && after.length === face.ports.length && after.every((port, i) =>
    portId(port.ref) === portId(face.ports[i]!) && port.anchor !== undefined && before[i]!.anchor !== undefined
    && unchanged(port.anchor[at] - b[at], before[i]!.anchor![at] - a[at]));
}
