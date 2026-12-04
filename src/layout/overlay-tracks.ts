import type { Point, Rect, Side } from '../model/geometry.js';
import type { LayoutLink, LayoutModel, LayoutPort } from '../model/layout.js';
import { orderedGroupIds } from '../model/model.js';
import { EPS, right, samePoint } from '../geometry/planar.js';
import { DEFAULT_STROKE_WIDTHS, linkStrokeWidth, overlayPortClearance, overlayTrackPitch } from '../theme/geometry.js';
import { portId } from './skeleton-graph.js';
import { bandHeldBy } from './regions.js';
import { PLACEMENT_EPS } from './tolerance.js';
import { LINK_LABEL_GEOMETRY } from './link-label-geometry.js';
import { measureText } from '../text/index.js';

/**
 * Two overlay detours never share a track (architecture-2 ticket 23). The one predicate: the overlay path derivation separates the
 * runs it finds (`overlay-paths.ts`), and the scorer counts the pairs that remain (`overlayTrackShares`). Two readers, one function (R1).
 */

/** One overlay path as the predicate reads it: its points, and the stroke the pitch is read from. */
export interface TrackPath { readonly points: readonly Point[]; readonly strokeWidth: number }

/** An axis-aligned run of a path: `horizontal` runs along x at `at` = y, a vertical one along y at `at` = x, over `[low, high]`. */
export interface TrackRun {
  readonly path: number; readonly index: number; readonly horizontal: boolean; readonly at: number; readonly low: number; readonly high: number;
}

/** The axis-aligned runs of one path, zero-length and diagonal runs left out. */
export function trackRuns(points: readonly Point[], path: number): TrackRun[] {
  const runs: TrackRun[] = [];
  for (let index = 0; index + 1 < points.length; index++) {
    const from = points[index]!, to = points[index + 1]!;
    const horizontal = Math.abs(from.y - to.y) <= EPS, vertical = Math.abs(from.x - to.x) <= EPS;
    if (horizontal === vertical) continue;
    runs.push(horizontal
      ? { path, index, horizontal, at: from.y, low: Math.min(from.x, to.x), high: Math.max(from.x, to.x) }
      : { path, index, horizontal, at: from.x, low: Math.min(from.y, to.y), high: Math.max(from.y, to.y) });
  }
  return runs;
}

/**
 * Whether two runs of two paths lie on one track: on one axis, nearer than the track pitch across it, and overlapping or meeting end to
 * end within the pitch along it.
 */
export function onOneTrack(one: TrackRun, two: TrackRun, pitch: number): boolean {
  if (one.horizontal !== two.horizontal || Math.abs(one.at - two.at) >= pitch - EPS) return false;
  return Math.max(one.low, two.low) - Math.min(one.high, two.high) < pitch - EPS;
}

/**
 * Whether two runs on one track are a **fork**, not a shared track: two paths that leave one port (a shared end point) draw the same
 * vertices from it until they part. A run of that common stretch is drawn once, and the two runs that leave its last vertex the opposite
 * ways meet only there, as a branch does. Neither can part without moving the port. Runs that leave the fork the same way, or meet
 * anywhere else, share a track.
 */
export function forks(one: readonly Point[], first: number, two: readonly Point[], second: number): boolean {
  for (const reverseOne of [false, true]) for (const reverseTwo of [false, true]) {
    const a = reverseOne ? [...one].reverse() : one, b = reverseTwo ? [...two].reverse() : two;
    let common = 0;
    while (common < a.length && common < b.length && samePoint(a[common]!, b[common]!)) common++;
    if (common === 0) continue;
    const runA = reverseOne ? one.length - 2 - first : first, runB = reverseTwo ? two.length - 2 - second : second;
    // Both on the common stretch, or both its first run (the stubs out of the port, of any length).
    if (runA < common - 1 && runB < common - 1 || runA === 0 && runB === 0 && common === 1) return true;
    // Both leave the last common vertex, the opposite ways.
    if (runA === common - 1 && runB === common - 1 && common >= 2) {
      const fork = a[common - 1]!, toA = a[common]!, toB = b[common]!;
      if ((toA.x - fork.x) * (toB.x - fork.x) + (toA.y - fork.y) * (toB.y - fork.y) < 0) return true;
    }
  }
  return false;
}

/** One pair of runs on one track: `[path, run index]` of each. */
export type TrackShare = readonly [readonly [number, number], readonly [number, number]];

/**
 * Every pair of runs of two different paths that share a track: on one track (`onOneTrack`) and no fork (`forks`). Runs are swept per
 * axis in order of `at`, so a pair farther apart than the widest pitch is never compared. Order: by the first run's path and index,
 * then the second's.
 */
export function sharedTrackPairs(paths: readonly TrackPath[]): TrackShare[] {
  const runs = paths.flatMap((path, index) => trackRuns(path.points, index));
  const widest = Math.max(0, ...paths.map(path => path.strokeWidth));
  const reach = overlayTrackPitch(widest, widest);
  const found: TrackShare[] = [];
  for (const horizontal of [true, false]) {
    // Last key: the path's position in `paths`, then the run index; the caller's order is its own.
    const axis = runs.filter(run => run.horizontal === horizontal).sort((a, b) => a.at - b.at || a.path - b.path || a.index - b.index);
    for (let i = 0; i < axis.length; i++) {
      const one = axis[i]!;
      for (let j = i + 1; j < axis.length && axis[j]!.at - one.at < reach; j++) {
        const two = axis[j]!;
        if (one.path === two.path) continue;
        if (!onOneTrack(one, two, overlayTrackPitch(paths[one.path]!.strokeWidth, paths[two.path]!.strokeWidth))) continue;
        const [first, second] = one.path < two.path ? [one, two] : [two, one];
        if (forks(paths[first.path]!.points, first.index, paths[second.path]!.points, second.index)) continue;
        found.push([[first.path, first.index], [second.path, second.index]]);
      }
    }
  }
  return found.sort((a, b) => a[0][0] - b[0][0] || a[0][1] - b[0][1] || a[1][0] - b[1][0] || a[1][1] - b[1][1]);
}

/**
 * The held tracks of the separation, indexed by axis and `at`, so that one candidate path is read against them alone and not the whole
 * layer again (`sharedTrackPairs` gives the same pairs).
 */
export class TrackIndex {
  readonly paths: TrackPath[] = [];
  private readonly axes: [TrackRun[], TrackRun[]] = [[], []];
  private widest = 0;
  add(path: TrackPath): void {
    const at = this.paths.push(path) - 1;
    this.widest = Math.max(this.widest, path.strokeWidth);
    for (const run of trackRuns(path.points, at)) this.axes[run.horizontal ? 0 : 1].push(run);
    for (const axis of this.axes) axis.sort((a, b) => a.at - b.at || a.path - b.path || a.index - b.index);
  }
  /** The run index of `path` for each pair it makes with a held run on one track (no fork), as `sharedTrackPairs` counts them. */
  sharesOf(path: TrackPath): number[] {
    const found: number[] = [];
    this.forEachShare(path, run => found.push(run.index));
    return found;
  }
  /** Steps from this run to one pitch on either side of every run it shares. */
  separationOffsets(path: TrackPath, index: number): number[] {
    const offsets: number[] = [];
    this.forEachShare(path, (run, other, pitch) => {
      offsets.push(other.at - pitch - run.at, other.at + pitch - run.at);
    }, index);
    return offsets;
  }
  private forEachShare(path: TrackPath, visit: (run: TrackRun, other: TrackRun, pitch: number) => void, index?: number): void {
    const reach = overlayTrackPitch(Math.max(this.widest, path.strokeWidth), Math.max(this.widest, path.strokeWidth));
    for (const run of trackRuns(path.points, -1)) {
      if (index !== undefined && run.index !== index) continue;
      const axis = this.axes[run.horizontal ? 0 : 1];
      let low = 0, high = axis.length;
      while (low < high) { const mid = (low + high) >> 1; if (axis[mid]!.at <= run.at - reach) low = mid + 1; else high = mid; }
      for (let i = low; i < axis.length && axis[i]!.at - run.at < reach; i++) {
        const other = axis[i]!, held = this.paths[other.path]!;
        const pitch = overlayTrackPitch(path.strokeWidth, held.strokeWidth);
        if (!onOneTrack(run, other, pitch)) continue;
        if (!forks(path.points, run.index, held.points, other.index)) visit(run, other, pitch);
      }
    }
  }
}

/** Where an axis-aligned run lies in a group's padding (`paddingOf`): the group, the edge, and whether its title band holds that edge. */
export interface PaddingSide { group: string; side: Side; title: boolean }

/**
 * The padding a run lies in (architecture-2 tickets 21 and 23): the first plain group, in group order (`orderedGroupIds`, the last key),
 * whose box holds the run, when the run lies beyond the group's node bodies on one side. `undefined` when the run has no axis, lies in
 * no box of a plain group (outside every group, or in a rank cell, whose border the frame draws), or lies in the first such box between
 * two node rows. The room across a run (`acrossRunPadding`) and the overlay track room both read it (R1).
 */
export function paddingOf(model: LayoutModel, from: Point, to: Point): PaddingSide | undefined {
  const horizontal = Math.abs(to.y - from.y) <= PLACEMENT_EPS, vertical = Math.abs(to.x - from.x) <= PLACEMENT_EPS;
  if (horizontal === vertical) return undefined;
  const low = (axis: 'x' | 'y'): number => Math.min(from[axis], to[axis]), high = (axis: 'x' | 'y'): number => Math.max(from[axis], to[axis]);
  for (const id of orderedGroupIds(model.document)) {
    const group = model.groups[id];
    if (group === undefined || group.frame !== undefined || !group.nodes.length || group.bounds === undefined) continue;
    const box = group.bounds;
    const inside = horizontal
      ? from.y > box.y + PLACEMENT_EPS && from.y < box.y + box.height - PLACEMENT_EPS && low('x') >= box.x - PLACEMENT_EPS && high('x') <= box.x + box.width + PLACEMENT_EPS
      : from.x > box.x + PLACEMENT_EPS && from.x < box.x + box.width - PLACEMENT_EPS && low('y') >= box.y - PLACEMENT_EPS && high('y') <= box.y + box.height + PLACEMENT_EPS;
    if (!inside) continue;
    const bodies = bodiesOf(model, group.nodes);
    const side: Side | undefined = horizontal
      ? from.y < bodies.y - PLACEMENT_EPS ? 'top' : from.y > bodies.y + bodies.height + PLACEMENT_EPS ? 'bottom' : undefined
      : from.x < bodies.x - PLACEMENT_EPS ? 'left' : from.x > bodies.x + bodies.width + PLACEMENT_EPS ? 'right' : undefined;
    return side === undefined ? undefined : { group: id, side, title: bandHeldBy(model, id)?.side === side };
  }
  return undefined;
}

/** The box of a group's node bodies. */
export function bodiesOf(model: LayoutModel, nodes: readonly string[]): Rect {
  const boxes = nodes.map(id => model.nodes[id]!.bounds!);
  const x = Math.min(...boxes.map(box => box.x)), y = Math.min(...boxes.map(box => box.y));
  return { x, y, width: Math.max(...boxes.map(box => box.x + box.width)) - x, height: Math.max(...boxes.map(box => box.y + box.height)) - y };
}

/** How far a point stands beyond the bodies on one edge: the reach a run takes out of the room across it. */
export function reachBeyond(bodies: Rect, side: Side, at: Point): number {
  return side === 'top' ? bodies.y - at.y : side === 'bottom' ? at.y - (bodies.y + bodies.height)
    : side === 'left' ? bodies.x - at.x : at.x - (bodies.x + bodies.width);
}

/**
 * The interior counterpart of `trackRoomNeed`: room for two opposing overlay exits between
 * neighbours on a wrapped line. Placement reserves both pill clearances and one track pitch.
 * The 7f separator can then move the tracks inside that gap, without making a late cut.
 */
export function trackRoomBetween(model: LayoutModel, left: string, rightNode: string): number {
  const edges = [left, rightNode] as const;
  const strokes = new Map<string, number>();
  for (const link of model.links) {
    if (link.layer !== 'overlay' || link.meshBus !== undefined || !link.attachments) continue;
    for (const ref of [link.attachments.from, link.attachments.to]) if (edges.includes(ref.node)) {
      const key = portId(ref);
      strokes.set(key, Math.max(strokes.get(key) ?? 0, linkStrokeWidth(link)));
    }
  }
  const ends = edges.map((id, at) => model.nodes[id]!.ports.flatMap(port => {
    const stroke = strokes.get(portId(port.ref));
    if (stroke === undefined || !port.anchor || port.side !== (at === 0 ? 'right' : 'left')) return [];
    const pill = port.pill?.bounds;
    const reach = pill === undefined ? 0 : at === 0 ? right(pill) - port.anchor.x : port.anchor.x - pill.x;
    return [{ stroke, reach }];
  }));
  return Math.max(0, ...ends[0]!.flatMap(a => ends[1]!.map(b => a.reach + b.reach
    + overlayPortClearance(a.stroke) + overlayPortClearance(b.stroke) + overlayTrackPitch(a.stroke, b.stroke))));
}

/**
 * The room between two units of a wrapped row for each overlay link that leaves the right face of an earlier unit (in `order`) for the
 * left face of a later unit: both pill reaches, both port clearances and one track pitch to the widest member overlay stroke. Entry
 * [i][j] is 0 when no such link joins units i and j. Each run then has a span of one pitch or more between its two cleared ends. Two
 * runs whose spans overlap can thus stand one pitch apart, so every pair of member runs that can share the gap has room to separate.
 * A pair on one line with a unit between them is left out: a body stands in that gap. So is a pair of one period: its units stand on
 * different lines and are not ordered left to right. A row with one member overlay link reserves nothing: a run shares a track only
 * with another run. This room is for member links only. The wrap writer refuses an approach
 * beyond a feeding bar (`overlaysBeyondBars`, Section 5 of row-wrap.md).
 */
export function memberTrackRooms(model: LayoutModel, units: readonly string[][], lines: number, boxes: readonly Rect[]): number[][] {
  const at = new Map(units.flatMap((unit, index) => unit.map(id => [id, index] as const)));
  const rooms = units.map(() => units.map(() => 0));
  const links = model.links.filter(link => {
    if (link.layer !== 'overlay' || link.meshBus !== undefined || !link.attachments) return false;
    const a = at.get(link.attachments.from.node), b = at.get(link.attachments.to.node);
    return a !== undefined && b !== undefined && (a !== b || link.attachments.from.node === link.attachments.to.node);
  });
  if (links.length < 2) return rooms;
  const widest = Math.max(...links.map(linkStrokeWidth));
  const reach = (port: LayoutPort, side: 'left' | 'right'): number => port.anchor === undefined || port.pill === undefined ? 0
    : side === 'right' ? right(port.pill.bounds) - port.anchor.x : port.anchor.x - port.pill.bounds.x;
  for (const link of links) {
    const ends = [link.attachments!.from, link.attachments!.to].map(ref => ({
      index: at.get(ref.node)!, port: model.nodes[ref.node]!.ports.find(port => portId(port.ref) === portId(ref)) }));
    const exit = ends.find(end => end.port?.side === 'right'), entry = ends.find(end => end.port?.side === 'left');
    if (exit === undefined || entry === undefined || exit.index >= entry.index) continue;
    if (Math.floor(exit.index / lines) === Math.floor(entry.index / lines)) continue;
    if ((entry.index - exit.index) % lines === 0 && entry.index - exit.index !== lines) continue;
    const stroke = linkStrokeWidth(link);
    const room = reach(exit.port!, 'right') + reach(entry.port!, 'left') + 2 * overlayPortClearance(stroke) + overlayTrackPitch(stroke, widest);
    const outside = right(boxes[exit.index]!) - right(model.nodes[exit.port!.ref.node]!.bounds!)
      + model.nodes[entry.port!.ref.node]!.bounds!.x - boxes[entry.index]!.x;
    rooms[exit.index]![entry.index] = Math.max(rooms[exit.index]![entry.index]!, room - outside);
  }
  return rooms;
}

/** One edge's room for a moved overlay track (`trackRoomNeed`): the group, the edge, the padding it needs from the bodies to the box edge. */
export interface TrackRoom { group: string; side: Side; padding: number }

/**
 * The room a run that track separation moved needs across it (architecture-2 ticket 23): the run the per-link rule derived (`base`) lies
 * in a plain group's padding (`paddingOf`) on an edge no title holds, and the moved run (`drawn`) stands further from the bodies; the
 * padding must reach it plus one track pitch to the border, or plus the label beyond it (`label`, from the run to the half border) when
 * the link shows one there. `grain` rounds the room up (7f's `LABEL_PADDING_GRAIN`). 7f grows the edge for it (`trackRoomPadding`),
 * and pushes a lane beyond the edge out with the room (`insertRoomAt`).
 */
export function trackRoomNeed(model: LayoutModel, base: readonly [Point, Point], drawn: readonly [Point, Point], stroke: number,
  label: number | undefined, grain: (room: number) => number = room => room): TrackRoom | undefined {
  const held = paddingOf(model, base[0], base[1]);
  if (held === undefined || held.title) return undefined;
  const bodies = bodiesOf(model, model.groups[held.group]!.nodes);
  const reach = reachBeyond(bodies, held.side, drawn[0]);
  if (reach <= reachBeyond(bodies, held.side, base[0]) + PLACEMENT_EPS) return undefined;
  const beyond = Math.max(overlayTrackPitch(stroke, DEFAULT_STROKE_WIDTHS.group), label ?? 0);
  return { group: held.group, side: held.side, padding: grain(reach + beyond) };
}

/** The room a label beside a track takes beyond it: half the stroke, the normal gap, the text and half the border's stroke (`acrossRunPadding`). */
export const trackLabelRoom = (stroke: number, labelHeight: number): number =>
  stroke / 2 + LINK_LABEL_GEOMETRY.normalGap + labelHeight + DEFAULT_STROKE_WIDTHS.group / 2;

/**
 * The label height an overlay link may show beside its tracks, or `undefined` when it has no label (a removed link, a stub, a bundle or
 * mesh-bus member shows none). The density suppression of stage 9 is not read: the room is kept for the label whether or not a dense
 * sheet hides it, so the separation and 7f need no stage-9 reading. 7f and the separation read it (R1).
 */
export function trackLabelHeight(model: LayoutModel, link: LayoutLink): number | undefined {
  const text = model.document.links[link.sourceIndex]?.label;
  if (!text || link.removed === true || link.technique === 'stub' || link.bundle || link.meshBus !== undefined || link.attachments === undefined) return undefined;
  return measureText(model.document.links[link.sourceIndex]!.label!, { fontSize: LINK_LABEL_GEOMETRY.fontSize, weight: LINK_LABEL_GEOMETRY.fontWeight }).height;
}
