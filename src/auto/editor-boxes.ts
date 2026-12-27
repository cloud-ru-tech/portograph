import type { Body, Drawing, Point } from './types.js';

/** Whether draw.io folds a body: a group, and not a duo, whose title is a child cell that a fold would hide. */
const folds = (b: Body) => b.kind === 'group' && !b.duoId;

/**
 * The whole pixel for a frame at `from`, with children at `inner`, on one axis of the sheet: the nearest one, or the one before
 * when the nearest one is after the start of a child. The one before is always safe for the frame around it too: that frame is
 * on a whole pixel that is not after `from`.
 */
function wholePixel(from: number, inner: readonly number[]): number {
  const nearest = Math.round(from);
  return nearest > from && inner.some(at => at < nearest) ? Math.floor(from) : nearest;
}

/**
 * The boxes of the bodies in a draw.io file. The top left corner of a frame that folds is on a whole pixel of the sheet: at 0.5 px
 * or more beside one, a corner handle of the editor covers the middle of the fold icon. Its right and its bottom side stay, so the
 * sides of two frames that line up there still do. Each other body keeps its box.
 *
 * `boxes` has the coordinates of the drawing. `corner` is the place of a body in the cell of its parent.
 */
export function editorBoxes({ items, canvas }: Pick<Drawing, 'items' | 'canvas'>): { boxes: ReadonlyMap<string, Body>; corner(b: Body): Point } {
  const children = new Map<string, Body[]>();
  for (const b of items) if (b.parent !== undefined) children.set(b.parent, [...children.get(b.parent) ?? [], b]);
  const sheet = (b: Body): Point => ({ x: b.x - canvas.x, y: b.y - canvas.y });
  const places = new Map(items.map(b => {
    const from = sheet(b), inner = folds(b) ? (children.get(b.id) ?? []).map(sheet) : [];
    const at = folds(b) ? { x: wholePixel(from.x, inner.map(c => c.x)), y: wholePixel(from.y, inner.map(c => c.y)) } : from;
    const dx = at.x - from.x, dy = at.y - from.y, moved = dx !== 0 || dy !== 0;
    return [b.id, { at, moved, box: moved ? { ...b, x: b.x + dx, y: b.y + dy, w: b.w - dx, h: b.h - dy } : b }] as const;
  }));
  return {
    boxes: new Map(Array.from(places, ([id, { box }]) => [id, box])),
    corner(b) {
      const own = places.get(b.id)!, holder = b.parent === undefined ? undefined : places.get(b.parent)!;
      // The place on the sheet has no float noise for a frame that moved. Without a move, the file keeps its old digits.
      const [a, o] = own.moved || holder?.moved ? [own.at, holder?.at ?? { x: 0, y: 0 }] : [b, holder?.box ?? canvas];
      return { x: a.x - o.x, y: a.y - o.y };
    },
  };
}
