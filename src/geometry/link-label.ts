import type { Box } from './types.js';
import { linkLabelSize } from '../text/index.js';
type Point = [number, number];
/** The steepest backslash line (down and to the right) whose text reads top to bottom, in degrees.
 * Visio gravity: `TxtAngle = GRAVITY(Angle, -60 deg, 120 deg)`. The Visio documents do not define the limit itself. */
export const GRAVITY_LIMIT = 60;
/** A line drawn at the limit lands on either side of it by coordinate rounding (a slope of 86.6/50 is 59.9993 degrees,
 * 86.61/50 is 60.0021 degrees), and two parallel cables would read in opposite directions. A line within this many
 * degrees of the limit stays unturned. Unit: degrees. */
export const GRAVITY_SLACK = 0.5;
/** The lean of a line: `atan(dy/dx)` in degrees, in (-90, 90], clockwise positive. It does not depend on the direction of
 * travel: `dy/dx` is the same for both directions, bit for bit. All geometry of a label (its turned rectangle, its extent,
 * its collision checks) uses the lean, so that a label never moves because of its reading direction. Ignore sub-pixel
 * router drift at the two axes. */
export function labelLean(dx:number,dy:number):number {
  const drift=1e-5; // px, as in the orthogonal bend check
  if (Math.abs(dy)<drift) return 0;
  if (Math.abs(dx)<drift) return -90;
  return Math.atan(dy/dx)*180/Math.PI;
}

/** The reading direction of text on a line of this lean: the gravity rule. A lean above the limit plus the slack turns
 * by a half turn, so the text reads bottom to top. The result is in (-119.5, 60.5] degrees. A box turned by a half turn
 * has the same extent, so only the writers of a rotation (SVG, draw.io) call this; geometry keeps the lean. */
export function readingAngle(lean:number):number {
  return lean>GRAVITY_LIMIT+GRAVITY_SLACK ? lean-180 : lean;
}

/** The reading direction of text on the line with this direction vector. */
export function labelAngle(dx:number,dy:number):number {
  return readingAngle(labelLean(dx,dy));
}

/** First longest segment wins ties. Its fraction always runs from source toward target. */
export function labelPosition(points: Point[], fraction = 0.5) {
  let length = -1, middle: Point = points[0]!, along = 0, total = 0, angle = 0;
  for (let i = 1; i < points.length; i++) {
    const a=points[i-1]!, b=points[i]!, distance=Math.hypot(b[0]-a[0],b[1]-a[1]);
    if(distance>length) {
      length=distance; middle=[a[0]+fraction*(b[0]-a[0]),a[1]+fraction*(b[1]-a[1])]; along=total+distance*fraction;
      angle=labelLean(b[0]-a[0],b[1]-a[1]);
    }
    total+=distance;
  }
  return {middle, relative:total ? 2*along/total-1 : 0, angle};
}
/** Exact painted extent, with 4 px horizontal and 2 px vertical padding for the backdrop or halo. */
export function linkLabelBox(text: string, middle: Point, rotation = 0): Box {
  const {width,height}=linkLabelSize(text), [x,y]=middle;
  return {x:x-width/2,y:y-height/2,w:width,h:height,...(rotation ? {rotation} : {})};
}
