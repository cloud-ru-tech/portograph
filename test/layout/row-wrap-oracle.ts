import { EPS, bottom, boundingBox, right, segmentDistance, segmentRectDistance } from '../../src/geometry/planar.js';
import type { PathSegment, Point, Rect } from '../../src/model/index.js';

type StrokedRect = { rect: Rect; stroke: number };
type Position = { left: number; top: number; line: number };
type Stem = { unit: number; segment: PathSegment; stroke: number };
type Finding = { kind: 'body' | 'pill' | 'stems' | 'row-gap'; units: [number, number]; distance: number; required: number };

export type OracleAnchor = Point & { side: 'top' | 'bottom'; stroke: number };
export type OracleUnit = { body: StrokedRect; pills: StrokedRect[]; anchors: OracleAnchor[] };

const BOX_PADDING = 60;
const VISIBLE_CLEARANCE = 10;

function move(box: StrokedRect, position: Position): StrokedRect {
  const { rect, stroke } = box;
  return { rect: { ...rect, x: rect.x + position.left, y: rect.y + position.top }, stroke };
}

function shareY(a: PathSegment, b: PathSegment): boolean {
  const low = Math.max(Math.min(a.from.y, a.to.y), Math.min(b.from.y, b.to.y));
  const high = Math.min(Math.max(a.from.y, a.to.y), Math.max(b.from.y, b.to.y));
  return low <= high;
}

/** Measure the raw rectangles and finite stems in the placed row. */
export function measureWrapClearance(units: readonly OracleUnit[], positions: readonly Position[],
  rowGaps: readonly number[]): Finding[] {
  const placed = units.map(({ body, pills }, at) => {
    const position = positions[at]!;
    return { body: move(body, position), pills: pills.map(pill => move(pill, position)) };
  });
  const box = boundingBox(placed.flatMap(({ body, pills }) => [body.rect, ...pills.map(pill => pill.rect)]))!;
  const stems: Stem[] = units.flatMap(({ anchors }, unit) => {
    const position = positions[unit]!;
    return anchors.map(({ x, y, side, stroke }, anchor) => {
      const from = { x: x + position.left, y: y + position.top };
      const to = { x: from.x, y: side === 'top' ? box.y - BOX_PADDING : bottom(box) + BOX_PADDING };
      return { unit, stroke, segment: { from, to, owner: { kind: 'link', id: `stem-${unit}-${anchor}` } } };
    });
  });

  const findings: Finding[] = [];
  function check(kind: Finding['kind'], a: number, b: number, distance: number, required: number): void {
    if (distance < required - EPS) findings.push({ kind, units: [a, b], distance, required });
  }

  for (const [at, stem] of stems.entries()) {
    for (const [unit, { body, pills }] of placed.entries()) {
      if (unit === stem.unit) continue;
      check('body', stem.unit, unit, segmentRectDistance(stem.segment, body.rect),
        VISIBLE_CLEARANCE + (stem.stroke + body.stroke) / 2);
      for (const pill of pills) {
        check('pill', stem.unit, unit, segmentRectDistance(stem.segment, pill.rect), (stem.stroke + pill.stroke) / 2);
      }
    }
    for (let before = 0; before < at; before++) {
      const other = stems[before]!;
      if (shareY(stem.segment, other.segment)) {
        check('stems', other.unit, stem.unit, segmentDistance(stem.segment, other.segment),
          VISIBLE_CLEARANCE + (other.stroke + stem.stroke) / 2);
      }
    }
  }

  const lastOnLine = new Map<number, number>();
  for (const [at, { line }] of positions.entries()) {
    const previous = lastOnLine.get(line);
    if (previous !== undefined) {
      const space = placed[at]!.body.rect.x - right(placed[previous]!.body.rect);
      check('row-gap', previous, at, space, rowGaps[at]!);
    }
    lastOnLine.set(line, at);
  }
  return findings;
}
