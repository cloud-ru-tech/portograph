import { strokeDebt } from './clearance.js';
import { nearSegment } from './strokes.js';
import { compose, finishDrawing, shallowSine, type Metrics } from './evaluate.js';
import { hits } from './routing/visibility.js';
import { expand } from './routing/labels.js';
import { center } from './place.js';
import type { Body, Drawing, Network, Point, Terminal, Wire } from './types.js';

type Result = { drawing: Drawing; metrics: Metrics };
const distance = (a: Point,b: Point) => Math.hypot(b.x-a.x,b.y-a.y);
const turn = (a: Point,b: Point,c: Point) => (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
const length = (p: Point[]) => p.slice(1).reduce((sum,b,i)=>sum+distance(p[i]!,b),0);

/** A proper crossing returns its sine. Zero marks contact at a bend or a
 * shared run. Disjoint segments return undefined. */
export function crossingSine(a:Point,b:Point,c:Point,d:Point,add?:(shallow:boolean,sine:number)=>void) {
  const u=turn(a,b,c), v=turn(a,b,d);
  if (u*v>0) return;
  const p=turn(c,d,a), q=turn(c,d,b);
  if (p*q>0) return;
  if (u*v<0 && p*q<0) {
    const x=distance(a,b), y=distance(c,d);
    const sine=Math.abs(u-v)/(x*y);
    add?.(Math.abs(u-v)<shallowSine*x*y,sine);
    return sine;
  }
  if (Math.max(a.x,b.x)>=Math.min(c.x,d.x) && Math.max(c.x,d.x)>=Math.min(a.x,b.x) &&
      Math.max(a.y,b.y)>=Math.min(c.y,d.y) && Math.max(c.y,d.y)>=Math.min(a.y,b.y)) return 0;
}

// Count proper Xs, including repeated encounters between the same two cables.
// Touches and merged strokes are left to the independent hard check.
export function encounters(p: Point[], q: Point[], add: (shallow: boolean, sine: number)=>void) {
  for (let i=1;i<p.length;i++) {
    const a=p[i-1]!, b=p[i]!;
    for (let j=1;j<q.length;j++) {
      const c=q[j-1]!, d=q[j]!;
      crossingSine(a,b,c,d,add);
    }
  }
}

interface Change { index: number; points: Point[]; pin?: Terminal }

function move(w: Wire,index: number,p: Terminal,to: Terminal): Change {
  const points=w.points.slice();
  const pin={...p,x:to.x,y:to.y,side:to.side};
  points[p.id===w.from?0:points.length-1]=center(pin);
  return {index,points,pin};
}

// Keep both leads available. A chord can skip several corners, or a single
// new elbow can steepen a shallow X without leaving the local corridor.
function* alternatives(points: Point[]) {
  for (let i=0;i<points.length-1;i++) {
    for (let j=i+2;j<points.length;j++) yield [...points.slice(0,i+1),...points.slice(j)];
    const a=points[i]!, b=points[i+1]!, span=distance(a,b);
    if (span<40) continue;
    for (const shift of [0.1,-0.1,0.2,-0.2]) {
      const scale=Math.sign(shift)*Math.min(Math.abs(shift),100/span);
      const bend={x:(a.x+b.x)/2-(b.y-a.y)*scale,y:(a.y+b.y)/2+(b.x-a.x)*scale};
      yield [...points.slice(0,i+1),bend,...points.slice(i+1)];
      if (i>0) yield [...points.slice(0,i),bend,...points.slice(i+1)];
      if (i+2<points.length) yield [...points.slice(0,i+1),bend,...points.slice(i+2)];
    }
  }
}

/** Shortlist by the change in load on both sides of each crossing. Spend
 * full evaluations only on promising moves, retaining disjoint wins. */
export function improveCrossings(net: Network, base: Result, attempts: number): Result | undefined {
  const {links,pins,items}=base.drawing;
  if (!(attempts>=1) || !base.metrics.crossings) return;
  const size=links.reduce((n,w)=>n+w.points.length-1,0);
  if (size>1800 || pins.length+items.length>2400) return;
  let budget=Math.min(Math.floor(attempts),size>700?4:size>350?8:24);
  const byPin=new Map(pins.map(p=>[p.id,p]));
  const ends=links.map(w=>[byPin.get(w.from)!,byPin.get(w.to)!]);
  const uses=new Map<Terminal,number>();
  for (const p of ends.flat()) uses.set(p,(uses.get(p)??0)+1);
  const movable=links.map((w,i)=>!w.labelBox && w.points.length<=9 &&
    ends[i]!.every(p=>!p.fan && p.kind!=='frame' && uses.get(p)===1));
  const neighbors=links.map(()=>[] as number[]);
  const shallow=new Int32Array(links.length);
  for (let i=0;i<links.length;i++) for (let j=0;j<i;j++) {
    encounters(links[i]!.points,links[j]!.points,acute=>{
      neighbors[i]!.push(j);
      neighbors[j]!.push(i);
      if (acute) { shallow[i]!++; shallow[j]!++; }
    });
  }
  const load=neighbors.map(n=>n.length);
  const peak=base.metrics.maxCrossingsPerLink;
  const priority=links.map((_,i)=>i).filter(i=>movable[i] && load[i])
    .sort((i,j)=>load[j]!-load[i]!+4*(shallow[j]!-shallow[i]!));
  const queue: {changes: Change[]; score: number}[]=[];
  const blocks=items.map(b=>expand(b.kind==='group'?b.titleBox:b,-0.001));
  for (const w of links) if (w.labelBox) blocks.push(w.labelBox);
  // Keep routes contained by a frame inside it, including new elbows.
  const frames=items.filter(b=>b.kind==='group');
  const inside=(p: Point,f: Body)=>p.x>=f.x && p.y>=f.y && p.x<=f.x+f.w && p.y<=f.y+f.h;
  const enclosing=links.map(w=>frames.filter(f=>w.points.every(p=>inside(p,f))));
  function consider(...changes: Change[]) {
    let extra=0, bends=0, acute=0;
    const next=load.slice();
    for (const {index,points} of changes) {
      const old=links[index]!.points;
      const before=length(old), delta=length(points)-before;
      if (delta>Math.min(96,before*0.15)) return;
      if (enclosing[index]!.some(f=>points.some(p=>!inside(p,f)))) return;
      for (let k=1;k<points.length;k++) {
        const a=points[k-1]!, b=points[k]!;
        if (distance(a,b)<1 || blocks.some(r=>hits(a,b,r))) return;
        // A swap preserves the set of occupied boxes. Only the new
        // attachment and the stationary opposite port can be crossed.
        for (const p of pins) {
          if (!hits(a,b,p)) continue;
          const moved=changes.find(c=>c.pin?.id===p.id);
          if (moved ? moved.index===index : !ends[index]!.includes(p)) return;
        }
      }
      extra+=delta;
      bends+=points.length-old.length;
      acute-=shallow[index]!;
      for (const j of neighbors[index]!) next[j]!--;
    }
    const [first,second]=changes;
    // The pair's mutual crossings were subtracted twice from the shallow count.
    if (second) encounters(links[first!.index]!.points,links[second.index]!.points,s=>{ if(s) acute++; });
    for (const c of changes) next[c.index]=0;
    for (const c of changes) {
      for (let j=0;j<links.length;j++) {
        if (j===c.index || (second && j===first!.index)) continue;
        const other=j===second?.index?second.points:links[j]!.points;
        encounters(c.points,other,s=>{
          next[c.index]!++;
          next[j]!++;
          if (s) acute++;
        });
      }
    }
    const worst=Math.max(...next);
    const delta=next.reduce((sum,n,i)=>sum+n-load[i]!,0)/2;
    if (worst>peak || delta>0 || acute>0 || (worst===peak && !delta && !acute)) return;
    queue.push({changes,score:4*(worst-peak)+delta+2*acute+0.2*bends+extra/520});
  }

  const visited=new Set<number>();
  for (const i of priority.slice(0,Math.min(24,budget*3))) {
    visited.add(i);
    for (const points of alternatives(links[i]!.points)) consider({index:i,points});
    // Trade occupied slots atomically, preserving each port's identity and size.
    for (const p of ends[i]!) {
      const swaps: {j: number; q: Terminal; span: number}[]=[];
      for (let j=0;j<links.length;j++) {
        if (!movable[j] || visited.has(j)) continue;
        for (const q of ends[j]!) {
          if (p.owner!==q.owner || p.w!==q.w || p.h!==q.h || p.textRotation!==q.textRotation) continue;
          swaps.push({j,q,span:distance(p,q)});
        }
      }
      for (const {j,q} of swaps.sort((a,b)=>a.span-b.span).slice(0,16)) {
        consider(move(links[i]!,i,p,q),move(links[j]!,j,q,p));
      }
    }
  }
  let best=base;
  const used=new Set<number>();
  for (const {changes} of queue.sort((a,b)=>a.score-b.score)) {
    if (changes.some(c=>used.has(c.index))) continue;
    if (budget--<=0) break;
    const draft=structuredClone(best.drawing);
    for (const w of draft.links) delete w.trace;
    for (const {index,points,pin} of changes) {
      draft.links[index]!.points=structuredClone(points);
      if (pin) Object.assign(draft.pins.find(p=>p.id===pin.id)!,pin);
    }
    const drawing=compose(net,draft,draft.links);
    const {metrics:m,errors}=finishDrawing(net,drawing);
    const prev=best.metrics;
    if (errors.length || m.cost>=prev.cost || m.crossings>prev.crossings ||
        m.shallowCrossings>prev.shallowCrossings || m.maxCrossingsPerLink>prev.maxCrossingsPerLink ||
        m.crowdedBends>prev.crowdedBends || m.againstFlow>prev.againstFlow) continue;
    if (m.crossings===prev.crossings && m.shallowCrossings===prev.shallowCrossings &&
        m.maxCrossingsPerLink===prev.maxCrossingsPerLink) continue;
    best={drawing,metrics:m};
    for (const c of changes) used.add(c.index);
    if (!m.crossings) break;
  }
  return best===base?undefined:best;
}

export function outward(p:Terminal, a:Point, b:Point) {
  const dx=b.x-a.x,dy=b.y-a.y;
  return {N:-dy,S:dy,W:-dx,E:dx}[p.side]>distance(a,b)*0.24;
}

// A shortcut can retain a crossing only on a segment it crossed before.
// Require an existing shallow angle there before allowing another one.
// This bounds the load on each cable without rescoring the whole drawing
// for every lead. Check against the latest accepted shape of each wire.
function clearChord(wire:Wire, i:number, j:number, links:Wire[]) {
  const points=wire.points, a=points[i]!, b=points[j]!;
  const chord={a,b,wire,length:distance(a,b)};
  const left=Math.min(a.x,b.x)-6, right=Math.max(a.x,b.x)+6;
  const top=Math.min(a.y,b.y)-6, bottom=Math.max(a.y,b.y)+6;
  for (const other of links) {
    if (other===wire) continue;
    const q=other.points;
    for (let k=1;k<q.length;k++) {
      const c=q[k-1]!, e=q[k]!;
      if (Math.max(c.x,e.x)<left || Math.min(c.x,e.x)>right ||
          Math.max(c.y,e.y)<top || Math.min(c.y,e.y)>bottom) continue;
      const span=distance(c,e);
      if (nearSegment(c,a,b) || nearSegment(e,a,b) || nearSegment(a,c,e) || nearSegment(b,c,e) ||
          strokeDebt(chord,{a:c,b:e,wire:other,length:span})) return false;
      const p=turn(a,b,c), r=turn(a,b,e);
      if (p*r>=0 || turn(c,e,a)*turn(c,e,b)>=0) continue;
      const shallow=Math.abs(p-r)<shallowSine*chord.length*span;
      let retained=false;
      for (let n=i;n<j;n++) {
        const h=points[n]!,t=points[n+1]!,x=turn(h,t,c),y=turn(h,t,e);
        if (x*y<0 && turn(c,e,h)*turn(c,e,t)<0 &&
            (!shallow || Math.abs(x-y)<shallowSine*distance(h,t)*span)) {
          retained=true;
          break;
        }
      }
      if (!retained) return false;
    }
  }
  return true;
}

/** Dense, irregular banks may have extra border devices, repeated links
 * or labels. Remove at most one redundant run per wire in a single batch
 * without changing the slots or substituting a complete fabric. */
export function improveShortcuts(net:Network, base:Result):Result|undefined {
  const d=base.drawing;
  if (d.links.reduce((sum,w)=>sum+w.points.length-1,0)>3300 || d.items.length+d.pins.length>3000) return;
  const pins=new Map(d.pins.map(p=>[p.id,p]));
  const blocks=d.items.map(i=>expand(i.kind==='group'?i.titleBox:i,-0.001));
  for (const l of d.links) if (l.labelBox) blocks.push(expand(l.labelBox,2));
  const fixed=d.pins.map(p=>({...expand(p,1),id:p.id}));
  const links=d.links.map(w=>({...w,points:w.points.slice()}));
  let changed=false;
  for (const l of links) {
    delete l.trace;
    const u=pins.get(l.from)!,v=pins.get(l.to)!,ps=l.points;
    if (l.labelBox || u.fan || v.fan || u.kind==='frame' || v.kind==='frame' || ps.length>9) continue;
    search: for (let gap=ps.length-1;gap>1;gap--) for (let i=0;i+gap<ps.length;i++) {
      const a=ps[i]!, b=ps[i+gap]!;
      if ((!i && !outward(u,a,b)) || (i+gap===ps.length-1 && !outward(v,b,a))) continue;
      if (blocks.some(r=>hits(a,b,r)) ||
          fixed.some(r=>r.id!==u.id && r.id!==v.id && hits(a,b,r))) continue;
      if (!clearChord(l,i,i+gap,links)) continue;
      ps.splice(i+1,gap-1);
      changed=true;
      break search;
    }
  }
  if (!changed) return;
  const drawing=compose(net,d,links);
  const {metrics,errors}=finishDrawing(net,drawing);
  if (!errors.length && metrics.length<base.metrics.length && metrics.bends<=base.metrics.bends &&
      metrics.cost<base.metrics.cost) return {drawing,metrics};
}
