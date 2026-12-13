import type { Box } from './types.js';
import { linkLabelSize } from '../text/index.js';
type Point = [number, number];
/** Gravity is independent of travel direction. Vertical text reads
 * bottom to top. Ignore sub-pixel router drift at the two axes. */
export function labelAngle(dx:number,dy:number):number {
  const drift=1e-5; // px, as in the orthogonal bend check
  if (Math.abs(dy)<drift) return 0;
  if (Math.abs(dx)<drift) return -90;
  return Math.atan(dy/dx)*180/Math.PI;
}

/** First longest segment wins ties. Its fraction always runs from source toward target. */
export function labelPosition(points: Point[], fraction = 0.5) {
  let length = -1, middle: Point = points[0]!, along = 0, total = 0, angle = 0;
  for (let i = 1; i < points.length; i++) {
    const a=points[i-1]!, b=points[i]!, distance=Math.hypot(b[0]-a[0],b[1]-a[1]);
    if(distance>length) {
      length=distance; middle=[a[0]+fraction*(b[0]-a[0]),a[1]+fraction*(b[1]-a[1])]; along=total+distance*fraction;
      angle=labelAngle(b[0]-a[0],b[1]-a[1]);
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
