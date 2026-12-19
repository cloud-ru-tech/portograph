import { outward } from './crossing.js';
import { minimumSine } from './detour-price.js';
import { crossingSine, enters, isBend } from './evaluate.js';
import { detourScene, span, type DetourScene } from './detour-scene.js';
import { entersFrame, frameLimits, frameSide, frameTransitions, keepsTransitions, rimStrip } from './frame-routes.js';
import { frameGap } from './frames.js';
import { center } from './place.js';
import { expand, overlaps } from './routing/labels.js';
import { Heap } from './routing/search.js';
import { hits } from './routing/visibility.js';
import { clearance, cableWidth, mergedRun, nearSegment } from './strokes.js';
import type { Body, Drawing, Point, Rect, Terminal, Wire } from './types.js';

export interface GraphWork {
  probes:number; limit:number; exhausted:boolean;
  scans:number; scanLimit:number; scanExhausted:boolean;
}

// Count slots, raw sites and candidate pairs before pruning, even when
// the search cannot reach any visible edge.
export function scan(work:GraphWork) {
  if(work.scans>=work.scanLimit) { work.scanExhausted=true; return false; }
  work.scans++;
  return true;
}
export interface Route { start: Terminal; end: Terminal; points: Point[]; length: number }
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
export const routeLength=(w:Wire)=>w.points.slice(1).reduce((s,p,i)=>s+distance(w.points[i]!,p),0);
// Reject any edge the independent bend count treats as a duplicate.
export const pointTolerance=1e-5; // px per axis, inclusive, as in sheet-check.near
export const shortEdge=(a:Point,b:Point)=>Math.abs(a.x-b.x)<=pointTolerance && Math.abs(a.y-b.y)<=pointTolerance;
export const slotInset=8; // px from a corner, as in refine.exits

function corners(r:Rect,gap:number) {
  const b=expand(r,gap);
  return [b.x,b.x+b.w].flatMap(x=>[b.y,b.y+b.h].map(y=>({x,y})));
}

// Offset both axes. Sample the middle of each face and straddle the
// corner on each side so an occupied corner does not close the lane.
function laneSites(r:Rect,unit:number) {
  // Search heuristic. Sample several fractions of one node size,
  // then the next full lane. A quarter-unit step straddles the corner.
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

function slots(p:Terminal,owner:Body,other:Terminal,wire:Wire,scene:DetourScene,work:GraphWork,slide:boolean) {
  const result=[p];
  if (p.kind!=='anonymous') return result;
  for (const side of ['N','S','E','W'] as const) {
    const row=side==='N'||side==='S';
    const span=(row?owner.w:owner.h)-2*slotInset;
    if (span<0) continue;
    // Sample at one pin width on short faces. Keep the eight-interval
    // cap from refine.exits and test the full clearance at every slot.
    const pitch=row?p.w:p.h;
    const steps=Math.max(1,Math.min(8,Math.ceil(span/pitch)));
    const anchors=Array.from({length:steps+1},(_,i)=>slotInset+span*i/steps);
    // For a hook, also sample the slot half a pin in from a blocked corner.
    if(slide && side===p.side && span>pitch) anchors.push(slotInset+pitch/2,slotInset+span-pitch/2);
    for(const along of anchors) {
      if(!scan(work)) return [];
      const x=owner.x+(row?along:side==='E'?owner.w:0)-p.w/2;
      const y=owner.y+(!row?along:side==='S'?owner.h:0)-p.h/2;
      const pin={...p,x,y,side};
      const clear=expand(pin,clearance);
      if (result.some(q=>q.x===x && q.y===y && q.side===side) || overlaps(pin,owner.titleBox) ||
          scene.blocked(clear,r=>r!==owner && r!==p && r!==other && overlaps(r,clear)) ||
          scene.occupied(clear,s=>s.w!==wire && hits(s.a,s.b,clear))) continue;
      result.push(pin);
    }
  }
  return result;
}

/** Common slot, frame and clearance guards for local route changes. */
export function routeSpace(w:Wire,scene:DetourScene,prior=w.points) {
  const a=scene.pins.get(w.from)!, b=scene.pins.get(w.to)!;
  const u=scene.items.get(a.owner)!, v=scene.items.get(b.owner)!;
  // Shared fans, frame anchors, buses and labelled runs need coordinated edits.
  if (w.labelBox || a.fan || b.fan || u===v || u.kind!=='node' || v.kind!=='node') return;
  // Stage 5 breaks equal minimum x by network order.
  const crossing=(p:Point,q:Point,s:{w:Wire;a:Point;b:Point})=>scene.order.get(w.id)!<scene.order.get(s.w.id)!
    ? crossingSine(p,q,s.a,s.b) : crossingSine(s.a,s.b,p,q);
  const limits=frameLimits(prior,scene.frames);
  const single=scene.frames.filter(f=>frameTransitions(prior,f)===1);
  const frames=scene.frames.map(r=>({inner:expand(r,-frameGap),outer:expand(r,frameGap)}));
  const inside=(p:Point,r:Rect)=>frameSide(p,r)>=0;
  const clearSite=(p:Point)=>frames.every(f=>frameSide(p,f.outer)<=0||inside(p,f.inner));
  // A common enclosing frame cannot supply an exterior waypoint.
  // Both sides of the clear band admit equality at frameGap.
  const outerFrames=scene.frames.filter(f=>!inside(prior[0]!,f)||!inside(prior.at(-1)!,f));
  function* titleSites(pin:Terminal) {
    const p=center(pin);
    for(const f of scene.frames) if(inside(p,f)) yield* corners(f.titleBox,clearance);
  }
  function* frameSites(unit:number,lanes:boolean) {
    // A corner site stands clear of the rim strip of the frame
    // (`rimStrip`, the strip of the rim guard), so a route that turns
    // there passes the corner without following the rim.
    for(const f of outerFrames) yield* corners(f,Math.max(frameGap,rimStrip));
    if(!lanes) return;
    // Heuristic: quarter points on each edge, and quarter-unit
    // steps out to one size unit beyond the frame clearance.
    for(const scale of [1/4,1/2,3/4,1]) for(const f of outerFrames) {
      const offset=frameGap+scale*unit;
      for(const t of [1/4,1/2,3/4]) {
        const x=f.x+t*f.w,y=f.y+t*f.h;
        yield {x:f.x-offset,y};
        yield {x:f.x+f.w+offset,y};
        yield {x,y:f.y-offset};
        yield {x,y:f.y+f.h+offset};
      }
    }
  }
  const endpoints=(r:Rect)=>r===a || r===b;

  function clearEdge(p:Point,q:Point,start:Terminal|undefined,end:Terminal|undefined,
    blocked:(sine:number|undefined,bend:Point|undefined)=>boolean) {
    if((start && !outward(start,p,q)) || (end && !outward(end,q,p))) return false;
    const box=span(p,q);
    const edge={a:p,b:q,minX:box.x,maxX:box.x+box.w,minY:box.y,maxY:box.y+box.h};
    // A cheaper illegal route must not close a site before a legal one
    // can reach it. With one required transition, neither a through-cut
    // nor a return to the start side can be part of a valid path.
    for(const f of single) {
      const from=frameSide(p,f),to=frameSide(q,f);
      if(from<0 && to<0 && entersFrame(p,q,f)) return false;
      if(from*to<0 && to===frameSide(prior[0]!,f)) return false;
    }
    if(limits.inside.some(r=>!inside(p,r)||!inside(q,r)) ||
       limits.outside.some(r=>hits(p,q,r)) ||
       frames.some(f=>enters(edge,f.outer) && !hits(p,q,f.inner))) return false;
    // Only a terminal's incident edge may leave the owner's clearance band.
    if(scene.blocked(box,r=>!endpoints(r) && !(start && r===u) && !(end && r===v) &&
      enters(edge,expand(r,clearance)))) return false;
    return !scene.occupied(box,s=>{
      if(s.w===w) return false;
      const sine=crossing(p,q,s);
      return sine===0 || mergedRun(p,q,s.a,s.b,(cableWidth(s.w.primary)+cableWidth(w.primary))/2) ||
        blocked(sine,s.bend?s.a:undefined);
    });
  }
  // A paid route can add at most one crossing per removed bend.
  function load() {
    let count=0,bends=0;
    for(let i=1;i<w.points.length;i++) {
      const p=w.points[i-1]!,q=w.points[i]!;
      if(i>1 && isBend(w.points[i-2]!,p,q)) bends++;
      scene.occupied(span(p,q),s=>{
        if(s.w!==w && crossing(p,q,s)) count++;
        return false;
      });
    }
    return {count,bends,limit:count+bends};
  }
  const allowed=(points:Point[])=>keepsTransitions(prior,points,scene.frames);
  return {a,b,u,v,frameSites,titleSites,crossing,clearEdge,clearSite,endpoints,load,allowed,
    starts:(work:GraphWork,slide=false)=>slots(a,u,b,w,scene,work,slide),
    ends:(work:GraphWork,slide=false)=>slots(b,v,a,w,scene,work,slide)};
}

/** One graph for each wire. The first search minimizes distance. The second
 * uses offset lanes, a crossing limit and a turn price to find a simpler path.
 * Only the complete drawing can decide if either route wins. */
export function detourGraph(d:Drawing,w:Wire,unit:number,scene=detourScene(d)) {
  const space=routeSpace(w,scene);
  if(!space) return;
  const {clearEdge,clearSite,endpoints,load,allowed,frameSites,starts:from,ends:to}=space;
  // `shut`: sites (as "x,y") the search may not use, so a route whose
  // bend a guard refused can be searched once more without that bend.
  function search(work:GraphWork,limit:number,limited:boolean,shut?:ReadonlySet<string>):Route|undefined {
    const starts=from(work),ends=to(work);
    if(work.scanExhausted) return;
    const maxLoad=limited?load().limit:0;
    const first=starts.length,last=first+ends.length;
    const path=[...starts.map(center),...ends.map(center)];
    const nearest=(p:Point,lo:number,hi:number)=>{
      let best=Infinity;
      for(let i=lo;i<hi;i++) best=Math.min(best,distance(p,path[i]!));
      return best;
    };
    const seen=new Set<string>();
    function* sites() {
      yield* frameSites(unit,limited);
      for(const box of limited?scene.boxes:scene.blocks) {
        if(endpoints(box)) continue;
        yield* limited?laneSites(box,unit):corners(box,clearance);
      }
    }
    for(const p of sites()) {
      if(!scan(work)) return;
      const key=p.x+","+p.y;
      if(seen.has(key) || shut?.has(key)) continue;
      seen.add(key);
      if(nearest(p,0,first)+nearest(p,first,last)>limit ||
        p.x<d.canvas.x || p.y<d.canvas.y || p.x>d.canvas.x+d.canvas.w || p.y>d.canvas.y+d.canvas.h ||
        !clearSite(p)) continue;
      const at={...p,w:0,h:0};
      if(scene.blocked(at,r=>!endpoints(r) && overlaps(at,expand(r,clearance))) ||
         (limited && scene.occupied(at,s=>s.w!==w && nearSegment(p,s.a,s.b)))) continue;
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
        points.reverse();
        if(!allowed(points)) continue;
        return {points,start:starts[k]!,end:ends[i-first]!,length:lengths[i]!};
      }
      const p=path[i]!;
      for(let j=first;j<path.length;j++) {
        if(!scan(work)) return;
        if(closed[j]) continue;
        const q=path[j]!,step=distance(p,q);
        const length=lengths[i]!+step;
        // Search heuristic only. One size unit for a turn or crowded bend,
        // two for a crossing, to seek a different trade from shortest length.
        const bend=i>=last && isBend(path[prev[i]!]!,p,q);
        let score=cost[i]!+step+(limited && bend ? unit : 0);
        if(length+h[j]!>limit || score>=cost[j]! || shortEdge(p,q)) continue;
        if(work.probes>=work.limit) { work.exhausted=true; return; }
        work.probes++;
        let count=counts[i]!;
        if(!clearEdge(p,q,i<first?starts[i]:undefined,j<last?ends[j-first]:undefined,(sine,turn)=>{
          if(!limited) return false;
          if(turn && nearSegment(turn,p,q)) score+=unit;
          return sine!==undefined && (sine<minimumSine || ++count>maxLoad);
        })) continue;
        if(limited) score+=(count-counts[i]!)*2*unit;
        if(score>=cost[j]!) continue;
        cost[j]=score; counts[j]=count; lengths[j]=length; prev[j]=i;
        heap.push(score+h[j]!,j);
      }
    }
  }
  return search;
}
