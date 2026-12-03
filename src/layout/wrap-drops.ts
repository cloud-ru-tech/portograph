import type { LayoutModel, Owner, PathSegment, PlacedWrap, WrapBlocker, WrapInput, WrapRefusalProof, WrapStemSeat } from '../model/layout.js';
import { stageReached } from '../model/layout.js';
import { belowClearance, near, samePoint, segmentRectDistance, visibleClearance } from '../geometry/planar.js';
import { linkStrokeWidth, PARALLEL_LINK_CLEARANCE } from '../theme/geometry.js';
import { segmentHitsArea } from '../score/geometry.js';
import { labelArea } from '../score/model.js';
import { MEMBER_GAP } from './bundle-geometry.js';
import { barLink, slotsForNode } from './bars.js';
import { nodeTier, transitTiers } from './read/tier.js';
import { placedWrapOf, stemOf } from './read/lines.js';
import { findPort, straightCorridorClear, type CorridorOptions } from './row-paths.js';
import { compareId, portId } from './skeleton-graph.js';
import { WrapPlacementRefusal } from './placement-refusal.js';
import { checkedWrapRefusal, countedBundleMerge, provedRefusal, wrapDropsOf, type WrapDrop } from './wrap-refusal-proof.js';

export { wrapDropsOf, type WrapDrop } from './wrap-refusal-proof.js';
type Refusal = NonNullable<WrapInput['refused']>[number];
type DropFault = Omit<Refusal, 'source'>;

export function farLineDrops(wrap: PlacedWrap, drops: readonly WrapDrop[]): WrapDrop[] {
  const line = new Map(wrap.units.flatMap((unit, at) => unit.map(node => [node, at % wrap.lines] as const)));
  return drops.filter(drop => line.get(drop.own.node) !== (drop.side === 'top' ? 0 : wrap.lines - 1));
}

export function isPlainDrop(model: LayoutModel, drop: WrapDrop): boolean {
  return model.document.groups[model.document.nodes[drop.far.node]!.group]!.shape !== 'bar';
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

export function failedStemSeat(model: LayoutModel, drop: WrapDrop): WrapStemSeat {
  const wrap = placedWrapOf(model, model.document.nodes[drop.own.node]!.group)!;
  const rowOrder = wrap.units.flat();
  const stem = stemOf(model, drop.link, drop.end)!;
  return { rowOrder, line: rowOrder.indexOf(drop.own.node) % wrap.lines, own: { ...stem.from },
    ownPort: portId(drop.own), farPort: portId(drop.far), ownBox: { ...model.nodes[drop.own.node]!.bounds! },
    farBox: { ...model.nodes[drop.far.node]!.bounds! }, far: { ...findPort(model, drop.far)!.anchor! }, edge: stem.to.y };
}

export function wrapStemCorridorFault(model: LayoutModel, drop: WrapDrop): DropFault | undefined {
  const { link, end } = drop, stem = stemOf(model, link, end);
  if (!stem) throw new Error('Missing far-line stem of ' + link.id);
  const refusal: NonNullable<CorridorOptions['refusal']> = {};
  if (!straightCorridorClear(model, link, stem, { refusal, wrapStem: true, publishedPaths: stageReached(model.stage, 'route') })) {
    const label = refusal.reason === 'corridor' && refusal.owner?.kind === 'node'
      ? model.labels.find(item => item.id === refusal.blocker) : undefined;
    // The own body cannot block its terminal. Its text can still lie inside a wide stroke.
    const blocker = label?.owner.kind === 'node' && label.bounds !== undefined && (label.role === 'node' || label.role === 'description')
      ? { kind: 'node-label' as const, id: label.owner.id, role: label.role, distance: segmentRectDistance(stem, label.bounds),
        tier: nodeTier(model, label.owner.id), bounds: { ...label.bounds } }
      : sourceOfBlocker(model, refusal.owner);
    if (blocker === undefined) throw new Error(link.id + ' has a stem blocker with no resolved owner: ' + refusal.blocker);
    return blocker.kind === 'node-label'
      ? checkedWrapRefusal(model, drop, { kind: 'stem-blocked', link: link.id, blocker, seat: failedStemSeat(model, drop) })
      : provedRefusal({ kind: 'stem-blocked', link: link.id, blocker });
  }
  return undefined;
}

/**
 * A bar serving a held bundle keeps each other direct drop at its source x as well.
 * Idle slots can displace an ordinary drop after a wrap shrinks the feeding row,
 * so the proof reads the complete allocation, not only wrapped port positions.
 */
function neighbouringBarFault(model: LayoutModel, drops: readonly WrapDrop[], candidates: NonNullable<ReturnType<typeof barLink>>[]): DropFault | undefined {
  const members = drops.filter(drop => drop.link.bundle !== undefined);
  if (!members.length) return undefined;
  const own = new Set(drops.map(drop => drop.link.id));
  const usage = new Map<string, number>();
  for (const link of model.links) if (link.attachments) for (const end of [link.attachments.from, link.attachments.to]) {
    const id = portId(end);
    usage.set(id, (usage.get(id) ?? 0) + 1);
  }
  for (const id of [...new Set(members.map(drop => drop.far.node))].sort(compareId)) {
    const member = members.find(drop => drop.far.node === id)!;
    const neighbours = candidates.filter(item => item.bar.id === id && !own.has(item.link.id))
      // Each direct port is distinct. Its id is the stable last key.
      .sort((a, b) => compareId(portId(a.port.ref), portId(b.port.ref)));
    for (const item of neighbours) {
      const port = portId(item.port.ref), wanted = item.external.anchor!.x, given = item.port.anchor!.x;
      const direction = item.port.side === 'top' ? 'bottom' : 'top';
      if (item.external.side !== direction || transitTiers(model, item.link).length
        || usage.get(port) !== 1 || usage.get(portId(item.external.ref)) !== 1
        || (item.link.bundle !== undefined && countedBundleMerge(model, item.link.bundle))
        || near(given, wanted)) continue;
      return provedRefusal({ kind: 'bundle-bent', why: 'bar-neighbour', bundle: member.link.bundle!,
        link: member.link.id, port: portId(member.far), displaced: { link: item.link.id, port, wanted, given } });
    }
  }
  return undefined;
}

function plainBundleFault(model: LayoutModel, drop: WrapDrop): DropFault | undefined {
  const { link, far } = drop;
  if (link.bundle === undefined) return undefined;
  const seat = failedStemSeat(model, drop);
  const wanted = seat.own.x;
  const turn = near(wanted, seat.far.x)
    ? link.path?.segments.flatMap(run => [run.from, run.to]).find(point => !near(wanted, point.x)) : undefined;
  const given = turn?.x ?? seat.far.x;
  return near(wanted, given) ? undefined : checkedWrapRefusal(model, drop, {
    kind: 'bundle-bent', why: 'plain-path', link: link.id, bundle: link.bundle, port: portId(far), wanted, given, seat,
    ...(turn === undefined ? {} : { turn: { ...turn } }),
  });
}

/** Check the installed hub slots before the channel writer can fail on a bend the wrap forbids. */
export function provePlainBundleSlots(model: LayoutModel): void {
  if (!model.rowWraps?.length) return;
  const refused = model.rowWraps.flatMap(wrap => {
    for (const drop of farLineDrops(wrap, wrapDropsOf(model, wrap.group))) {
      if (!isPlainDrop(model, drop) || drop.link.bundle === undefined) continue;
      const fault = plainBundleFault(model, drop);
      if (fault !== undefined) return [{ source: wrap.group, ...fault }];
    }
    return [];
  });
  if (refused.length) throw new WrapPlacementRefusal(refused, 'bundles');
}

/** Stage 5 predicts the slots. From 7d onward, also prove what the final bar rebuild installed. */
export function wrapBarFault(model: LayoutModel, wrap: PlacedWrap, allDrops: readonly WrapDrop[], phase: 'predict' | 'installed'): DropFault | undefined {
  const far = farLineDrops(wrap, allDrops);
  for (const drop of far) {
    // At 7e a plain bundle must keep its path straight. Report its own shape before
    // judging the corridors that a bent member can take from its siblings.
    if (isPlainDrop(model, drop) && drop.link.bundle !== undefined && stageReached(model.stage, 'bundles')) {
      const bent = plainBundleFault(model, drop);
      if (bent !== undefined) return bent;
    }
  }
  for (const drop of far) {
    const blocked = wrapStemCorridorFault(model, drop);
    if (blocked !== undefined) return blocked;
  }
  const drops = allDrops.filter(drop => !isPlainDrop(model, drop));
  if (!drops.length) return undefined;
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
    const displaced = (given: number | undefined, why: 'prediction' | 'installed'): DropFault =>
      given !== undefined && link.bundle !== undefined ? provedRefusal({
        kind: 'bundle-bent', why: 'bar-member', bundle: link.bundle, link: link.id, port: farId, wanted: source.x, given,
      }) : fault(why);
    if (slot === undefined || !near(source.x, slot)) return displaced(slot, 'prediction');
    if (!installed) continue;
    if (!near(source.x, bar.x)) return displaced(bar.x, 'installed');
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
  return installed ? neighbouringBarFault(model, drops, candidates) : undefined;
}
