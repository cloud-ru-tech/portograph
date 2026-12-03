import type { LayoutModel, Owner, PathSegment, PlacedWrap, WrapBlocker, WrapInput, WrapRefusalProof } from '../model/layout.js';
import { stageReached } from '../model/layout.js';
import { belowClearance, near, samePoint, visibleClearance } from '../geometry/planar.js';
import { linkStrokeWidth, PARALLEL_LINK_CLEARANCE } from '../theme/geometry.js';
import { segmentHitsArea } from '../score/geometry.js';
import { labelArea } from '../score/model.js';
import { MEMBER_GAP } from './bundle-geometry.js';
import { barLink, slotsForNode } from './bars.js';
import { transitTiers } from './read/tier.js';
import { stemOf } from './read/lines.js';
import { findPort, straightCorridorClear, type CorridorOptions } from './row-paths.js';
import { portId } from './skeleton-graph.js';
import { provedRefusal, type WrapDrop } from './wrap-refusal-proof.js';

export { wrapDropsOf, type WrapDrop } from './wrap-refusal-proof.js';
type Refusal = NonNullable<WrapInput['refused']>[number];
type DropFault = Omit<Refusal, 'source'>;

export function farLineDrops(wrap: PlacedWrap, drops: readonly WrapDrop[]): WrapDrop[] {
  const line = new Map(wrap.units.flatMap((unit, at) => unit.map(node => [node, at % wrap.lines] as const)));
  return drops.filter(drop => line.get(drop.own.node) !== (drop.side === 'top' ? 0 : wrap.lines - 1));
}

export function stemRecord({ link, own, side }: WrapDrop): PlacedWrap['stems'][number] {
  return { link: link.id, node: own.node, port: portId(own), side };
}

export function wrapFaceFault(model: LayoutModel, drops: readonly WrapDrop[]): DropFault | undefined {
  for (const drop of drops) {
    const { link, own, far, side } = drop;
    const source = findPort(model, own), port = findPort(model, far);
    if (source?.side !== side || source.anchor === undefined || port?.anchor === undefined
      || port.side !== (side === 'top' ? 'bottom' : 'top')) {
      return provedRefusal({ kind: 'far-face', link: link.id, own: portId(own), far: portId(far) });
    }
  }
  return undefined;
}

export function facePitchFault(model: LayoutModel, drops: readonly WrapDrop[]): DropFault | undefined {
  for (const [at, a] of drops.entries()) for (const b of drops.slice(at + 1)) {
    if (a.own.node !== b.own.node || a.side !== b.side) continue;
    const x = findPort(model, a.own)!.anchor!.x, y = findPort(model, b.own)!.anchor!.x;
    const halfStrokes = (linkStrokeWidth(a.link) + linkStrokeWidth(b.link)) / 2;
    const pitch = Math.abs(x - y);
    const minimum = a.link.bundle !== undefined && a.link.bundle === b.link.bundle ? MEMBER_GAP : PARALLEL_LINK_CLEARANCE;
    if (belowClearance(visibleClearance(pitch, halfStrokes), minimum)) return provedRefusal({ kind: 'face-pitch',
      node: a.own.node, side: a.side, links: [a.link.id, b.link.id], pitch, need: minimum + halfStrokes });
  }
  return undefined;
}

function sourceOfBlocker(model: LayoutModel, owner: Owner | undefined): WrapBlocker | undefined {
  switch (owner?.kind) {
    case 'node': case 'port': case 'group': case 'link': case 'bundle': return { kind: owner.kind, id: owner.id };
    case 'barCross': return { kind: 'node', id: owner.node };
    case 'mesh-bus': {
      const member = model.meshBuses?.find(bus => bus.id === owner.id)?.members[0];
      return member === undefined ? undefined : { kind: 'link', id: member };
    }
    default: return undefined;
  }
}

function corridorFault(model: LayoutModel, drop: WrapDrop): DropFault | undefined {
  const { link, end } = drop, stem = stemOf(model, link, end);
  if (!stem) throw new Error('Missing far-line stem of ' + link.id);
  const refusal: NonNullable<CorridorOptions['refusal']> = {};
  if (!straightCorridorClear(model, link, stem, { refusal, wrapStem: true, publishedPaths: stageReached(model.stage, 'route') })) {
    const blocker = sourceOfBlocker(model, refusal.owner);
    if (blocker === undefined) throw new Error(link.id + ' has a stem blocker with no resolved owner: ' + refusal.blocker);
    return provedRefusal({ kind: 'stem-blocked', link: link.id, blocker });
  }
  return undefined;
}

/** Stage 5 predicts the slots. From 7d onward, also prove what the final bar rebuild installed. */
export function wrapBarFault(model: LayoutModel, wrap: PlacedWrap, drops: readonly WrapDrop[], phase: 'predict' | 'installed'): DropFault | undefined {
  const far = farLineDrops(wrap, drops);
  if (!drops.length) return undefined;
  for (const drop of far) {
    const blocked = corridorFault(model, drop);
    if (blocked !== undefined) return blocked;
  }
  const installed = phase === 'installed';
  const stems = new Set(far.map(drop => drop.link.id));
  const candidates = model.links.flatMap(link => {
    const item = barLink(model, link);
    return item === undefined ? [] : [item];
  });
  const slots = new Map<string, number>();
  for (const id of new Set(drops.map(drop => drop.far.node))) {
    for (const slot of slotsForNode(model, model.nodes[id]!, candidates.filter(item => item.bar.id === id))) {
      slots.set(portId(slot.port.ref), slot.slot);
    }
  }
  for (const drop of drops) {
    const { link, own, end } = drop;
    const source = findPort(model, own)!.anchor!, bar = findPort(model, drop.far)!.anchor!;
    const farId = portId(drop.far), slot = slots.get(farId);
    const fault = (why: Extract<WrapRefusalProof, { kind: 'bar-slot' }>['why']): DropFault => provedRefusal({
      kind: 'bar-slot', link: link.id, port: farId, wanted: source.x, given: installed ? bar.x : slot ?? null, why,
    });
    if (transitTiers(model, link).length || link.fixedSegments?.some(segment => segment.lane !== undefined)) return fault('transit');
    // A displaced facing slot adds a jog too, even though it has no far-line interval.
    if (slot === undefined || !near(source.x, slot)) return fault('prediction');
    if (!installed) continue;
    if (!near(source.x, bar.x)) return fault('installed');
    const reservation = link.bundle !== undefined && !stageReached(model.stage, 'bundles')
      ? model.barDrops.find(drop => drop.link === link.id) : undefined;
    const hint = reservation?.hint;
    const run: PathSegment | undefined = hint?.length === 2
      ? { from: hint[0]!, to: hint[1]!, owner: link.owner, barCross: reservation!.barCross }
      : link.path?.segments.length === 1 ? link.path.segments[0] : undefined;
    const stem = stems.has(link.id) ? stemOf(model, link, end) : undefined;
    const from = end === 'from' ? source : bar, to = end === 'from' ? bar : source;
    if ((!reservation && !link.path?.fixed) || run?.lane !== undefined || !run
      || !samePoint(from, run.from) || !samePoint(to, run.to)
      || (stem !== undefined && (drop.side === 'top' ? bar.y > stem.to.y : bar.y < stem.to.y))) return fault('path');
    const group = model.document.nodes[drop.far.node]!.group;
    for (const node of run.barCross ?? []) {
      const foreign = model.document.nodes[node]?.group !== group;
      // The crossing grants passage through the body only. Use the same stroke contact as G3.
      const hitsName = model.labels.some(label => label.role === 'node' && !label.omitted
        && label.owner.kind === 'node' && label.owner.id === node && label.bounds !== undefined
        && label.bounds.width > 0 && label.bounds.height > 0
        && segmentHitsArea(run, labelArea(label), linkStrokeWidth(link) / 2));
      if (foreign || hitsName) return provedRefusal({ kind: 'stem-blocked', link: link.id,
        blocker: { kind: foreign ? 'node' : 'bar-name', id: node } });
    }
  }
  return undefined;
}
