import { standingWrapUnits, wrapUnitIndex, wrapUnits } from './wrap-unit.js';
import { authoredSide } from './grid-chains.js';
import { belowClearance, near, EPS, horizontal, vertical, visibleClearance, bottom, segmentRectDistance, right, samePoint } from '../geometry/planar.js';
import { bundleOrderProofHolds } from './wrap-bundle-order.js';
import { equal } from '../model/json-equality.js';
import { orderedFrameIds, orderedGroupIds, orderedNodeIds } from '../model/model.js';
import type { PortRef } from '../model/document.js';
import type { LayoutLink, LayoutModel, WrapFailureMeasurement, WrapFailureObservation, WrapOverlayClaim, WrapOverlayTrial, WrapProofRun,
  WrapOverlayCostProof, WrapRefusalProof, WrapStemGap, WrapStemSeat } from '../model/layout.js';
import type { Point, Rect } from '../model/geometry.js';
import { compareId, portId, portIdName } from './skeleton-graph.js';
import { groupHasEndpoint, linkVisible } from '../score/model.js';
import { placedWrapOf, stemOf, wrapCanton } from './read/lines.js';
import { strictCrossing } from './read/crossings.js';
import { segmentHitsArea } from '../score/geometry.js';
import { linkStrokeWidth, pillPaintReach } from '../theme/geometry.js';
import { checkedWrapBarTrial, checkedWrapOverlayTrial, checkedWrapOverlayControl, checkedWrapSkeletonTrial } from './mutation.js';
import { duoOverlayControlDocument, duoOverlayRefusal, duoOverlayTargets, wrapOverlayCost } from './duo-wrap-overlay.js';
import { publishedOverlayPath, sharedBlockers } from './overlay-paths.js';
import { nodeTierIfAny } from './read/tier.js';
import { nudgingDistance } from './bands.js';
import { digestOf } from './far-end-faults.js';
import { moveBeforeGrow } from './read/move-before-grow.js';
import { findPort } from './row-paths.js';
import { measureNodeContent, placeNodeContent } from './size.js';
import { stemPairProofHolds } from './wrap-face-geometry.js';

export type WrapDrop = { link: LayoutLink; own: PortRef; far: PortRef; end: 'from' | 'to'; side: 'top' | 'bottom' };
type BarCrossing = Extract<WrapRefusalProof, { kind: 'overlay-beyond-bar' }>['crossings'][number];
type BarApproach = BarCrossing & { beside: boolean };
const crossingId = ({ link, bar }: BarCrossing): string => JSON.stringify([link, bar]);
// Bar id is the last key when one link crosses two bars.
const crossingOrder = (a: BarCrossing, b: BarCrossing): number => compareId(a.link, b.link) || compareId(a.bar, b.bar);

/** An installed bar port only fails its slot when its anchor stands away from the member port. */
export const displacedBarSlot = (wanted: number, given: number): boolean => !near(wanted, given);

/** An overlay feed has exactly one end in the named member. Its other end can share a head. */
export function wrapOverlayFeed(model: LayoutModel, group: string, link: LayoutLink): boolean {
  if (link.layer !== 'overlay' || link.technique === 'stub' || link.meshBus !== undefined || !link.attachments) return false;
  const { from, to } = link.attachments, cell = (node: string) => model.document.nodes[node]?.group;
  return (cell(from.node) === group) !== (cell(to.node) === group);
}

function wrapOverlayPill(model: LayoutModel, group: string, link: LayoutLink, node: string): boolean {
  const ends = link.attachments;
  if (ends === undefined || link.layer !== 'overlay' || link.technique === 'stub' || link.meshBus !== undefined
    || ends.from.node === node || ends.to.node === node) return false;
  return [node, ends.from.node, ends.to.node].some(id => model.document.nodes[id]?.group === group);
}

export function crossedWrapFeeds(model: LayoutModel, group: string, one: LayoutLink, a: WrapProofRun, other: LayoutLink, b: WrapProofRun): boolean {
  return wrapOverlayFeed(model, group, one) && wrapOverlayFeed(model, group, other) && strictCrossing(a, b);
}

export function wrapHitsPill(model: LayoutModel, group: string, link: LayoutLink, run: WrapProofRun, ref: PortRef, box: Rect): boolean {
  const stroke = linkStrokeWidth(link);
  return ref.anonymous !== true && wrapOverlayPill(model, group, link, ref.node)
    && linkVisible(model, link) && stroke > 0 && segmentHitsArea({ ...run, owner: link.owner }, box, pillPaintReach(stroke));
}

/** Read the resolved routed drops in stable own-port order. Resolve checks row eligibility separately. */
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

/** Resolved owners of approaches that may need room across a bar feeding the row. */
export function overlayBarApproaches(model: LayoutModel, group: string, drops: readonly WrapDrop[]): BarApproach[] {
  const tier = model.groups[group]!.tier!;
  const bars = [...new Set(drops.map(drop => model.document.nodes[drop.far.node]!.group))]
    .filter(id => model.document.groups[id]?.shape === 'bar').sort(compareId);
  if (!bars.length) return [];
  const crossings: BarApproach[] = [];
  for (const link of model.links) {
    if (link.layer !== 'overlay' || link.technique === 'stub' || !link.attachments) continue;
    const [a, b] = [link.attachments.from, link.attachments.to].map(ref => model.document.nodes[ref.node]!.group);
    if (a === b || (a !== group && b !== group)) continue;
    const target = (a === group ? b : a)!;
    const far = model.groups[target]?.tier;
    if (far === undefined) continue;
    for (const bar of bars) {
      const between = model.groups[bar]!.tier!;
      const beside = between === far && target !== bar;
      if (beside || (between > Math.min(tier, far) && between < Math.max(tier, far))) crossings.push({ link: link.id, bar, beside });
    }
  }
  return crossings.sort(crossingOrder);
}

const barSlotText = {
  transit: 'The drop needs a transit lane.',
  prediction: 'The slot does not stand at the member port.',
  installed: 'The installed slot does not stand at the member port.',
  path: 'The path is not a fixed vertical drop across the reserved interval.',
} as const;

/** Two or more authored merge members require a counted trunk and thus turns. */
export function countedBundleMerge(model: LayoutModel, bundle: string): boolean {
  return model.links.filter(link => link.bundle === bundle && model.document.links[link.sourceIndex]?.route === 'merge').length > 1;
}

export function wrapRefusalText(proof: WrapRefusalProof): string {
  if ('preflight' in proof) {
    const { distance, need } = proof.preflight;
    const room = ' Measures ' + distance + ' px and needs ' + need + ' px.';
    if (proof.kind === 'stem-blocked') {
      return proof.link + ' at ' + portIdName(proof.preflight.end.port) + ' does not clear ' + proof.blocker.kind
        + ' ' + (proof.blocker.kind === 'port' ? portIdName(proof.blocker.id) : proof.blocker.id) + '.' + room;
    }
    return proof.preflight.ends.map(end => end.link + ' at ' + portIdName(end.port)).join(' and ') + ' do not clear each other.' + room;
  }
  switch (proof.kind) {
    case 'unit-apart': return 'Row ' + proof.group + ' does not seat each wrap unit in one run.';
    case 'face-pitch': return proof.node + '.' + proof.side + ' gives ' + proof.links.join(' and ')
      + ' ' + proof.pitch + ' px pitch. They need ' + proof.need + ' px.';
    case 'stem-pair': return proof.node + ' gives ' + proof.top + ' (top) and ' + proof.bottom
      + ' (bottom) ' + proof.distance + ' px between stems. They need ' + proof.need + ' px.';
    case 'far-face': return proof.link + ' needs facing ports ' + portIdName(proof.own) + ' and ' + portIdName(proof.far) + '.';
    case 'stem-blocked': {
      const { kind, id } = proof.blocker;
      const name = kind === 'bar-name' ? 'the name on bar' : kind === 'node-label'
        ? (proof.blocker.role === 'node' ? 'the name on node' : 'the description on node') : kind;
      return proof.link + ' does not clear ' + name + ' ' + (kind === 'port' ? portIdName(id) : id) + '.';
    }
    case 'overlay-beyond-bar': return 'No reserved overlay approach for '
      + [...proof.crossings].sort(crossingOrder).map(({ link, bar }) => link + ' beyond bar ' + bar).join(', ') + '.';
    case 'bundle-order': return proof.node + '.' + proof.side + ' orders '
      + proof.ports.map(portIdName).join(', ') + ' across ' + proof.bundles.join(', ') + '.';
    case 'bundle-bent': {
      const subject = proof.bundle + ' at ' + portIdName(proof.port);
      if (proof.why === 'counted-merge') return subject + ' cannot keep ' + proof.link + ' straight with a counted merge.';
      if (proof.why === 'bar-member' || proof.why === 'plain-path') return subject + ' wants x=' + proof.wanted + ', got x=' + proof.given + '.';
      return subject + ' cannot keep the neighbouring drop ' + proof.displaced.link + ' straight. '
        + portIdName(proof.displaced.port) + ' wants x=' + proof.displaced.wanted + ', got x=' + proof.displaced.given + '.';
    }
    case 'stem-shape': {
      const w = proof.witness;
      const shape = w.shape === 'transit' ? 'a transit lane on sub-tier ' + w.tier
        : w.shape === 'foreign-lane' ? 'a residual across the lane of ' + w.link + ' on sub-tier ' + w.tier
        : w.shape === 'residual' ? 'a residual (' + w.reason + ')'
        : w.shape === 'connector' ? 'a router connector (' + proof.link + '#' + w.part + ')'
        : w.shape === 'jog' ? 'a jogged drop, offset ' + w.dx + ' px'
        : w.shape === 'unfit' ? 'an unfit gap (' + w.available + ' px, needs ' + w.needed + ' px)'
        : w.shape === 'missing' ? 'no part of the installed gap plan' : 'a ' + w.shape + ' part';
      return proof.link + ' at ' + portIdName(proof.own) + ' to ' + portIdName(proof.far) + ' has ' + shape + '.';
    }
    case 'bar-slot': return proof.link + ' at ' + portIdName(proof.port) + ' wants x=' + proof.wanted
      + ', got x=' + String(proof.given ?? 'none') + '. ' + barSlotText[proof.why];
    case 'overlay-crossed': return proof.links.join(' and ') + ' still cross when the row wraps.';
    case 'overlay-pill': return proof.link + ' does not clear the painted pill ' + portIdName(proof.port) + '.';
    case 'overlay-cost': {
      if (proof.why === 'control') return 'The one-line overlay control does not keep the same duo units.';
      const { wrapped, oneLine } = proof.cost;
      return 'The wrap adds overlay cost over one line (bends ' + wrapped.bends + ' vs ' + oneLine.bends
        + ', crossing pairs ' + wrapped.pairs + ' vs ' + oneLine.pairs + ', crossing points ' + wrapped.points + ' vs ' + oneLine.points
        + ', track shares ' + wrapped.shares + ' vs ' + oneLine.shares + ').';
    }
    case 'label-side': return proof.link + ' has no side for its label beside ' + proof.blockers.join(', ') + '.';
  }
}

export function provedRefusal(proof: WrapRefusalProof) {
  return { refusal: proof.kind, text: wrapRefusalText(proof), proof };
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const pieceNumber = (index: number): boolean => Number.isSafeInteger(index) && index >= 0;

/** Find both path pieces or the pill on the checked trial. A claim carries IDs and indices, not coordinates. */
function overlayWrapProofHolds(model: LayoutModel, group: string, proof: WrapOverlayClaim & { trial: WrapOverlayTrial }): boolean {
  const keys = proof.kind === 'overlay-crossed' ? ['kind', 'trial', 'links', 'pieces'] : ['kind', 'trial', 'link', 'port', 'piece'];
  if (Object.keys(proof).some(key => !keys.includes(key)) || wrapCanton(model, model.groups[group]) === undefined) return false;
  if (proof.kind === 'overlay-crossed' && (!Array.isArray(proof.links) || proof.links.length !== 2
    || proof.links.some(id => typeof id !== 'string') || compareId(proof.links[0], proof.links[1]) >= 0
    || !Array.isArray(proof.pieces) || proof.pieces.length !== 2 || !proof.pieces.every(pieceNumber))) return false;
  if (proof.kind === 'overlay-pill' && (typeof proof.link !== 'string' || typeof proof.port !== 'string' || !pieceNumber(proof.piece))) return false;
  const ids = proof.kind === 'overlay-crossed' ? proof.links : [proof.link];
  if (!Array.isArray(proof.trial?.paths) || proof.trial.paths.length !== ids.length
    || proof.trial.paths.some((entry, index) => entry?.link !== ids[index])) return false;
  const trial = checkedWrapOverlayTrial(model, group, proof.trial.layout);
  if (trial === undefined) return false;
  const blockers = sharedBlockers(trial);
  const pathPiece = (id: string, index: number) => {
    const link = trial.links.find(item => item.id === id);
    const path = proof.trial.paths.find(item => item.link === id)?.path;
    if (link?.layer !== 'overlay' || link.technique === 'stub' || link.removed === true
      || link.meshBus !== undefined || link.attachments === undefined || path === undefined
      || !equal(path, publishedOverlayPath(trial, link, blockers))) return undefined;
    const piece = path.segments[index];
    return piece === undefined ? undefined : { link, piece };
  };
  if (proof.kind === 'overlay-crossed') {
    const one = pathPiece(proof.links[0], proof.pieces[0]), two = pathPiece(proof.links[1], proof.pieces[1]);
    return one !== undefined && two !== undefined && crossedWrapFeeds(trial, group, one.link, one.piece, two.link, two.piece);
  }
  const one = pathPiece(proof.link, proof.piece);
  const port = Object.values(trial.nodes).flatMap(node => node.ports).find(port => portId(port.ref) === proof.port);
  return one !== undefined && port?.pill !== undefined && wrapHitsPill(trial, group, one.link, one.piece, port.ref, port.pill.bounds);
}

function overlayCostProofHolds(model: LayoutModel, group: string, proof: WrapOverlayCostProof): boolean {
  if (proof.group !== group || proof.trial?.layout === undefined || proof.trial.control === undefined) return false;
  const wrapped = checkedWrapOverlayTrial(model, group, proof.trial.layout);
  if (wrapped === undefined || !duoOverlayTargets(wrapped).some(request => request.group === group)) return false;
  const oneLine = checkedWrapOverlayControl(duoOverlayControlDocument(wrapped), proof.trial.control);
  if (oneLine === undefined) return false;
  const cost = { wrapped: wrapOverlayCost(wrapped), oneLine: wrapOverlayCost(oneLine) };
  return equal(proof.cost, cost) && duoOverlayRefusal(wrapped, oneLine, cost) === proof.why
    && (proof.why === 'worse' || proof.why === 'control');
}

/**
 * A stem or installed-slot refusal holds only if the row-wrap check, run on its own checked checkpoint, raises the same proof there.
 * The blocker, the stem corridor, the wanted x and the installed x are then read from that geometry, not from the record (R5).
 */
function barTrialProofHolds(model: LayoutModel, group: string,
  proof: Extract<WrapRefusalProof, { kind: 'stem-blocked' | 'bar-slot' }> | Extract<WrapRefusalProof, { preflight: object }>): boolean {
  const { trial, ...claim } = proof;
  if (trial === null || typeof trial !== 'object' || Object.keys(trial).some(key => key !== 'layout')) return false;
  if (claim.kind === 'bar-slot' && claim.why !== 'installed') return false;
  const raised = checkedWrapBarTrial(model, group, trial.layout, 'preflight' in claim);
  return raised !== undefined && raised.some(item => equal(item, claim));
}

const point = (p: Point | undefined): p is Point => !!p && finite(p.x) && finite(p.y);
const box = (r: Rect | undefined): r is Rect => !!r && finite(r.x) && finite(r.y)
  && finite(r.width) && r.width > 0 && finite(r.height) && r.height > 0;
const interval = (x: unknown): x is [number, number] => Array.isArray(x) && x.length === 2
  && finite(x[0]) && finite(x[1]) && x[0] <= x[1];

/** Read the terminals and the row's preserved stage-4 order from the failed placement, not from its diagnostic. */
export function failedStemSeat(model: LayoutModel, drop: WrapDrop): WrapStemSeat {
  const group = model.groups[model.document.nodes[drop.own.node]!.group]!;
  const wrap = placedWrapOf(model, group.id)!;
  const rowOrder = [...group.rowOrder!];
  const stem = stemOf(model, drop.link, drop.end)!;
  return { rowOrder, line: wrapUnitIndex(wrap.units, drop.own.node) % wrap.lines, own: { ...stem.from },
    ownPort: portId(drop.own), farPort: portId(drop.far), ownBox: { ...model.nodes[drop.own.node]!.bounds! },
    farBox: { ...model.nodes[drop.far.node]!.bounds! }, far: { ...findPort(model, drop.far)!.anchor! }, edge: stem.to.y };
}

/** Saved JSON adds an order envelope. The command can spell out the same effective growth mode. */
function wrapMeasurementInput(model: LayoutModel): string {
  const d = model.document;
  const document = { ...d, savedOrder: undefined, layout: { ...d.layout, moveBeforeGrow: moveBeforeGrow(model) } };
  return digestOf({ document, order: { groups: orderedGroupIds(d), nodes: orderedNodeIds(d), frames: orderedFrameIds(d) } });
}

/** The producer and the retry reader accept the same proof on the same captured geometry. */
export function checkedWrapRefusal(model: LayoutModel, drop: WrapDrop, claim: WrapRefusalProof,
  observed: WrapFailureObservation): ReturnType<typeof provedRefusal> {
  const group = model.document.nodes[drop.own.node]!.group;
  const refs = [drop.own, drop.far];
  const proof: WrapRefusalProof = { ...claim, measurement: {
    input: wrapMeasurementInput(model), source: group, link: drop.link.id,
    order: [...model.groups[group]!.rowOrder!], row: { ...model.groups[group]!.bounds! },
    ports: Object.fromEntries(refs.map(ref => {
      const port = findPort(model, ref)!;
      return [portId(ref), { node: ref.node, side: port.side!, anchor: { ...port.anchor! } }];
    })),
    bodies: Object.fromEntries(refs.map(ref => [ref.node, { ...model.nodes[ref.node]!.bounds! }])),
    observed,
  } };
  if (!wrapProofHolds(model, group, proof)) throw new Error('Invalid failed wrap measurement for ' + drop.link.id + ': ' + proof.kind);
  return provedRefusal(proof);
}

const identical = (a: unknown, b: unknown): boolean => digestOf(a) === digestOf(b);

/** Project the claimed seat from the failed row and its independently measured terminals. */
function measuredSeat(model: LayoutModel, group: string, drop: WrapDrop, m: WrapFailureMeasurement): WrapStemSeat | undefined {
  const ownPort = portId(drop.own), farPort = portId(drop.far);
  if (!m.ports || !m.bodies || !box(m.row) || !Array.isArray(m.order)
    || Object.keys(m.ports).length !== 2 || Object.keys(m.bodies).length !== 2) return undefined;
  const own = m.ports[ownPort], far = m.ports[farPort], ownBox = m.bodies[drop.own.node], farBox = m.bodies[drop.far.node];
  if (!own || own.node !== drop.own.node || own.side !== drop.side || !point(own.anchor)
    || !far || far.node !== drop.far.node || far.side !== (drop.side === 'top' ? 'bottom' : 'top') || !point(far.anchor)
    || !box(ownBox) || !box(farBox)
    || ownBox.x < m.row.x - EPS || ownBox.y < m.row.y - EPS || right(ownBox) > right(m.row) + EPS || bottom(ownBox) > bottom(m.row) + EPS) return undefined;
  const standing = standingWrapUnits(wrapUnits(model, model.groups[group]!), m.order);
  if (standing === undefined) return undefined;
  const lines = Math.min(Number(model.document.groups[group]!.lines), standing.length);
  return { rowOrder: m.order, line: wrapUnitIndex(standing, drop.own.node) % lines,
    own: own.anchor, far: far.anchor, ownPort, farPort, ownBox, farBox, edge: drop.side === 'top' ? m.row.y : bottom(m.row) };
}

/** Bind each claim to the producing scene, using IDs before comparing any geometry. */
function measuredRefusalHolds(model: LayoutModel, group: string, drop: WrapDrop, proof: WrapRefusalProof): boolean {
  if ('preflight' in proof) return false;
  if (!(proof.kind === 'stem-shape' || proof.kind === 'bundle-bent' && proof.why === 'plain-path'
    || proof.kind === 'stem-blocked' && proof.blocker?.kind === 'node-label')) return true;
  const m = proof.measurement, seat = proof.seat, observed = m?.observed;
  if (!m || m.input !== wrapMeasurementInput(model) || m.source !== group || m.link !== drop.link.id || !seat || !observed) return false;
  const measured = measuredSeat(model, group, drop, m);
  if (!measured || !identical(seat, measured)) return false;
  if (placedWrapOf(model, group) !== undefined && !identical(measured, failedStemSeat(model, drop))) return false;
  if (proof.kind === 'bundle-bent') {
    if (observed.kind !== 'bundle' || !Array.isArray(observed.segments)) return false;
    const runs = observed.segments;
    if (runs.length && (runs.some((run, i) => !run || !point(run.from) || !point(run.to)
      || (i > 0 && !samePoint(runs[i - 1]!.to, run.from)))
      || !samePoint(runs[0]!.from, drop.end === 'from' ? seat.own : seat.far)
      || !samePoint(runs.at(-1)!.to, drop.end === 'from' ? seat.far : seat.own))) return false;
    return proof.turn === undefined ? near(proof.given, seat.far.x)
      : runs.some(run => samePoint(run.from, proof.turn!) || samePoint(run.to, proof.turn!));
  }
  if (proof.kind === 'stem-blocked') {
    const blocker = proof.blocker;
    if (blocker.kind !== 'node-label' || observed.kind !== 'label') return false;
    const { label, node } = observed;
    const authored = model.document.nodes[blocker.id];
    if (!authored || !label || !node || node.id !== blocker.id || !box(node.bounds)
      || !node.insets || !(['top', 'right', 'bottom', 'left'] as const).every(side => finite(node.insets[side]) && node.insets[side] >= 0)
      || label.owner?.kind !== 'node' || label.owner.id !== node.id || label.role !== blocker.role
      || label.id !== `node:${JSON.stringify(node.id)}:${blocker.role}`) return false;
    const content = measureNodeContent(authored, model.document, node.insets);
    const expected = placeNodeContent(content, node.bounds, node.insets).find(item => item.block.kind === blocker.role);
    return expected !== undefined && expected.block.kind !== 'icon' && expected.block.text === label.text
      && identical(expected.bounds, label.bounds) && identical(label.bounds, blocker.bounds);
  }
  const w = proof.witness;
  if (w?.shape === 'transit') return observed.kind === 'transit' && observed.tier === w.tier;
  if (observed.kind !== 'gap' || !proof.gap || !identical(observed.gap, proof.gap) || !identical(observed.verdict, w)) return false;
  const { part, residual } = observed;
  if (part && (part.id !== proof.gap.part || part.link !== drop.link.id)) return false;
  if (residual && (residual.id !== proof.gap.part || residual.link !== drop.link.id)) return false;
  if (w.shape === 'residual') return !part && residual?.reason === w.reason;
  if (w.shape === 'foreign-lane') return !part && residual?.reason === 'crosses-lane';
  if (w.shape === 'u' || w.shape === 'z') return part?.shape === w.shape && Array.isArray(part.segments)
    && part.segments.every(run => run && point(run.from) && point(run.to)) && identical(w.points,
      part.segments.length ? [part.segments[0]!.from, ...part.segments.map(run => run.to)] : []);
  if (w.shape === 'jog') return part?.shape === 'drop' && part.jog === w.turn;
  return w.shape !== 'missing';
}

/** A stored failed row can be checked even after a retry placed a different row. */
function farSeatHolds(model: LayoutModel, drop: WrapDrop, seat: WrapStemSeat | undefined): seat is WrapStemSeat {
  if (!seat || !Array.isArray(seat.rowOrder) || !point(seat.own) || !point(seat.far) || !finite(seat.edge)
    || seat.ownPort !== portId(drop.own) || seat.farPort !== portId(drop.far)
    || !box(seat.ownBox) || !box(seat.farBox)) return false;
  const onFace = (p: Point, body: Rect, top: boolean): boolean => near(p.y, top ? body.y : bottom(body))
    && p.x >= body.x - EPS && p.x <= right(body) + EPS;
  if (!onFace(seat.own, seat.ownBox, drop.side === 'top') || !onFace(seat.far, seat.farBox, drop.side === 'bottom')) return false;
  const row = model.document.nodes[drop.own.node]!.group, members = model.groups[row]!.nodes, order = seat.rowOrder;
  if (order.length !== members.length || new Set(order).size !== order.length || order.some(id => !members.includes(id))) return false;
  const live = model.rowWraps?.find(wrap => wrap.group === row);
  if (live !== undefined && live.units.flat().some((id, i) => order[i] !== id)) return false;
  const standing = standingWrapUnits(wrapUnits(model, model.groups[row]!), order);
  if (standing === undefined) return false;
  const lines = Math.min(Number(model.document.groups[row]!.lines), standing.length);
  const ownAt = wrapUnitIndex(standing, drop.own.node), sign = drop.side === 'top' ? -1 : 1;
  return Number.isInteger(lines) && lines > 1 && ownAt >= 0 && seat.line === ownAt % lines
    && seat.line !== (drop.side === 'top' ? 0 : lines - 1)
    && (seat.edge - seat.own.y) * sign > EPS && (seat.far.y - seat.edge) * sign > EPS;
}

function gapHolds(model: LayoutModel, drop: WrapDrop, seat: WrapStemSeat, gap: WrapStemGap | undefined): gap is WrapStemGap {
  const a = nodeTierIfAny(model, drop.own.node), b = nodeTierIfAny(model, drop.far.node);
  return gap !== undefined && gap !== null && a !== undefined && b !== undefined
    && gap.above === Math.min(a, b) && gap.below === Math.max(a, b) && gap.part === drop.link.id + '#0'
    && finite(gap.low) && finite(gap.high) && gap.high > gap.low + EPS
    && gap.low >= Math.min(seat.own.y, seat.far.y) - EPS && gap.high <= Math.max(seat.own.y, seat.far.y) + EPS;
}

function spanHolds(seat: WrapStemSeat, span: unknown): span is [number, number] {
  return interval(span) && near(span[0], Math.min(seat.own.x, seat.far.x)) && near(span[1], Math.max(seat.own.x, seat.far.x));
}

/** The order is the physical order of the stage-4 group, not a permutation supplied by the refusal. */
export function wrapUnitOrderFault(model: LayoutModel, group: string): string[] | undefined {
  const row = model.stage === 'skeleton' ? model.groups[group] : undefined;
  if (row === undefined || !Array.isArray(row.rowOrder) || !row.nodes.every(id => box(model.nodes[id]?.bounds))) return undefined;
  const byX = [...row.nodes].sort((a, b) => model.nodes[a]!.bounds!.x - model.nodes[b]!.bounds!.x || compareId(a, b));
  if (!equal(row.rowOrder, byX) || standingWrapUnits(wrapUnits(model, row), byX) !== undefined) return undefined;
  return byX;
}

/** Check the recorded verdict on its owning data, without trying to replay the failed placement. */
export function wrapProofHolds(model: LayoutModel, group: string, proof: WrapRefusalProof): boolean {
  if (proof.kind === 'unit-apart') {
    if (proof.group !== group || proof.trial?.layout === undefined || !Array.isArray(proof.order)) return false;
    const trial = checkedWrapSkeletonTrial(model, group, proof.trial.layout);
    return trial !== undefined && equal(wrapUnitOrderFault(trial, group), proof.order);
  }
  if ('preflight' in proof) return barTrialProofHolds(model, group, proof);
  if (proof.kind === 'overlay-cost') return overlayCostProofHolds(model, group, proof);
  if (proof.kind === 'overlay-crossed' || proof.kind === 'overlay-pill') {
    return overlayWrapProofHolds(model, group, proof);
  }
  const drops = wrapDropsOf(model, group);
  if (proof.kind === 'overlay-beyond-bar') {
    const expected = new Map(overlayBarApproaches(model, group, drops).map(item => [crossingId(item), item]));
    if (!Array.isArray(proof.crossings) || !proof.crossings.length) return false;
    if (!proof.crossings.every(crossing => crossing && expected.delete(crossingId(crossing)))) return false;
    // An intervening tier always lacks an approach reservation. Only a sibling
    // on that tier can clear on the placed x span and be absent from the refusal.
    return [...expected.values()].every(item => item.beside);
  }
  if (proof.kind === 'face-pitch') {
    if (!Array.isArray(proof.links) || proof.links.length !== 2 || proof.links[0] === proof.links[1]
      || !finite(proof.pitch) || !finite(proof.need) || proof.pitch < 0 || proof.need <= proof.pitch) return false;
    return proof.links.every(id => drops.some(drop => drop.link.id === id && drop.own.node === proof.node && drop.side === proof.side));
  }
  if (proof.kind === 'stem-pair') return stemPairProofHolds(model, proof, drops);
  if (proof.kind === 'bundle-order') return bundleOrderProofHolds(model, drops, proof);
  if ((proof.kind === 'stem-blocked' || proof.kind === 'bar-slot') && proof.trial !== undefined) return barTrialProofHolds(model, group, proof);
  const drop = drops.find(item => item.link.id === proof.link);
  if (drop === undefined || !measuredRefusalHolds(model, group, drop, proof)) return false;
  switch (proof.kind) {
    case 'stem-shape': return stemShapeWitnessHolds(model, drop, proof);
    // A blocker is another drop of the row on the same face; the label is authored (`labelSideFault`).
    case 'label-side': return (model.document.links[drop.link.sourceIndex]?.label ?? '') !== '' && Array.isArray(proof.blockers)
      && proof.blockers.length > 0 && new Set(proof.blockers).size === proof.blockers.length
      && proof.blockers.every((id, at) => typeof id === 'string' && id !== drop.link.id && (at === 0 || compareId(proof.blockers[at - 1]!, id) < 0)
        && drops.some(item => item.link.id === id && item.side === drop.side));
    case 'far-face': return proof.own === portId(drop.own) && proof.far === portId(drop.far);
    case 'bundle-bent': {
      if (typeof proof.bundle !== 'string' || drop.link.bundle !== proof.bundle || proof.port !== portId(drop.far)) return false;
      if (proof.why === 'counted-merge') return model.document.links[drop.link.sourceIndex]?.route === 'merge' && countedBundleMerge(model, proof.bundle);
      if (proof.why === 'plain-path') {
        const { seat, turn } = proof;
        return model.document.groups[model.document.nodes[drop.far.node]!.group]?.shape !== 'bar'
          && farSeatHolds(model, drop, seat) && finite(proof.wanted) && finite(proof.given)
          && near(proof.wanted, seat.own.x) && !near(proof.wanted, proof.given)
          && (near(proof.given, seat.far.x) || (point(turn) && near(proof.given, turn.x)
            && turn.y >= Math.min(seat.own.y, seat.far.y) - EPS && turn.y <= Math.max(seat.own.y, seat.far.y) + EPS));
      }
      if (proof.why === 'bar-member') return finite(proof.wanted) && finite(proof.given) && !near(proof.wanted, proof.given)
        && model.document.groups[model.document.nodes[drop.far.node]!.group]?.shape === 'bar';
      if (proof.why !== 'bar-neighbour' || !proof.displaced || typeof proof.displaced !== 'object'
        || !finite(proof.displaced.wanted) || !finite(proof.displaced.given) || near(proof.displaced.wanted, proof.displaced.given)
        || proof.port === proof.displaced.port || model.document.groups[model.document.nodes[drop.far.node]!.group]?.shape !== 'bar') return false;
      const neighbour = model.links.find(link => link.id === proof.displaced.link);
      const ends = neighbour?.attachments;
      if (neighbour?.layer !== 'routed' || neighbour.groupLink !== undefined || neighbour.technique === 'stub' || !ends
        || (neighbour.bundle !== undefined && countedBundleMerge(model, neighbour.bundle))) return false;
      const own = [ends.from, ends.to].find(ref => ref.node === drop.far.node && portId(ref) === proof.displaced.port);
      if (!own) return false;
      const other = own === ends.from ? ends.to : ends.from;
      const portIds = [portId(own), portId(other)];
      if (model.links.some(link => link.id !== neighbour.id && link.attachments !== undefined
        && [link.attachments.from, link.attachments.to].some(ref => portIds.includes(portId(ref))))) return false;
      const outside = model.document.nodes[other.node]!.group, bar = model.document.nodes[own.node]!.group;
      if (outside === group || model.document.groups[outside]?.shape === 'bar') return false;
      const fromTier = model.groups[outside]!.tier!, toTier = model.groups[bar]!.tier!;
      if (fromTier === toTier || Object.values(model.groups).some(group => group.tier !== undefined
        && group.tier > Math.min(fromTier, toTier) && group.tier < Math.max(fromTier, toTier))) return false;
      const toward = fromTier < toTier ? 'top' : 'bottom';
      const barSide = authoredSide(model, own), otherSide = authoredSide(model, other);
      return (barSide === undefined || barSide === toward)
        && (otherSide === undefined || otherSide === (toward === 'top' ? 'bottom' : 'top'));
    }
    // The installed slot is measured on the rejected checkpoint, so its record must keep that checkpoint (above).
    case 'bar-slot': return proof.why !== 'installed' && proof.port === portId(drop.far) && finite(proof.wanted)
      && (proof.given === null || finite(proof.given)) && Object.hasOwn(barSlotText, proof.why)
      && model.document.groups[model.document.nodes[drop.far.node]!.group]?.shape === 'bar';
    // Only the stage-5 plan raises a stem refusal before a checkpoint exists: a near-line member of the same row blocks the far-line stem.
    // Every corridor and bar-crossing blocker is found on a checkpoint and keeps it (above).
    case 'stem-blocked': {
      const blocker = proof.blocker;
      if (blocker?.kind === 'duo') return false; // The frame must be measured on the failed checkpoint.
      // A bar stem's corridor or bar-crossing blocker keeps its checkpoint (above). Without one, only the stage-5 plan's blocker
      // stands: a near-line member of the same row. A plain-hub stem (ticket 27) keeps its measured seat instead.
      if (model.document.groups[model.document.nodes[drop.far.node]!.group]?.shape === 'bar') {
        if (blocker?.kind === 'node-label') {
          // A bar label is checked on the actual placed row while writing the failed checkpoint.
          if (placedWrapOf(model, group) === undefined) return false;
        } else {
          return blocker !== null && typeof blocker === 'object' && blocker.kind === 'node' && typeof blocker.id === 'string'
            && blocker.id !== drop.own.node && blocker.id !== drop.far.node && model.document.nodes[blocker.id]?.group === model.document.nodes[drop.own.node]?.group;
        }
      }
      if (blocker === null || typeof blocker !== 'object' || typeof blocker.id !== 'string') return false;
      switch (blocker.kind) {
        case 'node': return blocker.id !== drop.own.node && blocker.id !== drop.far.node && Object.hasOwn(model.document.nodes, blocker.id);
        // The corridor sees a port only through its routed pill or its label, never its anchor.
        case 'port': return blocker.id !== portId(drop.own) && blocker.id !== portId(drop.far)
          && Object.values(model.nodes).some(node => node.ports.some(port => port.ref.anonymous !== true
            && port.layer !== 'overlay' && portId(port.ref) === blocker.id));
        case 'node-label': {
          const node = Object.hasOwn(model.document.nodes, blocker.id) ? model.document.nodes[blocker.id] : undefined;
          const text = blocker.role === 'node' ? node?.label : blocker.role === 'description' ? node?.description : undefined;
          const ownerTier = nodeTierIfAny(model, blocker.id), ownTier = nodeTierIfAny(model, drop.own.node);
          if (text === undefined || !text.trim().length || model.nodes[blocker.id]?.layer === 'overlay'
            || ownerTier === undefined || ownerTier !== ownTier || blocker.tier !== ownerTier
            || !farSeatHolds(model, drop, proof.seat) || !box(blocker.bounds) || !finite(blocker.distance)) return false;
          const { own, edge } = proof.seat;
          const distance = segmentRectDistance({ from: own, to: { x: own.x, y: edge }, owner: drop.link.owner }, blocker.bounds);
          return near(blocker.distance, distance) && belowClearance(visibleClearance(distance, linkStrokeWidth(drop.link) / 2), 0);
        }
        // The corridor skips every frame that owns an end of the link (`groupHasEndpoint`), so none of them blocks it.
        case 'group': return blocker.id !== group && blocker.id !== model.document.nodes[drop.far.node]!.group
          && (Object.hasOwn(model.groups, blocker.id) || Object.hasOwn(model.document.frames ?? {}, blocker.id))
          && !groupHasEndpoint(model, blocker.id, drop.link);
        case 'link': return blocker.id !== drop.link.id && model.links.some(link => link.id === blocker.id && link.layer === 'routed');
        case 'bundle': return model.bundles.some(bundle => bundle.id === blocker.id && !bundle.members.includes(drop.link.id));
        case 'bar-name': {
          const barGroup = model.document.nodes[drop.far.node]!.group, bar = model.document.nodes[blocker.id];
          if (bar?.group !== barGroup || model.document.groups[barGroup]?.shape !== 'bar' || bar.label === '') return false;
          const order = orderedNodeIds(model.document), crossed = order.indexOf(blocker.id), target = order.indexOf(drop.far.node);
          return drop.side === 'top' ? crossed > target : crossed < target;
        }
        default: return false;
      }
    }
    default: return false;
  }
}

/** The skipped resolved band, including when the save precedes the skeleton. */
function crossesTier(model: LayoutModel, link: LayoutLink, tier: number): boolean {
  if (!Number.isInteger(tier) || link.layer !== 'routed' || link.junctionEnd !== undefined || !link.attachments) return false;
  const from = nodeTierIfAny(model, link.attachments.from.node), to = nodeTierIfAny(model, link.attachments.to.node);
  return from !== undefined && to !== undefined && tier > Math.min(from, to) && tier < Math.max(from, to)
    && Object.values(model.groups).some(group => group.tier === tier);
}

/** Check an installed failure against the resolved attachments and its saved measurements. */
function stemShapeWitnessHolds(model: LayoutModel, drop: WrapDrop, proof: Extract<WrapRefusalProof, { kind: 'stem-shape' }>): boolean {
  const w = proof.witness, hub = model.document.nodes[drop.far.node]!.group, seat = proof.seat;
  if (!farSeatHolds(model, drop, seat) || !Array.isArray(proof.rowOrder)
    || seat.rowOrder.length !== proof.rowOrder.length || seat.rowOrder.some((id, i) => proof.rowOrder[i] !== id)
    || proof.own !== portId(drop.own) || proof.far !== portId(drop.far) || model.document.groups[hub]!.shape === 'bar'
    || !w || typeof w !== 'object') return false;
  if (w.shape === 'transit') return proof.gap === undefined && crossesTier(model, drop.link, w.tier);
  if (drop.link.bundle !== undefined || Object.values(model.groups).some(group => group.tier !== undefined && crossesTier(model, drop.link, group.tier))) return false;
  const gap = proof.gap;
  if (!gapHolds(model, drop, seat, gap)) return false;
  if (w.shape === 'jog') return finite(w.dx) && near(w.dx, Math.abs(seat.own.x - seat.far.x))
    && w.dx > EPS && w.dx < nudgingDistance(model) - EPS && finite(w.turn)
    && w.turn > Math.min(seat.own.y, seat.far.y) && w.turn < Math.max(seat.own.y, seat.far.y);
  if (w.shape === 'foreign-lane') {
    const link = model.links.find(item => item.id === w.link && item.id !== drop.link.id), keep = nudgingDistance(model);
    return link !== undefined && crossesTier(model, link, w.tier) && w.tier >= gap.above && w.tier <= gap.below
      && spanHolds(seat, w.span) && box(w.bounds) && interval(w.wall)
      && near(w.wall[0], w.bounds.x - keep) && near(w.wall[1], right(w.bounds) + keep)
      && w.bounds.y <= gap.low + EPS && bottom(w.bounds) >= gap.high - EPS
      && w.span[1] > w.wall[0] - EPS && w.span[0] < w.wall[1] + EPS;
  }
  if (w.shape === 'residual') return spanHolds(seat, w.span)
    && (w.reason === 'leg-blocked' || w.reason === 'row-cycle' || w.reason === 'crosses-shared-run');
  if (w.shape === 'unfit') return finite(w.needed) && finite(w.available) && w.available >= gap.high - gap.low - EPS && belowClearance(w.available, w.needed);
  if (w.shape === 'connector') {
    const [from, to] = drop.end === 'from' ? [seat.own, seat.far] : [seat.far, seat.own];
    return w.part === 0 && point(w.from) && point(w.to) && samePoint(w.from, from) && samePoint(w.to, to);
  }
  if (w.shape === 'outside-gap') return finite(w.y)
    && w.y > Math.min(seat.own.y, seat.far.y) && w.y < Math.max(seat.own.y, seat.far.y)
    && (w.y < gap.low - EPS || w.y > gap.high + EPS);
  if (w.shape === 'missing' || !Array.isArray(w.points) || !w.points.every(point) || !finite(w.edge) || !near(w.edge, seat.edge)) return false;
  if (w.shape === 'z' || w.shape === 'u') {
    if (w.points.length !== (w.shape === 'z' ? 6 : 4)) return false;
    const first = Math.sign(w.points[1]!.y - w.points[0]!.y);
    const last = Math.sign(w.points.at(-1)!.y - w.points.at(-2)!.y);
    return (w.shape === 'u' ? first === -last : first === last)
      && w.points.slice(1).every((to, i) => (i % 2 === 0 ? vertical : horizontal)({ from: w.points[i]!, to, owner: drop.link.owner }));
  }
  if (w.shape !== 'short-leg' || w.points.length !== 4 || !finite(w.ownNeed) || !finite(w.farNeed)
    || w.ownNeed <= 0 || w.farNeed <= 0) return false;
  const points = drop.end === 'from' ? w.points : [...w.points].reverse();
  if (!samePoint(points[0]!, seat.own) || !samePoint(points[3]!, seat.far)) return false;
  const sign = drop.side === 'top' ? -1 : 1;
  return belowClearance((points[1]!.y - seat.own.y) * sign, Math.max((seat.edge - seat.own.y) * sign, w.ownNeed))
    || belowClearance((seat.far.y - points[2]!.y) * sign, w.farNeed);
}
