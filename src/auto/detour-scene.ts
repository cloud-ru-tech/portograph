import { isBend } from './evaluate.js';
import { expand } from './routing/labels.js';
import { clearance } from './strokes.js';
import type { Drawing, Network, Point, Rect } from './types.js';

/** One immutable index per incumbent. The fixed grid bounds the number
 * of buckets even for a wire spanning the entire drawing. */
function index<T>(canvas:Rect,values:T[],bounds:(value:T)=>Rect) {
  const size=Math.max(1,Math.min(24,Math.ceil(Math.sqrt(values.length))));
  const cells=Array.from({length:size*size},()=>[] as number[]);
  const marks=new Float64Array(values.length);
  let query=0;
  const col=(x:number)=>Math.max(0,Math.min(size-1,Math.floor((x-canvas.x)*size/canvas.w)));
  const row=(y:number)=>Math.max(0,Math.min(size-1,Math.floor((y-canvas.y)*size/canvas.h)));
  const boxes=values.map(bounds);
  boxes.forEach((r,i)=>{
    const right=col(r.x+r.w),bottom=row(r.y+r.h);
    for(let y=row(r.y);y<=bottom;y++) for(let x=col(r.x);x<=right;x++) cells[y*size+x]!.push(i);
  });
  return (r:Rect,hit:(value:T)=>boolean)=>{
    const right=col(r.x+r.w),bottom=row(r.y+r.h);
    query++;
    for(let y=row(r.y);y<=bottom;y++) for(let x=col(r.x);x<=right;x++) {
      for(const i of cells[y*size+x]!) {
        if(marks[i]===query) continue;
        marks[i]=query;
        const b=boxes[i]!;
        if(b.x<=r.x+r.w && b.x+b.w>=r.x && b.y<=r.y+r.h && b.y+b.h>=r.y && hit(values[i]!)) return true;
      }
    }
    return false;
  };
}

export function span(a:Point,b:Point) {
  return {x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),w:Math.abs(a.x-b.x),h:Math.abs(a.y-b.y)};
}

// Match frame-routes and shortcuts. This also bounds the setup of the two
// indexes and the number of records visited by a single broad query.
export function withinSceneLimit(d:Drawing) {
  return d.items.length+d.pins.length<=3000 &&
    d.links.reduce((sum,w)=>sum+w.points.length-1,0)<=3300;
}

export function detourScene(d:Drawing,net:Pick<Network,'links'>=d) {
  const boxes:Rect[]=d.items.map(t=>t.kind==='group'?t.titleBox:t);
  if(d.titleBox) boxes.push(d.titleBox);
  for(const l of d.links) if(l.labelBox) boxes.push(l.labelBox);
  const blocks=boxes.concat(d.pins);
  const runs=d.links.flatMap(w=>w.points.slice(1).map((b,i)=>{
    const a=w.points[i]!;
    return {a,b,w,i,bend:i>0 && isBend(w.points[i-1]!,a,b)};
  }));
  return {
    order:new Map(net.links.map((w,i)=>[w.id,i])),
    items:new Map(d.items.map(b=>[b.id,b])),pins:new Map(d.pins.map(p=>[p.id,p])),
    frames:d.items.filter(t=>t.kind==='group'),boxes,blocks,
    blocked:index(d.canvas,blocks,r=>expand(r,clearance)),
    occupied:index(d.canvas,runs,s=>expand(span(s.a,s.b),clearance)),
  };
}

export type DetourScene=ReturnType<typeof detourScene>;
