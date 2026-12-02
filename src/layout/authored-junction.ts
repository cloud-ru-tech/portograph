import type { Point, Rect } from '../model/geometry.js';
import { equal } from '../model/json-equality.js';
import type { Junction, LayoutLink, LayoutModel, LayoutPath, PathSegment } from '../model/layout.js';
import { bottom, contains, EPS, length, overlapSegment, pointRect, right, samePoint, segmentDistance, segmentRect } from '../geometry/planar.js';
import { groupBoxes, groupConsumers, port } from '../score/model.js';
import { DEFAULT_STROKE_WIDTHS, GROUP_EDGE_LINK_CLEARANCE, linkStrokeWidth, PARALLEL_LINK_CLEARANCE, pathStrokeWidth } from '../theme/geometry.js';
import { overlayEnd } from './overlay-paths.js';
import { MIN_STEM } from './bundle-geometry.js';
import { portId } from './skeleton-graph.js';

export const junctionDotRadius = (stroke: number): number => Math.max(2, stroke * 0.72);

export function authoredChord(link: LayoutLink): PathSegment | undefined {
  if (link.junctionEnd === undefined || !link.path?.fixed || link.path.segments.length !== 2) return undefined;
  return link.path.segments[link.junctionEnd === 'from' ? 1 : 0];
}

export function junctionBranch(model: LayoutModel, link: LayoutLink, segment: PathSegment): boolean {
  if (authoredChord(link) !== segment || !link.attachments || segment.straight !== true
    || segment.owner.kind !== 'link' || segment.owner.id !== link.id) return false;
  const stem = link.path!.segments[link.junctionEnd === 'from' ? 0 : 1];
  if (stem?.owner.kind !== 'shared-stem') return false;
  const id = stem.owner.id;
  const ref = link.attachments[link.junctionEnd!];
  return model.junctions.some(item => item.authored === true && item.id === id && item.links.includes(link.id)
    && portId(item.port) === portId(ref)
    && item.point !== undefined && samePoint(item.point, link.junctionEnd === 'from' ? segment.from : segment.to));
}

const opposite = (end: 'from' | 'to'): 'from' | 'to' => end === 'from' ? 'to' : 'from';
const reversed = (segment: PathSegment): PathSegment => ({ ...segment, from: segment.to, to: segment.from });
const outward = (at: Point, face: Point, normal: Point): number => (at.x - face.x) * normal.x + (at.y - face.y) * normal.y;

export interface AuthoredMember {
  link: LayoutLink;
  chord: PathSegment;
  path: LayoutPath;
  farGroup: string;
  facesHold: boolean;
  sourceOut: Point;
  farOut: Point;
}

interface AuthoredJunction {
  root: Junction & { stem: PathSegment; point: Point; strokeWidth: number };
  members: AuthoredMember[];
}

/** The stem's joint clears every containing frame edge in its direction of travel. */
function minimumReach(model: LayoutModel, face: Point, normal: Point, width: number): number {
  let reach = MIN_STEM + width / 2;
  for (const { bounds } of groupBoxes(model)) {
    if (!contains(bounds, pointRect(face))) continue;
    const edge = normal.x > 0 ? right(bounds) - face.x : normal.x < 0 ? face.x - bounds.x
      : normal.y > 0 ? bottom(bounds) - face.y : face.y - bounds.y;
    reach = Math.max(reach, edge + GROUP_EDGE_LINK_CLEARANCE + DEFAULT_STROKE_WIDTHS.group / 2 + junctionDotRadius(width));
  }
  return reach;
}

/** Stage 7f chooses the point. Restore reads a stored point and checks its minimum clearance. */
export function authoredJunctions(model: LayoutModel, records?: ReadonlyMap<string, Junction>): AuthoredJunction[] {
  const cohorts = new Map<string, LayoutLink[]>();
  for (const link of model.links) {
    if (link.junctionEnd === undefined) continue;
    const ref = link.attachments![link.junctionEnd];
    const key = portId(ref);
    const members = cohorts.get(key) ?? [];
    members.push(link);
    cohorts.set(key, members);
  }
  return Array.from(cohorts, ([key, links]) => {
    const ref = links[0]!.attachments![links[0]!.junctionEnd!];
    const local = port(model, ref);
    const end = local && overlayEnd(model.nodes[ref.node]!, local);
    if (end === undefined) throw new Error(`The junction on ${key} has no placed port face`);
    const strokeWidth = Math.max(...links.map(linkStrokeWidth));
    const id = `junction:${key}:authored`, owner = { kind: 'shared-stem', id } as const;
    const reach = minimumReach(model, end.face, end.out, strokeWidth);
    const at = (depth: number): Point => ({ x: end.face.x + end.out.x * depth, y: end.face.y + end.out.y * depth });
    const point = records === undefined ? at(reach) : records.get(id)?.point;
    if (point === undefined) throw new Error(`Missing point for authored junction ${id}`);
    const depth = outward(point, end.face, end.out);
    if (depth < reach - EPS || !samePoint(point, at(depth))) throw new Error(`Invalid reach for authored junction ${id}`);
    const stem = { from: end.anchor, to: point, owner };
    const root = { id, owner, port: ref, links: links.map(link => link.id), layer: 'routed', stem, point, authored: true, strokeWidth } as const;
    const members = links.map(link => {
      const direction = link.junctionEnd!, ref = link.attachments![opposite(direction)];
      const far = port(model, ref);
      const face = far && overlayEnd(model.nodes[ref.node]!, far);
      if (face === undefined) throw new Error(`The far port of junction member ${link.id} has no placed face`);
      const chord = { from: point, to: face.face, owner: link.owner, straight: true } as const;
      const facesHold = length(chord) > EPS && outward(chord.to, point, end.out) >= -EPS
        && outward(point, face.face, face.out) > EPS;
      const path = { owner: link.owner, layer: 'routed', fixed: true, ...pathStrokeWidth(link),
        segments: direction === 'from' ? [stem, chord] : [reversed(chord), reversed(stem)] } as const;
      return { link, chord, path, farGroup: model.document.nodes[ref.node]!.group, facesHold, sourceOut: end.out, farOut: face.out };
    });
    return { root, members };
  });
}

/** The gap measures the intended chords before 7f publishes them. Published readers use the record. */
export function junctionChords(model: LayoutModel): ReadonlyMap<string, PathSegment> {
  if (!model.links.some(link => link.junctionEnd !== undefined)) return new Map();
  const chords = new Map<string, PathSegment>();
  for (const link of model.links) {
    const chord = authoredChord(link);
    if (chord !== undefined) chords.set(link.id, chord);
  }
  if (model.links.some(link => link.junctionEnd !== undefined && !chords.has(link.id))) {
    for (const { members } of authoredJunctions(model)) for (const member of members) {
      if (!chords.has(member.link.id)) chords.set(member.link.id, member.chord);
    }
  }
  return chords;
}

/** The closest painted separation outside the common departure. Leave at least half of each chord to judge. */
export function junctionClearance(a: PathSegment, b: PathSegment, halfStrokes: number): number {
  const zone = Math.min(length(a), length(b)) / 2;
  const cut = (line: PathSegment): PathSegment => {
    const t = zone / length(line);
    return { ...line, from: { x: line.from.x + (line.to.x - line.from.x) * t,
      y: line.from.y + (line.to.y - line.from.y) * t } };
  };
  return Math.min(segmentDistance(cut(a), b), segmentDistance(a, cut(b))) - halfStrokes;
}

/** A facing peer row can spend tier-gap height to open the fan. Measure its room from the prospective chords. */
export function junctionGapGrowth(model: LayoutModel): ReadonlyMap<string, number> {
  const result = new Map<string, number>();
  const tier = (group: string): number => model.groups[group]!.tier!;
  for (const { root, members } of authoredJunctions(model)) {
    const upper = tier(model.document.nodes[root.port.node]!.group);
    for (const [index, a] of members.entries()) for (const b of members.slice(index + 1)) {
      const peer = tier(a.farGroup);
      if (peer === upper || peer !== tier(b.farGroup) || a.sourceOut.y === 0 || a.farOut.y !== -a.sourceOut.y
        || b.farOut.y !== a.farOut.y || !a.facesHold || !b.facesHold || Math.abs(a.chord.to.y - b.chord.to.y) > EPS) continue;
      const min = PARALLEL_LINK_CLEARANCE;
      const half = (linkStrokeWidth(a.link) + linkStrokeWidth(b.link)) / 2;
      const chord = (member: AuthoredMember, grow: number): PathSegment =>
        ({ ...member.chord, to: { ...member.chord.to, y: member.chord.to.y + grow * a.sourceOut.y } });
      const holds = (grow: number): boolean => junctionClearance(chord(a, grow), chord(b, grow), half) >= min;
      if (holds(0)) continue;
      const separation = Math.abs(a.chord.to.x - b.chord.to.x);
      const ratio = 2 * (min + half) / separation;
      // The midpoint of the shorter chord is at most half the peer separation from the other chord.
      if (ratio >= 1) continue;
      // At vertical reach h, the distance beyond the departure is at least
      // h * separation / (2 * hypot(h, reachX)). Solve that lower bound for h.
      const reachX = Math.max(Math.abs(a.chord.to.x - a.chord.from.x), Math.abs(b.chord.to.x - b.chord.from.x));
      const reachY = Math.abs(a.chord.to.y - a.chord.from.y);
      const enough = reachX * ratio / Math.sqrt((1 - ratio) * (1 + ratio));
      let low = 0, high = Math.max(1, Math.ceil(enough - reachY) + 1);
      if (!holds(high)) continue;
      for (let step = 0; step < 24; step++) {
        const mid = (low + high) / 2;
        if (holds(mid)) high = mid; else low = mid;
      }
      const key = `${Math.min(upper, peer)}:${Math.max(upper, peer)}`;
      result.set(key, Math.max(Math.ceil(high), result.get(key) ?? 0));
    }
  }
  return result;
}

/** Reserve the painted corridor, including clearance from foreign bodies and group boxes. */
export function chordWalls(model: LayoutModel, member: AuthoredMember, stemWidth?: number): Rect[] {
  const link = member.link, ends = link.attachments!, local = ends[link.junctionEnd!], remote = ends[opposite(link.junctionEnd!)];
  const stem = stemWidth !== undefined, width = (stemWidth ?? linkStrokeWidth(link)) / 2;
  const inflate = (box: Rect, by: number): Rect =>
    ({ x: box.x - by, y: box.y - by, width: box.width + 2 * by, height: box.height + 2 * by });
  const nodes = Object.values(model.nodes).flatMap(node => {
    const half = (node.strokeWidth ?? DEFAULT_STROKE_WIDTHS.node) / 2;
    const body = node.id === (stem ? local : remote).node ? [] : [inflate(node.bounds!, GROUP_EDGE_LINK_CLEARANCE + half + width)];
    const pills = node.ports.flatMap(candidate => {
      if (candidate.pill === undefined || portId(candidate.ref) === portId(stem ? local : remote)) return [];
      // The chord begins beyond the common pill. The stem itself begins under that pill.
      if (portId(candidate.ref) === portId(local)) return [];
      return [inflate(candidate.pill.bounds, (DEFAULT_STROKE_WIDTHS.pill / 2) + width)];
    });
    return [...body, ...pills];
  });
  const boxes = groupBoxes(model).filter(box => !groupConsumers(model, box.id).includes(link.id))
    .map(box => inflate(box.bounds, GROUP_EDGE_LINK_CLEARANCE + width));
  const lanes = model.lanes.filter(lane => lane.layer === 'routed' && lane.kind !== 'span'
    && (lane.owner.kind !== 'link' || lane.owner.id !== link.id)).map(lane => inflate(lane.bounds, width));
  return [...nodes, ...boxes, ...lanes];
}

export interface JunctionFault {
  root: AuthoredJunction['root'];
  member: AuthoredMember;
  reason: 'face' | 'stem' | 'wall' | 'overlap' | 'clearance' | 'shared arrival' | 'centring' | 'label room';
  other?: LayoutLink;
}

export function junctionFaults(model: LayoutModel, junctions = authoredJunctions(model)): JunctionFault[] {
  const faults: JunctionFault[] = [];
  for (const { root, members } of junctions) {
    for (const [index, member] of members.entries()) {
      const link = member.link, far = portId(link.attachments![opposite(link.junctionEnd!)]);
      const other = model.links.find(item => item !== link && (item.layer ?? item.family) === 'routed' && item.technique !== 'stub'
        && item.attachments && [item.attachments.from, item.attachments.to].some(end => portId(end) === far));
      if (!member.facesHold) faults.push({ root, member, reason: 'face' });
      else if (other !== undefined) faults.push({ root, member, reason: 'shared arrival', other });
      else if (chordWalls(model, member, root.strokeWidth).some(box => segmentRect(root.stem, box))) faults.push({ root, member, reason: 'stem' });
      else {
        if (chordWalls(model, member).some(box => segmentRect(member.chord, box))) faults.push({ root, member, reason: 'wall' });
        else for (const peer of members.slice(0, index)) {
          if (!peer.facesHold) continue;
          const reason = overlapSegment(member.chord, peer.chord) !== undefined ? 'overlap'
            : junctionClearance(member.chord, peer.chord, (linkStrokeWidth(link) + linkStrokeWidth(peer.link)) / 2)
              < PARALLEL_LINK_CLEARANCE - EPS ? 'clearance' : undefined;
          if (reason !== undefined) { faults.push({ root, member, reason, other: peer.link }); break; }
        }
      }
    }
  }
  return faults;
}

export function verifyAuthoredJunctions(model: LayoutModel): void {
  const records = new Map<string, Junction>();
  for (const item of model.junctions) if (item.authored === true) {
    if (records.has(item.id)) throw new Error(`Duplicate authored junction ${item.id}`);
    records.set(item.id, item);
  }
  const junctions = authoredJunctions(model, records);
  for (const { root, members } of junctions) {
    const stored = records.get(root.id)!;
    if (!equal({ ...stored, links: [...stored.links].sort() }, { ...root, links: [...root.links].sort() })
      || members.some(member => !equal(member.path, member.link.path))) {
      throw new Error(`Authored junction ${root.id} contradicts its port, stem or chord reservations`);
    }
    records.delete(root.id);
  }
  if (records.size) throw new Error(`Unexpected authored junction ${records.keys().next().value}`);
  const fault = junctionFaults(model, junctions)[0];
  if (fault !== undefined) {
    throw new Error(`Authored junction ${fault.root.id} contradicts the corridor of ${fault.member.link.id} (${fault.reason})`);
  }
}
