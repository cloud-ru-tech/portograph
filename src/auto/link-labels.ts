import { labelAngle } from '../geometry/link-label.js';
import { segmentHitsBox } from '../geometry/label-check.js';
import { boxBounds, boxesOverlap } from '../geometry/rotated-box.js';
import type { Box } from '../geometry/types.js';
import { center } from './place.js';
import { coversBend, expand, overlaps } from './routing/labels.js';
import type { Drawing, Point, Rect, Wire } from './types.js';

// Keep a straight length of cable beside the text, even when the renderer
// rounds the turns on either end. All distances are in drawing pixels.
const gap=4;
const padding=2;
const epsilon=1e-5; // floating point drift in routed coordinates, in px

function segment(w:Wire,index:number) {
  const a=w.points[index], b=w.points[index+1];
  if (!a || !b) return;
  const dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
  if (len<=epsilon) return;
  return {a,len,x:dx/len,y:dy/len,rotation:labelAngle(dx,dy),index};
}

/** The saved box is the axis-aligned envelope. Text and chip share one
 * rotated rectangle, derived from the recorded segment in either direction. */
export function labelArea(w:Wire):Box|undefined {
  const r=w.labelBox, index=w.labelSegment;
  if (index===undefined) return r;
  if (!r || !w.label || !Number.isInteger(index)) return;
  const run=segment(w,index);
  if (!run) return;
  const {x,y}=center(r);
  return {x:x-w.label.w/2,y:y-w.label.h/2,w:w.label.w,h:w.label.h,rotation:run.rotation};
}

export function validLabelRun(w:Wire,area:Box) {
  const r=w.labelBox!,run=segment(w,w.labelSegment!)!;
  if (!area.rotation || !run) return false;
  const bounds=boxBounds(area);
  if (Math.abs(bounds.w-r.w)>epsilon || Math.abs(bounds.h-r.h)>epsilon) return false;
  const c=center(area),dx=c.x-run.a.x,dy=c.y-run.a.y;
  const along=dx*run.x+dy*run.y, across=Math.abs(dx*run.y-dy*run.x);
  return Math.min(along,run.len-along)+epsilon>=area.w/2+padding &&
    (across<epsilon || Math.abs(across-area.h/2-gap)<epsilon);
}

function crosses(a:Point,b:Point,box:Box) {
  return segmentHitsBox([a.x,a.y],[b.x,b.y],box);
}

function meetsBorder(r:Box,f:Rect) {
  const a={x:f.x,y:f.y}, b={x:f.x+f.w,y:f.y}, c={x:b.x,y:f.y+f.h}, e={x:a.x,y:c.y};
  return crosses(a,b,r)||crosses(b,c,r)||crosses(c,e,r)||crosses(e,a,r);
}

/** Work on the finished routes, after any reflection and frame adjustments.
 * All other labels remain reserved until their own replacement is safe. */
export function alignLinkLabels(d:Drawing):Drawing {
  if (!d.links.some(w=>w.labelBox && w.points.some(p=>p.y!==w.points[0]!.y))) return d;
  const solids:Rect[]=[...d.pins,...d.items.map(b=>b.kind==='group'?b.titleBox:b)];
  if (d.titleBox) solids.push(d.titleBox);
  const frames=d.items.filter(b=>b.kind==='group');
  const links=d.links.slice();
  const segments=links.flatMap(w=>w.points.slice(1).map((b,i)=>{
    const a=w.points[i]!;
    return {a,b,id:w.id,i,x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),w:Math.abs(a.x-b.x),h:Math.abs(a.y-b.y)};
  }));
  function clear(box:Box,owner:string,index:number) {
    const padded={...expand(box,padding),rotation:box.rotation}, bounds=boxBounds(padded);
    const c=d.canvas;
    if (bounds.x<c.x || bounds.y<c.y || bounds.x+bounds.w>c.x+c.w || bounds.y+bounds.h>c.y+c.h) return false;
    for (const r of solids) if (overlaps(bounds,r) && boxesOverlap(padded,r)) return false;
    for (const f of frames) if (overlaps(bounds,f) && meetsBorder(padded,f)) return false;
    for (const w of links) if (w.id!==owner && w.labelBox && overlaps(bounds,w.labelBox) &&
      boxesOverlap(padded,labelArea(w)!)) return false;
    for (const s of segments) if ((s.id!==owner || s.i!==index) && overlaps(bounds,s) &&
      crosses(s.a,s.b,padded)) return false;
    return true;
  }
  let changed=false;
  for (const [j,wire] of links.entries()) {
    if (!wire.label || !wire.labelBox || wire.labelSegment!==undefined) continue;
    const {w,h}=wire.label, old=center(wire.labelBox);
    const runs=wire.points.slice(1).flatMap((_,i)=>{
      const run=segment(wire,i);
      if (!run) return [];
      const dx=old.x-run.a.x,dy=old.y-run.a.y;
      const t=Math.max(0,Math.min(run.len,dx*run.x+dy*run.y));
      return [{...run,t,distance:Math.hypot(dx-t*run.x,dy-t*run.y)}];
    }).sort((a,b)=>a.distance-b.distance || b.len-a.len);
    if (!runs[0]?.rotation) continue;
    // Prefer the existing segment, close to the reserved position. Slide
    // either way, try both sides, then allow an inline chip on a clear run.
    search: for (const run of runs.slice(0,6)) {
      const {a,len,x,y,rotation,index}=run;
      const end=w/2+padding;
      if (len<2*end) continue;
      const sign=(old.y-a.y)*x-(old.x-a.x)*y<0?-1:1;
      const normal=sign*(gap+h/2);
      const positions=new Set([Math.max(end,Math.min(len-end,run.t)),len/2]);
      for (const f of [0.25,0.75,0,1]) positions.add(end+(len-2*end)*f);
      for (const offset of [normal,-normal,0]) for (const t of positions) {
        const box={x:a.x+x*t-y*offset-w/2,y:a.y+y*t+x*offset-h/2,w,h,rotation};
        if (!clear(box,wire.id,index)) continue;
        const labelBox=rotation?boxBounds(box):{x:box.x,y:box.y,w,h};
        // Keep the entire turn clear, including the space for rounding.
        if (coversBend(labelBox,wire.points)) continue;
        links[j]={...wire,labelBox,...(rotation?{labelSegment:index}:{})};
        changed=true;
        break search;
      }
    }
  }
  return changed?{...d,links}:d;
}
