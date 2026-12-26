import { frameEnds } from '../attachment.js';
import type { Drawing, Network, Point, Rect, Wire } from './types.js';
import { compose, finishDrawing, type Metrics } from './evaluate.js';
import { fitFrames, frameGap, frameInterior } from './frames.js';
import { hits } from './routing/visibility.js';
import { expand } from './routing/labels.js';
import { strokeDebt } from './clearance.js';
import { cableWidth, mergedRun, nearSegment, shallowSine } from './strokes.js';

type State={drawing:Drawing; metrics:Metrics};
type Axis='x'|'y';
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const turn=(a:Point,b:Point,c:Point)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
const depth=(p:Point,r:Rect)=>Math.min(p.x-r.x,r.x+r.w-p.x,p.y-r.y,r.y+r.h-p.y);
const gap=(p:Point,r:Rect)=>Math.abs(depth(p,r));
const span=(r:Rect,axis:Axis)=>axis==='x'?r.w:r.h;
const other=(axis:Axis)=>axis==='x'?'y':'x';
const directions=['x','y'] as const;

/** The half width of the strip along a frame side where a cable follows the
 * rim (px, exclusive edge): `exposure` measures the run inside it. A route
 * site that must pass a frame cleanly stands at least this far out. */
export const rimStrip=6;

// Length of a segment inside a narrow strip along a finite frame side.
// A proper crossing spends very little distance in the strip. A shallow
// diagonal can follow the border for hundreds of pixels between turns.
export function exposure(a:Point,b:Point,r:Rect) {
  let total=0;
  for (const axis of directions) {
    const along=other(axis), normal=b[axis]-a[axis], run=b[along]-a[along];
    if (Math.abs(run)<16 || Math.abs(normal)>Math.abs(run)/3) continue;
    const u=(r[along]-a[along])/run, v=u+span(r,along)/run;
    const left=Math.max(0,Math.min(u,v)), right=Math.min(1,Math.max(u,v));
    if (left>=right) continue;
    for (const edge of [r[axis],r[axis]+span(r,axis)]) {
      const offset=edge-a[axis];
      if (!normal) {
        if (Math.abs(offset)<rimStrip) total+=(right-left)*Math.abs(run);
      } else {
        const t=offset/normal, radius=rimStrip/Math.abs(normal);
        total+=Math.max(0,Math.min(right,t+radius)-Math.max(left,t-radius))*Math.abs(run);
      }
    }
  }
  return total;
}

function segments(wire:Wire) {
  return wire.points.slice(1).map((b,j)=>{
    const a=wire.points[j]!;
    return {wire,a,b,length:distance(a,b)};
  });
}

// Compare only the wires being changed against the surrounding drawing.
// The full check below still decides whether the batch can be published.
function inspect(w:Wire,points:Point[],links:Wire[],frames:Rect[],focus:Point) {
  let room=8;
  let length=0, crossings=0, shallow=0, near=0, debt=0, rim=0;
  const trial=segments({...w,points});
  for (const s of trial) {
    const {a,b}=s;
    length+=s.length;
    for (const r of frames) rim+=exposure(a,b,r);
    const left=Math.min(a.x,b.x)-6, right=Math.max(a.x,b.x)+6;
    const top=Math.min(a.y,b.y)-6, bottom=Math.max(a.y,b.y)+6;
    for(const wire of links) {
      if (wire===w) continue;
      for(let j=1;j<wire.points.length;j++) {
        const c=wire.points[j-1]!,d=wire.points[j]!;
        if(Math.max(c.x,d.x)<left || Math.min(c.x,d.x)>right ||
           Math.max(c.y,d.y)<top || Math.min(c.y,d.y)>bottom) continue;
        if(mergedRun(a,b,c,d,(cableWidth(w.primary)+cableWidth(wire.primary))/2)) return;
        const size=distance(c,d);
        if (a===focus && size>0) {
          const u=Math.max(0,Math.min(1,((a.x-c.x)*(d.x-c.x)+(a.y-c.y)*(d.y-c.y))/(size*size)));
          room=Math.min(room,Math.hypot(a.x-c.x-u*(d.x-c.x),a.y-c.y-u*(d.y-c.y)));
        }
        const u=turn(a,b,c),v=turn(a,b,d);
        if(u*v<0 && turn(c,d,a)*turn(c,d,b)<0) {
          crossings++;
          if(Math.abs(u-v)<shallowSine*size*s.length) shallow++;
        }
        if(nearSegment(a,c,d)||nearSegment(b,c,d)||nearSegment(c,a,b)||nearSegment(d,a,b)) near++;
        debt+=strokeDebt(s,{wire,a:c,b:d,length:size});
      }
    }
  }
  return {length,crossings,shallow,near,debt,rim,room};
}

/** Move a whole square run together. An angled turn can slide on its own. */
function shift(points:Point[],k:number,axis:Axis,amount:number) {
  let start=k,end=k;
  while(start>0 && Math.abs(points[start-1]![axis]-points[k]![axis])<1e-5) start--;
  while(end+1<points.length && Math.abs(points[end+1]![axis]-points[k]![axis])<1e-5) end++;
  if(!start || end===points.length-1) return;
  const moved=points.slice();
  for(let i=start;i<=end;i++){
    const p=points[i]!;
    moved[i]={...p,[axis]:p[axis]+amount};
  }
  return moved;
}

const offsets=[6,9,12,16,20,24,28,32,36,40,48].flatMap(n=>[n,-n]);
const slides=[0,8,-8,20,-20,36,-36,64,-64];

// If a clear strand flanks the turn, sliding only the turn through it would
// introduce two crossings. Try opening the lane from its outer side first.
function neighbor(b:Point,axis:Axis,w:Wire,links:Wire[]) {
  const along=other(axis);
  let nearest: {wire:Wire; index:number; offset:number}|undefined;
  for(const wire of links) {
    if(wire===w)continue;
    for(let i=1;i<wire.points.length;i++) {
      const p=wire.points[i-1]!, q=wire.points[i]!;
      const length=q[along]-p[along], drift=q[axis]-p[axis];
      if(!length || Math.abs(drift)>Math.abs(length)/4)continue;
      const t=(b[along]-p[along])/length;
      if(t<0 || t>1)continue;
      const offset=p[axis]+t*drift-b[axis];
      if(Math.abs(offset)<Math.abs(nearest?.offset??10))
        nearest={wire,index:t>0.5?i:i-1,offset};
    }
  }
  return nearest;
}

// Enter the channel before the corner and leave beyond the opposite one.
// Only replace a through turn. Keep the two original anchors on each side.
function channel(points:Point[],k:number,frame:Rect,axis:Axis,position:number) {
  const along=other(axis), start=frame[along]-10, end=frame[along]+span(frame,along)+10;
  const from=points[k-1]![along], to=points[k+1]![along];
  if(Math.min(from,to)>=start || Math.max(from,to)<=end) return;
  const lane=(value:number)=>({...points[k]!,[axis]:position,[along]:value});
  return [...points.slice(0,k),lane(from<to?start:end),lane(from<to?end:start),...points.slice(k+1)];
}

// Distance to the rim in px, inclusive. Use the same coordinate
// precision as evaluate's box tests, independent of stroke clearance.
const rimTolerance=1e-5;
export function frameSide(p:Point,frame:Rect) {
  const d=depth(p,frame);
  return Math.abs(d)<=rimTolerance?0:Math.sign(d);
}

// Clip the segment to depths strictly above the rim tolerance on both
// axes. A corner graze can span a large bounding box on either axis.
export function entersFrame(a:Point,b:Point,frame:Rect) {
  let lo=0,hi=1;
  for(const axis of directions) {
    const start=frame[axis],end=start+span(frame,axis);
    const u=a[axis],v=b[axis];
    if(Math.max(u,v)-start<=rimTolerance || end-Math.min(u,v)<=rimTolerance) return false;
    if(u===v) continue;
    const left=(start-u+rimTolerance)/(v-u),right=(end-u-rimTolerance)/(v-u);
    lo=Math.max(lo,Math.min(left,right));
    hi=Math.min(hi,Math.max(left,right));
  }
  return lo<hi;
}

/** Count changes between the open interior and the exterior. Ignore
 * rim vertices until the wire takes a side again. Two outside vertices
 * may still cut across the frame on the same straight segment. */
export function frameTransitions(points:Point[],frame:Rect) {
  let side=0,changes=0;
  function see(next:number) {
    if(!next) return;
    if(side && next!==side) changes++;
    side=next;
  }
  for(const [i,b] of points.entries()) {
    if(i && entersFrame(points[i-1]!,b,frame)) see(1);
    see(frameSide(b,frame));
  }
  return changes;
}

/** One crossing is required exactly when the ends are on opposite
 * sides. All other transitions come in unnecessary exit/entry pairs. */
export function keepsTransitions(before:Point[],after:Point[],frames:Rect[]) {
  const extra=(path:Point[],f:Rect)=>Math.floor(frameTransitions(path,f)/2);
  return frames.every(f=>extra(after,f)<=extra(before,f));
}

/** Wholly external and internal wires must stay on their original side. */
export function frameLimits(points:Point[],frames:Rect[]) {
  const touches=(r:Rect)=>points.some((b,i)=>i>0 && hits(points[i-1]!,b,r));
  // Keep disjoint wires disjoint. A corner touch or tangent may stay
  // on the rim, but must not become a cut through the frame.
  const outside=frames.flatMap(r=>{
    if(!touches(r)) return [r];
    const inset=frameInterior(r);
    return touches(inset)?[]:[inset];
  });
  const inside=frames.filter(r=>points.every(p=>frameSide(p,r)>=0));
  return {outside,inside};
}

export function improveFrameRoutes(net:Network,base:State):State|undefined {
  const d=base.drawing,frames=d.items.filter(b=>b.kind==='group');
  if(!frames.length || !d.links.length) return;
  const count=d.links.reduce((n,w)=>n+w.points.length-1,0);
  if(count>3300 || d.items.length+d.pins.length>3000) return;
  // Bound full wire comparisons even on sheets with many nested frames.
  let budget=24;
  const pins=new Map(d.pins.map(p=>[p.id,p]));
  const blocks=d.items.map(b=>expand(b.kind==='group'?b.titleBox:b,-0.001));
  for (const w of d.links) if (w.labelBox) blocks.push(expand(w.labelBox,1));
  const links=d.links.map(w=>({...w}));
  const {onFrame}=frameEnds(d.items);
  const locked=(w:Wire)=>[w.from,w.to].some(id=>pins.get(id)!.fan || onFrame(pins.get(id)!));
  // A shorter path through a neighboring group can suggest a connection
  // there. Preserve both wholly external and wholly internal runs.
  const constraints=new Map<Point[],{outside:Rect[]; inside:Rect[]}>();
  function clear(w:Wire,points:Point[]) {
    let limits=constraints.get(w.points);
    if (!limits) {
      limits=frameLimits(w.points,frames);
      constraints.set(w.points,limits);
    }
    for(let j=1;j<points.length;j++){
      const u=points[j-1]!,v=points[j]!;
      if(u===w.points[j-1] && v===w.points[j])continue;
      if((j<points.length-1 && v!==w.points[j] && frames.some(r=>gap(v,r)<frameGap)) ||
         limits.outside.some(r=>hits(u,v,r)) || limits.inside.some(r=>frameSide(v,r)<0) ||
         blocks.some(r=>hits(u,v,r)) ||
         d.pins.some(t=>t.id!==w.from&&t.id!==w.to&&hits(u,v,t))) return false;
    }
    return true;
  }
  let changed=false,labels=false;
  // A congested wire may trade a few crossings for a clearer turn only
  // from savings already made on this drawing. Recount the whole batch.
  let saved=0, shallow=0;
  for (const w of links) {
    const p=w.points;
    if(locked(w) || (!w.labelBox && (!budget || p.length>32))) continue;
    for (let k=1;k+1<p.length;k++) {
      const b=p[k]!,a=p[k-1]!,c=p[k+1]!;
      const frame=frames.find(r=>gap(b,r)<frameGap);
      if(!frame) continue;
      if(w.labelBox) { labels=true; break; }
      if (!budget) break;
      const before=inspect(w,p,links,frames,b);
      if(!before) continue;
      const parallel=exposure(a,b,frame)+exposure(b,c,frame);
      if(parallel<16 && (before.room>=4 || (!before.near && !before.debt))) continue;
      budget--;
      let best: Point[]|undefined, score=Infinity, dc=0, ds=0;
      let partner: {wire: Wire;points:Point[]}|undefined;
      for(const axis of directions) {
        if(Math.min(Math.abs(b[axis]-frame[axis]),Math.abs(b[axis]-frame[axis]-span(frame,axis)))>=5) continue;
        for(const amount of offsets) for(const slide of slides) {
          let points=shift(p,k,axis,amount);
          if(points && slide) points=shift(points,k,other(axis),slide);
          if(!points || gap(points[k]!,frame)<rimStrip || !clear(w,points)) continue;
          const after=inspect(w,points,links,frames,points[k]!);
          if(!after || after.crossings>base.metrics.maxCrossingsPerLink || after.room<4 || after.crossings>before.crossings+Math.min(4,saved) ||
             after.shallow>before.shallow+Math.min(2,shallow) ||
             after.near>before.near || after.length>before.length+40) continue;
          const now=exposure(points[k-1]!,points[k]!,frame)+exposure(points[k]!,points[k+1]!,frame);
          if(parallel>=16 && now>=parallel-8)continue;
          // Keep the outside of a return clear of the rounded corner too.
          if (parallel>=16 && !hits(points[k-1]!,points[k]!,frame) &&
              !hits(points[k]!,points[k+1]!,frame) &&
              (hits(points[k-1]!,points[k]!,expand(frame,3)) ||
               hits(points[k]!,points[k+1]!,expand(frame,3)))) continue;
          if(parallel<16 && after.near===before.near && after.debt>=before.debt)continue;
          const value=after.rim/40+now/40-after.room*1.5+after.near+after.debt*3+after.crossings+after.shallow*2+
            (Math.abs(slide)+Math.abs(amount))/16+after.length/100;
          if(value<score){score=value;best=points;dc=before.crossings-after.crossings;ds=before.shallow-after.shallow;}
        }
        if(best || before.crossings || parallel<32)continue;
        const beside=neighbor(b,axis,w,links);
        if(!beside || beside.wire.labelBox || locked(beside.wire))continue;
        const {wire,index,offset}=beside;
        if(!index || index===wire.points.length-1 || wire.points.length>32)continue;
        const initial=inspect(wire,wire.points,links,frames,wire.points[index]!);
        if(!initial) continue;
        const sign=Math.sign(offset);
        const edge=frame[axis]+(sign>0?span(frame,axis):0);
        if(Math.abs(b[axis]-edge)>=5) continue;
        for(const spacing of [8,7,6]) {
          const inner=channel(p,k,frame,axis,edge+sign*spacing);
          const outer=channel(wire.points,index,frame,axis,edge+sign*spacing*2);
          if(!inner || !outer || !clear(w,inner) || !clear(wire,outer))continue;
          const paired=links.map(l=>l===wire?{...wire,points:outer}:l);
          const after=inspect(w,inner,paired,frames,inner[k]!);
          if(!after || after.crossings || after.near || after.room<5 || after.rim>=before.rim/2) continue;
          const otherLinks=links.map(l=>l===w?{...w,points:inner}:l);
          const adjacent=inspect(wire,outer,otherLinks,frames,outer[index]!);
          if(!adjacent || adjacent.room<4 || adjacent.crossings>initial.crossings || adjacent.near>initial.near ||
             adjacent.shallow>initial.shallow || adjacent.rim>initial.rim)continue;
          best=inner;
          partner={wire,points:outer};
          break;
        }
        if(partner)break;
      }
      if(best) {
        if(partner) partner.wire.points=partner.points;
        saved+=dc;
        shallow+=ds;
        w.points=best;
        changed=true;
        break;
      }
    }
  }
  let result=base;
  if(changed) {
    for(const w of links) delete w.trace;
    const drawing=compose(net,d,links);
    const {errors,metrics:m}=finishDrawing(net,drawing);
    const old=base.metrics;
    if(!errors.length && m.crossings<=old.crossings && m.maxCrossingsPerLink<=old.maxCrossingsPerLink &&
       m.shallowCrossings<=old.shallowCrossings && m.crowdedBends<=old.crowdedBends)
      result={drawing,metrics:m};
  }
  if(labels) result=fitFrames(net,result.drawing,'captions')??result;
  return result===base?undefined:result;
}
