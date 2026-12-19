import { compose, finishDrawing, type Metrics } from './evaluate.js';
import { hits } from './routing/visibility.js';
import { cableWidth, clearance, nearSegment, shallowSine } from './strokes.js';
import type { Drawing, Network, Point, Rect, Terminal, Wire } from './types.js';

type Candidate = { drawing: Drawing; metrics: Metrics };
interface Run {
  wire: Wire;
  i: number; // start waypoint
  a: Point;
  b: Point;
  left: number;
  right: number;
  top: number;
  bottom: number;
  length: number;
  bend: boolean;
  from?: string;
  to?: string;
}
interface Contact { run: Run; other: Run; bend: boolean }

const inside = (p:Point,r:Rect) => p.x>=r.x-1e-5 && p.x<=r.x+r.w+1e-5 &&
  p.y>=r.y-1e-5 && p.y<=r.y+r.h+1e-5;

// Trim terminal ink before measuring how long two visible strokes travel together.
function exit(a:Point,b:Point,r:Rect) {
  const x=b.x-a.x, y=b.y-a.y;
  const t=Math.min(x ? ((x>0?r.x+r.w:r.x)-a.x)/x : Infinity,
                   y ? ((y>0?r.y+r.h:r.y)-a.y)/y : Infinity);
  return t>=1 ? b : {x:a.x+x*t,y:a.y+y*t};
}

export function visibleRuns(wire:Wire,start?:Terminal,end?:Terminal) {
  const result:Run[]=[];
  const p=wire.points, last=p.length-2;
  for(let i=0;i<=last;i++) {
    const u=p[i]!, v=p[i+1]!, prev=p[i-1];
    const from=start && i<=1 && inside(u,start) ? start : undefined;
    const to=end && i>=last-1 && inside(v,end) ? end : undefined;
    if((from && inside(v,from)) || (to && inside(u,to))) continue;
    const a=from?exit(u,v,from):u, b=to?exit(v,u,to):v;
    const length=Math.hypot(b.x-a.x,b.y-a.y);
    if(length<1e-5) continue;
    const bend=!!prev && !from && Math.abs((u.x-prev.x)*(v.y-u.y)-(u.y-prev.y)*(v.x-u.x))>1e-5;
    result.push({wire,i,a,b,length,bend,from:from?.id,to:to?.id,
      left:Math.min(a.x,b.x),right:Math.max(a.x,b.x),top:Math.min(a.y,b.y),bottom:Math.max(a.y,b.y)});
  }
  return result;
}

function runs(d:Drawing) {
  const pins=new Map(d.pins.map(p=>[p.id,p]));
  const result=d.links.flatMap(w=>visibleRuns(w,pins.get(w.from),pins.get(w.to)));
  return result.sort((s,t)=>s.left-t.left);
}

// Project onto the longer leg. Count only sustained, same-side approaches.
// A sign change within the common span is an actual crossing, even at a low angle.
export const debtSpan=64; // projected px at which clearance debt saturates
export const sustained=16; // minimum projected contact in px
type Stroke = Pick<Run,'a'|'b'|'length'|'wire'>;
export function approach(s:Stroke,t:Stroke):{length:number;depth:number;contact:number}|undefined {
  if(s.length<t.length) return approach(t,s);
  if(t.length<sustained) return;
  const x=(s.b.x-s.a.x)/s.length, y=(s.b.y-s.a.y)/s.length;
  const u=t.b.x-t.a.x, v=t.b.y-t.a.y, normal=x*v-y*u;
  if(Math.abs(normal)>shallowSine*t.length) return;
  const dx=t.a.x-s.a.x, dy=t.a.y-s.a.y;
  const start=dx*x+dy*y, span=u*x+v*y;
  const lo=Math.max(0,Math.min(start,start+span)), hi=Math.min(s.length,Math.max(start,start+span));
  if(hi-lo<sustained) return;
  const height=x*dy-y*dx, slope=normal/span;
  const a=height+(lo-start)*slope, b=height+(hi-start)*slope;
  if(a*b<=0) return;
  const ink=(cableWidth(s.wire.primary)+cableWidth(t.wire.primary))/2;
  const gap=clearance+ink;
  const near=Math.min(Math.abs(a),Math.abs(b)), far=Math.max(Math.abs(a),Math.abs(b));
  if(near>=gap) return;
  const length=far<=gap ? hi-lo : (gap-near)/Math.abs(slope);
  if(length<sustained) return;
  const contact=near>=ink?0:far<=ink?hi-lo:(ink-near)/Math.abs(slope);
  return {length,depth:gap-(near+Math.min(far,gap))/2,contact};
}

export function strokeDebt(s:Stroke,t:Stroke):number {
  const run=approach(s,t);
  return run ? Math.min(1,run.length/debtSpan)*run.depth/clearance : 0;
}

function scan(d:Drawing, contacts?:Contact[]) {
  const segments=runs(d), margin=clearance+cableWidth(true);
  let total=0;
  for(let i=0;i<segments.length;i++) {
    const s=segments[i]!;
    for(let j=i+1;j<segments.length;j++) {
      const t=segments[j]!;
      if(t.left>s.right+margin) break;
      if(s.wire===t.wire || s.top>t.bottom+margin || t.top>s.bottom+margin ||
         (s.from && (s.from===t.from || s.from===t.to)) ||
         (s.to && (s.to===t.from || s.to===t.to))) continue;
      const value=strokeDebt(s,t);
      total+=value;
      if(!contacts) continue;
      if(s.bend && nearSegment(s.a,t.a,t.b)) contacts.push({run:s,other:t,bend:true});
      if(t.bend && nearSegment(t.a,s.a,s.b)) contacts.push({run:t,other:s,bend:true});
      if(value) contacts.push({run:s,other:t,bend:false});
    }
  }
  return total;
}

/** Lower is better. One unit approximates 64 px of strokes with no daylight. */
export function clearanceDebt(d:Drawing):number { return scan(d); }

function shifts(d:Drawing,contacts:Contact[],limit:number) {
  const frames=d.items.filter(b=>b.kind==='group');
  const moves=new Map<string,{wire:Wire;points:Point[]}>();
  function move(wire:Wire,i:number,j:number,x:number,y:number) {
    const p=wire.points;
    if(wire.labelBox || i<=0 || j>=p.length-1 || Math.hypot(x,y)<0.25) return;
    const points=p.slice();
    for(let k=i;k<=j;k++) {
      const a=p[k]!, b={x:a.x+x,y:a.y+y};
      if(d.pins.some(r=>inside(a,r)||inside(b,r)) || frames.some(r=>inside(a,r)!==inside(b,r))) return;
      points[k]=b;
    }
    for(let k=i;k<=j+1;k++) {
      const a=p[k-1]!, b=p[k]!, c=points[k-1]!, e=points[k]!;
      // Preserve square runs and avoid folding a short lead back over itself.
      if((Math.abs(a.x-b.x)<1e-5 && Math.abs(c.x-e.x)>1e-5) ||
         (Math.abs(a.y-b.y)<1e-5 && Math.abs(c.y-e.y)>1e-5) ||
         (b.x-a.x)*(e.x-c.x)+(b.y-a.y)*(e.y-c.y)<=0 ||
         frames.some(r=>hits(a,b,r)!==hits(c,e,r))) return;
    }
    moves.set(JSON.stringify([wire.id,i,j,x,y]),{wire,points});
  }
  function lane(wire:Wire,i:number,x:number,y:number) {
    const a=wire.points[i], b=wire.points[i+1];
    if(!a || !b) return;
    if(Math.abs(a.x-b.x)<1e-5) y=0;
    if(Math.abs(a.y-b.y)<1e-5) x=0;
    move(wire,i,i+1,x,y);
  }
  for(const step of [4,2,6]) for(const {run:s,other:t,bend} of contacts) {
    // Push the elbow away from the passing cable, or translate the passing lane.
    const nx=(t.a.y-t.b.y)/t.length, ny=(t.b.x-t.a.x)/t.length;
    const sign=(s.a.x-t.a.x)*nx+(s.a.y-t.a.y)*ny<0?-1:1;
    const x=nx*step*sign, y=ny*step*sign;
    if(bend) {
      const p=s.wire.points;
      const neighbors=[p[s.i-1]!,p[s.i+1]!];
      const horizontal=neighbors.some(q=>Math.abs(q.y-s.a.y)<1e-5);
      const vertical=neighbors.some(q=>Math.abs(q.x-s.a.x)<1e-5);
      move(s.wire,s.i,s.i,vertical?0:x,horizontal?0:y);
      if(horizontal || vertical) {
        lane(s.wire,s.i-1,x,y);
        lane(s.wire,s.i,x,y);
      }
    } else lane(s.wire,s.i,x,y);
    lane(t.wire,t.i,-x,-y);
    if(moves.size>=limit) return moves.values();
  }
  return moves.values();
}

// A full check of a dense drawing can cost hundreds of milliseconds.
// Screen a small batch against the fixed runs, then validate it as a unit.
// Keep at most one move per wire. The final scan catches interactions.
function batch(d:Drawing,contacts:Contact[]) {
  const fixed=runs(d);
  const changes=new Map<Wire,Point[]>();
  const margin=clearance+cableWidth(true);
  for(const {wire,points} of shifts(d,contacts.slice(0,128),32)) {
    if(changes.has(wire) || points.length>12) continue;
    const changed=runs({...d,links:[{...wire,points}]});
    const clear=changed.every(s=>fixed.every(t=>{
      if(t.wire===wire || s.right+margin<t.left || t.right+margin<s.left ||
         s.top>t.bottom+margin || t.top>s.bottom+margin) return true;
      return !(s.bend && nearSegment(s.a,t.a,t.b)) &&
             !(t.bend && nearSegment(t.a,s.a,s.b)) && !strokeDebt(s,t);
    }));
    if(clear) changes.set(wire,points);
  }
  return changes;
}

export function improveClearance(net:Network,base:Candidate,attempts:number):Candidate|undefined {
  const n=base.drawing.links.length;
  if(!(attempts>=1) || n<2 || n>1100) return;
  const segments=base.drawing.links.reduce((sum,w)=>sum+w.points.length-1,0);
  if(segments>3300) return;
  let left=Math.min(Math.floor(attempts),segments>2000?1:n>=220?2:n>80?4:24);
  let best=base;
  while(left>0) {
    const contacts:Contact[]=[];
    const before=scan(best.drawing,contacts);
    contacts.sort((a,b)=>Number(b.bend)-Number(a.bend));
    const a=best.metrics;
    if(!contacts.length) break;
    const moves=n>=220 ? [batch(best.drawing,contacts)] :
      Array.from(shifts(best.drawing,contacts,left),({wire,points})=>new Map([[wire,points]]));
    for(const changes of moves) {
      if(!changes.size || left<=0) break;
      left--;
      const links=best.drawing.links.map(w=>{
        const copy={...w,points:changes.get(w)??w.points};
        delete copy.trace;
        return copy;
      });
      const drawing=compose(net,best.drawing,links);
      const {errors,metrics:b}=finishDrawing(net,drawing);
      if(errors.length || b.crossings>a.crossings || b.shallowCrossings>a.shallowCrossings ||
         b.maxCrossingsPerLink>a.maxCrossingsPerLink || b.bends>a.bends || b.traceTurns>a.traceTurns ||
         b.crowdedBends>a.crowdedBends || b.cost>base.metrics.cost+0.02) continue;
      const after=clearanceDebt(drawing);
      if(after>before+1e-8 || (b.crowdedBends===a.crowdedBends && after>=before-1e-8)) continue;
      best={drawing,metrics:b};
      break;
    }
    if(best.metrics===a) break;
  }
  return best===base?undefined:best;
}
