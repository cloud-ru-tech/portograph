import type { Box, Geometry } from './types.js';
import { boxesOverlap, turnPoint, COLLISION_EPSILON } from './rotated-box.js';

export interface NamedLabelBox { id: string; box: Box }
export interface LabelDefect { code: 'label-collision'; label: string; obstacle: string; message: string }
export const overlaps = boxesOverlap;

/** Check the actual painted link-label boxes before an exporter can cover other content. */
export function checkLabelCollisions(geometry: Geometry, labels: NamedLabelBox[], ports: NamedLabelBox[] = []): LabelDefect[] {
  const obstacles = [
    ...geometry.nodes.map(n => ({ id: `node ${n.id}`, box: n.box })),
    ...geometry.groups.map(g => ({ id: `group title ${g.id}`, box: g.label.box })),
    ...ports.map(p => ({ id: `port ${p.id}`, box: p.box })),
  ];
  const defects: LabelDefect[] = [];
  labels.forEach((label, index) => {
    for (const obstacle of [...obstacles, ...labels.slice(0, index).map(l => ({ id: `link label ${l.id}`, box: l.box }))]) {
      if (overlaps(label.box, obstacle.box)) defects.push({ code: 'label-collision', label: label.id, obstacle: obstacle.id,
        message: `label-collision: link ${label.id} label overlaps ${obstacle.id}; edit its @fraction label position or give the labelled link more space in the layout` });
    }
  });
  return defects;
}

/** Group-title backdrops do not repair a route through text. Keep that defect observable. */
export function groupTitleCollisions(geometry: Geometry, links: Array<{ id: string; points: Array<[number, number]> }>): LabelDefect[] {
  const result: LabelDefect[] = [];
  for (const link of links) for (const group of geometry.groups) {
    const crosses = link.points.slice(1).some((point, i) => segmentHitsBox(link.points[i]!, point, group.label.box));
    if (crosses) result.push({ code: 'label-collision', label: group.id, obstacle: `link ${link.id}`,
      message: `label-route-collision: link ${link.id} crosses group title ${group.id}` });
  }
  return result;
}

/** A segment must enter the open box; touching a corner or following its border is not a crossing. */
export function segmentHitsBox(a: [number, number], b: [number, number], box: Box): boolean {
  if (box.rotation) {
    const centre: [number, number] = [box.x + box.w / 2, box.y + box.h / 2];
    a = turnPoint(a, centre, -box.rotation); b = turnPoint(b, centre, -box.rotation);
  }
  let start = 0, end = 1;
  for (const [k, low, high] of [[0, box.x, box.x + box.w], [1, box.y, box.y + box.h]] as const) {
    const delta = b[k] - a[k];
    if (Math.abs(delta) <= COLLISION_EPSILON) { if (a[k] <= low + COLLISION_EPSILON || a[k] >= high - COLLISION_EPSILON) return false; continue; }
    const t1 = (low + COLLISION_EPSILON - a[k]) / delta, t2 = (high - COLLISION_EPSILON - a[k]) / delta;
    start = Math.max(start, Math.min(t1, t2)); end = Math.min(end, Math.max(t1, t2));
  }
  return (end - start) * Math.hypot(b[0] - a[0], b[1] - a[1]) > COLLISION_EPSILON;
}

export function groupTitleCrossings(geometry: Geometry, links: Array<{ id: string; points: Array<[number, number]> }>): string[] {
  return groupTitleCollisions(geometry, links).map(c => c.message);
}
