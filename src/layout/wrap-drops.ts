import type { PortRef } from '../model/document.js';
import type { LayoutLink, LayoutModel, PlacedWrap, WrapInput } from '../model/layout.js';
import { stageReached } from '../model/layout.js';
import { belowClearance, near, samePoint, visibleClearance } from '../geometry/planar.js';
import { linkStrokeWidth, PARALLEL_LINK_CLEARANCE } from '../theme/geometry.js';
import { barLink, slotsForNode } from './bars.js';
import { transitTiers } from './read/tier.js';
import { stemOf } from './read/lines.js';
import { findPort, straightCorridorClear, type CorridorOptions } from './row-paths.js';
import { compareId, portId, portIdName } from './skeleton-graph.js';

type Side = 'top' | 'bottom';
type Refusal = NonNullable<WrapInput['refused']>[number];
type DropFault = Omit<Refusal, 'source'>;
export type WrapDrop = { link: LayoutLink; own: PortRef; far: PortRef; end: 'from' | 'to'; side: Side };

/** Read the resolved routed drops in stable own-port order. Resolve has already checked eligibility. */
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
      return { refusal: 'far-face', text: link.id + ' needs facing ports ' + portIdName(portId(own)) + ' and ' + portIdName(portId(far)) + '.' };
    }
  }
  return undefined;
}

export function facePitchFault(model: LayoutModel, drops: readonly WrapDrop[]): DropFault | undefined {
  for (const [at, a] of drops.entries()) for (const b of drops.slice(at + 1)) {
    if (a.own.node !== b.own.node || a.side !== b.side) continue;
    const x = findPort(model, a.own)!.anchor!.x, y = findPort(model, b.own)!.anchor!.x;
    const halfStrokes = (linkStrokeWidth(a.link) + linkStrokeWidth(b.link)) / 2;
    const pitch = Math.abs(x - y), minimum = PARALLEL_LINK_CLEARANCE;
    if (belowClearance(visibleClearance(pitch, halfStrokes), minimum)) return { refusal: 'face-pitch',
      text: a.own.node + '.' + a.side + ' gives ' + a.link.id + ' and ' + b.link.id + ' ' + pitch
        + ' px pitch. They need ' + (minimum + halfStrokes) + ' px.' };
  }
  return undefined;
}

function corridorFault(model: LayoutModel, drop: WrapDrop): DropFault | undefined {
  const { link, end } = drop, stem = stemOf(model, link, end);
  if (!stem) return { refusal: 'stem-blocked', text: link.id + ' has no stem interval on ' + portIdName(portId(drop.own)) + '.' };
  const refusal: NonNullable<CorridorOptions['refusal']> = {};
  if (!straightCorridorClear(model, link, stem, { refusal, wrapStem: true, publishedPaths: stageReached(model.stage, 'route') })) {
    return { refusal: 'stem-blocked', text: link.id + ' does not clear ' + (refusal.reason ?? 'obstacle') + ' ' + (refusal.blocker ?? '(unnamed)') + '.' };
  }
  return undefined;
}

/** Stage 5 predicts the slots. From 7d onward, also prove what the final bar rebuild installed. */
export function wrapBarFault(model: LayoutModel, wrap: PlacedWrap, drops: readonly WrapDrop[], phase: 'predict' | 'installed' | 'corridor'): DropFault | undefined {
  const far = farLineDrops(wrap, drops);
  if (!far.length) return undefined;
  for (const drop of far) {
    const blocked = corridorFault(model, drop);
    if (blocked !== undefined) return blocked;
  }
  if (phase === 'corridor') return undefined;
  const installed = phase === 'installed';
  const candidates = model.links.flatMap(link => {
    const item = barLink(model, link);
    return item === undefined ? [] : [item];
  });
  const slots = new Map<string, number>();
  for (const id of new Set(far.map(drop => drop.far.node))) {
    for (const slot of slotsForNode(model, model.nodes[id]!, candidates.filter(item => item.bar.id === id))) {
      slots.set(portId(slot.port.ref), slot.slot);
    }
  }
  for (const drop of far) {
    const { link, own, end } = drop;
    const source = findPort(model, own)!.anchor!, bar = findPort(model, drop.far)!.anchor!;
    const farId = portId(drop.far), slot = slots.get(farId);
    const fault = (text: string): DropFault => ({ refusal: 'bar-slot',
      text: link.id + ' at ' + portIdName(farId) + ' wants x=' + source.x + ', got x='
        + (installed ? bar.x : String(slot ?? 'none')) + '. ' + text });
    if (transitTiers(model, link).length || link.fixedSegments?.some(segment => segment.lane !== undefined)) {
      return fault('The drop needs a transit lane.');
    }
    if (slot === undefined || !near(source.x, slot)) return fault('The slot does not stand at the stem.');
    if (!installed) continue;
    if (!near(source.x, bar.x)) return fault('The installed slot does not stand at the stem.');
    const segments = link.path?.segments, run = segments?.[0];
    const stem = stemOf(model, link, end)!;
    const from = end === 'from' ? source : bar, to = end === 'from' ? bar : source;
    if (!link.path?.fixed || segments?.length !== 1 || run?.lane !== undefined || !run
      || !samePoint(from, run.from) || !samePoint(to, run.to)
      || (drop.side === 'top' ? bar.y > stem.to.y : bar.y < stem.to.y)) return fault('The path does not cover the stem as one vertical run.');
    const group = model.document.nodes[drop.far.node]!.group;
    const foreign = run.barCross?.find(id => model.document.nodes[id]?.group !== group);
    if (foreign !== undefined) return fault('The path crosses a bar from another group: ' + foreign + '.');
  }
  return undefined;
}
