import type { Rect } from '../model/geometry.js';
import type { LayoutGroup, LayoutModel, PathSegment } from '../model/layout.js';
import { frameSubtreeCells } from '../model/model.js';
import { bottom, EPS, right } from '../geometry/planar.js';
import { portOrder } from '../score/gates.js';
import { routed } from '../score/model.js';
import { authoredJunctions, chordWalls, junctionFaults, type JunctionFault } from './authored-junction.js';
import { gapLabelDeficits, resyncLabelBands, roomHolds } from './bands.js';
import { blockMoveRefusal, blockReservationFaults } from './block-checks.js';
import { candidateCopy, shortGaps } from './decide.js';
import { separationShortfalls, separationsBrokenBy, worseSeparations } from './constraints/separation.js';
import { holdsMove } from './move-reservations.js';
import { PlacementRefusal, qualifyingRefusal } from './placement-refusal.js';
import { postconditionViolations } from './postconditions.js';
import { rebuildRegionGeometry } from './region-rebuild.js';
import { moveGroup, rebuildBands } from './skeleton-geometry.js';
import { bandGap } from './skeleton-graph.js';
import { PLACEMENT_EPS } from './tolerance.js';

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
  const cells = frame === undefined ? [id] : frameSubtreeCells(frames, frame);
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

/** Place the far unit intact, with its siblings, existing reservations and clear junction members held. */
function clearByMovingFar(model: LayoutModel, fault: JunctionFault, blocked: ReadonlySet<string>): LayoutModel | undefined {
  const { member, root } = fault;
  const unit = moveUnit(model, member.farGroup);
  const nodes = new Set(unit.flatMap(group => group.nodes));
  if (!unit.length || nodes.has(root.port.node)) return undefined;
  const before = portOrderFaults(model);
  const crowdedBefore = separationShortfalls(model);
  const gapsBefore = new Set(shortGaps(model));
  const labelGapsBefore = gapLabelDeficits(model);
  const blockFaults = blockReservationFaults(model);
  const edges = chordWalls(model, member).flatMap(wall => {
    const [left, rightEdge] = wallEdges(member.chord, wall);
    // Both sides of the open corridor are legal. Step clear of exact stroke contact.
    return left === undefined || rightEdge === undefined ? [] : [left - PLACEMENT_EPS, rightEdge + PLACEMENT_EPS];
  });
  const offsets = [...new Set(edges.map(edge => edge - member.chord.to.x).filter(dx => Number.isFinite(dx) && Math.abs(dx) >= PLACEMENT_EPS))];
  offsets.sort((a, b) => Math.abs(a) - Math.abs(b) || a - b);
  for (const dx of offsets) {
    const proposed = unit.map(group => ({
      group, bounds: { ...group.bounds!, x: group.bounds!.x + dx },
    }));
    if (!fitsTier(model, unit, dx) || !holdsMove(model, proposed, false)
      || separationsBrokenBy(model, proposed, crowdedBefore, { cantons: 'judged' }).length) continue;
    const trial = candidateCopy(model);
    for (const group of unit) moveGroup(trial, trial.groups[group.id]!, dx, 0);
    rebuildBands(trial);
    try {
      rebuildRegionGeometry(trial, undefined, undefined, true, false);
      resyncLabelBands(trial);
    } catch (error) {
      if (qualifyingRefusal(error)) continue;
      throw error;
    }
    const after = junctionFaults(trial);
    if (after.some(item => item.member.link.id === member.link.id || !blocked.has(item.member.link.id))) continue;
    if ([...portOrderFaults(trial)].some(key => !before.has(key))
      || worseSeparations(separationShortfalls(trial), crowdedBefore).length
      || shortGaps(trial).some(key => !gapsBefore.has(key))
      || !roomHolds(trial, labelGapsBefore)
      || blockMoveRefusal(blockFaults, trial) !== undefined
      || postconditionViolations(model, trial, 'bands').length) continue;
    const memberId = model.document.links[member.link.sourceIndex]?.id ?? member.link.id;
    trial.diagnostics.push({ code: 'JUNCTION_GROUP_MOVED', stage: 'placement', severity: 'info',
      message: `Moved ${member.farGroup} along its tier to clear junction member ${memberId}.`,
      owners: [{ kind: 'group', id: member.farGroup }, member.link.owner] });
    return trial;
  }
  return undefined;
}

/** The count of blocked links decreases on every move. Stage 8 receives complete fixed paths. */
export function placeAuthoredJunctions(model: LayoutModel): void {
  if (!model.links.some(link => link.junctionEnd !== undefined)) return;
  let faults = junctionFaults(model);
  while (faults.length) {
    const blocked = new Set(faults.map(item => item.member.link.id));
    let trial: LayoutModel | undefined;
    for (const fault of faults) {
      if (fault.reason === 'wall') trial = clearByMovingFar(model, fault, blocked);
      if (trial !== undefined) break;
    }
    if (trial === undefined) {
      const { root, member, reason } = faults[0]!;
      const port = `${root.port.node}.${root.port.name}#${root.port.ordinal}`;
      const link = model.document.links[member.link.sourceIndex]?.id ?? member.link.id;
      throw new PlacementRefusal('junction', `JUNCTION_NO_ROOM at ${port} for ${link} (${reason})`,
        { stage: 'bands', owners: [root.owner, member.link.owner] });
    }
    for (const key of Object.keys(model)) if (!Object.hasOwn(trial, key)) Reflect.deleteProperty(model, key);
    Object.assign(model, trial);
    faults = junctionFaults(model);
  }
  for (const { root, members } of authoredJunctions(model)) {
    model.junctions.push(root);
    for (const { link, path } of members) link.path = path;
  }
}
