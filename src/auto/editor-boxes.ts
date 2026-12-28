import { eps } from './box.js';
import type { Body, Drawing, Point, Rect } from './types.js';

/** Whether draw.io folds a body: a group, and not a duo, whose title is a child cell that a fold would hide. */
const folds = (b: Body) => b.kind === 'group' && !b.duoId;

/** How far `r` is outside `frame`, in px on each side. */
const outside = (r: Rect, frame: Rect) =>
  [frame.x - r.x, frame.y - r.y, r.x + r.w - frame.x - frame.w, r.y + r.h - frame.y - frame.h].map(px => Math.max(0, px));

/**
 * The boxes of the bodies in a draw.io file. The top left corner of a frame that folds goes to the nearest whole pixel of the
 * sheet: at 0.5 px or more beside one, a corner handle of the editor covers the middle of the fold icon. Its right and its bottom
 * side stay, so the sides of two frames that line up there still do. Each other body keeps its box.
 *
 * A frame also keeps its place on an axis where the move would put a child outside it, put it outside the frame around it, or
 * bring it into contact with another body, and the layout does not have that. `outline` is the width of the painted line of a body.
 *
 * On one axis a frame moves only its left or its top side, so a new contact comes from the frame on the far side of it alone. So
 * the order of the items does not matter (R3): the frames around a frame come first. x is decided before y, and a frame that stays is
 * not tried again, also when a later move of another frame makes room for it.
 *
 * `boxes` has the coordinates of the drawing. `corner` is the place of a body in the cell of its parent.
 */
export function editorBoxes({ items, canvas }: Pick<Drawing, 'items' | 'canvas'>, outline: (b: Body) => number): { boxes: ReadonlyMap<string, Body>; corner(b: Body): Point } {
  const layout = new Map(items.map(b => [b.id, b])), boxes = new Map(layout);
  const at = new Map(items.map(b => [b.id, { x: b.x - canvas.x, y: b.y - canvas.y }]));
  const around = (b: Body): string[] => b.parent === undefined ? [] : [b.parent, ...around(layout.get(b.parent)!)];
  const frames = items.filter(folds).map(b => ({ b, up: around(b) })).sort((f, g) => f.up.length - g.up.length);

  /** The right and the bottom side of a body, which no move changes. The sum after a move can have other last digits. */
  const far = new Map(items.map(b => [b.id, { x: b.x + b.w, y: b.y + b.h }]));
  /** The contacts of two bodies: line on line, and the box of each one on the line of the other. */
  const contacts = (a: Body, b: Body) => [[1, 1], [0, 1], [1, 0]].map(([i, j]) => {
    const line = (i! * outline(a) + j! * outline(b)) / 2 - eps;
    const p = far.get(a.id)!, q = far.get(b.id)!;
    return a.x < q.x + line && b.x < p.x + line && a.y < q.y + line && b.y < p.y + line;
  });
  const leaves = (b: Body, box: Body, frame: Body, frameBox: Body) => {
    const had = outside(b, frame);
    return outside(box, frameBox).some((px, side) => px > had[side]! + eps);
  };
  const fits = (b: Body, up: string[], box: Body) => items.every(other => {
    const now = boxes.get(other.id)!;
    if (other === b) return true;
    if (other.id === b.parent) return !leaves(b, box, other, now);
    if (other.parent === b.id) return !leaves(other, now, b, box);
    if (up.includes(other.id) || around(other).includes(b.id)) return true;
    const had = contacts(b, other);
    return contacts(box, now).every((contact, i) => !contact || had[i]);
  });
  for (const [axis, size] of [['x', 'w'], ['y', 'h']] as const) for (const { b, up } of frames) {
    const from = at.get(b.id)!, whole = Math.round(from[axis]), by = whole - from[axis], old = boxes.get(b.id)!;
    const box = { ...old, [axis]: old[axis] + by, [size]: old[size] - by };
    if (!by || !fits(b, up, box)) continue;
    boxes.set(b.id, box);
    at.set(b.id, { ...from, [axis]: whole });
  }

  const moved = (id: string) => boxes.get(id) !== layout.get(id);
  return {
    boxes,
    corner(b) {
      // The place on the sheet has no float noise for a frame that moved. Without a move, the file keeps its old digits.
      const holder = b.parent, onSheet = moved(b.id) || holder !== undefined && moved(holder);
      const [own, origin] = onSheet ? [at.get(b.id)!, holder === undefined ? { x: 0, y: 0 } : at.get(holder)!] : [b, holder === undefined ? canvas : layout.get(holder)!];
      return { x: own.x - origin.x, y: own.y - origin.y };
    },
  };
}
