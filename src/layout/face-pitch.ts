import { portPitch } from '../geometry/index.js';
import { belowClearance, nextUp, visibleClearance } from '../geometry/planar.js';
import type { LayoutLink, LayoutModel, LayoutNode, LayoutPort, Side } from '../model/index.js';
import { effectiveLayer, endpoints } from '../score/model.js';
import { DEFAULT_STROKE_WIDTHS, PARALLEL_LINK_CLEARANCE } from '../theme/geometry.js';
import { portSideCapacity } from './port-insets.js';
import { portKey, SIDE_TIE_ORDER } from './sides-one.js';
import { duoFaces } from './read/duo.js';

const resolvedStroke = (link: LayoutLink): number => link.strokeWidth ?? DEFAULT_STROKE_WIDTHS.path;
const halfStrokes = (one: number, two: number): number => (one + two) / 2;
// G6's tolerance is for installed seats. Do not spend it on a nominal pitch.
const short = (distance: number, half: number): boolean => visibleClearance(distance, half) < PARALLEL_LINK_CLEARANCE;

/** The scalar floor two distinct routed ports can supply to their face. */
export function routedPairFloor(one: number, two: number): number | undefined {
  const half = halfStrokes(one, two);
  if (!short(portPitch([]), half)) return undefined;
  const sum = PARALLEL_LINK_CLEARANCE + half;
  // Recover the full nominal clearance if the sum rounded down.
  return short(sum, half) ? nextUp(sum) : sum;
}

/** Match resolved ends by port identity. Path geometry and route removal do not change the reservation. */
export function routedPortStrokes(model: LayoutModel): ReadonlyMap<string, number> {
  const strokes = new Map<string, number>();
  for (const link of model.links) {
    if (effectiveLayer(link) !== 'routed') continue;
    const { from, to } = endpoints(link), width = resolvedStroke(link);
    for (const ref of [from, to]) {
      const key = portKey(ref);
      strokes.set(key, Math.max(strokes.get(key) ?? 0, width));
    }
  }
  return strokes;
}

/**
 * Reserve the full visible clearance before the skeleton for known sides and again before stage 5
 * seats the final sides. The two widest distinct ports bound the need in any seat order.
 */
export function* routedFaceFloors(model: LayoutModel, indexed?: ReadonlyMap<string, number>):
Generator<{ node: LayoutNode; side: Side; floor: number; count: number }> {
  const base = portPitch([]);
  if (!model.links.some(link => effectiveLayer(link) === 'routed' && short(base, resolvedStroke(link)))) return;

  const strokes = indexed ?? routedPortStrokes(model);
  const facing = duoFaces(model);
  for (const node of Object.values(model.nodes)) {
    for (const side of SIDE_TIE_ORDER) {
      // The duo face reserves stroke clearance by pair, without raising its end insets.
      if (facing.get(node.id) === side) continue;
      let widest: number | undefined, second: number | undefined, count = 0;
      for (const port of node.ports) {
        if ((port.side ?? port.sizingSide) === side) count++;
        if (port.side !== side) continue;
        const width = strokes.get(portKey(port.ref));
        if (width === undefined) continue;
        if (widest === undefined || width >= widest) { second = widest; widest = width; }
        else if (second === undefined || width > second) second = width;
      }
      if (widest === undefined || second === undefined) continue;
      const floor = routedPairFloor(widest, second);
      if (floor !== undefined) yield { node, side, floor, count };
    }
  }
}

export function reserveRoutedFacePitches(model: LayoutModel, indexed?: ReadonlyMap<string, number>): void {
  for (const { node, side, floor, count } of routedFaceFloors(model, indexed)) {
    const pitch = Math.max(node.sidePitch?.[side] ?? 0, floor);
    if (!Number.isFinite(pitch) || !Number.isFinite(portSideCapacity(node, side, count, pitch))) {
      throw new Error(`Routed stroke pitch exceeds finite capacity on ${node.id}.${side}`);
    }
    (node.sidePitch ??= {})[side] = pitch;
  }
}

/** Compare installed centre lines with G6's subtraction and tolerance, in seat order. */
export function routedFaceClears(ports: readonly LayoutPort[], side: Side, strokes: ReadonlyMap<string, number>): boolean {
  const axis = side === 'top' || side === 'bottom' ? 'x' : 'y';
  let prior: number | undefined, previousCoordinate = 0;
  for (const port of ports) {
    const width = strokes.get(portKey(port.ref));
    if (width === undefined) continue;
    const coordinate = port.anchor![axis];
    if (prior !== undefined && belowClearance(visibleClearance(coordinate - previousCoordinate, halfStrokes(width, prior)),
      PARALLEL_LINK_CLEARANCE)) return false;
    prior = width;
    previousCoordinate = coordinate;
  }
  return true;
}
