/**
 * The parts of a draw.io file that both writers share: the automatic one (`src/auto/render.ts`) and the one of a hand layout
 * (`src/render/drawio.ts`). A cell with these keys and this geometry acts the same under an edit in both files.
 */
import type { Point, Rect } from '../auto/types.js';
import type { Binding, Face } from '../drawio-binding.js';
import { element } from './xml.js';

const center = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/** A generated part belongs to its owner: it does not move, resize, rotate, take text or take a connector on its own. */
export const FIXED = { movable: 0, resizable: 0, rotatable: 0, editable: 0, connectable: 0 } as const;
/** An icon or a description of a node: `part` makes a drag on it move the node. A person can edit and recolour it. */
export const PART = { ...FIXED, editable: undefined, part: 1 } as const;

/**
 * A cell with attributes: an `<object>` holds the id, the label and the attributes, around an `<mxCell>` that holds the
 * rest. draw.io keeps the attributes through an edit and shows them in *Edit Data*.
 */
export function object(id: string, label: string, attributes: Binding, attrs: Record<string, string | number | undefined>, geometry?: string): string {
  return element('object', { id, label, ...attributes }, element('mxCell', attrs, geometry));
}

export function rectGeometry(r: Rect, origin: Point, textOffset?: Point): string {
  return element('mxGeometry', { x: r.x - origin.x, y: r.y - origin.y, width: r.w, height: r.h, as: 'geometry' },
    textOffset === undefined ? undefined : element('mxPoint', { ...textOffset, as: 'offset' }));
}

/**
 * The geometry of a part of a node: `x` and `y` are a fraction of the owner's size and the offset is in px, so the
 * part keeps its place on the owner when a user resizes the owner.
 */
export function anchoredGeometry(r: Rect, owner: Rect, at: Point): string {
  return element('mxGeometry', { x: at.x, y: at.y, width: r.w, height: r.h, relative: 1, as: 'geometry' },
    element('mxPoint', { x: r.x - owner.x - at.x * owner.w, y: r.y - owner.y - at.y * owner.h, as: 'offset' }));
}

/**
 * The anchor of a port box. Across its face the box follows the face. Along the face a box that is centred keeps the
 * centre, and any other box keeps its px distance from the nearer corner.
 */
export function portAnchor(t: Rect & { side: Face }, owner: Rect): Point {
  const c = center(t);
  return t.side === 'N' || t.side === 'S'
    ? { x: alongAnchor(c.x - owner.x, owner.w), y: t.side === 'N' ? 0 : 1 }
    : { x: t.side === 'W' ? 0 : 1, y: alongAnchor(c.y - owner.y, owner.h) };
}

/** Along a face of `length` px: the fraction on which a place `at` px from its start holds on, 0 or 1 for the nearer corner and
 * 0.5 for the middle. */
function alongAnchor(at: number, length: number): number {
  const offset = at - length / 2;
  return Math.abs(offset) < 1e-6 ? 0.5 : offset < 0 ? 0 : 1;
}
/** Where a place on a face is after a person changed the length of the face from `length` to `now`. */
export const alongAfter = (at: number, length: number, now: number): number => at + alongAnchor(at, length) * (now - length);

/** Position along a box side as a 0..1 fraction; float noise at the ends is removed. */
export function fraction(value: number, start: number, size: number): number {
  if (!size) return 0.5;
  const f = (value - start) / size;
  return Math.abs(f) < 1e-9 ? 0 : Math.abs(f - 1) < 1e-9 ? 1 : f;
}

/** The pin of an outer end (`Wire.outerEnds`): the middle of the edge of the port cell on the face through which the
 * link leaves (`onLinkSide`), read from the stored decision and the direction, never from the path (R1). */
export const outerPin = { N: [0.5, 0], S: [0.5, 1], W: [0, 0.5], E: [1, 0.5] } as const;

/** A frame that folds shrinks to its title in draw.io. A frame has no connection points: near its title they would start a
 * link. */
export const frame = (folds: boolean) => ({ container: 1, recursiveResize: 0, collapsible: folds ? 1 : 0, points: '[]' });
/** A node takes no drop, so a node or a shape dropped on it goes into the frame. Its `shape` is what a pill names in
 * `targetShapes`: a pill that a person drags inside its node stays there. */
export const NODE = { dropTarget: 0, shape: 'rectangle' } as const;
/** What the editor can do with the file: the hover arrows, connections, folding, tooltips and guides. */
export const EDITOR = { guides: 1, tooltips: 1, connect: 1, arrows: 1, fold: 1 } as const;

/** The style of a pill as a target. It has one connection point at the outer tip. A group port has both tips: its inward
 * links come from inside. */
export const portTarget = (side: Face, onGroup: boolean) => ({
  targetShapes: 'rectangle',
  points: JSON.stringify((!onGroup ? [side] : side === 'N' || side === 'S' ? ['N', 'S'] as const : ['W', 'E'] as const).map(tip => [...outerPin[tip], 0])),
});

/** A place on a box, as fractions of its size. */
export type Place = readonly [x: number, y: number];
/** The connection points of each node, by id: one where each of its links attaches, so a moved end snaps back, and the hover
 * arrows start a link elsewhere. Each place comes one time, from the top to the bottom and from the left to the right. */
export function connectionPoints(ends: Iterable<readonly [owner: string, at: Place]>): (owner: string) => string {
  const places = new Map<string, Place[]>();
  for (const [owner, at] of ends) {
    const own = places.get(owner) ?? [];
    if (!own.some(q => q[0] === at[0] && q[1] === at[1])) places.set(owner, [...own, at].sort((a, b) => a[1] - b[1] || a[0] - b[0]));
  }
  return owner => JSON.stringify((places.get(owner) ?? []).map(at => [...at, 0]));
}

/** The dot at an end of a connector, which the connector paints, or no mark. */
export const endMark = (dot: number | undefined, side: 'start' | 'end') => dot === undefined ? { [`${side}Arrow`]: 'none' }
  : { [`${side}Arrow`]: 'oval', [`${side}Fill`]: 1, [`${side}Size`]: dot };

/** The pin of a link end at a place on the cell that it attaches to, and the distance in px of the end from it (`leanRun`). */
export const pinned = (prefix: 'exit' | 'entry', [x, y]: Place, dx?: number) =>
  ({ [`${prefix}X`]: x, [`${prefix}Y`]: y, ...(dx === undefined ? {} : { [`${prefix}Dx`]: dx }), [`${prefix}Perimeter`]: 0 });

/** The point of a pin on the box of its cell. The draw.io line starts or ends there. */
export const pinPoint = (box: Rect, [x, y]: Place): Point => ({ x: box.x + x * box.w, y: box.y + y * box.h });

/** The largest difference in degrees between the direction of a drawn label and that of draw.io that no eye sees. */
const SAME_ANGLE = 0.01;
/** draw.io rounds a length along a link to 6 decimals (`mxUtils.unscale`), then to whole px (`mxGraphView.getPoint`). */
const wholePx = (length: number) => Math.round(Math.round(length * 1e6) / 1e6);
/** The place of draw.io for `x` (-1 to 1) on a line, and the direction of its run (`mxGraphView.getPoint`: the later run at a corner). */
function editorPlace(line: readonly Point[], x: number): { at: Point; ux: number; uy: number } {
  const starts = [0];
  for (const [i, b] of line.slice(1).entries()) starts.push(starts[i]! + Math.hypot(b.x - line[i]!.x, b.y - line[i]!.y));
  const along = wholePx((x / 2 + 0.5) * starts.at(-1)!);
  let k = 0;
  while (k < line.length - 2 && along >= wholePx(starts[k + 1]!)) k++;
  const a = line[k]!, b = line[k + 1]!, length = Math.hypot(b.x - a.x, b.y - a.y), ux = length && (b.x - a.x) / length, uy = length && (b.y - a.y) / length;
  return { at: { x: a.x + (along - starts[k]!) * ux, y: a.y + (along - starts[k]!) * uy }, ux, uy };
}
/** The runs of a line with their distance from `c`, and the first of the nearest ones (`Graph.getEdgeLabelAngle`). */
function runsFrom(line: readonly Point[], c: Point): { runs: { dx: number; dy: number; far: number }[]; nearest: number } {
  const runs = line.slice(1).map((b, i) => {
    const a = line[i]!, dx = b.x - a.x, dy = b.y - a.y, square = dx * dx + dy * dy;
    const t = square ? Math.max(0, Math.min(1, ((c.x - a.x) * dx + (c.y - a.y) * dy) / square)) : 0;
    return { dx, dy, far: Math.hypot(c.x - a.x - t * dx, c.y - a.y - t * dy) };
  });
  return { runs, nearest: runs.reduce((best, { far }, i) => far < runs[best]!.far ? i : best, 0) };
}
/**
 * A link label as draw.io 33 places it. `line` is the line that the file gives, from pin to pin, `x` the place of the label on it
 * (-1 to 1), `gap` the way from that place to the middle of the label, and `angle` the drawn angle.
 * `y` is the part of the gap at right angles to the run, positive on the left of the way of travel: it turns with the link.
 * `rest` is the part that `y` cannot hold. `run` is the run nearest to the middle, whose angle the label takes. `along` says that this
 * run has the direction of the drawn text.
 */
export function linkLabelPlace(line: readonly Point[], x: number, gap: Point, angle: number): { y: number; rest: Point; run: number; along: boolean } {
  const { at, ux, uy } = editorPlace(line, x), whole = (v: number) => Math.abs(v) < 1e-6 ? 0 : v;
  const y = whole(gap.x * uy - gap.y * ux), rest = { x: whole(gap.x - y * uy), y: whole(gap.y + y * ux) };
  const { runs, nearest: run } = runsFrom(line, { x: at.x + gap.x, y: at.y + gap.y });
  const apart = Math.abs(Math.atan2(runs[run]!.dy, runs[run]!.dx) * 180 / Math.PI - angle) % 180;
  return { y, rest, run, along: Math.min(apart, 180 - apart) <= SAME_ANGLE };
}

/** A second run is as near to a label as the nearest one when its distance is at most this many px more. The float noise of draw.io, far
 * smaller, can then pick either of them. */
const SAME_DISTANCE = 0.001;
/** How far in px a run must lean, so that no float noise turns the text on it over. */
const UPRIGHT = 1e-6;
/** Whether draw.io takes the same angle for a label at each zoom: no run that is as near gives another angle, or can give one. */
function oneAngle(line: readonly Point[], middle: Point): boolean {
  const { runs, nearest } = runsFrom(line, middle);
  const read = ({ dx, dy }: { dx: number; dy: number }) => { const a = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360; return a > 90 && a < 270 ? a - 180 : a; };
  return runs.every((run, i) => {
    if (i === nearest || run.far > runs[nearest]!.far + SAME_DISTANCE) return true;
    const apart = Math.abs(read(run) - read(runs[nearest]!));
    return Math.min(apart, 360 - apart) <= SAME_ANGLE && (run.dy === 0 || Math.abs(run.dx) > UPRIGHT);
  });
}

/** How far in px the upper end of a vertical run with a turned label stands to the right of the lower one. No eye sees it, and it is far
 * more than the float noise of draw.io at each zoom. */
const LEAN = 0.0001;
/**
 * The change that keeps the text on a vertical run reading from the bottom to the top. draw.io turns a text over at exactly 90 and 270
 * degrees, and the float noise of a zoom puts a vertical run on one side or the other. A run that leans to the right has one side.
 * `exitDx` and `entryDx` move an end in px and leave its pin on its connection point. A run between two corners moves its first corner.
 * `square` is the x of the line's origin on the sheet for a link that `orthogonalEdgeStyle` routes. There draw.io puts the corners
 * itself and lines them up with the pins, so only an end can lean. A run between two corners is exactly vertical there: it does not turn
 * over at a zoom, and on the way down draw.io reads it from the top to the bottom.
 */
export function leanRun(line: readonly Point[], run: number, square?: number): { exitDx?: number; entryDx?: number; corners: readonly Point[] } {
  const corners = line.slice(1, -1), a = line[run]!, b = line[run + 1]!;
  if (Math.abs(b.x - a.x) > LEAN || a.y === b.y) return { corners };
  const side = a.y < b.y ? LEAN : -LEAN;
  // `SegmentConnector`, the router of `orthogonalEdgeStyle`, rounds its corners to a tenth of a px on the sheet.
  const corner = (own: number, other: number) => square === undefined ? other : Math.round(10 * (own + square)) / 10 - square;
  if (run === 0) return { corners, exitDx: corner(a.x, b.x) + side - a.x };
  if (run === line.length - 2) return { corners, entryDx: corner(b.x, a.x) - side - b.x };
  return { corners: square !== undefined ? corners : corners.map((p, i) => i === run - 1 ? { ...p, x: b.x + side } : p) };
}

/**
 * What makes a label turn with its link: the lean of its run, when its text is upright, and `labelAutoRotate`. The label takes the key when
 * draw.io then gives it the drawn angle, at each zoom. The last question is about the line of the file, so after the lean. For a label as
 * near to a run of another angle the answer is no, and the label keeps its drawn angle. The lean stays, because the answer is about that line.
 */
export function labelTurn(line: readonly Point[], x: number, { y, rest, run, along }: ReturnType<typeof linkLabelPlace>, angle: number, square?: number): ReturnType<typeof leanRun> & { key: { labelAutoRotate?: 1 } } {
  if (!along) return { corners: line.slice(1, -1), key: {} };
  const lean = angle === -90 ? leanRun(line, run, square) : { corners: line.slice(1, -1) }, a = line[0]!, b = line.at(-1)!;
  const final = [{ ...a, x: a.x + (lean.exitDx ?? 0) }, ...lean.corners, { ...b, x: b.x + (lean.entryDx ?? 0) }], { at, ux, uy } = editorPlace(final, x);
  return { ...lean, key: oneAngle(final, { x: at.x + y * uy + rest.x, y: at.y - y * ux + rest.y }) ? { labelAutoRotate: 1 } : {} };
}
