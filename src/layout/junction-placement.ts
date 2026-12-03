import type { Rect } from '../model/geometry.js';
import type { LayoutGroup, LayoutModel, PathSegment } from '../model/layout.js';
import { frameSubtreeCells } from '../model/model.js';
import { bottom, EPS, right } from '../geometry/planar.js';
import { parallelClearance, portOrder } from '../score/gates.js';
import { routed } from '../score/model.js';
import { authoredJunctions, chordWalls, junctionDotRadius, junctionFaults, type JunctionFault } from './authored-junction.js';
import { gapLabelDeficits, reserveLinkLabelRoom, resyncLabelBands, roomHolds, type LinkLabelShortfall } from './bands.js';
import { blockMoveRefusal, blockReservationFaults } from './block-checks.js';
import { candidateCopy, shortGaps } from './decide.js';
import { centreViolations } from './centre.js';
import { reservedRouted, tierGapPlans } from './gap-plan.js';
import type { AuthoredLabelGapDemand } from './gap-room.js';
import { linkLabelSize, produceLinkLabels } from './link-labels.js';
import { separationShortfalls, separationsBrokenBy, worseSeparations } from './constraints/separation.js';
import { holdsMove } from './move-reservations.js';
import { PlacementRefusal, qualifyingRefusal } from './placement-refusal.js';
import { postconditionViolations } from './postconditions.js';
import { rebuildRegionGeometry } from './region-rebuild.js';
import { moveGroup, rebuildBands } from './skeleton-geometry.js';
import { bandGap } from './skeleton-graph.js';
import { PLACEMENT_EPS } from './tolerance.js';
import { reserveExteriorLabelGaps } from './wrap-label-gaps.js';
import { GROUP_EDGE_LINK_CLEARANCE } from '../theme/geometry.js';

/**
 * Project a wall onto the far endpoint's row. Every x between the two extremes puts the
 * chord through the wall. A wall at the joint's height can make one bound infinite.
 */
function wallEdges(chord: PathSegment, wall: Rect): number[] {
  const { from, to } = chord, dy = to.y - from.y;
  // The wall check expands every edge by planar EPS. Project that margin on the wall first.
  const leftEdge = wall.x - EPS, rightEdge = right(wall) + EPS;
  if (Math.abs(dy) <= PLACEMENT_EPS) return [leftEdge, rightEdge];
  const fractions = [(wall.y - EPS - from.y) / dy, (bottom(wall) + EPS - from.y) / dy];
  const low = Math.max(0, Math.min(...fractions)), high = Math.min(1, Math.max(...fractions));
  if (high <= 0 || low > high) return [];
  const project = (edge: number, t: number): number => from.x + (edge - from.x) / t;
  const leftAtFar = project(leftEdge, high), rightAtFar = project(rightEdge, high);
  return [
    low === 0 ? (leftEdge < from.x ? -Infinity : leftAtFar) : Math.min(leftAtFar, project(leftEdge, low)),
    low === 0 ? (rightEdge > from.x ? Infinity : rightAtFar) : Math.max(rightAtFar, project(rightEdge, low)),
  ];
}

function moveUnit(model: LayoutModel, id: string): LayoutGroup[] {
  const group = model.groups[id]!;
  if (group.flank !== undefined) return [];
  const frames = model.document.frames ?? {};
  let frame = group.frame;
  while (frame !== undefined && frames[frame]?.parent !== undefined) frame = frames[frame]!.parent;
  const cells = frame === undefined ? [id] : frameSubtreeCells(model.document, frame);
  if (frame !== undefined && frames[frame]?.kind === 'canton'
    || Object.values(model.groups).some(item => item.flank && (cells.includes(item.flank.of) || item.flank.of === frame))) return [];
  return cells.map(cell => model.groups[cell]!);
}

function fitsTier(model: LayoutModel, unit: readonly LayoutGroup[], dx: number): boolean {
  const gap = bandGap(model), ids = new Set(unit.map(group => group.id));
  return unit.every(group => Object.values(model.groups).every(other => {
    if (ids.has(other.id) || group.tier !== other.tier) return true;
    const box = group.bounds!, peer = other.bounds!;
    return peer.x < box.x ? box.x + dx >= right(peer) + gap - PLACEMENT_EPS
      : right(box) + dx <= peer.x - gap + PLACEMENT_EPS;
  }));
}

function portOrderFaults(model: LayoutModel): Set<string> {
  const faults = new Set<string>();
  portOrder(model, Object.values(model.nodes), new Set(model.links.filter(routed)),
    (_gate, code, elements, _message, identity) => faults.add(JSON.stringify([code, elements, identity])));
  return faults;
}

function installPaths(model: LayoutModel, junctions: ReturnType<typeof authoredJunctions>): void {
  for (const { root, members } of junctions) {
    model.junctions.push(root);
    for (const { link, path } of members) link.path = path;
  }
}

function clearPaths(model: LayoutModel): void {
  model.junctions = model.junctions.filter(item => item.authored !== true);
  for (const link of model.links) if (link.junctionEnd !== undefined) delete link.path;
}

/** Judge the same lane and clearance reservations as publication, including ordinary gap parts. */
function inspectJunctions(model: LayoutModel): JunctionFault[] {
  const junctions = authoredJunctions(model);
  const faults = junctionFaults(model, junctions);
  const blocked = new Set(faults.map(item => item.member.link.id));
  installPaths(model, junctions);
  const members = new Map(junctions.flatMap(({ root, members }) => members.map(member => [member.link.id, { root, member }] as const)));
  const runs = reservedRouted(model, tierGapPlans(model)).filter(run => !blocked.has(run.link.id));
  const widths = new Map(junctions.map(({ root }) => [root.id, root.strokeWidth]));
  for (const run of runs) if (run.segment.owner.kind === 'shared-stem') run.stroke = widths.get(run.segment.owner.id) ?? run.stroke;
  parallelClearance(model, runs, (_gate, _code, [one, two]) => {
    const active = one !== undefined && members.has(one) ? one : two;
    const details = active === undefined ? undefined : members.get(active);
    if (details === undefined || blocked.has(details.member.link.id)) return;
    blocked.add(details.member.link.id);
    const other = model.links.find(link => link.id === (active === one ? two : one));
    faults.push({ ...details, reason: 'clearance', ...(other === undefined ? {} : { other }) });
  });
  for (const { member } of faults) delete member.link.path;
  return faults;
}

/** The same ordinary obligations apply to a source alignment and to a move of a far group. */
function moveJudge(model: LayoutModel, unit: readonly LayoutGroup[], blocked: ReadonlySet<string>) {
  const order = portOrderFaults(model), centring = new Set(centreViolations(model));
  const crowded = separationShortfalls(model), gaps = new Set(shortGaps(model));
  const labels = gapLabelDeficits(model), blocks = blockReservationFaults(model);
  return (dx: number, clear?: string): LayoutModel | undefined => {
    const proposed = unit.map(group => ({ group, bounds: { ...group.bounds!, x: group.bounds!.x + dx } }));
    if (!fitsTier(model, unit, dx) || !holdsMove(model, proposed, false)
      || separationsBrokenBy(model, proposed, crowded, { cantons: 'judged' }).length) return undefined;
    const trial = candidateCopy(model);
    for (const group of unit) moveGroup(trial, trial.groups[group.id]!, dx, 0);
    rebuildBands(trial);
    try {
      rebuildRegionGeometry(trial, undefined, undefined, true, false);
      resyncLabelBands(trial);
    } catch (error) {
      if (qualifyingRefusal(error)) return undefined;
      throw error;
    }
    if (inspectJunctions(trial).some(item => item.member.link.id === clear || !blocked.has(item.member.link.id))
      || [...portOrderFaults(trial)].some(key => !order.has(key))
      || centreViolations(trial).some(item => !centring.has(item))
      || worseSeparations(separationShortfalls(trial), crowded).length
      || shortGaps(trial).some(key => !gaps.has(key))
      || !roomHolds(trial, labels)
      || blockMoveRefusal(blocks, trial) !== undefined
      || postconditionViolations(model, trial, 'bands').length) return undefined;
    clearPaths(trial);
    return trial;
  };
}

/** Prefer the midpoint of the nearest peer tier, when the whole source group can stand there. */
function centreSource(model: LayoutModel, node: string, blocked: ReadonlySet<string>): LayoutModel | undefined {
  const junctions = authoredJunctions(model).filter(item => item.root.port.node === node);
  for (const { root, members } of junctions) {
    if (members[0]!.sourceOut.y === 0) continue;
    const group = model.groups[model.document.nodes[root.port.node]!.group]!;
    const unit = moveUnit(model, group.id);
    if (!unit.length || unit.some(cell => cell.nodes.length !== 1)) continue;
    const local = junctions.filter(item => item.members[0]!.sourceOut.y === members[0]!.sourceOut.y);
    if (local[0]?.root.id !== root.id) continue;
    const peers = local.flatMap(item => item.members).filter(item => Math.sign(model.groups[item.farGroup]!.tier! - group.tier!) === members[0]!.sourceOut.y);
    const tier = (member: JunctionFault['member']): number => Math.abs(model.groups[member.farGroup]!.tier! - group.tier!);
    const nearest = Math.min(...peers.map(tier)), anchors = [...new Set(peers.filter(item => tier(item) === nearest).map(item => item.chord.to.x))];
    if (anchors.length < 2) continue;
    const centred = (Math.min(...anchors) + Math.max(...anchors)) / 2;
    const at = (Math.min(...local.map(item => item.root.point.x)) + Math.max(...local.map(item => item.root.point.x))) / 2;
    const dx = centred - at;
    if (Math.abs(dx) <= PLACEMENT_EPS) continue;
    const trial = moveJudge(model, unit, blocked)(dx);
    if (trial !== undefined) return trial;
  }
  return undefined;
}

/** Place the far unit intact, with its siblings, existing reservations and clear junction members held. */
function clearByMovingFar(model: LayoutModel, fault: JunctionFault, blocked: ReadonlySet<string>): LayoutModel | undefined {
  const { member, root } = fault;
  const unit = moveUnit(model, member.farGroup);
  const nodes = new Set(unit.flatMap(group => group.nodes));
  if (!unit.length || nodes.has(root.port.node)) return undefined;
  const judge = moveJudge(model, unit, blocked);
  const offsets = new Map<number, boolean>();
  const add = (edge: number, probe: boolean): void => {
    const dx = edge - member.chord.to.x;
    if (Number.isFinite(dx) && Math.abs(dx) >= PLACEMENT_EPS && offsets.get(dx) !== false) offsets.set(dx, probe);
  };
  for (const wall of chordWalls(model, member)) {
    const [left, rightEdge] = wallEdges(member.chord, wall);
    // Both sides of the open corridor are legal. Step clear of exact stroke contact.
    if (left === undefined || rightEdge === undefined) continue;
    add(left - PLACEMENT_EPS, false);
    add(rightEdge + PLACEMENT_EPS, false);
    const reach = GROUP_EDGE_LINK_CLEARANCE;
    const [farLeft, farRight] = wallEdges(member.chord, { x: wall.x - reach, y: wall.y - reach,
      width: wall.width + 2 * reach, height: wall.height + 2 * reach });
    if (farLeft !== undefined) add(farLeft, true);
    if (farRight !== undefined) add(farRight, true);
  }
  const edgeRoom = Math.max(junctionDotRadius(root.strokeWidth), 1);
  for (const direction of [member.sourceOut.x, -member.farOut.x]) {
    if (direction === 0) continue;
    add(root.point.x + direction * 2 * PLACEMENT_EPS, false);
    add(root.point.x + direction * edgeRoom, true);
  }
  const nearest = (sign: number): { distance: number; trial: LayoutModel } | undefined => {
    const steps = [...offsets].filter(([dx]) => Math.sign(dx) === sign).sort(([a], [b]) => sign * (a - b));
    let failed = 0;
    for (const [dx, probe] of steps) {
      let trial = judge(dx, member.link.id);
      if (trial === undefined) { failed = Math.abs(dx); continue; }
      let distance = Math.abs(dx);
      // The wider probe only brackets a legal seat. Close in from the last rejected candidate.
      // The kept end of the bracket has passed every placement guard.
      if (probe) for (let read = 0; read < 24; read++) {
        const mid = (failed + distance) / 2;
        const closer = judge(sign * mid, member.link.id);
        if (closer === undefined) failed = mid;
        else { distance = mid; trial = closer; }
      }
      return { distance, trial };
    }
    return undefined;
  };
  const left = nearest(-1), rightward = nearest(1);
  // Compare movement first. The left seat wins an exact tie.
  const best = rightward !== undefined && (left === undefined || rightward.distance < left.distance) ? rightward : left;
  if (best === undefined) return undefined;
  const memberId = model.document.links[member.link.sourceIndex]?.id ?? member.link.id;
  best.trial.diagnostics.push({ code: 'JUNCTION_GROUP_MOVED', stage: 'placement', severity: 'info',
    message: `Moved ${member.farGroup} along its tier to clear junction member ${memberId}.`,
    owners: [{ kind: 'group', id: member.farGroup }, member.link.owner] });
  return best.trial;
}

function refuse(model: LayoutModel, { root, member, reason, other }: JunctionFault, detail: string = reason): never {
  const port = `${root.port.node}.${root.port.name}#${root.port.ordinal}`;
  const link = model.document.links[member.link.sourceIndex]?.id ?? member.link.id;
  throw new PlacementRefusal('junction', `JUNCTION_NO_ROOM at ${port} for ${link} (${detail})`,
    { stage: 'bands', owners: [root.owner, member.link.owner, ...(other === undefined ? [] : [other.owner])] });
}

/** Read the full labels that cannot sit on the placement-reserved paths. */
function authoredLabelFaults(model: LayoutModel): JunctionFault[] {
  const trial = candidateCopy(model), shortfalls: LinkLabelShortfall[] = [];
  trial.diagnostics = [];
  reserveLinkLabelRoom(trial, shortfalls);
  const unreserved = new Set([...shortfalls.map(item => item.link), ...(model.labelRoomUnsettled ?? []),
    ...trial.diagnostics.filter(item => item.code === 'LINK_LABEL_ROOM_UNRESERVED')
      .flatMap(item => item.owners?.flatMap(owner => owner.kind === 'link' ? [owner.id] : []) ?? [])]);
  // Use the same label placer on the reserved paths before publishing the fan.
  const labels = candidateCopy(model);
  produceLinkLabels(labels);
  for (const label of labels.labels) {
    if (label.role === 'link' && label.owner.kind === 'link' && (label.omitted || label.tooltip !== undefined)) {
      unreserved.add(label.owner.id);
    }
  }
  return authoredJunctions(model).flatMap(({ root, members }) => members
    .filter(member => unreserved.has(member.link.id))
    .map(member => ({ root, member, reason: 'label room' as const })));
}

const LABEL_GAP_STEP = 100;
const LABEL_GAP_CAP = 600;

/**
 * Re-solve the gaps on the pre-solve draft when final chords, borders or yields shorten a member label, or when the exterior labels of a
 * placed wrap compete for one gap (`reserveExteriorLabelGaps`, field ticket 28).
 */
export function reserveAuthoredLabelGaps(
  model: LayoutModel, place: (demand?: AuthoredLabelGapDemand) => void, abortAt?: () => void,
): void {
  const junctions = model.links.some(link => link.junctionEnd !== undefined && model.document.links[link.sourceIndex]?.label);
  if (!junctions && !model.rowWraps?.length) {
    place();
    return;
  }
  const start = candidateCopy(model);
  const minimum = new Map<number, number>(), reserved = new Map<number, number>();
  const demand: AuthoredLabelGapDemand = { minimum, reserved, setBy: new Map() };
  place(demand);
  const replace = (): void => {
    abortAt?.();
    adoptTrial(model, candidateCopy(start));
    reserved.clear();
    place(demand);
  };
  if (junctions) reserveJunctionLabelGaps(model, demand, replace);
  if (model.rowWraps?.length) reserveExteriorLabelGaps(model, demand, replace, () => !junctions || authoredLabelFaults(model).length === 0);
}

/** Raise the floor of a gap by a step while a junction member label is shortened; refuse at the cap. */
function reserveJunctionLabelGaps(model: LayoutModel, { minimum, reserved }: AuthoredLabelGapDemand, replace: () => void): void {
  const initial = new Map(reserved);
  let faults = authoredLabelFaults(model);
  const cap = `label room at the ${LABEL_GAP_CAP} px additional tier-gap demand limit`;
  // Every retry raises at least one gap by a step or reaches its cap. Stop on a count, not a tolerance (R4).
  for (let remaining = initial.size * Math.ceil(LABEL_GAP_CAP / LABEL_GAP_STEP); faults.length && remaining > 0; remaining--) {
    let raised = false, firstCapped: JunctionFault | undefined;
    for (const fault of faults) {
      const { root, member } = fault;
      const source = model.groups[model.document.nodes[root.port.node]!.group]!.tier!;
      const far = model.groups[member.farGroup]!.tier!;
      const gaps = [...initial.keys()].filter(tier => tier >= Math.min(source, far) && tier < Math.max(source, far));
      if (!gaps.length) refuse(model, fault, 'label room with no tier gap to grow');
      if (source > far) gaps.reverse();
      const tier = gaps.find(item => reserved.get(item)! < initial.get(item)! + LABEL_GAP_CAP);
      if (tier === undefined) { firstCapped ??= fault; continue; }
      const size = linkLabelSize(model, member.link);
      const step = Math.max(LABEL_GAP_STEP, Math.ceil(size.width / 3));
      const floor = Math.min(initial.get(tier)! + LABEL_GAP_CAP, reserved.get(tier)! + step);
      minimum.set(tier, Math.max(minimum.get(tier) ?? 0, floor));
      raised = true;
    }
    if (!raised) refuse(model, firstCapped!, cap);
    replace();
    faults = authoredLabelFaults(model);
  }
  if (faults.length) refuse(model, faults[0]!, initial.size ? cap : 'label room with no tier gap to grow');
}

function adoptTrial(model: LayoutModel, trial: LayoutModel): void {
  for (const key of Object.keys(model)) if (!Object.hasOwn(trial, key)) Reflect.deleteProperty(model, key);
  Object.assign(model, trial);
}

/** The count of blocked links decreases on every move. Stage 8 receives complete fixed paths. */
export function placeAuthoredJunctions(model: LayoutModel): void {
  if (!model.links.some(link => link.junctionEnd !== undefined)) return;
  const readFaults = (): JunctionFault[] => {
    const faults = inspectJunctions(model);
    clearPaths(model);
    return faults;
  };
  let faults = readFaults();
  const sources = new Set(authoredJunctions(model).map(item => item.root.port.node));
  // A cosmetic source move can turn a small wall dodge into a sweep across the sheet.
  // Settle a wall on the placed source before offering its centre.
  const deferred = new Set(faults.filter(fault => fault.reason === 'wall').map(fault => fault.root.port.node));
  const centre = (node: string): boolean => {
    const centred = centreSource(model, node, new Set(faults.map(item => item.member.link.id)));
    if (centred === undefined) return false;
    adoptTrial(model, centred);
    faults = readFaults();
    return true;
  };
  for (const node of sources) {
    if (!deferred.has(node)) centre(node);
  }
  while (faults.length) {
    const blocked = new Set(faults.map(item => item.member.link.id));
    let trial: LayoutModel | undefined;
    for (const fault of faults) {
      if (fault.reason === 'wall' || fault.reason === 'face' || fault.reason === 'clearance' && fault.other !== undefined) {
        trial = clearByMovingFar(model, fault, blocked);
      }
      if (trial !== undefined) break;
    }
    if (trial === undefined) {
      // If the original source has no seat, try centring once as a rescue.
      const node = faults.find(fault => deferred.has(fault.root.port.node))?.root.port.node;
      if (node === undefined) refuse(model, faults[0]!);
      deferred.delete(node);
      centre(node);
      continue;
    }
    adoptTrial(model, trial);
    faults = readFaults();
  }
  for (const node of deferred) centre(node);
  installPaths(model, authoredJunctions(model));
}
