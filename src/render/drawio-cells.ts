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

/** The pin of a link end at a place on the cell that it attaches to. */
export const pinned = (prefix: 'exit' | 'entry', [x, y]: Place) => ({ [`${prefix}X`]: x, [`${prefix}Y`]: y, [`${prefix}Perimeter`]: 0 });

/** The point of a pin on the box of its cell. The draw.io line starts or ends there. */
export const pinPoint = (box: Rect, [x, y]: Place): Point => ({ x: box.x + x * box.w, y: box.y + y * box.h });

/** The largest difference in degrees between the direction of a drawn label and that of draw.io that no eye sees. */
const SAME_ANGLE = 0.01;
/**
 * A link label as draw.io 33 places it. `line` is the line that the file gives, from pin to pin, `x` the place of the label on it
 * (-1 to 1), `gap` the way from that place to the middle of the label, and `angle` the drawn angle.
 * `y` is the part of the gap at right angles to the run, positive on the left of the way of travel: it turns with the link.
 * `rest` is the part that `y` cannot hold. `turns` says that draw.io lays the text along the same line as the drawing, so the label takes
 * `labelAutoRotate`. The two angles are equal, or half a turn apart on a run straight down: draw.io reads that from the top to the
 * bottom, and the drawing from the bottom to the top. The box of the label covers the same area in both.
 */
export function linkLabelPlace(line: readonly Point[], x: number, gap: Point, angle: number): { y: number; rest: Point; turns: boolean } {
  const runs = line.slice(1).map((b, i) => { const a = line[i]!, dx = b.x - a.x, dy = b.y - a.y; return { a, dx, dy, length: Math.hypot(dx, dy) }; });
  const starts = [0];
  for (const { length } of runs) starts.push(starts.at(-1)! + length);
  // `mxGraphView.getPoint`: whole px along the line, and the later run at a corner.
  const along = Math.round((x / 2 + 0.5) * starts.at(-1)!);
  let k = 0;
  while (k < runs.length - 1 && along >= Math.round(starts[k + 1]!)) k++;
  const run = runs[k]!, ux = run.length && run.dx / run.length, uy = run.length && run.dy / run.length;
  const whole = (v: number) => Math.abs(v) < 1e-6 ? 0 : v;
  const y = whole(gap.x * uy - gap.y * ux), rest = { x: whole(gap.x - y * uy), y: whole(gap.y + y * ux) };
  // `Graph.getLabelAutoRotation`: the first of the runs nearest to the middle of the label, and no text upside down.
  const c = { x: run.a.x + (along - starts[k]!) * ux + gap.x, y: run.a.y + (along - starts[k]!) * uy + gap.y };
  let nearest = Infinity, turned = 0;
  for (const { a, dx, dy, length } of runs) {
    const t = length ? Math.max(0, Math.min(1, ((c.x - a.x) * dx + (c.y - a.y) * dy) / (length * length))) : 0;
    const far = (c.x - a.x - t * dx) ** 2 + (c.y - a.y - t * dy) ** 2;
    if (far < nearest) { nearest = far; turned = Math.atan2(dy, dx) * 180 / Math.PI; }
  }
  turned = (turned + 360) % 360;
  if (turned > 90 && turned < 270) turned -= 180;
  const apart = Math.abs(turned - angle) % 180;
  return { y, rest, turns: Math.min(apart, 180 - apart) < SAME_ANGLE };
}
