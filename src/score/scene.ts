import { type Area, areaBounds, areaOverlap, areaSegment } from '../geometry/oriented.js';
import type { LayoutModel, LayoutPort, PathSegment, Rect } from '../model/index.js';
import { bottom, contains, rectOverlap, right, segmentRect } from './geometry.js';
import { endpoints, labelArea } from './model.js';
import type { ScoreAdvisory } from './types.js';

/** Coordinate magnitude beyond which a pair skips the broad-phase reject and is tested directly (same bound as `src/score/gates.ts`). */
const REJECT_LIMIT = 2 ** 26;

interface Span { x: number; y: number; right: number; bottom: number; measurable: boolean }

const measurable = (x: number, y: number, far: number, low: number): boolean =>
  x > -REJECT_LIMIT && y > -REJECT_LIMIT && far < REJECT_LIMIT && low < REJECT_LIMIT;

const span = (x: number, y: number, far: number, low: number): Span =>
  ({ x, y, right: far, bottom: low, measurable: measurable(x, y, far, low) });

const rectSpan = (box: Rect): Span => span(box.x, box.y, right(box), bottom(box));

const pathSpan = (segments: readonly PathSegment[]): Span => {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const seg of segments) {
    minX = Math.min(minX, seg.from.x, seg.to.x);
    minY = Math.min(minY, seg.from.y, seg.to.y);
    maxX = Math.max(maxX, seg.from.x, seg.to.x);
    maxY = Math.max(maxY, seg.from.y, seg.to.y);
  }
  return span(minX, minY, maxX, maxY);
};

const apart = (a: Span, b: Span): boolean => a.measurable && b.measurable
  && (a.x - b.right > 1 || b.x - a.right > 1 || a.y - b.bottom > 1 || b.y - a.bottom > 1);

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Rendered port pill identity, matching SVG `data-id` (`node.name#ordinal`). */
export const pillId = (nodeId: string, port: LayoutPort): string =>
  `${nodeId}.${port.ref.name ?? ''}#${port.ref.ordinal}`;

/** Element-id pairs for each of the five scene-defect counters (field-2026-12 ticket 08). */
export interface SceneCounterFindings {
  /** `[linkId, pillId]` where a drawn link crosses a port pill of a node that is not one of its ends. */
  linkOverForeignPill: [string, string][];
  /** `[linkId, nodeId]` where a drawn link crosses the name label of a node that is not one of its ends. */
  linkOverForeignName: [string, string][];
  /** `[pillId, nodeId]` where a rendered port pill overlaps a node name (its own node or another). */
  pillOverNodeName: [string, string][];
  /** `[pillIdA, pillIdB]` where two distinct rendered port pills overlap. */
  pillOverPill: [string, string][];
  /** `[nodeId, frameOrGroupId]` where a node rectangle is not contained inside the drawn frame of its group. */
  nodeOutsideFrame: [string, string][];
}

export const SCENE_COUNTER_KEYS = [
  'linkOverForeignPill',
  'linkOverForeignName',
  'pillOverNodeName',
  'pillOverPill',
  'nodeOutsideFrame',
] as const;

/**
 * Count the five scene defects on the final layout model, reading the same geometry SVG and draw.io emit:
 *
 * 1. `linkOverForeignPill`: drawn link (routed or overlay, excluding stubs, removed links and mesh-bus members)
 *    intersecting `port.pill.bounds` of a node other than its own two end nodes.
 * 2. `linkOverForeignName`: drawn link intersecting the measured `role: 'node'` label box of a node other than
 *    its own two end nodes. Group titles and link labels are excluded (ruling 2026-10-31).
 * 3. `pillOverNodeName`: rendered port pill overlapping any visible `role: 'node'` label box (own node or foreign).
 * 4. `pillOverPill`: unordered pair of distinct rendered port pills whose boxes overlap.
 * 5. `nodeOutsideFrame`: node rectangle not contained within its owning group's drawn box (its `Frame.box` when
 *    its layout group is a rank cell, otherwise `LayoutGroup.bounds`).
 */
export function sceneCounters(model: LayoutModel): SceneCounterFindings {
  const nodes = Object.values(model.nodes).sort((a, b) => compareStrings(a.id, b.id));

  const pills: { id: string; nodeId: string; bounds: Rect; span: Span }[] = [];
  for (const node of nodes) {
    for (const port of node.ports) {
      if (port.pill === undefined || port.ref.anonymous === true) continue;
      pills.push({ id: pillId(node.id, port), nodeId: node.id, bounds: port.pill.bounds, span: rectSpan(port.pill.bounds) });
    }
  }
  pills.sort((a, b) => compareStrings(a.id, b.id) || a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);

  const nodeNames: { id: string; nodeId: string; area: Area; span: Span }[] = model.labels
    .flatMap(label => {
      if (label.role !== 'node' || label.owner.kind !== 'node' || label.omitted
        || label.bounds === undefined || label.bounds.width <= 0 || label.bounds.height <= 0) return [];
      const area = labelArea(label);
      return [{ id: label.id, nodeId: label.owner.id, area, span: rectSpan(areaBounds(area)) }];
    })
    .sort((a, b) => compareStrings(a.nodeId, b.nodeId) || compareStrings(a.id, b.id));

  // Drawn links match SVG (`src/render/index.ts`) and draw.io (`src/render/drawio.ts`): both routed and overlay,
  // excluding stubs, removed links, mesh-bus members (drawn as a bus bar/stubs) and pathless links.
  const links = model.links
    .filter(link => link.removed !== true && link.technique !== 'stub' && link.meshBus === undefined
      && link.path !== undefined && link.path.segments.length > 0)
    .map(link => {
      const ends = endpoints(link);
      const segments = link.path!.segments;
      return { id: link.id, from: ends.from.node, to: ends.to.node, segments, span: pathSpan(segments) };
    })
    .sort((a, b) => compareStrings(a.id, b.id));

  const linkOverForeignPill: [string, string][] = [];
  const linkOverForeignName: [string, string][] = [];
  for (const link of links) {
    for (const pill of pills) {
      if (pill.nodeId === link.from || pill.nodeId === link.to || apart(link.span, pill.span)) continue;
      if (link.segments.some(seg => segmentRect(seg, pill.bounds))) linkOverForeignPill.push([link.id, pill.id]);
    }
    for (const name of nodeNames) {
      if (name.nodeId === link.from || name.nodeId === link.to || apart(link.span, name.span)) continue;
      if (link.segments.some(seg => areaSegment(seg, name.area))) linkOverForeignName.push([link.id, name.nodeId]);
    }
  }

  const pillOverNodeName: [string, string][] = [];
  for (const pill of pills) {
    for (const name of nodeNames) {
      if (apart(pill.span, name.span)) continue;
      if (areaOverlap(name.area, pill.bounds)) pillOverNodeName.push([pill.id, name.nodeId]);
    }
  }

  const pillOverPill: [string, string][] = [];
  for (let i = 0; i < pills.length; i++) {
    const a = pills[i]!;
    for (let j = i + 1; j < pills.length; j++) {
      const b = pills[j]!;
      if (apart(a.span, b.span)) continue;
      if (rectOverlap(a.bounds, b.bounds)) pillOverPill.push([a.id, b.id]);
    }
  }

  const frameById = new Map((model.frames ?? []).map(frame => [frame.id, frame]));
  const nodeOutsideFrame: [string, string][] = [];
  for (const node of nodes) {
    const cell = node.owner.kind === 'group' ? model.groups[node.owner.id] : undefined;
    if (!cell) {
      nodeOutsideFrame.push([node.id, node.owner.kind === 'barCross' ? node.owner.node : node.owner.id]);
      continue;
    }
    if (cell.frame !== undefined) {
      const frame = frameById.get(cell.frame);
      if (!frame || !contains(frame.box, node.bounds!)) nodeOutsideFrame.push([node.id, cell.frame]);
    } else if (!cell.bounds || !contains(cell.bounds, node.bounds!)) {
      nodeOutsideFrame.push([node.id, cell.id]);
    }
  }

  return { linkOverForeignPill, linkOverForeignName, pillOverNodeName, pillOverPill, nodeOutsideFrame };
}

/** One advisory entry per non-zero scene counter, carrying the offending element-id pairs. */
export function sceneAdvisories(findings: SceneCounterFindings): ScoreAdvisory[] {
  return SCENE_COUNTER_KEYS.flatMap(metric => {
    const elements = findings[metric];
    return elements.length > 0 ? [{ metric, actual: elements.length, target: 0, relation: '<=' as const, elements }] : [];
  });
}
