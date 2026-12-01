import { EPS, boundingBox } from '../geometry/planar.js';
import { DEFAULT_STROKE_WIDTHS } from '../theme/geometry.js';
import type { Rect } from '../model/index.js';
import { GROUP_LABEL_GEOMETRY } from './title-room.js';

export type WrapPort = {
  readonly offset: number;
  readonly y?: number;
  readonly stroke: number;
  readonly node: string;
  readonly link: string;
};

type WrapUnitY = {
  readonly height: number;
  readonly baselineTop: number;
  readonly topReach: number;
  readonly bottomReach: number;
};

export type WrapUnit = WrapUnitY & {
  readonly width: number;
  readonly lo: number;
  readonly hi: number;
  readonly up: readonly WrapPort[];
  readonly down: readonly WrapPort[];
  readonly bodyStroke?: number;
  /** Routed pills in unit coordinates. A tagged overlay pill takes no clearance. */
  readonly pills?: readonly { rect: Rect; stroke: number; layer?: 'routed' | 'overlay' }[];
};

export type WrapPlanInput = {
  readonly units: readonly WrapUnit[];
  readonly lines: number;
  /** Entry [i][j] for i < j, in the measured row order. */
  readonly nodeGaps: readonly (readonly number[])[];
  /** Entry j is the gap before unit j on its line. The first period has no entries to read. */
  readonly rowGaps: readonly number[];
};

type Fill = { lineCount: number; positions: { line: number; period: number }[] };
type LinePlacements = { translations: number[]; tops: number[] };
type FacePitchRefusal = {
  state: 'refused';
  reason: 'face-pitch';
  unit: number;
  side: 'top' | 'bottom';
  ports: readonly [WrapPort, WrapPort];
  pitch: number;
  requiredPitch: number;
};

type StemPairRefusal = {
  state: 'refused';
  reason: 'stem-pair';
  unit: number;
  faces: readonly [Side, Side];
  ports: readonly [WrapPort, WrapPort];
  distance: number;
  requiredDistance: number;
};

export type WrapPlanResult = (Fill & LinePlacements & { state: 'placed'; offsets: number[]; envelope: Rect }) | FacePitchRefusal | StemPairRefusal;

/** Give each unit its one-based line and period in row order. */
export function wrapFill(unitCount: number, requestedLines: number): Fill {
  const lineCount = Math.min(unitCount, requestedLines);
  const positions = Array.from({ length: unitCount }, (_, at) => ({
    line: (at % lineCount) + 1,
    period: Math.floor(at / lineCount) + 1,
  }));
  return { lineCount, positions };
}

/** Place the union of each line's boxes below the preceding line. All tops are relative to the row origin. */
export function wrapLinesY(units: readonly WrapUnitY[], fill: Fill, maxNodeGap: number): LinePlacements {
  const lines = Array.from({ length: fill.lineCount }, () => ({
    top: Infinity, bottom: -Infinity, topReach: 0, bottomReach: 0,
  }));
  for (const [at, unit] of units.entries()) {
    const line = lines[fill.positions[at]!.line - 1]!;
    line.top = Math.min(line.top, unit.baselineTop);
    line.bottom = Math.max(line.bottom, unit.baselineTop + unit.height);
    line.topReach = Math.max(line.topReach, unit.topReach);
    line.bottomReach = Math.max(line.bottomReach, unit.bottomReach);
  }
  const translations: number[] = [];
  for (const [at, line] of lines.entries()) {
    const previous = lines[at - 1];
    translations.push(previous === undefined ? 0
      : translations[at - 1]! + previous.bottom + maxNodeGap + previous.bottomReach + line.topReach - line.top);
  }
  const tops = units.map((unit, at) => translations[fill.positions[at]!.line - 1]! + unit.baselineTop);
  return { translations, tops };
}

type Side = 'top' | 'bottom';
type Span = { low: number; high: number };
type Footprint = { x: Span; y: Span; stroke: number };
type Stem = Footprint & { kind: 'stem'; port: WrapPort; face: Side };
type Obstacle = Footprint & { kind: 'body' | 'pill' };
type Primitive = Stem | Obstacle;
type Clearance = { start: number; vertical: number; required: number };
type MoveConstraint = { earlier: number; later: number; lowerBound: number; clearances: Clearance[] };
type MeasuredUnit = { line: number; unit: WrapUnit; primitives: Primitive[] };

const VISIBLE_CLEARANCE = GROUP_LABEL_GEOMETRY.nodeClearance;
const END_CLEARANCE_STEP = 0.25;

function compareId(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0; }

function stemOf(port: WrapPort, face: Side, anchor: number, rowEdge: number): Stem {
  return {
    kind: 'stem', port, face, stroke: port.stroke,
    x: { low: port.offset, high: port.offset },
    y: { low: Math.min(anchor, rowEdge), high: Math.max(anchor, rowEdge) },
  };
}

function stemsOf(unit: WrapUnit, top: number, rowTop: number, rowBottom: number): Stem[] {
  // The face supplies y for a single node. A composite supplies each member's local anchor y.
  const stems = [
    ...unit.up.map(port => stemOf(port, 'top', top + (port.y ?? 0), rowTop)),
    ...unit.down.map(port => stemOf(port, 'bottom', top + (port.y ?? unit.height), rowBottom)),
  ];
  // Link id is the last tie-break (R3).
  return stems.sort((a, b) => compareId(b.face, a.face) || a.port.offset - b.port.offset
    || (a.port.y ?? 0) - (b.port.y ?? 0) || a.stroke - b.stroke
    || compareId(a.port.node, b.port.node) || compareId(a.port.link, b.port.link));
}

function obstaclesOf(unit: WrapUnit, top: number): Obstacle[] {
  const body: Obstacle = {
    kind: 'body', x: { low: 0, high: unit.width }, y: { low: top, high: top + unit.height },
    stroke: unit.bodyStroke ?? DEFAULT_STROKE_WIDTHS.node,
  };
  return [body, ...(unit.pills ?? []).filter(pill => pill.layer !== 'overlay').map(({ rect, stroke }): Obstacle => ({
    kind: 'pill', x: { low: rect.x, high: rect.x + rect.width },
    y: { low: top + rect.y, high: top + rect.y + rect.height }, stroke,
  }))];
}

/** Axis gaps between a vertical segment and another segment or rectangle give their Euclidean distance. */
function clearanceBetween(earlier: Primitive, later: Primitive): Clearance {
  return {
    start: earlier.x.high - later.x.low,
    vertical: Math.max(0, earlier.y.low - later.y.high, later.y.low - earlier.y.high),
    required: (earlier.kind === 'pill' || later.kind === 'pill' ? 0 : VISIBLE_CLEARANCE)
      + (earlier.stroke + later.stroke) / 2,
  };
}

function clears(horizontal: number, pair: Clearance): boolean {
  return Math.hypot(horizontal, pair.vertical) >= pair.required - EPS;
}

function intrinsicRefusal(unit: number, stems: readonly Stem[]): FacePitchRefusal | StemPairRefusal | undefined {
  for (const [at, earlier] of stems.entries()) for (let next = at + 1; next < stems.length; next++) {
    const later = stems[next]!;
    const pair = clearanceBetween(earlier, later);
    const horizontal = Math.abs(pair.start);
    if (clears(horizontal, pair)) continue;
    const ports = [earlier.port, later.port] as const;
    if (earlier.face === later.face) return {
      state: 'refused', reason: 'face-pitch', unit, side: earlier.face,
      ports, pitch: horizontal, requiredPitch: pair.required,
    };
    return {
      state: 'refused', reason: 'stem-pair', unit, faces: [earlier.face, later.face],
      ports, distance: Math.hypot(horizontal, pair.vertical), requiredDistance: pair.required,
    };
  }
  return undefined;
}

/** Find the first horizontal grid allowance that satisfies the same distance test as placement. */
function horizontalRoom(pair: Clearance): number {
  if (clears(0, pair)) return -Infinity;
  if (pair.vertical === 0) return pair.required;
  const projected = Math.sqrt((pair.required - pair.vertical) * (pair.required + pair.vertical));
  const lower = Math.floor(projected / END_CLEARANCE_STEP) * END_CLEARANCE_STEP;
  return clears(lower, pair) ? lower : lower + END_CLEARANCE_STEP;
}

function columnRoom(earlier: MeasuredUnit, later: MeasuredUnit, samePeriod: boolean, nodeGap: number, rowGap: number): number {
  if (earlier.line === later.line) return earlier.unit.width + rowGap;
  const laterIsLower = later.line > earlier.line;
  const pastEarlier = laterIsLower ? later.unit.up : later.unit.down;
  const pastLater = laterIsLower ? earlier.unit.down : earlier.unit.up;
  let room = samePeriod ? 0 : -Infinity;
  if (pastEarlier.length === 0 && pastLater.length === 0) {
    return samePeriod ? 0 : earlier.unit.width + nodeGap;
  }
  for (const port of pastEarlier) room = Math.max(room, earlier.unit.hi - port.offset);
  for (const port of pastLater) room = Math.max(room, port.offset - later.unit.lo);
  return room;
}

function moveConstraint(earlier: number, later: number, measured: readonly MeasuredUnit[], input: WrapPlanInput,
  lineCount: number, samePeriod: boolean): MoveConstraint {
  const a = measured[earlier]!, b = measured[later]!;
  const rowGap = later - earlier === lineCount ? input.rowGaps[later]! : -Infinity;
  let lowerBound = columnRoom(a, b, samePeriod, input.nodeGaps[earlier]![later]!, rowGap);
  const clearances: Clearance[] = [];
  // This is the complete cross-unit list: all pairs of primitives with at least one stem.
  // All stem pairs in one unit were checked before the sweep, since a move cannot change them.
  for (const first of a.primitives) for (const second of b.primitives) {
    if (first.kind !== 'stem' && second.kind !== 'stem') continue;
    const pair = clearanceBetween(first, second);
    const room = horizontalRoom(pair);
    if (room === -Infinity) continue; // The pair is feasible for every x.
    clearances.push(pair);
    lowerBound = Math.max(lowerBound, pair.start + room);
  }
  return { earlier, later, lowerBound, clearances };
}

function leastMove(pairs: readonly MoveConstraint[], offsets: readonly number[]): number {
  let shift = 0;
  for (const { earlier, later, lowerBound } of pairs) {
    shift = Math.max(shift, offsets[earlier]! + lowerBound - offsets[later]!);
  }
  // Check every pair affected by this candidate. Within a translated period, relative positions keep their prior proof.
  for (const { earlier, later, clearances } of pairs) for (const pair of clearances) {
    const horizontal = (offsets[later]! + shift) - offsets[earlier]! - pair.start;
    if (horizontal < 0 || !clears(horizontal, pair)) throw new Error('row wrap move failed its finite clearance check');
  }
  return shift;
}

/** Plan a row of two or more lines from its measured boxes, faces and gaps. */
export function wrapPlan(input: WrapPlanInput): WrapPlanResult {
  const { units, nodeGaps } = input;
  const fill = wrapFill(units.length, input.lines);
  const { lineCount, positions } = fill;
  if (!Number.isInteger(lineCount) || lineCount < 2) throw new RangeError('wrapPlan needs at least two filled lines');
  const maxNodeGap = nodeGaps.reduce((max, gaps, at) => {
    for (let later = at + 1; later < units.length; later++) max = Math.max(max, gaps[later]!);
    return max;
  }, 0);
  const placements = wrapLinesY(units, fill, maxNodeGap);
  // Extending the row edges past its contents does not change any pair distance.
  let rowTop = Infinity, rowBottom = -Infinity;
  for (const [at, unit] of units.entries()) {
    const top = placements.tops[at]!;
    rowTop = Math.min(rowTop, top - unit.topReach);
    rowBottom = Math.max(rowBottom, top + unit.height + unit.bottomReach);
  }
  const measured: MeasuredUnit[] = [];
  for (const [at, unit] of units.entries()) {
    const top = placements.tops[at]!;
    const stems = stemsOf(unit, top, rowTop, rowBottom);
    const refusal = intrinsicRefusal(at, stems);
    if (refusal !== undefined) return refusal;
    measured.push({ line: positions[at]!.line, unit, primitives: [...stems, ...obstaclesOf(unit, top)] });
  }

  const offsets = units.map(() => 0);
  for (let first = 0; first < units.length; first += lineCount) {
    const end = Math.min(first + lineCount, units.length);
    const outside: MoveConstraint[] = [];
    // First place each unit relative to the period. Then move the whole period.
    for (let later = first; later < end; later++) {
      const inside: MoveConstraint[] = [];
      for (let earlier = first; earlier < later; earlier++) {
        inside.push(moveConstraint(earlier, later, measured, input, lineCount, true));
      }
      offsets[later] = leastMove(inside, offsets);
      for (let earlier = 0; earlier < first; earlier++) {
        outside.push(moveConstraint(earlier, later, measured, input, lineCount, false));
      }
    }
    const origin = leastMove(outside, offsets);
    for (let at = first; at < end; at++) offsets[at] = offsets[at]! + origin;
  }

  const envelope = boundingBox(units.map(({ width, height }, at) => ({
    x: offsets[at]!, y: placements.tops[at]!, width, height,
  })))!;
  return { state: 'placed', ...fill, ...placements, offsets, envelope };
}

type Box = { width: number; height: number };

/** Read the group box at index L for L lines. Index 0 is unused. */
export function chooseLines(boxes: readonly [undefined, Box, ...Box[]], allowance: number): number {
  for (let lines = 1; lines < boxes.length; lines++) {
    if (boxes[lines]!.width <= allowance) return lines;
  }
  for (let lines = 1; lines < boxes.length - 1; lines++) {
    const one = boxes[lines]!, next = boxes[lines + 1]!;
    if (one.width - next.width <= next.height - one.height) return lines;
  }
  return boxes.length - 1;
}
