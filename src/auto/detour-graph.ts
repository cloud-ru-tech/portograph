import { crossingSine, encounters, outward } from './crossing.js';
import { minimumSine } from './detour-price.js';
import { enters } from './evaluate.js';
import { center } from './place.js';
import { expand, overlaps } from './routing/labels.js';
import { Heap } from './routing/search.js';
import { hits } from './routing/visibility.js';
import { clearance, cableWidth, mergedRun, nearSegment } from './strokes.js';
import type { Body, Drawing, Point, Rect, Terminal, Wire } from './types.js';

export interface GraphWork { probes: number; limit: number; exhausted: boolean }
export interface Route { start: Terminal; end: Terminal; points: Point[]; length: number }
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
export const routeLength=(w:Wire)=>w.points.slice(1).reduce((s,p,i)=>s+distance(w.points[i]!,p),0);
const slotInset=8; // px from a corner, as in refine.exits

function corners(r:Rect,gap:number) {
  const b=expand(r,gap);
  return [b.x,b.x+b.w].flatMap(x=>[b.y,b.y+b.h].map(y=>({x,y})));
}

// Offset both axes. Sample the middle of each face and straddle the
// corner on each side so an occupied corner does not close the lane.
function laneSites(r:Rect,unit:number) {
  const step=unit/4;
  return [0.25,0.5,2/3,1,2].flatMap(scale=>{
    const gap=unit*scale;
    return corners(r,gap).flatMap(p=>{
      const x=p.x<r.x?r.x:r.x+r.w, y=p.y<r.y?r.y:r.y+r.h;
      return [p,{x:p.x,y:r.y+r.h/2},{x:r.x+r.w/2,y:p.y},
        {x:p.x,y:y-step},{x:p.x,y:y+step},{x:x-step,y:p.y},{x:x+step,y:p.y}];
    });
  });
}

function runs(d:Drawing,w:Wire) {
  return d.links.filter(l=>l!==w).flatMap(l=>l.points.slice(1).map((b,i)=>{
    const a=l.points[i]!, width=(cableWidth(l.primary)+cableWidth(w.primary))/2;
    return {a,b,width,bend:i>0,left:Math.min(a.x,b.x)-clearance,right:Math.max(a.x,b.x)+clearance,
      top:Math.min(a.y,b.y)-clearance,bottom:Math.max(a.y,b.y)+clearance};
  }));
}

function slots(p:Terminal,owner:Body,blocks:Rect[],lines:ReturnType<typeof runs>,limited:boolean) {
  const result=[p];
  if (p.kind!=='anonymous') return result;
  for (const side of ['N','S','E','W'] as const) {
    const row=side==='N'||side==='S';
    const span=(row?owner.w:owner.h)-2*slotInset;
    if (span<0) continue;
    const steps=Math.max(1,Math.min(8,Math.floor(span/14)));
    const anchors=Array.from({length:steps+1},(_,i)=>slotInset+span*i/steps);
    // The geometric minimum may attach at a corner. Prefer inset slots
    // when looking for room to cross other wires.
    if(!limited) anchors.push(0,row?owner.w:owner.h);
    for(const along of anchors) {
      const x=owner.x+(row?along:side==='E'?owner.w:0)-p.w/2;
      const y=owner.y+(!row?along:side==='S'?owner.h:0)-p.h/2;
      const pin={...p,x,y,side};
      if (result.some(q=>q.x===x && q.y===y && q.side===side) || overlaps(pin,owner.titleBox) ||
          blocks.some(r=>r!==owner && overlaps(r,pin)) || lines.some(s=>hits(s.a,s.b,pin))) continue;
      result.push(pin);
    }
  }
  return result;
}

/** One graph for each wire. The first search minimizes distance. The second
 * uses offset lanes, a crossing limit and a turn price to find a simpler path.
 * Only the complete drawing can decide if either route wins. */
export function detourGraph(d:Drawing,w:Wire,unit:number) {
  const a=d.pins.find(p=>p.id===w.from)!, b=d.pins.find(p=>p.id===w.to)!;
  const u=d.items.find(t=>t.id===a.owner)!, v=d.items.find(t=>t.id===b.owner)!;
  // Shared fans, frame anchors, buses and labelled runs need coordinated edits.
  if (w.labelBox || a.fan || b.fan || u===v || u.kind!=='node' || v.kind!=='node') return;
  const lines=runs(d,w);
  const boxes:Rect[]=d.items.map(t=>t.kind==='group'?t.titleBox:t);
  if(d.titleBox) boxes.push(d.titleBox);
  for(const l of d.links) if(l.labelBox) boxes.push(l.labelBox);
  const blocks=boxes.concat(d.pins.filter(p=>p!==a && p!==b));
  let load=0;
  for (const l of d.links) if(l!==w) encounters(w.points,l.points,()=>load++);
  const maxLoad=load+w.points.length-2; // at most one added crossing per removed bend

  function search(work:GraphWork,limit:number,limited:boolean):Route|undefined {
    const starts=slots(a,u,blocks,lines,limited),ends=slots(b,v,blocks,lines,limited);
    const first=starts.length,last=first+ends.length;
    const path=[...starts.map(center),...ends.map(center)];
    const nearest=(p:Point,lo:number,hi:number)=>{
      let best=Infinity;
      for(let i=lo;i<hi;i++) best=Math.min(best,distance(p,path[i]!));
      return best;
    };
    const sites=limited ? boxes.flatMap(r=>laneSites(r,unit)) : blocks.flatMap(r=>corners(r,0));
    const seen=new Set<string>();
    for(const p of sites) {
      const key=p.x+","+p.y;
      if(seen.has(key)) continue;
      seen.add(key);
      if(nearest(p,0,first)+nearest(p,first,last)>limit ||
        p.x<d.canvas.x || p.y<d.canvas.y || p.x>d.canvas.x+d.canvas.w || p.y>d.canvas.y+d.canvas.h ||
        blocks.some(r=>p.x>r.x && p.x<r.x+r.w && p.y>r.y && p.y<r.y+r.h) ||
        (limited && lines.some(s=>nearSegment(p,s.a,s.b)))) continue;
      path.push(p);
    }
    const heap=new Heap(),cost=new Float64Array(path.length).fill(Infinity);
    const prev=new Int32Array(path.length),closed=new Uint8Array(path.length);
    const lengths=new Float64Array(path.length),counts=new Int32Array(path.length);
    const h=path.map(p=>nearest(p,first,last));
    for(let i=0;i<first;i++) {
      cost[i]=0;
      heap.push(h[i]!,i);
    }
    while(heap.size) {
      const i=heap.pop();
      if(closed[i]) continue;
      closed[i]=1;
      if(i>=first && i<last) {
        const points=[path[i]!];
        let k=i;
        while(k>=first) { k=prev[k]!; points.push(path[k]!); }
        return {points:points.reverse(),start:starts[k]!,end:ends[i-first]!,length:lengths[i]!};
      }
      const p=path[i]!;
      edge: for(let j=first;j<path.length;j++) {
        if(closed[j]) continue;
        const q=path[j]!,span=distance(p,q);
        const length=lengths[i]!+span;
        let score=cost[i]!+span+(limited && i>=last ? unit : 0);
        if(!span || length+h[j]!>limit || score>=cost[j]!) continue;
        if(work.probes>=work.limit) { work.exhausted=true; return; }
        work.probes++;
        if(limited && ((i<first && !outward(starts[i]!,p,q)) || (j<last && !outward(ends[j-first]!,q,p)))) continue;
        const left=Math.min(p.x,q.x),right=Math.max(p.x,q.x),top=Math.min(p.y,q.y),bottom=Math.max(p.y,q.y);
        const edgeBox={a:p,b:q,minX:left,maxX:right,minY:top,maxY:bottom};
        if(blocks.some(r=>enters(edgeBox,r))) continue;
        let count=counts[i]!;
        for(const s of lines) {
          if(s.right<left || s.left>right || s.top>bottom || s.bottom<top) continue;
          const sine=crossingSine(p,q,s.a,s.b);
          if(sine===0 || mergedRun(p,q,s.a,s.b,s.width)) continue edge;
          if(limited) {
            if(s.bend && nearSegment(s.a,p,q)) score+=unit;
            if(sine!==undefined && (sine<minimumSine || ++count>maxLoad)) continue edge;
          }
        }
        if(limited) score+=(count-counts[i]!)*2*unit;
        if(score>=cost[j]!) continue;
        cost[j]=score; counts[j]=count; lengths[j]=length; prev[j]=i;
        heap.push(score+h[j]!,j);
      }
    }
  }
  return search;
}
