import type { Rect } from './types.js';

/** The owned coordinate tolerance of stage 5, in px. */
export const eps = 1e-5;

/** A box with finite edges and a size. */
export const validBox = (r: Rect) => Number.isFinite(r.x) && Number.isFinite(r.y) &&
  Number.isFinite(r.x + r.w) && Number.isFinite(r.y + r.h) && r.w > 0 && r.h > 0;
