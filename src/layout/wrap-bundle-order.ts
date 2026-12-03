import type { LayoutModel, WrapRefusalProof } from '../model/layout.js';
import type { PortRef } from '../model/document.js';
import type { LayoutPort } from '../model/layout.js';
import { equal } from '../model/json-equality.js';
import { authoredSide } from './grid-chains.js';
import { compareId, portId } from './skeleton-graph.js';
import type { WrapDrop } from './wrap-refusal-proof.js';
import { sidesOneSettles } from './sides-one.js';

type OrderProof = Extract<WrapRefusalProof, { kind: 'bundle-order' }>;
type Face = Pick<OrderProof, 'node' | 'side'>;
type Conflict = Pick<OrderProof, 'kind' | 'node' | 'side' | 'ports' | 'bundles' | 'ranks'>;
type Assigned = (port: LayoutPort, face: Face) => boolean;

function rankOf(model: LayoutModel, port: PortRef): number | undefined {
  const id = portId(port);
  return model.document.nodes[port.node]?.ports.find(ref => portId({ ...ref, node: port.node }) === id)?.order;
}

function clashes(model: LayoutModel, face: Face, drops: readonly WrapDrop[], assigned?: Assigned): Conflict[] {
  const routed = new Map(drops.filter(drop => drop.own.node === face.node && drop.side === face.side)
    .map(drop => [portId(drop.own), drop.link.bundle]));
  const blocks = new Map<string, { bundle: string | undefined; seats: { port: string; rank: number }[] }>();
  for (const port of model.nodes[face.node]!.ports) {
    const rank = rankOf(model, port.ref);
    if (rank === undefined) continue;
    const id = portId(port.ref);
    // Route topology gives the drop's face. Other ports are read only once their sides are known.
    if (!routed.has(id) && authoredSide(model, port.ref) !== face.side && !assigned?.(port, face)) continue;
    const bundle = routed.get(id), key = bundle ?? id, block = blocks.get(key) ?? { bundle, seats: [] };
    block.seats.push({ port: id, rank });
    blocks.set(key, block);
  }
  const ranges = [...blocks.values()].map(({ bundle, seats }) => ({ bundle, seats,
    low: Math.min(...seats.map(item => item.rank)), high: Math.max(...seats.map(item => item.rank)) }));
  const faults: Conflict[] = [];
  for (const [at, a] of ranges.entries()) for (const b of ranges.slice(at + 1)) {
    if (a.low >= b.high || b.low >= a.high) continue;
    const bundles = [a.bundle, b.bundle].flatMap(bundle => bundle ?? []).sort(compareId);
    if (!bundles.length) continue;
    const ranks = [a, b].flatMap(block => block.seats.filter(({ rank }) => rank === block.low || rank === block.high)
      .map(({ port, rank }) => ({ port, order: rank }))).sort((a, b) => compareId(a.port, b.port));
    faults.push({ kind: 'bundle-order', ...face, bundles, ports: ranks.map(entry => entry.port), ranks });
  }
  // In a face, the constraining port ids are the last key and uniquely identify the two blocks.
  return faults.sort((a, b) => compareId(JSON.stringify(a.ports), JSON.stringify(b.ports)));
}

/** A bundle is one block. The strict ranges of its authored keys and of any other block cannot interleave. */
export function bundleOrderConflicts(model: LayoutModel, drops: readonly WrapDrop[], assigned?: Assigned): Conflict[] {
  const faces = new Map<string, Face>();
  for (const drop of drops) if (drop.link.bundle !== undefined) {
    const face = { node: drop.own.node, side: drop.side };
    faces.set(JSON.stringify([face.node, face.side]), face);
  }
  return [...faces.entries()].sort(([a], [b]) => compareId(a, b)).flatMap(([, face]) => clashes(model, face, drops, assigned));
}

/** Only an unbound singleton can expose an order conflict after resolve named all routed faces. */
function canExpose(model: LayoutModel, drops: readonly WrapDrop[], ref: PortRef): boolean {
  const id = portId(ref);
  return authoredSide(model, ref) === undefined && !drops.some(drop => portId(drop.own) === id);
}

export function assignedBundleOrderFault(model: LayoutModel, drops: readonly WrapDrop[], phase: OrderProof['phase']): OrderProof | undefined {
  for (const conflict of bundleOrderConflicts(model, drops, (port, face) => port.side === face.side)) {
    const exposing = model.nodes[conflict.node]!.ports.find(port => conflict.ports.includes(portId(port.ref))
      && canExpose(model, drops, port.ref));
    if (exposing !== undefined) return { ...conflict, exposing: portId(exposing.ref), phase };
  }
  return undefined;
}

/** Read the writer's assigned side, and check its witnesses against the authored keys and the resolved membership. */
export function bundleOrderProofHolds(model: LayoutModel, drops: readonly WrapDrop[], proof: OrderProof): boolean {
  if (proof.phase !== 'sides-one' && proof.phase !== 'sides-two') return false;
  const { phase, exposing, ...claimed } = proof;
  if (!drops.some(drop => drop.own.node === claimed.node && drop.side === claimed.side && drop.link.bundle !== undefined)) return false;
  const port = model.nodes[claimed.node]?.ports.find(port => portId(port.ref) === exposing);
  if (port === undefined || !canExpose(model, drops, port.ref) || !Array.isArray(claimed.ports) || !claimed.ports.includes(exposing)) return false;
  const links = model.links.filter(link => link.attachments !== undefined
    && [link.attachments.from, link.attachments.to].some(ref => portId(ref) === exposing));
  // An idle port is allotted in stage 2. A linked port is settled in stage 2 only when its tier votes win against
  // every lateral vote; else stage 5 settles it, and a peer on the named tier side must vote for that face.
  // No estimate, allocator or later geometry is read here.
  const tier = model.groups[model.document.nodes[port.ref.node]!.group]!.tier!;
  const peers = links.flatMap(link => [link.attachments!.from, link.attachments!.to].filter(ref => portId(ref) !== exposing));
  const toward = peers.some(ref => {
    const other = model.groups[model.document.nodes[ref.node]!.group]!.tier!;
    return claimed.side === 'top' ? other < tier : other > tier;
  });
  if (links.length ? !toward || (phase === 'sides-one') !== sidesOneSettles(model, port.ref) : phase !== 'sides-one') return false;
  return clashes(model, claimed, drops, candidate => portId(candidate.ref) === exposing).some(conflict => equal(conflict, claimed));
}
