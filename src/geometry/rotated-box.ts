import type { Box } from './types.js';
type Point = [number, number];
/** Numerical tolerance only, in geometry pixels; visible positive overlaps remain defects. */
export const COLLISION_EPSILON = 1e-7;
export function turnPoint(point: Point, centre: Point, degrees: number): Point {
  const angle = degrees * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
  const x = point[0] - centre[0], y = point[1] - centre[1];
  return [centre[0] + x * c - y * s, centre[1] + x * s + y * c];
}
export function boxCorners(box: Box): Point[] {
  const {x,y,w,h} = box, centre: Point = [x+w/2,y+h/2];
  return ([[x,y],[x+w,y],[x+w,y+h],[x,y+h]] as Point[]).map(p => turnPoint(p,centre,box.rotation ?? 0));
}
export function boxBounds(box: Box): Box {
  const corners = boxCorners(box), xs = corners.map(p=>p[0]), ys = corners.map(p=>p[1]);
  const x=Math.min(...xs), y=Math.min(...ys);
  return {x,y,w:Math.max(...xs)-x,h:Math.max(...ys)-y};
}
/** Separating-axis test against the actual oriented rectangles, not their enclosing boxes. */
export function boxesOverlap(a: Box, b: Box): boolean {
  if (!a.rotation && !b.rotation) return Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x)>COLLISION_EPSILON && Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y)>COLLISION_EPSILON;
  const aa=boxCorners(a), bb=boxCorners(b);
  for(const corners of [aa,bb]) for(let i=0;i<2;i++) {
    const p=corners[i]!, q=corners[i+1]!, length=Math.hypot(q[0]-p[0],q[1]-p[1]);
    if(length <= COLLISION_EPSILON) return false;
    const nx=-(q[1]-p[1])/length, ny=(q[0]-p[0])/length;
    const project=(points:Point[])=>points.map(p=>p[0]*nx+p[1]*ny);
    const ap=project(aa),bp=project(bb);
    if(Math.min(Math.max(...ap),Math.max(...bp))-Math.max(Math.min(...ap),Math.min(...bp)) <= COLLISION_EPSILON)return false;
  }
  return true;
}
