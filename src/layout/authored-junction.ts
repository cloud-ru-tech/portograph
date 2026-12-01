import type { Point, Rect } from '../model/geometry.js';
import { equal } from '../model/json-equality.js';
import type { Junction, LayoutLink, LayoutModel, LayoutPath, PathSegment } from '../model/layout.js';
import { EPS, length, overlapSegment, samePoint, segmentRect } from '../geometry/planar.js';
import { groupBoxes, groupConsumers, port } from '../score/model.js';
import { DEFAULT_STROKE_WIDTHS, GROUP_EDGE_LINK_CLEARANCE, linkStrokeWidth, pathStrokeWidth } from '../theme/geometry.js';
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
}

interface AuthoredJunction {
  root: Junction & { stem: PathSegment; point: Point; strokeWidth: number };
  members: AuthoredMember[];
}

/** Stage 7f and restore read the same two segments from the two port faces and the root's stem. */
export function authoredJunctions(model: LayoutModel): AuthoredJunction[] {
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
    const reach = MIN_STEM + strokeWidth / 2;
    const point = { x: end.face.x + end.out.x * reach, y: end.face.y + end.out.y * reach };
    const id = `junction:${key}:authored`, owner = { kind: 'shared-stem', id } as const;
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
      return { link, chord, path, farGroup: model.document.nodes[ref.node]!.group, facesHold };
    });
    return { root, members };
  });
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
  return [...nodes, ...boxes];
}

export interface JunctionFault {
  root: AuthoredJunction['root'];
  member: AuthoredMember;
  reason: 'face' | 'stem' | 'wall' | 'overlap';
}

export function junctionFaults(model: LayoutModel, junctions = authoredJunctions(model)): JunctionFault[] {
  const faults: JunctionFault[] = [];
  for (const { root, members } of junctions) {
    for (const [index, member] of members.entries()) {
      if (!member.facesHold) faults.push({ root, member, reason: 'face' });
      else if (chordWalls(model, member, root.strokeWidth).some(box => segmentRect(root.stem, box))) faults.push({ root, member, reason: 'stem' });
      else {
        if (chordWalls(model, member).some(box => segmentRect(member.chord, box))) faults.push({ root, member, reason: 'wall' });
        else if (members.slice(0, index).some(other => overlapSegment(member.chord, other.chord) !== undefined)) {
          faults.push({ root, member, reason: 'overlap' });
        }
      }
    }
  }
  return faults;
}

export function verifyAuthoredJunctions(model: LayoutModel): void {
  const junctions = authoredJunctions(model);
  const stored = model.junctions.filter(item => item.authored === true);
  if (!junctions.length && !stored.length) return;
  if (!equal(stored, junctions.map(item => item.root)) || junctionFaults(model, junctions).length
    || junctions.some(item => item.members.some(member => !equal(member.path, member.link.path)))) {
    throw new Error('Authored junction geometry contradicts its port, stem or chord reservations');
  }
}
