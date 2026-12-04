import { attemptCounters } from './attempt-counters.js';
import { belowClearance, boundingBox, nextUp, segmentDistance, segmentRectDistance, visibleClearance } from '../geometry/planar.js';
import { DEFAULT_STROKE_WIDTHS, PARALLEL_LINK_CLEARANCE } from '../theme/geometry.js';
import type { PathSegment, Point, Rect } from '../model/index.js';
import { GROUP_LABEL_GEOMETRY } from './title-room.js';

export type WrapPort = {
  readonly offset: number;
  readonly y?: number;
  readonly stroke: number;
  readonly node: string;
  readonly link: string;
  readonly id?: string;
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
  readonly pills?: readonly { rect: Rect; stroke: number; layer?: 'routed' | 'overlay'; port?: string }[];
  /** Body and pill boxes inside a duo hull. The hull itself only blocks other units. */
  readonly members?: readonly (MemberObstacle & { rect: Rect; stroke: number })[];
};

export type WrapPlanInput = {
  readonly units: readonly WrapUnit[];
  readonly lines: number;
  /** Entry [i][j] for i < j, in the measured row order. */
  readonly nodeGaps: readonly (readonly number[])[];
  /** Entry j is the gap before unit j on its line. The first period has no entries to read. */
  readonly rowGaps: readonly number[];
  /**
   * Entry [i][j] for i < j: the least room from the right edge of unit i to the left edge of unit j that the overlay runs between
   * them need (`memberTrackRooms`), or 0. A positive entry also puts unit j right of unit i when the two share a period.
   */
  readonly trackRooms?: readonly (readonly number[])[];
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

type StemBlockedRefusal = {
  state: 'refused';
  reason: 'stem-blocked';
  unit: number;
  blocker: number;
  port: WrapPort;
  distance: number;
  requiredDistance: number;
  member?: MemberObstacle;
  pill?: string;
};

type WrapAttempt = { xs: number[]; ys: number[] };
export type WrapPlanRefusal = (FacePitchRefusal | StemPairRefusal | StemBlockedRefusal) & {
  /** The installed prefix and the locally seated period whose last origin refused. */
  attempt?: WrapAttempt;
};
type WrapCandidate = Fill & LinePlacements & { offsets: number[]; envelope: Rect };
export type WrapPlanResult = (WrapCandidate & { state: 'placed' }) | (WrapPlanRefusal & (FacePitchRefusal | StemPairRefusal
  | (StemBlockedRefusal & { candidate: WrapCandidate })));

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
type Stem = Footprint & { kind: 'stem'; port: WrapPort; face: Side; segment: PathSegment };
type MemberObstacle = { kind: 'body' | 'pill'; node: string; id: string };
type Obstacle = Footprint & { kind: 'body' | 'pill'; rect: Rect; member?: MemberObstacle; port?: string };
type Primitive = Stem | Obstacle;
type Clearance = { minimum: number; halfStrokes: number };
type MoveConstraint = { earlier: number; later: number; lowerBound: number };
type MeasuredUnit = { line: number; unit: WrapUnit; primitives: Primitive[] };

const END_CLEARANCE_STEP = 0.25;
// Rounding inside a period can recur at the next origin. Try at most four further positions.
const MAX_ORIGIN_RETRIES = 4;

function compareId(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0; }

function stemOf(port: WrapPort, face: Side, anchor: number, rowEdge: number): Stem {
  return {
    kind: 'stem', port, face, stroke: port.stroke,
    x: { low: port.offset, high: port.offset },
    y: { low: Math.min(anchor, rowEdge), high: Math.max(anchor, rowEdge) },
    segment: { from: { x: port.offset, y: anchor }, to: { x: port.offset, y: rowEdge }, owner: { kind: 'link', id: port.link } },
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
    stroke: unit.bodyStroke ?? DEFAULT_STROKE_WIDTHS.node, rect: { x: 0, y: top, width: unit.width, height: unit.height },
  };
  const obstacle = (kind: Obstacle['kind'], rect: Rect, stroke: number, member?: MemberObstacle): Obstacle => ({
    kind, x: { low: rect.x, high: rect.x + rect.width }, y: { low: top + rect.y, high: top + rect.y + rect.height },
    stroke, rect: { ...rect, y: top + rect.y }, ...(member === undefined ? {} : { member }),
  });
  return [body, ...(unit.pills ?? []).filter(pill => pill.layer !== 'overlay').map(({ rect, stroke, port }) => ({
    ...obstacle('pill', rect, stroke), ...(port === undefined ? {} : { port }),
  })),
    ...(unit.members ?? []).map(({ kind, node, id, rect, stroke }) => obstacle(kind, rect, stroke, { kind, node, id }))];
}

/** All stem pairs and all stem-to-foreign-obstacle pairs, once each. */
function* primitivePairs(earlier: readonly Primitive[], later: readonly Primitive[]): Generator<[Primitive, Primitive]> {
  const same = earlier === later;
  for (const [at, first] of earlier.entries()) for (let next = same ? at + 1 : 0; next < later.length; next++) {
    const second = later[next]!;
    if (same ? first.kind === 'stem' && (second.kind === 'stem'
      || (second.member !== undefined && (second.kind === 'body' ? second.member.node !== first.port.node : second.member.id !== first.port.id)))
      : (first.kind === 'stem' || first.member === undefined) && (second.kind === 'stem' || second.member === undefined)
        && (first.kind === 'stem' || second.kind === 'stem')) {
      yield [first, second];
    }
  }
}

function clearanceBetween(earlier: Primitive, later: Primitive): Clearance {
  return {
    minimum: earlier.kind === 'pill' || later.kind === 'pill' ? 0
      : earlier.kind === 'stem' && later.kind === 'stem' ? PARALLEL_LINK_CLEARANCE : GROUP_LABEL_GEOMETRY.nodeClearance,
    halfStrokes: (earlier.stroke + later.stroke) / 2,
  };
}

/** Apply the G6 distance predicate to an installed pair or to its saved refusal witness. */
export function wrapClearanceHolds(distance: number, { minimum, halfStrokes }: Clearance): boolean {
  return distance >= 0 && !belowClearance(visibleClearance(distance, halfStrokes), minimum);
}

/** Opposite stems on one node point away from each other. Their nearest points are the anchors. */
export function oppositeStemClearance(top: Point, bottom: Point, topStroke: number, bottomStroke: number) {
  const distance = Math.hypot(top.x - bottom.x, top.y - bottom.y);
  const clearance = { minimum: PARALLEL_LINK_CLEARANCE, halfStrokes: (topStroke + bottomStroke) / 2 };
  return { distance, need: clearance.minimum + clearance.halfStrokes, clears: wrapClearanceHolds(distance, clearance) };
}

function pairRefusal(earlier: readonly Primitive[], later: readonly Primitive[], a: number, b: number): WrapPlanRefusal | undefined {
  for (const [first, second] of primitivePairs(earlier, later)) {
    const clearance = clearanceBetween(first, second);
    // Half the installed horizontal gap is a conservative lower bound. Measure pairs near the threshold.
    const horizontal = Math.max(first.x.low - second.x.high, second.x.low - first.x.high);
    if (wrapClearanceHolds(horizontal / 2, clearance)) continue;
    const requiredDistance = clearance.minimum + clearance.halfStrokes;
    if (first.kind === 'stem' && second.kind === 'stem') {
      const top = first.face === 'top' ? first : second, bottom = top === first ? second : first;
      const opposite = a === b && top.face !== bottom.face && top.port.node === bottom.port.node
        && top.segment.from.y <= bottom.segment.from.y;
      const local = opposite ? oppositeStemClearance(top.segment.from, bottom.segment.from, top.stroke, bottom.stroke) : undefined;
      const distance = local?.distance ?? segmentDistance(first.segment, second.segment);
      if (local?.clears ?? wrapClearanceHolds(distance, clearance)) continue;
      const ports = [first.port, second.port] as const;
      if (a === b && first.face === second.face) return {
        state: 'refused', reason: 'face-pitch', unit: a, side: first.face,
        ports, pitch: distance, requiredPitch: requiredDistance,
      };
      return {
        state: 'refused', reason: 'stem-pair', unit: a, faces: [first.face, second.face],
        ports, distance, requiredDistance,
      };
    }
    const stem = first.kind === 'stem' ? first : second;
    const obstacle = first.kind === 'stem' ? second : first;
    if (stem.kind !== 'stem' || obstacle.kind === 'stem') throw new Error('row wrap expected a stem and a foreign obstacle');
    const distance = segmentRectDistance(stem.segment, obstacle.rect);
    if (!wrapClearanceHolds(distance, clearance)) return {
      state: 'refused', reason: 'stem-blocked', unit: first.kind === 'stem' ? a : b,
      blocker: first.kind === 'stem' ? b : a, port: stem.port, distance, requiredDistance,
      ...(obstacle.member === undefined ? {} : { member: obstacle.member }),
      ...(obstacle.port === undefined ? {} : { pill: obstacle.port }),
    };
  }
  return undefined;
}

/** Find the first horizontal grid allowance that satisfies the same distance test as placement. */
function horizontalRoom(earlier: Primitive, later: Primitive): number {
  const clearance = clearanceBetween(earlier, later);
  const required = clearance.minimum + clearance.halfStrokes;
  const vertical = Math.max(0, earlier.y.low - later.y.high, later.y.low - earlier.y.high);
  if (wrapClearanceHolds(vertical, clearance)) return -Infinity;
  if (vertical === 0) return required;
  const projected = Math.sqrt(Math.max(0, (required - vertical) * (required + vertical)));
  const lower = Math.floor(projected / END_CLEARANCE_STEP) * END_CLEARANCE_STEP;
  return wrapClearanceHolds(Math.hypot(lower, vertical), clearance) ? lower : lower + END_CLEARANCE_STEP;
}

function columnRoom(earlier: MeasuredUnit, later: MeasuredUnit, samePeriod: boolean, nodeGap: number, rowGap: number, trackRoom = 0): number {
  const room = columnRoomWithoutTracks(earlier, later, samePeriod, nodeGap, rowGap);
  return trackRoom > 0 ? Math.max(room, earlier.unit.width + trackRoom) : room;
}

function columnRoomWithoutTracks(earlier: MeasuredUnit, later: MeasuredUnit, samePeriod: boolean, nodeGap: number, rowGap: number): number {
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

/** A rectangular row with no stems or pills has no internal period shift.
 * Each period after the first touches at least one of the bounds of its preceding periods.
 * Read the certificate without constructing or moving a period.
 */
export function plainWrapSeatsHold(widths: readonly number[], lines: number, xs: readonly number[],
  gap: (earlier: number, later: number) => number, same: (a: number, b: number) => boolean): boolean {
  // nodeGap is a constant plus the half stroke of each body. Split it at
  // member zero and keep the greatest bound from the preceding periods.
  const before = widths.map((_, at) => gap(at, 0) - gap(0, 0));
  const after = widths.map((_, at) => gap(0, at));
  let frontier = -Infinity;
  for (let first = 0; first < widths.length; first += lines) {
    const end = Math.min(first + lines, widths.length), x = xs[first]!;
    let reach = -Infinity;
    for (let later = first; later < end; later++) {
      if (!same(xs[later]!, x)) return false;
      reach = Math.max(reach, after[later]!);
    }
    if (!same(x, Math.max(0, frontier + reach))) return false;
    for (let at = first; at < end; at++) frontier = Math.max(frontier, x + widths[at]! + before[at]!);
  }
  return true;
}

function moveConstraint(earlier: number, later: number, measured: readonly MeasuredUnit[], input: WrapPlanInput,
  lineCount: number, samePeriod: boolean): MoveConstraint {
  const a = measured[earlier]!, b = measured[later]!;
  const rowGap = later - earlier === lineCount ? input.rowGaps[later]! : -Infinity;
  let lowerBound = columnRoom(a, b, samePeriod, input.nodeGaps[earlier]![later]!, rowGap, input.trackRooms?.[earlier]?.[later]);
  for (const [first, second] of primitivePairs(a.primitives, b.primitives)) {
    lowerBound = Math.max(lowerBound, first.x.high - second.x.low + horizontalRoom(first, second));
  }
  return { earlier, later, lowerBound };
}

function leastMove(pairs: readonly MoveConstraint[], offsets: readonly number[]): number {
  let shift = 0;
  for (const { earlier, later, lowerBound } of pairs) {
    shift = Math.max(shift, offsets[earlier]! + lowerBound - offsets[later]!);
  }
  return shift;
}

function translated(primitive: Primitive, left: number): Primitive {
  if (primitive.kind === 'stem') {
    const { segment } = primitive;
    const x = left + segment.from.x;
    return { ...primitive, x: { low: x, high: x }, segment: { ...segment, from: { ...segment.from, x }, to: { ...segment.to, x } } };
  }
  const rect = { ...primitive.rect, x: left + primitive.rect.x };
  return { ...primitive, x: { low: rect.x, high: rect.x + rect.width }, rect };
}

/** Which reader a unit pair test is counted for (Section 16): the plan, or the validator that reads the installed row. */
type PairReader = 'planPairs' | 'validatorPairs';

function installedRefusal(installed: readonly (readonly Primitive[])[], first: number, end: number, reader: PairReader,
  deferLocal = false): WrapPlanRefusal | undefined {
  // Every relevant pair includes a unit in the candidate period. Check it even when both primitives moved together.
  for (let later = first; later < end; later++) for (let earlier = 0; earlier <= later; earlier++) {
    attemptCounters.wrapCost[reader]++;
    if (deferLocal && earlier === later) continue;
    const refusal = pairRefusal(installed[earlier]!, installed[later]!, earlier, later);
    if (refusal !== undefined) return refusal;
  }
  return undefined;
}

/** Read the column and finite-stem rules on installed geometry without choosing new positions. */
export function installedWrapFault(input: WrapPlanInput, boxes: readonly Rect[], row: Rect): WrapPlanRefusal | { reason: 'spacing'; earlier: number; later: number } | undefined {
  const { units, lines, nodeGaps, rowGaps, trackRooms } = input;
  const { positions } = wrapFill(units.length, lines);
  const measured = units.map((unit, at) => ({ line: positions[at]!.line, unit, primitives: [
    ...stemsOf(unit, boxes[at]!.y, row.y, row.y + row.height), ...obstaclesOf(unit, boxes[at]!.y),
  ] }));
  for (const [later, b] of measured.entries()) for (let earlier = 0; earlier < later; earlier++) {
    const samePeriod = positions[earlier]!.period === positions[later]!.period;
    const a = measured[earlier]!;
    if (a.line === b.line && later - earlier !== lines) continue;
    attemptCounters.wrapCost.validatorPairs++;
    const room = columnRoom(a, b, samePeriod, nodeGaps[earlier]![later]!, rowGaps[later]!, trackRooms?.[earlier]?.[later]);
    if (belowClearance(boxes[later]!.x - boxes[earlier]!.x, room)) return { reason: 'spacing', earlier, later };
  }
  return installedRefusal(measured.map(({ primitives }, at) => primitives.map(primitive => translated(primitive, boxes[at]!.x))), 0, boxes.length, 'validatorPairs');
}

/** Plan a row of two or more lines from its measured boxes, faces and gaps. */
function measurePlan(input: WrapPlanInput, deferUnitFaults: boolean) {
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
  let blocked: StemBlockedRefusal | undefined;
  const measured: MeasuredUnit[] = [];
  for (const [at, unit] of units.entries()) {
    const top = placements.tops[at]!;
    const stems = stemsOf(unit, top, rowTop, rowBottom);
    const primitives = [...stems, ...obstaclesOf(unit, top)];
    // A rigid duo cannot clear its own stems by translating. The freeze tests the installed seat.
    const refusal = deferUnitFaults ? undefined : pairRefusal(primitives, primitives, at, at);
    if (refusal?.reason === 'stem-blocked') blocked ??= refusal;
    else if (refusal !== undefined) return { refusal };
    measured.push({ line: positions[at]!.line, unit, primitives });
  }
  return { fill, placements, measured, blocked };
}

/** Check the tight bounds of an existing plan. This reader does not choose seats. */
function readPlanSeats(input: WrapPlanInput, xs: readonly number[], ys: readonly number[],
  same: (a: number, b: number) => boolean, failed: boolean, deferUnitFaults: boolean): true | WrapPlanRefusal | undefined {
  const { units } = input, read = measurePlan(input, deferUnitFaults);
  if ('refusal' in read) return failed && !xs.length && !ys.length ? read.refusal : undefined;
  if (read.blocked !== undefined) return failed && !xs.length && !ys.length ? read.blocked : undefined;
  const { fill: { lineCount }, placements, measured } = read;
  if (!xs.length || xs.length > units.length || (!failed && xs.length !== units.length)
    || xs.length !== ys.length || ys.some((y, at) => !same(y, placements.tops[at]!))) return undefined;
  const installed: Primitive[][] = [];
  for (let first = 0; first < xs.length; first += lineCount) {
    const end = Math.min(first + lineCount, units.length), origin = xs[first]!;
    if (end > xs.length) return undefined;
    let lower = 0;
    for (let later = first; later < end; later++) {
      const local = xs[later]! - origin;
      let inner = 0;
      for (let earlier = first; earlier < later; earlier++) {
        inner = Math.max(inner, xs[earlier]! - origin + moveConstraint(earlier, later, measured, input, lineCount, true).lowerBound);
      }
      if (!same(local, inner)) return undefined;
      for (let earlier = 0; earlier < first; earlier++) {
        lower = Math.max(lower, xs[earlier]! + moveConstraint(earlier, later, measured, input, lineCount, false).lowerBound - local);
      }
    }
    // At an exact rounding edge the writer can advance only past a rejected origin.
    for (let retry = 0; ; retry++) {
      for (let at = first; at < end; at++) {
        installed[at] = measured[at]!.primitives.map(primitive => translated(primitive, xs[at]! - origin + lower));
      }
      const refusal = installedRefusal(installed, first, end, 'validatorPairs', deferUnitFaults);
      if (refusal === undefined) {
        if (!same(origin, lower)) return undefined;
        break;
      }
      if (retry === MAX_ORIGIN_RETRIES) return failed && end === xs.length && same(origin, lower) ? refusal : undefined;
      lower = nextUp(lower + END_CLEARANCE_STEP);
    }
  }
  return failed ? undefined : true;
}

export function wrapPlanSeatsHold(input: WrapPlanInput, xs: readonly number[], ys: readonly number[],
  same: (a: number, b: number) => boolean, deferUnitFaults = false): boolean {
  return readPlanSeats(input, xs, ys, same, false, deferUnitFaults) === true;
}

/** Read the claimed rejected origin using the same clearance test as the writer. */
export function wrapPlanFailure(input: WrapPlanInput, attempt: WrapPlanRefusal['attempt'],
  same: (a: number, b: number) => boolean, deferUnitFaults = false): WrapPlanRefusal | undefined {
  if (attempt !== undefined && (!Array.isArray(attempt.xs) || !Array.isArray(attempt.ys)
    || ![...attempt.xs, ...attempt.ys].every(Number.isFinite))) return undefined;
  const result = readPlanSeats(input, attempt?.xs ?? [], attempt?.ys ?? [], same, true, deferUnitFaults);
  return result === true ? undefined : result;
}

/** Plan a row of two or more lines from its measured boxes, faces and gaps. */
export function wrapPlan(input: WrapPlanInput, evidence = false, deferUnitFaults = false): WrapPlanResult {
  const { units } = input, read = measurePlan(input, deferUnitFaults);
  if (read.refusal !== undefined) return read.refusal;
  const { fill, placements, measured } = read;
  let blocked = read.blocked;
  const { lineCount } = fill;

  const offsets = units.map(() => 0);
  const installed: Primitive[][] = [];
  for (let first = 0; first < units.length; first += lineCount) {
    const end = Math.min(first + lineCount, units.length);
    const outside: MoveConstraint[] = [];
    // First place each unit relative to the period. Then move the whole period.
    for (let later = first; later < end; later++) {
      const inside: MoveConstraint[] = [];
      for (let earlier = first; earlier < later; earlier++) {
        attemptCounters.wrapCost.planPairs++;
        inside.push(moveConstraint(earlier, later, measured, input, lineCount, true));
      }
      offsets[later] = leastMove(inside, offsets);
      for (let earlier = 0; earlier < first; earlier++) {
        attemptCounters.wrapCost.planPairs++;
        outside.push(moveConstraint(earlier, later, measured, input, lineCount, false));
      }
    }
    let origin = leastMove(outside, offsets);
    for (let retry = 0; ; retry++) {
      for (let at = first; at < end; at++) {
        installed[at] = measured[at]!.primitives.map(primitive => translated(primitive, offsets[at]! + origin));
      }
      const refusal = installedRefusal(installed, first, end, 'planPairs', deferUnitFaults);
      if (refusal === undefined) break;
      if (retry === MAX_ORIGIN_RETRIES) {
        const failed = evidence && blocked === undefined ? { ...refusal, attempt: {
          xs: offsets.slice(0, end).map((x, at) => at < first ? x : x + origin),
          ys: placements.tops.slice(0, end),
        } } : refusal;
        if ((evidence || !deferUnitFaults) && blocked === undefined && failed.reason !== 'stem-blocked') return failed;
        // The numeric writer needs the complete draft for its freeze. Auto reads the rejected prefix.
        if (failed.reason === 'stem-blocked') blocked ??= failed;
        break;
      }
      // Round the quarter-pixel advance outward. An exact increment can repeat the same endpoint rounding.
      origin = nextUp(origin + END_CLEARANCE_STEP);
    }
    for (let at = first; at < end; at++) offsets[at] = offsets[at]! + origin;
  }

  const envelope = boundingBox(units.map(({ width, height }, at) => ({
    x: offsets[at]!, y: placements.tops[at]!, width, height,
  })))!;
  const candidate = { ...fill, ...placements, offsets, envelope };
  return blocked === undefined ? { state: 'placed', ...candidate } : { ...blocked, candidate };
}

type Box = { width: number; height: number };

/** Read the group box at index L for L lines. Index 0 is unused. */
export function chooseLines(boxes: readonly [undefined, Box, ...(Box | undefined)[]], allowance: number): number {
  for (let lines = 1; lines < boxes.length; lines++) {
    const box = boxes[lines];
    if (box !== undefined && box.width <= allowance) return lines;
  }
  let count = 1;
  for (let lines = 2; lines < boxes.length; lines++) {
    const one = boxes[count]!, next = boxes[lines];
    if (next === undefined) continue;
    if (one.width - next.width <= next.height - one.height) break;
    count = lines;
  }
  return count;
}
