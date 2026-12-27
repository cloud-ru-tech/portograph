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
  const along = (value: number, start: number, size: number) => {
    const offset = value - (start + size / 2);
    return Math.abs(offset) < 1e-6 ? 0.5 : offset < 0 ? 0 : 1;
  };
  const c = center(t);
  return t.side === 'N' || t.side === 'S'
    ? { x: along(c.x, owner.x, owner.w), y: t.side === 'N' ? 0 : 1 }
    : { x: t.side === 'W' ? 0 : 1, y: along(c.y, owner.y, owner.h) };
}

/** Position along a box side as a 0..1 fraction; float noise at the ends is removed. */
export function fraction(value: number, start: number, size: number): number {
  if (!size) return 0.5;
  const f = (value - start) / size;
  return Math.abs(f) < 1e-9 ? 0 : Math.abs(f - 1) < 1e-9 ? 1 : f;
}

/** The pin of an outer end (`Wire.outerEnds`): the middle of the edge of the port cell on the face through which the
 * link leaves (`onLinkSide`), read from the stored decision and the direction, never from the path (R1). */
export const outerPin = { N: [0.5, 0], S: [0.5, 1], W: [0, 0.5], E: [1, 0.5] } as const;
