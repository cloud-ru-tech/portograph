import { frameEnds } from '../attachment.js';
import { labelSpot } from './angular.js';
import { bankMoves } from './banks.js';
import { compose, finishDrawing, type Metrics } from './evaluate.js';
import { center } from './place.js';
import { refine } from './refine.js';
import { expand, overlaps } from './routing/labels.js';
import { hits } from './routing/visibility.js';
import type { Body, Drawing, Face, Network, Point, Rect, Terminal, Wire } from './types.js';

const opposite = {N:'S', S:'N', W:'E', E:'W'} as const;
const axisOf = (side: Face) => side==='N' || side==='S' ? 'x' : 'y';
const epsilon = 1e-5;
type Axis = 'x'|'y';
export type LocalMove = 'align'|'shift'|'swap'|'turn'|'order'|'reroute'|'bank';
type Action = Exclude<LocalMove,'reroute'>;
interface Change { action: Action; pins: Terminal[]; items?: Body[] }
interface State { drawing: Drawing; metrics: Metrics }

function faces(p: Terminal, q: Point) {
  const c=center(p), x=q.x-c.x, y=q.y-c.y;
  const normal = {N:-y,S:y,W:-x,E:x}[p.side];
  return normal>Math.hypot(x,y)*0.22;
}

/** Count actual straight, axis-aligned runs, not merely aligned endpoints. */
export function straightRuns(d: Drawing) {
  return d.links.filter(w=>{
    const a=w.points[0]!, b=w.points.at(-1)!;
    return (['x','y'] as const).some(k=>Math.abs(a[k]-b[k])<epsilon &&
      w.points.every(p=>Math.abs(p[k]-a[k])<epsilon));
  }).length;
}

function room(p: Terminal, b: Body, ports: Terminal[]) {
  const axis=axisOf(p.side), size=axis==='x'?'w':'h';
  const half=p[size]/2;
  const inset=half+Math.min(half,4);
  let lo=b[axis]+inset, hi=b[axis]+b[size]-inset;
  for(const other of ports) {
    if(other===p || other.side!==p.side) continue;
    if(other[axis]<p[axis]) lo=Math.max(lo,other[axis]+other[size]+4+half);
    else hi=Math.min(hi,other[axis]-4-half);
  }
  return {lo,hi};
}

function move<T extends Rect>(box:T,dx:number,dy:number): T {
  return {...box,x:box.x+dx,y:box.y+dy};
}

function proposals(d: Drawing, crossings: number) {
  const bodies=new Map(d.items.map(b=>[b.id,b]));
  const pins=new Map(d.pins.map(p=>[p.id,p]));
  const banks=new Map(d.items.map(b=>[b.id,[] as Terminal[]]));
  for (const p of d.pins) banks.get(p.owner)!.push(p);
  const mobile=d.items.filter(b=>b.kind==='node' && banks.get(b.id)!.some(p=>p.active)
    && !banks.get(b.id)!.some(p=>p.fan));
  const align: Change[]=[], shifts: Change[]=[], swaps: Change[]=[], turns: Change[]=[], orders: Change[]=[];
  const translate=(b:Body, dx:number, dy:number)=>({
    body:{...move(b,dx,dy),titleBox:move(b.titleBox,dx,dy)},
    pins:banks.get(b.id)!.map(p=>move(p,dx,dy)),
  });
  const shifted=new Set<string>();
  function shift(b: Body, axis: Axis, delta: number) {
    if(!mobile.includes(b) || Math.abs(delta)>(axis==='x'?b.w:b.h)) return;
    // Do not pull a single device out of an established row or column.
    if(mobile.some(o=>o!==b && o.parent===b.parent && Math.abs(center(o)[axis]-center(b)[axis])<epsilon)) return;
    const key=JSON.stringify([b.id,axis,delta]);
    if(shifted.has(key)) return;
    shifted.add(key);
    const m=translate(b,axis==='x'?delta:0,axis==='y'?delta:0);
    shifts.push({action:'shift',items:[m.body],pins:m.pins});
  }
  for(const w of d.links) {
    const a=pins.get(w.from)!, b=pins.get(w.to)!;
    const u=bodies.get(a.owner)!, v=bodies.get(b.owner)!;
    if(a.fan || b.fan || u.kind!=='node' || v.kind!=='node' || u===v ||
        opposite[a.side]!==b.side || !faces(a,center(b))) continue;
    const axis=axisOf(a.side), x=center(a)[axis], y=center(b)[axis];
    if(Math.abs(x-y)<epsilon) continue;
    const left=room(a,u,banks.get(u.id)!), right=room(b,v,banks.get(v.id)!);
    const lo=Math.max(left.lo,right.lo), hi=Math.min(left.hi,right.hi);
    if(lo<=hi) {
      const t=Math.max(lo,Math.min(hi,(x+y)/2));
      align.push({action:'align',pins:[{...a,[axis]:a[axis]+t-x},{...b,[axis]:b[axis]+t-y}]});
    }
    shift(u,axis,y-x);
    shift(v,axis,x-y);
  }
  if(crossings || d.links.some(w=>w.points.length>2)) {
    for(const b of mobile) {
      const bank=banks.get(b.id)!, mid=center(b);
      // A half turn preserves measured port sizes and text gravity.
      const flip=<T extends Rect>(r:T)=>move(r,2*(mid.x-center(r).x),2*(mid.y-center(r).y));
      turns.push({action:'turn',items:[{...b,titleBox:flip(b.titleBox)}],
        pins:bank.map(p=>({...flip(p),side:opposite[p.side]}))});
      for(const side of ['N','S','E','W'] as const) {
        const axis=axisOf(side);
        const row=bank.filter(p=>p.side===side).sort((a,b)=>a[axis]-b[axis]);
        for(let i=1;i<row.length;i++) {
          const a=row[i-1]!, z=row[i]!;
          if(!a.active || !z.active || a.w!==z.w || a.h!==z.h) continue;
          orders.push({action:'order',pins:[{...a,[axis]:z[axis]},{...z,[axis]:a[axis]}]});
        }
      }
      const near=mobile.filter(o=>o!==b && o.parent===b.parent);
      const distance=(o:Body)=>Math.hypot(mid.x-center(o).x,mid.y-center(o).y);
      for(const o of near.sort((a,b)=>distance(a)-distance(b)).slice(0,4)) {
        if(b.id>o.id) continue;
        const dx=center(o).x-mid.x, dy=center(o).y-mid.y;
        const one=translate(b,dx,dy), two=translate(o,-dx,-dy);
        swaps.push({action:'swap',items:[one.body,two.body],pins:[...one.pins,...two.pins]});
      }
    }
  }
  // Share the budget between different kinds of moves even on large sheets.
  const result: Change[]=[];
  // Whole banks can align together. Keep the individual moves as fallbacks
  // if an obstruction or crowded label prevents the combined edit.
  if(align.length>1) result.push({action:'align',pins:align.flatMap(m=>m.pins)});
  const buckets=[align,shifts,orders,swaps,turns];
  for(let i=0;buckets.some(list=>i<list.length);i++)
    for(const list of buckets) if(list[i]) result.push(list[i]!);
  return result;
}

function segmentsHit(w: Wire,r:Rect) {
  return w.points.some((p,i)=>i>0 && hits(w.points[i-1]!,p,r));
}

/** Try a direct reroute only for the incident wires. Other routes, including
 * all shared fan-outs and boundary taps, are obstacles and stay fixed. */
function trial(net: Network, d: Drawing, change: Change): State | undefined {
  const moved=new Map(change.pins.map(p=>[p.id,p]));
  const bodies=new Map(change.items?.map(b=>[b.id,b]));
  const pins=d.pins.map(p=>moved.get(p.id)??p);
  const items=d.items.map(b=>bodies.get(b.id)??b);
  const byId=new Map(pins.map(p=>[p.id,p]));
  for(const b of bodies.values()) {
    if(items.some(o=>o!==b && o.parent===b.parent && overlaps(o,expand(b,16)))) return;
    const parent=items.find(o=>o.id===b.parent);
    if(parent && !inside(expand(b,6),parent)) return;
  }
  for(const p of moved.values()) {
    if(pins.some(q=>p!==q && overlaps(expand(p,3),q))) return;
    const owner=items.find(b=>b.id===p.owner)!;
    if(items.some(b=>b!==owner && b.parent===owner.parent && overlaps(expand(p,6),b))) return;
  }
  const touched: Wire[]=[];
  const solids=items.map(b=>b.kind==='group'?b.titleBox:b);
  const links: Wire[]=[];
  const {onFrame}=frameEnds(items);
  for(const wire of d.links) {
    const w={...wire};
    delete w.trace;
    links.push(w);
    if(!moved.has(w.from) && !moved.has(w.to)) {
      if(change.pins.some(p=>segmentsHit(w,expand(p,2))) ||
          change.items?.some(b=>b.id!==byId.get(w.from)!.owner && b.id!==byId.get(w.to)!.owner &&
            segmentsHit(w,expand(b.kind==='group'?b.titleBox:b,2)))) return;
      continue;
    }
    const a=byId.get(w.from)!, b=byId.get(w.to)!;
    const x=center(a), y=center(b);
    if(a.fan || b.fan || onFrame(a) || onFrame(b) || a.owner===b.owner) return;
    const clear=(u:Point,v:Point)=>!items.some((o,i)=>o.id!==a.owner && o.id!==b.owner &&
      hits(u,v,expand(solids[i]!,2))) && !pins.some(p=>p!==a && p!==b && hits(u,v,expand(p,2)));
    if(faces(a,y) && faces(b,x) && clear(x,y)) w.points=[x,y];
    else {
      // The old middle section can still be the best way around a wall.
      // Reconnect only the leads, checking their faces and clearances.
      if(change.action==='align' || change.action==='bank' || wire.points.length<3) return;
      const first=wire.points[1]!,last=wire.points.at(-2)!;
      if(!faces(a,first) || !faces(b,last) || !clear(x,first) || !clear(last,y)) return;
      w.points=[x,...wire.points.slice(1,-1),y];
    }
    delete w.labelBox;
    touched.push(w);
  }
  const frames=items.filter(b=>b.kind==='group');
  for(const w of touched) if(w.label) {
    const box=labelSpot(w.label,w.points,r=>{
      // labelSpot leaves a four-pixel gap. Keep the padded box strictly
      // inside it so a horizontal cable cannot touch its own exclusion.
      const pad=expand(r,3);
      return !solids.some(b=>overlaps(b,pad)) && !pins.some(p=>overlaps(p,pad)) &&
        !frames.some(f=>overlaps(f,pad) && !inside(pad,f)) &&
        !links.some(l=>(l.labelBox && overlaps(l.labelBox,pad)) || segmentsHit(l,pad));
    });
    if(!box) return;
    w.labelBox=box;
  }
  const drawing=compose(net,{items,pins},links);
  const {metrics,errors}=finishDrawing(net,drawing);
  if(!errors.length) return {drawing,metrics};
}

function inside(a:Rect,b:Rect) {
  return a.x>=b.x && a.y>=b.y && a.x+a.w<=b.x+b.w && a.y+a.h<=b.y+b.h;
}

function preserves(m: Metrics, prev: Metrics) {
  return m.crossings<=prev.crossings && m.shallowCrossings<=prev.shallowCrossings &&
    m.maxCrossingsPerLink<=prev.maxCrossingsPerLink && m.crowdedBends<=prev.crowdedBends &&
    m.bends<=prev.bends && m.againstFlow<=prev.againstFlow && m.area<=prev.area+epsilon &&
    m.cost<=prev.cost;
}

/** Refine a shortlisted drawing. A successful step must improve a visible measure
 * on real routes and keep the original drawing available for comparison. */
export function improvePlacement(net: Network, initial: State) {
  let best=initial, straight=straightRuns(initial.drawing);
  const actions: LocalMove[]=[];
  const n=net.links.length+net.items.length+net.pins.length;
  let budget=Math.min(400,Math.floor(24_000_000/(n*n)));
  for(let pass=0;pass<8 && budget>0;pass++) {
    const start=best;
    const existing=straight;
    let action: Action | undefined;
    for(const change of proposals(start.drawing,start.metrics.crossings)) {
      if(--budget<0) break;
      const next=trial(net,start.drawing,change);
      if(!next) continue;
      const m=next.metrics;
      if(!preserves(m,start.metrics) || m.cost>best.metrics.cost) continue;
      const aligned=straightRuns(next.drawing);
      if(aligned<existing || (aligned<=straight && m.crossings>=best.metrics.crossings &&
          m.bends>=best.metrics.bends)) continue;
      best=next;
      straight=aligned;
      action=change.action;
    }
    if(!action) break;
    actions.push(action);
  }
  // Packed ports may have no individual travel. Try the entire bank
  // once the smaller edits have settled, even if none of them worked.
  let attempts=Math.min(32,Math.floor(4_000_000/(n*n)));
  while(attempts>0) {
    let accepted=false;
    for(const change of bankMoves(best.drawing)) {
      if(--attempts<0) break;
      const next=trial(net,best.drawing,change);
      if(!next || !preserves(next.metrics,best.metrics)) continue;
      const aligned=straightRuns(next.drawing);
      if(aligned<=straight) continue;
      best=next;
      straight=aligned;
      actions.push('bank');
      accepted=true;
      break;
    }
    if(!accepted) break;
  }
  if(!actions.length) return;
  // A move may clear a shorter path around a neighbour. Reopen just the
  // affected detours and retain the accepted placement if this fails.
  const detours=new Set(best.drawing.links.filter((w,i)=>w.points.length>2 &&
    w.points!==initial.drawing.links[i]!.points).map(w=>w.id));
  if(detours.size) {
    const scene=refine(best.drawing,detours);
    const drawing=compose(net,scene,scene.links);
    const {metrics,errors}=finishDrawing(net,drawing);
    if(!errors.length && preserves(metrics,best.metrics) && metrics.length<=best.metrics.length &&
        (metrics.bends<best.metrics.bends || metrics.crossings<best.metrics.crossings) &&
        straightRuns(drawing)>=straight) {
      best={drawing,metrics};
      actions.push('reroute');
    }
  }
  // Reordering terminals can put a diagonal against an existing elbow
  // after candidate routing. Recheck the winning placement once.
  if(best.metrics.crowdedBends) {
    const drawing={...best.drawing,links:best.drawing.links.map(({trace,...wire})=>wire)};
    const {metrics,errors}=finishDrawing(net,drawing,true);
    if(!errors.length && metrics.crowdedBends<best.metrics.crowdedBends && preserves(metrics,best.metrics))
      best={drawing,metrics};
  }
  return {drawing:best.drawing,metrics:best.metrics,actions};
}
