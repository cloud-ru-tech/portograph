import { type Area, areaBounds, areaOverlap } from '../geometry/oriented.js';
import { linkIds } from '../model/index.js';
import type { LayoutLink, LayoutModel, LayoutPort, PathSegment, Rect } from '../model/index.js';
import { DEFAULT_STROKE_WIDTHS, linkStrokeWidth } from '../theme/geometry.js';
import { type Span, apart, contains, partsOutside, pathSpan, rectOverlap, rectSpan, segmentHitsArea } from './geometry.js';
import { effectiveLayer, endpoints, labelArea, linkVisible, meshBusRuns } from './model.js';
import type { ScoreAdvisory } from './types.js';

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const comparePairs = (a: readonly [string, string], b: readonly [string, string]): number =>
  compareStrings(a[0], b[0]) || compareStrings(a[1], b[1]);

/** Rendered port pill identity, matching SVG `data-id` (`node.name#ordinal`). */
export const pillId = (nodeId: string, port: LayoutPort): string =>
  `${nodeId}.${port.ref.name ?? ''}#${port.ref.ordinal}`;

/** Element-id pairs for each of the five scene-defect counters (field-2026-12 ticket 08). */
export interface SceneCounterFindings {
  /** `[linkOrBusId, pillId]` where a visible drawn link or mesh-bus piece crosses a foreign port pill. */
  linkOverForeignPill: [string, string][];
  /** `[linkOrBusId, nodeId]` where a visible drawn link or mesh-bus piece crosses a foreign node name. */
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

interface DrawnWire {
  /** Stable advisory identity: `linkIds(document)[sourceIndex]` (falling back to `link.id`) for links, or `bus:<bus.id>` (score-only namespace) for mesh buses. */
  id: string;
  /** Nodes incident to this wire (own end nodes for a link; nodes with a member port on a mesh bus). */
  incident: ReadonlySet<string>;
  segments: readonly PathSegment[];
  stroke: number;
  span: Span;
  /** An overlay stroke: the SVG masks it out of every node body and pill, so the body paints over it. */
  masked: boolean;
}

/**
 * Whether a drawn wire paints over a node name (counter 2). The one predicate of the counter and of every reader that asks it.
 * A masked (overlay) wire is cut out of the body that carries the name (owner ruling, field ticket 28, 2026-12-03: an overlay chord may
 * pass under a body; the body paints over it and the name stays readable). So its painted stroke, the centreline with half the stroke on
 * each side, is tested against the part of the name outside that body, the part the mask leaves on show (`partsOutside`). A routed wire
 * is not masked: its stroke is tested against the whole name.
 */
export function wireOverName(segments: readonly PathSegment[], stroke: number, masked: boolean, name: Area, body: Rect | undefined): boolean {
  const shown = masked && body !== undefined ? partsOutside(name, body) : [name];
  return shown.some(part => segments.some(segment => segmentHitsArea(segment, part, stroke / 2)));
}

/**
 * Count the five scene defects on the final layout model, measuring geometric crossings of visible
 * wires. SVG masks overlays under bodies. In draw.io, bodies paint over overlays (field ticket 55).
 * An overlay crossing under the name's own body does not count (`wireOverName`). The pill counter
 * measures crossings before the mask. Counters 1 and 2 count unique `(logical link or bus id, target)`
 * pairs, not individual drawn marks, and include each wire's published `linkStrokeWidth` (plus the
 * pill outline half-width for pills).
 *
 * 1. `linkOverForeignPill`: visible drawn link (routed or overlay, excluding stubs, removed links,
 *    hidden overlays, zero-width strokes and logical mesh-bus members) or drawn mesh-bus piece (bar,
 *    stubs, riser, trunk joins) within painted reach of a non-incident node's `port.pill.bounds`.
 * 2. `linkOverForeignName`: same visible wires within painted reach of a non-incident node's measured
 *    `role: 'node'` label box. Group titles, link labels and descriptions are excluded.
 * 3. `pillOverNodeName`: rendered port pill overlapping any visible `role: 'node'` label box (own node or foreign).
 * 4. `pillOverPill`: unordered pair of distinct rendered port pills whose boxes overlap.
 * 5. `nodeOutsideFrame`: node rectangle not contained within its owning group's drawn box (`Frame.box`
 *    when its layout group is a rank cell, otherwise `LayoutGroup.bounds`).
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

  const stableIds = linkIds(model.document);
  const linkById = new Map<string, LayoutLink>();
  for (const link of model.links) if (!linkById.has(link.id)) linkById.set(link.id, link);

  const wires: DrawnWire[] = [];
  for (const link of model.links) {
    if (link.removed === true || link.technique === 'stub' || link.meshBus !== undefined
      || link.path === undefined || link.path.segments.length === 0 || !linkVisible(model, link)) continue;
    const stroke = linkStrokeWidth(link);
    if (stroke <= 0) continue;
    const ends = endpoints(link);
    const segments = link.path.segments;
    wires.push({
      id: stableIds[link.sourceIndex] ?? link.id,
      incident: new Set([ends.from.node, ends.to.node]),
      segments,
      stroke,
      span: pathSpan(segments),
      masked: effectiveLayer(link) === 'overlay',
    });
  }
  for (const bus of model.meshBuses ?? []) {
    const runs = meshBusRuns(bus);
    if (runs.length === 0) continue;
    const visibleMember = bus.members.map(id => linkById.get(id)).find(link => link !== undefined && linkVisible(model, link));
    if (visibleMember === undefined) continue;
    const stroke = linkStrokeWidth(linkById.get(bus.members[0]!) ?? visibleMember);
    if (stroke <= 0) continue;
    wires.push({
      id: `bus:${bus.id}`,
      incident: new Set(bus.ports.map(port => port.node)),
      segments: runs,
      stroke,
      span: pathSpan(runs),
      // The bar, stubs, riser and joins are overlay strokes under the same mask.
      masked: true,
    });
  }
  wires.sort((a, b) => compareStrings(a.id, b.id) || a.span.x - b.span.x || a.span.y - b.span.y);

  const pillHalfStroke = DEFAULT_STROKE_WIDTHS.pill / 2;
  const linkOverForeignPill: [string, string][] = [];
  const linkOverForeignName: [string, string][] = [];
  for (const wire of wires) {
    const pillReach = wire.stroke / 2 + pillHalfStroke;
    const nameReach = wire.stroke / 2;
    for (const pill of pills) {
      if (wire.incident.has(pill.nodeId) || apart(wire.span, pill.span, pillReach + 1)) continue;
      if (wire.segments.some(seg => segmentHitsArea(seg, pill.bounds, pillReach))) linkOverForeignPill.push([wire.id, pill.id]);
    }
    for (const name of nodeNames) {
      if (wire.incident.has(name.nodeId) || apart(wire.span, name.span, nameReach + 1)) continue;
      if (wireOverName(wire.segments, wire.stroke, wire.masked, name.area, model.nodes[name.nodeId]?.bounds)) linkOverForeignName.push([wire.id, name.nodeId]);
    }
  }
  linkOverForeignPill.sort(comparePairs);
  linkOverForeignName.sort(comparePairs);

  const pillOverNodeName: [string, string][] = [];
  for (const pill of pills) {
    for (const name of nodeNames) {
      if (apart(pill.span, name.span, 1)) continue;
      if (areaOverlap(name.area, pill.bounds)) pillOverNodeName.push([pill.id, name.nodeId]);
    }
  }
  pillOverNodeName.sort(comparePairs);

  const pillOverPill: [string, string][] = [];
  for (let i = 0; i < pills.length; i++) {
    const a = pills[i]!;
    for (let j = i + 1; j < pills.length; j++) {
      const b = pills[j]!;
      if (apart(a.span, b.span, 1)) continue;
      if (rectOverlap(a.bounds, b.bounds)) pillOverPill.push([a.id, b.id]);
    }
  }
  pillOverPill.sort(comparePairs);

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
  nodeOutsideFrame.sort(comparePairs);

  return { linkOverForeignPill, linkOverForeignName, pillOverNodeName, pillOverPill, nodeOutsideFrame };
}

/** One advisory entry per non-zero scene counter, carrying the offending element-id pairs. */
export function sceneAdvisories(findings: SceneCounterFindings): ScoreAdvisory[] {
  return SCENE_COUNTER_KEYS.flatMap(metric => {
    const elements = findings[metric];
    return elements.length > 0 ? [{ metric, actual: elements.length, target: 0, relation: '<=' as const, elements }] : [];
  });
}
