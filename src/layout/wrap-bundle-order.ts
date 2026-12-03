import type { LayoutModel, WrapRefusalProof } from '../model/layout.js';
import { authoredSide } from './grid-chains.js';
import { compareId, portId } from './skeleton-graph.js';
import type { WrapDrop } from './wrap-refusal-proof.js';

type OrderProof = Extract<WrapRefusalProof, { kind: 'bundle-order' }>;
type Face = Pick<OrderProof, 'node' | 'side'>;

function clashes(model: LayoutModel, face: Face, drops: readonly WrapDrop[], mode: 'authored' | 'assigned'): OrderProof[] {
  const routed = new Map(drops.filter(drop => drop.own.node === face.node && drop.side === face.side)
    .map(drop => [portId(drop.own), drop.link.bundle]));
  const blocks = new Map<string, { bundle: string | undefined; seats: { port: string; rank: number }[] }>();
  for (const port of model.nodes[face.node]!.ports) {
    if (port.authorOrder === undefined) continue;
    const id = portId(port.ref);
    // Route topology gives the drop's face. Other ports are read only once their sides are known.
    const side = mode === 'authored' ? authoredSide(model, port.ref) : port.side;
    if (!routed.has(id) && side !== face.side) continue;
    const bundle = routed.get(id), key = bundle ?? id, block = blocks.get(key) ?? { bundle, seats: [] };
    block.seats.push({ port: id, rank: port.authorOrder });
    blocks.set(key, block);
  }
  const ranges = [...blocks.values()].map(({ bundle, seats }) => ({ bundle, seats,
    low: Math.min(...seats.map(item => item.rank)), high: Math.max(...seats.map(item => item.rank)) }));
  const faults: OrderProof[] = [];
  for (const [at, a] of ranges.entries()) for (const b of ranges.slice(at + 1)) {
    if (a.low >= b.high || b.low >= a.high) continue;
    const bundles = [a.bundle, b.bundle].flatMap(bundle => bundle ?? []).sort(compareId);
    if (!bundles.length) continue;
    const ports = [a, b].flatMap(block => block.seats.filter(({ rank }) => rank === block.low || rank === block.high)
      .map(({ port }) => port)).sort(compareId);
    faults.push({ kind: 'bundle-order', ...face, bundles, ports });
  }
  // In a face, the constraining port ids are the last key and uniquely identify the two blocks.
  return faults.sort((a, b) => compareId(JSON.stringify(a.ports), JSON.stringify(b.ports)));
}

/** A bundle is one block. The strict ranges of its authored keys and of any other block cannot interleave. */
export function bundleOrderConflicts(model: LayoutModel, drops: readonly WrapDrop[], mode: 'authored' | 'assigned'): OrderProof[] {
  const faces = new Map<string, Face>();
  for (const drop of drops) if (drop.link.bundle !== undefined) {
    const face = { node: drop.own.node, side: drop.side };
    faces.set(JSON.stringify([face.node, face.side]), face);
  }
  return [...faces.entries()].sort(([a], [b]) => compareId(a, b)).flatMap(([, face]) => clashes(model, face, drops, mode));
}
