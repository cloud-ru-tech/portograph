import { linkIds, type LayoutModel, type Side, type Layer, type PortRef } from '../model/index.js';
import { score, SCENE_COUNTER_KEYS } from '../score/index.js';
import { effectiveLayer, endpoints, linkVisible, meshBusRuns } from '../score/model.js';
import type { Piece } from '../geometry/planar.js';
import { paintedLinkSegments, paintedMergeRuns, paintsOwnLink } from './read/drawn-link-pieces.js';
import { gateFindingOwners } from './trial-findings.js';
import { pathBends } from './objective.js';
import { findPort } from './row-paths.js';
import { compareId, portId } from './skeleton-graph.js';
import { faceKey } from './turn-order.js';
import { tallyOf, unifiedCompare } from './turn-measure.js';
import { PLACEMENT_EPS } from './tolerance.js';
import { strictCrossing } from './read/crossings.js';
import { readFaceOrderGeometry, faceOrderSeatHolds, type FaceOrderGrowth, type FaceOrderOffer } from './settled-face-order.js';

interface Wire {
  id: string;
  layer: Layer;
  visible: boolean;
  faces: ReadonlySet<string>;
  pieces: readonly Piece[];
  links: readonly string[];
}
interface Crossing { links: string[]; kind: 'routed' | 'mixed' | 'overlay'; faces: string[]; points: number; visible: boolean }
const pairId = (a: string, b: string): string => JSON.stringify([a, b].sort(compareId));

/** The strokes in the drawing. A shared merge run, bus or authored junction stem draws once. */
function drawingWires(model: LayoutModel): Wire[] {
  const links = new Map(model.links.map(link => [link.id, link] as const));
  const wires: Wire[] = [], shown = new Set<string>();
  const bundles = new Map(model.bundles.map(bundle => [bundle.id, bundle] as const));
  const facesAt = (...refs: PortRef[]): Set<string> => new Set(refs.flatMap(ref => {
    const side = findPort(model, ref)?.side;
    return side === undefined ? [] : [faceKey(ref.node, side)];
  }));
  for (const link of model.links) {
    if (!paintsOwnLink(link)) continue;
    const { from, to } = endpoints(link), layer = effectiveLayer(link), visible = linkVisible(model, link);
    const pieces = paintedLinkSegments(link, layer === 'routed' && link.bundle !== undefined ? bundles.get(link.bundle) : undefined);
    if (visible) shown.add(link.id);
    wires.push({ id: link.id, layer, visible, faces: facesAt(from, to), pieces, links: [link.id] });
  }
  for (const junction of model.junctions) {
    if (junction.authored !== true || !junction.stem || !junction.point || !junction.strokeWidth) continue;
    wires.push({ id: `junction:${junction.id}`, layer: 'routed', visible: junction.links.some(id => shown.has(id)),
      faces: facesAt(junction.port), pieces: [junction.stem], links: junction.links });
  }
  for (const { bundle, run, members } of paintedMergeRuns(model.bundles, links, () => true)) {
    wires.push({ id: `merge:${JSON.stringify([bundle.id, run.id])}`, layer: 'routed',
      visible: members.some(link => linkVisible(model, link)), faces: new Set(), pieces: run.path.segments, links: run.members });
  }
  for (const bus of model.meshBuses ?? []) {
    const pieces = meshBusRuns(bus);
    if (!pieces.length) continue;
    const visible = bus.members.some(id => { const link = links.get(id); return link !== undefined && linkVisible(model, link); });
    wires.push({ id: `bus:${bus.id}`, layer: 'overlay', visible, faces: new Set(), pieces, links: bus.members });
  }
  return wires;
}

function readCrossings(model: LayoutModel): Map<string, Crossing> {
  const wires = drawingWires(model), found = new Map<string, Crossing>();
  for (const [i, a] of wires.entries()) for (let j = i + 1; j < wires.length; j++) {
    const b = wires[j]!;
    let points = 0;
    for (const one of a.pieces) for (const two of b.pieces) if (strictCrossing(one, two)) points++;
    if (points === 0) continue;
    const kind = a.layer === b.layer ? a.layer : 'mixed';
    found.set(pairId(a.id, b.id), { links: [...a.links, ...b.links], kind, faces: [...a.faces].filter(face => b.faces.has(face)), points, visible: a.visible && b.visible });
  }
  return found;
}

function readCrossingCounts(crossings: ReadonlyMap<string, Crossing>, visibleOnly = false) {
  const layers = { routed: 0, overlay: 0, mixed: 0, elsewhere: 0 };
  const points = { ...layers }, faces = new Map<string, { pairs: number; points: number }>();
  for (const crossing of crossings.values()) {
    if (visibleOnly && !crossing.visible) continue;
    layers[crossing.kind]++;
    points[crossing.kind] += crossing.points;
    if (crossing.kind !== 'mixed') continue;
    if (crossing.faces.length === 0) { layers.elsewhere++; points.elsewhere += crossing.points; }
    for (const face of crossing.faces) {
      const count = faces.get(face) ?? { pairs: 0, points: 0 };
      count.pairs++;
      count.points += crossing.points;
      faces.set(face, count);
    }
  }
  return { layers, points, faces };
}

/** Read one complete publication once. Both trials compare with the same baseline reading. */
export function readFaceOrderTrial(model: LayoutModel) {
  const snapshot = score(model, { force: true }).snapshot;
  const crossings = readCrossings(model), measures = readCrossingCounts(crossings);
  const findings = gateFindingOwners(snapshot, 'error', 'face');
  const tally = tallyOf(snapshot.counts);
  tally.crossings += measures.layers.mixed;
  return { snapshot, findings, crossings, measures, visible: readCrossingCounts(crossings, true), tally, bends: new Map(model.links.map(link => [link.id, pathBends(link)])) };
}

type Trial = ReturnType<typeof readFaceOrderTrial>;
export interface FaceOrderVerdict { reasons: string[]; worse: Set<string>; worseFaces: Set<string>; growth: FaceOrderGrowth[] }

export function judgeFaceOrder(base: LayoutModel, trial: LayoutModel, before: Trial, after: Trial, faces: readonly FaceOrderOffer[],
  maxWidth: number | undefined): FaceOrderVerdict {
  const reasons: string[] = [], worse = new Set<string>(), worseFaces = new Set<string>();
  const check = (was: number, now: number, what: string): void => { if (now > was) reasons.push(`${what} increases from ${was} to ${now}`); };
  const a = before.snapshot, b = after.snapshot;
  check(a.counts.routed.bent + a.counts.overlay.bent, b.counts.routed.bent + b.counts.overlay.bent, 'bent links');
  check(a.counts.routed.turns, b.counts.routed.turns, 'routed bends');
  check(a.counts.routed.turns + a.counts.overlay.turns, b.counts.routed.turns + b.counts.overlay.turns, 'all bends');
  check(a.counts.routed.crossings, b.counts.routed.crossings, 'routed crossings');
  check(a.metrics.crossings.count - (a.metrics.crossings.faint ?? 0), b.metrics.crossings.count - (b.metrics.crossings.faint ?? 0), 'non-faint routed crossings');
  check(a.metrics.crossings.faint ?? 0, b.metrics.crossings.faint ?? 0, 'faint routed crossings');
  check(a.counts.overlay.crossings.pairs, b.counts.overlay.crossings.pairs, 'overlay crossing pairs');
  check(a.counts.overlay.crossings.points, b.counts.overlay.crossings.points, 'overlay crossing points');
  check(a.gates.G5.violations.length, b.gates.G5.violations.length, 'G5 findings');
  for (const key of [...SCENE_COUNTER_KEYS, 'labelBorderCrossings', 'overlayTrackShares'] as const) check(a.counters[key] ?? 0, b.counters[key] ?? 0, key);
  for (const [name, was, now] of [['', before.measures, after.measures], ['visible ', before.visible, after.visible]] as const) {
    for (const kind of ['routed', 'overlay', 'mixed', 'elsewhere'] as const) {
      check(was.layers[kind], now.layers[kind], `${name}${kind} strict crossing pairs`);
      check(was.points[kind], now.points[kind], `${name}${kind} strict crossing points`);
    }
    for (const [face, count] of now.faces) for (const key of ['pairs', 'points'] as const) {
      const prior = was.faces.get(face)?.[key] ?? 0;
      check(prior, count[key], `${name}mixed crossing ${key} on ${face}`);
      if (count[key] > prior) worseFaces.add(face);
    }
  }
  const { faults, growth } = readFaceOrderGeometry(base, trial);
  for (const fault of faults) {
    reasons.push(fault.reason);
    if (fault.links.length === 0) worse.add(fault.node);
    fault.links.forEach(id => worse.add(id));
  }
  const removed = b.counters.removedLinkIds.filter(id => !a.counters.removedLinkIds.includes(id));
  if (removed.length > 0) { reasons.push(`removes ${removed.join(', ')}`); removed.forEach(id => worse.add(id)); }
  const fresh = [...after.findings].filter(([key]) => !before.findings.has(key));
  if (fresh.length > 0) { reasons.push(`adds ${fresh.length} error gate findings`); fresh.forEach(([, owners]) => owners.forEach(id => worse.add(id))); }
  if (base.document.layout?.moveBeforeGrow !== trial.document.layout?.moveBeforeGrow) reasons.push('changes the effective growth mode');
  if (trial.moveBeforeGrowRun?.failure !== undefined && base.moveBeforeGrowRun?.failure === undefined) reasons.push('falls back to the option-off run');
  if (maxWidth !== undefined && (b.canvas?.width ?? Infinity) > maxWidth + PLACEMENT_EPS) reasons.push('exceeds the published width budget');
  if (unifiedCompare(before.tally, after.tally) > 0) reasons.push('is worse by the unified order');
  let cleared = false;
  const kept = new Map((trial.reservations ?? []).flatMap(item => item.kind === 'farEndOrder' && item.producer === 'faceOrder'
    ? [[faceKey(item.payload.node, item.payload.side), item.payload.ports] as const] : []));
  for (const face of faces) {
    const row = kept.get(faceKey(face.node, face.side));
    if (row?.map(portId).join('\0') !== face.ports.map(portId).join('\0') || !faceOrderSeatHolds(base, trial, face)) {
      reasons.push(`does not keep the slots and body of ${face.node} ${face.side}`);
      worseFaces.add(faceKey(face.node, face.side));
    }
    for (const match of face.matches) {
      const [, , one, two] = JSON.parse(match) as [string, Side, string, string];
      if (after.bends.get(one) !== 0 || after.bends.get(two) !== 0) {
        reasons.push(`does not keep ${one} and ${two} straight`);
        worse.add(one).add(two);
      } else if (!after.crossings.has(pairId(one, two))) cleared = true;
    }
  }
  if (!cleared) reasons.push('removes none of the proposed straight crossings');
  if (reasons.length > 0) {
    for (const [id, bends] of before.bends) if (bends !== undefined && (after.bends.get(id) ?? Infinity) > bends) worse.add(id);
    for (const [key, crossing] of after.crossings) {
      const old = before.crossings.get(key);
      if (crossing.points > (old?.points ?? 0) || crossing.faces.some(face => !old?.faces.includes(face)) || (crossing.visible && !old?.visible))
        crossing.links.forEach(id => worse.add(id));
    }
    const names = linkIds(trial.document);
    const byName = new Map(trial.links.map(link => [names[link.sourceIndex], link.id]));
    for (const key of SCENE_COUNTER_KEYS) if (b.counters[key] > a.counters[key]) {
      const was = new Set(a.advisories.find(item => item.metric === key)?.elements?.map(pair => JSON.stringify(pair)));
      for (const pair of b.advisories.find(item => item.metric === key)?.elements ?? []) {
        if (!was.has(JSON.stringify(pair))) for (const id of pair) worse.add(byName.get(id) ?? id);
      }
    }
  }
  return { reasons, worse, worseFaces, growth };
}
