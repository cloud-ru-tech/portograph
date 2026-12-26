import type { Point, Rect } from './types.js';

/** The owned coordinate tolerance of stage 5, in px. */
export const eps = 1e-5;

/** A box with finite edges and a size. */
export const validBox = (r: Rect) => Number.isFinite(r.x) && Number.isFinite(r.y) &&
  Number.isFinite(r.x + r.w) && Number.isFinite(r.y + r.h) && r.w > 0 && r.h > 0;

/** Whether a run enters a box. Clip against the open interior: touching a corner is different from entering a body. */
export function enters(s: { a: Point; b: Point; minX: number; maxX: number; minY: number; maxY: number }, r: Rect): boolean {
  const right = r.x + r.w, bottom = r.y + r.h;
  if (s.maxX <= r.x + eps || s.minX >= right - eps || s.maxY <= r.y + eps || s.minY >= bottom - eps) return false;
  const dx = s.b.x - s.a.x, dy = s.b.y - s.a.y;
  if (!dx || !dy) return true;
  const l = (r.x - s.a.x) / dx, h = (right - s.a.x) / dx;
  const t = (r.y - s.a.y) / dy, b = (bottom - s.a.y) / dy;
  return Math.max(0, Math.min(l,h), Math.min(t,b)) < Math.min(1, Math.max(l,h), Math.max(t,b)) - 1e-10;
}
