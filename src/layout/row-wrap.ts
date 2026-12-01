import { EPS, boundingBox } from '../geometry/planar.js';
import { DEFAULT_STROKE_WIDTHS } from '../theme/geometry.js';
import type { Rect } from '../model/index.js';
import { GROUP_LABEL_GEOMETRY } from './title-room.js';

export type WrapPort = {
  readonly offset: number;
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
  readonly pills?: readonly { rect: Rect; stroke: number }[];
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

export type WrapPlanResult = (Fill & LinePlacements & { state: 'placed'; offsets: number[]; envelope: Rect }) | FacePitchRefusal;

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

type Face = {
  firstOffset: number;
  lastOffset: number;
  leftStrokeEdge: number;
  rightStrokeEdge: number;
  ports: readonly WrapPort[];
};
type Obstacle = { left: number; right: number; top: number; bottom: number; stroke: number; clearance: number };
type MeasuredUnit = {
  line: number;
  unit: WrapUnit;
  top: number;
  bottom: number;
  up: Face | undefined;
  down: Face | undefined;
  obstacles: readonly Obstacle[];
};

const VISIBLE_CLEARANCE = GROUP_LABEL_GEOMETRY.nodeClearance;
const END_CLEARANCE_STEP = 0.25;

function compareId(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0; }

function measureFace(ports: readonly WrapPort[], unit: number, side: 'top' | 'bottom'): Face | FacePitchRefusal | undefined {
  if (ports.length === 0) return undefined;
  // Physical order, then stroke and owner. Link id is the last tie-break (R3).
  const ordered = [...ports].sort((a, b) => a.offset - b.offset || a.stroke - b.stroke
    || compareId(a.node, b.node) || compareId(a.link, b.link));
  let leftStrokeEdge = Infinity, rightStrokeEdge = -Infinity;
  for (const [at, port] of ordered.entries()) {
    leftStrokeEdge = Math.min(leftStrokeEdge, port.offset - port.stroke / 2);
    rightStrokeEdge = Math.max(rightStrokeEdge, port.offset + port.stroke / 2);
    for (let next = at + 1; next < ordered.length; next++) {
      const peer = ordered[next]!;
      const pitch = peer.offset - port.offset;
      const requiredPitch = VISIBLE_CLEARANCE + (port.stroke + peer.stroke) / 2;
      if (pitch < requiredPitch - EPS) return { state: 'refused', reason: 'face-pitch', unit, side, ports: [port, peer], pitch, requiredPitch };
    }
  }
  return { firstOffset: ordered[0]!.offset, lastOffset: ordered.at(-1)!.offset, leftStrokeEdge, rightStrokeEdge, ports: ordered };
}

/** Least offset that clears every pair of stems between these two faces. */
function stemRoom(earlier: Face | undefined, later: Face | undefined): number {
  if (earlier === undefined || later === undefined) return -Infinity;
  return earlier.rightStrokeEdge - later.leftStrokeEdge + VISIBLE_CLEARANCE;
}

/** Horizontal clearance for two finite y ranges. Round the projection of a diagonal gap up to a quarter pixel. */
function horizontalRoom(verticalGap: number, clearance: number): number {
  if (verticalGap >= clearance) return -Infinity;
  if (verticalGap <= 0) return clearance;
  const projected = Math.sqrt((clearance - verticalGap) * (clearance + verticalGap));
  return Math.ceil(projected / END_CLEARANCE_STEP) * END_CLEARANCE_STEP;
}

function opposingStemRoom(earlier: Face | undefined, later: Face | undefined, verticalGap: number): number {
  if (earlier === undefined || later === undefined) return -Infinity;
  if (verticalGap <= 0) return stemRoom(earlier, later);
  let room = -Infinity;
  for (const a of earlier.ports) for (const b of later.ports) {
    const horizontal = horizontalRoom(verticalGap, VISIBLE_CLEARANCE + (a.stroke + b.stroke) / 2);
    room = Math.max(room, a.offset - b.offset + horizontal);
  }
  return room;
}

function obstaclesOf(unit: WrapUnit, top: number): Obstacle[] {
  return [
    { left: 0, right: unit.width, top, bottom: top + unit.height,
      stroke: unit.bodyStroke ?? DEFAULT_STROKE_WIDTHS.node, clearance: VISIBLE_CLEARANCE },
    ...(unit.pills ?? []).map(({ rect, stroke }) => ({
      left: rect.x, right: rect.x + rect.width, top: top + rect.y, bottom: top + rect.y + rect.height,
      stroke, clearance: 0,
    })),
  ];
}

/** Extra room for stems by a same-line obstacle or an obstacle behind the anchor. */
function stemObstacleRoom(source: MeasuredUnit, target: MeasuredUnit, sourceIsEarlier: boolean): number {
  // The passing hull already covers stems that pass a unit on another line.
  const up = source.line <= target.line ? source.up : undefined;
  const down = source.line >= target.line ? source.down : undefined;
  let room = -Infinity;
  for (const obstacle of target.obstacles) {
    for (const [face, verticalGap] of [[up, obstacle.top - source.top],
      [down, source.bottom - obstacle.bottom]] as const) {
      if (face === undefined) continue;
      for (const port of face.ports) {
        const horizontal = horizontalRoom(verticalGap, obstacle.clearance + (port.stroke + obstacle.stroke) / 2);
        const offset = sourceIsEarlier ? port.offset - obstacle.left : obstacle.right - port.offset;
        room = Math.max(room, offset + horizontal);
      }
    }
  }
  return room;
}

/** Least value of left(later) - left(earlier), from the pair rules in Section 3.5. */
function pairRoom(earlier: MeasuredUnit, later: MeasuredUnit, samePeriod: boolean, nodeGap: number, rowGap: number): number {
  const finite = Math.max(
    stemRoom(earlier.up, later.up), stemRoom(earlier.down, later.down),
    opposingStemRoom(earlier.up, later.down, later.bottom - earlier.top),
    opposingStemRoom(earlier.down, later.up, earlier.bottom - later.top),
    stemObstacleRoom(earlier, later, true), stemObstacleRoom(later, earlier, false),
  );
  if (earlier.line === later.line) return Math.max(earlier.unit.width + rowGap, finite);

  const laterIsLower = later.line > earlier.line;
  const pastEarlier = laterIsLower ? later.up : later.down;
  const pastLater = laterIsLower ? earlier.down : earlier.up;
  const crossesAStem = pastEarlier !== undefined || pastLater !== undefined;
  const column = samePeriod ? 0 : crossesAStem ? -Infinity : earlier.unit.width + nodeGap;
  return Math.max(column, finite,
    pastEarlier === undefined ? -Infinity : earlier.unit.hi - pastEarlier.firstOffset,
    pastLater === undefined ? -Infinity : pastLater.lastOffset - later.unit.lo);
}

/** Plan a row of two or more lines from its measured boxes, faces and gaps. */
export function wrapPlan(input: WrapPlanInput): WrapPlanResult {
  const { units, nodeGaps, rowGaps } = input;
  const fill = wrapFill(units.length, input.lines);
  const { lineCount, positions } = fill;
  if (!Number.isInteger(lineCount) || lineCount < 2) throw new RangeError('wrapPlan needs at least two filled lines');
  const maxNodeGap = nodeGaps.reduce((max, gaps, at) => {
    for (let later = at + 1; later < units.length; later++) max = Math.max(max, gaps[later]!);
    return max;
  }, 0);
  const placements = wrapLinesY(units, fill, maxNodeGap);
  const measured: MeasuredUnit[] = [];
  for (const [at, unit] of units.entries()) {
    const up = measureFace(unit.up, at, 'top');
    if (up !== undefined && 'reason' in up) return up;
    const down = measureFace(unit.down, at, 'bottom');
    if (down !== undefined && 'reason' in down) return down;
    const top = placements.tops[at]!;
    measured.push({ line: positions[at]!.line, unit, top, bottom: top + unit.height, up, down, obstacles: obstaclesOf(unit, top) });
  }

  const room = (earlier: number, later: number, samePeriod: boolean): number => {
    const nodeGap = nodeGaps[earlier]![later]!;
    // Consecutive units on one line are one period apart.
    const rowGap = later - earlier === lineCount ? rowGaps[later]! : -Infinity;
    return pairRoom(measured[earlier]!, measured[later]!, samePeriod, nodeGap, rowGap);
  };
  const offsets: number[] = [];
  for (let first = 0; first < units.length; first += lineCount) {
    const end = Math.min(first + lineCount, units.length);
    // Keep these offsets relative to the period until every unit in it has an offset.
    for (let later = first; later < end; later++) {
      let offset = 0;
      for (let earlier = first; earlier < later; earlier++) {
        offset = Math.max(offset, offsets[earlier]! + room(earlier, later, true));
      }
      offsets.push(offset);
    }

    let origin = 0;
    for (let later = first; later < end; later++) {
      for (let earlier = 0; earlier < first; earlier++) {
        origin = Math.max(origin, offsets[earlier]! + room(earlier, later, false) - offsets[later]!);
      }
    }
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
