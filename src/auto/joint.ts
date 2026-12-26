import { frameEnds } from '../attachment.js';
import { labelSpot } from './angular.js';
import { compose, finishDrawing, type Metrics } from './evaluate.js';
import { center } from './place.js';
import { expand, overlaps } from './routing/labels.js';
import { hits } from './routing/visibility.js';
import type { Body, Drawing, Network, Point, Rect, Terminal, Wire } from './types.js';

type State = { drawing: Drawing; metrics: Metrics };
type Shift = { root: Body; by: Point };
interface Move {
  shifts: Shift[];
  exchange?: [Terminal,Terminal];
  reopen: Wire[];
  priority: number;
}
const minus=(a:Point,b:Point)=>({x:a.x-b.x,y:a.y-b.y});
const translate=<T extends Point>(p:T,v:Point):T=>({...p,x:p.x+v.x,y:p.y+v.y});
const length=(v:Point)=>Math.hypot(v.x,v.y);
const turn=(a:Point,b:Point,c:Point)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
const inside=(r:Rect,f:Rect)=>r.x>=f.x && r.y>=f.y && r.x+r.w<=f.x+f.w && r.y+r.h<=f.y+f.h;
const ends=(w:Wire)=>[w.from,w.to];

function feedback(d:Drawing, paths:Map<string,Body[]>, pins:Map<string,Terminal>) {
  const segments=d.links.flatMap(w=>w.points.slice(1).map((b,i)=>({a:w.points[i]!,b,w})));
  const load=new Map<Wire,number>();
  const pairs=new Map<Wire,Set<Wire>>();
  for(let i=0;i<segments.length;i++) {
    const {a,b,w}=segments[i]!;
    for(let j=0;j<i;j++) {
      const t=segments[j]!;
      if(t.w===w || turn(a,b,t.a)*turn(a,b,t.b)>=0 || turn(t.a,t.b,a)*turn(t.a,t.b,b)>=0) continue;
      for(const wire of [w,t.w]) load.set(wire,(load.get(wire)??0)+1);
      if(!pairs.has(w)) pairs.set(w,new Set());
      pairs.get(w)!.add(t.w);
    }
  }
  const moves:Move[]=[];
  const {onFrame}=frameEnds(d.items);
  const path=(p:Terminal)=>paths.get(p.owner)!;
  // Exchange the first distinct branches under the common parent. A frame
  // carries its entire subtree, including internal routes and captions.
  for(const [w,others] of pairs) for(const t of others) {
    const reopen=[w,t], priority=load.get(w)!+load.get(t)!;
    for(const a of ends(w)) for(const b of ends(t)) {
      const p=pins.get(a)!, q=pins.get(b)!;
      if(p.owner===q.owner) {
        if(p!==q && !onFrame(p) && !onFrame(q) && !p.fan && !q.fan &&
            p.side===q.side && p.w===q.w && p.h===q.h)
          moves.push({exchange:[p,q],shifts:[],reopen,priority:priority+2});
        continue;
      }
      const left=path(p), right=path(q);
      const i=left.findIndex((o,k)=>o!==right[k]);
      const u=left[i], v=right[i];
      if(!u || !v) continue;
      const x=center(u), y=center(v);
      moves.push({shifts:[{root:u,by:minus(y,x)},{root:v,by:minus(x,y)}],reopen,
        priority:priority+(p.side===q.side?1:0)});
    }
  }
  const detours:Move[]=[];
  for(const w of d.links) {
    const points=w.points;
    if(points.length<3 && !load.has(w)) continue;
    const a=points[0]!, b=points.at(-1)!, delta=minus(b,a), span=length(delta);
    if(!span) continue;
    const extra=points.slice(1).reduce((s,p,i)=>s+length(minus(p,points[i]!)),0)-span;
    const score=(load.get(w)??0)+extra/200+(points.length-2)*0.25;
    const p=pins.get(w.from)!, q=pins.get(w.to)!;
    // Slide an obstacle just beyond the chord's supporting line. Project
    // the whole box onto its normal so diagonal runs get the same gap.
    const normal={x:-delta.y/span,y:delta.x/span};
    for(const root of d.items) {
      if(path(p).includes(root)||path(q).includes(root)||!hits(a,b,root)) continue;
      const radius=(Math.abs(normal.x)*root.w+Math.abs(normal.y)*root.h)/2+root.margin+8;
      for(const sign of [-1,1]) {
        const step=sign*radius-turn(a,b,center(root))/span;
        const by={x:step*normal.x,y:step*normal.y};
        detours.push({shifts:[{root,by}],reopen:[w],priority:score+1-Math.abs(step)/span});
      }
    }
    // Pull an endpoint into the open space along its own route, up to
    // the first turn or the other terminal's approach.
    for(const [pin,peer] of [[p,q],[q,p]] as const) {
      const start=center(pin), goal=center(peer);
      const gap=40+Math.max(pin.w,pin.h)+Math.max(peer.w,peer.h);
      const target={N:{x:goal.x,y:goal.y+gap},S:{x:goal.x,y:goal.y-gap},
        E:{x:goal.x-gap,y:goal.y},W:{x:goal.x+gap,y:goal.y}}[pin.side];
      const bend=pin===p?points[1]!:points.at(-2)!;
      for(const root of path(pin)) {
        if(path(peer).includes(root)) continue;
        for(const site of points.length>2?[target,bend]:[target]) {
          const by=minus(site,start);
          if(length(by)>5) detours.push({shifts:[{root,by}],reopen:[w],priority:score});
        }
      }
    }
  }
  moves.sort((a,b)=>b.priority-a.priority);
  detours.sort((a,b)=>b.priority-a.priority);
  const ordered:Move[]=[];
  for(let i=0;i<Math.max(moves.length,detours.length);i++) {
    if(moves[i]) ordered.push(moves[i]!);
    if(detours[i]) ordered.push(detours[i]!);
  }
  return ordered;
}

function probe(net:Network,d:Drawing,paths:Map<string,Body[]>,move:Move):State|undefined {
  const offsets=new Map<string,Point>();
  for(const [id,path] of paths) {
    const shift=move.shifts.find(s=>path.includes(s.root));
    if(shift) offsets.set(id,shift.by);
  }
  const items=d.items.map(b=>{
    const v=offsets.get(b.id);
    return v?{...translate(b,v),titleBox:translate(b.titleBox,v)}:b;
  });
  for(const {root,by} of move.shifts) {
    const box=expand(translate(root,by),8);
    if(items.some(b=>b.parent===root.parent && b.id!==root.id && overlaps(b,box))) return;
    if(root.parent && !inside(box,items.find(b=>b.id===root.parent)!)) return;
  }
  const pins=d.pins.map(p=>{
    const v=offsets.get(p.owner);
    if(v) return translate(p,v);
    const pair=move.exchange;
    if(!pair || !pair.includes(p)) return p;
    const other=p===pair[0]?pair[1]:pair[0];
    return {...p,x:other.x,y:other.y};
  });
  const byId=new Map(pins.map(p=>[p.id,p]));
  const solids=items.map(b=>b.kind==='group'?b.titleBox:b);
  const links:Wire[]=[], relabel:Wire[]=[];
  const {onFrame}=frameEnds(items);
  for(const original of d.links) {
    // finishDrawing assigns new traces in place, even on unchanged wires.
    const {trace,...w}=original;
    links.push(w);
    const p=byId.get(w.from)!, q=byId.get(w.to)!;
    const u=offsets.get(p.owner), v=offsets.get(q.owner);
    if(u && u===v) {
      w.points=w.points.map(t=>translate(t,u));
      if(w.labelBox) w.labelBox=translate(w.labelBox,u);
      continue;
    }
    const moved=u || v || move.exchange?.some(t=>t.id===p.id || t.id===q.id);
    if(!moved && !move.reopen.includes(original)) continue;
    if(p.fan || q.fan || onFrame(p) || onFrame(q)) {
      if(moved) return;
      continue;
    }
    const a=center(p), b=center(q);
    const faces=(pin:Terminal,t:Point)=>{
      const {x,y}=minus(t,center(pin));
      return {N:-y,S:y,E:x,W:-x}[pin.side]>0.22*Math.hypot(x,y);
    };
    if(faces(p,b) && faces(q,a) && !solids.some((r,i)=>items[i]!.id!==p.owner && items[i]!.id!==q.owner && hits(a,b,r)) &&
       !pins.some(r=>r!==p && r!==q && hits(a,b,expand(r,2)))) w.points=[a,b];
    else if(moved && w.points.length>2 && faces(p,w.points[1]!) && faces(q,w.points.at(-2)!))
      w.points=[a,...w.points.slice(1,-1),b];
    else if(moved) return;
    else continue;
    if(w.label) { delete w.labelBox; relabel.push(w); }
  }
  const frames=items.filter(b=>b.kind==='group');
  for(const w of relabel) {
    const box=labelSpot(w.label!,w.points,r=>{
      const pad=expand(r,3);
      return !solids.some(s=>overlaps(pad,s)) && !pins.some(p=>overlaps(pad,p)) &&
        !frames.some(f=>overlaps(pad,f) && !inside(pad,f)) &&
        !links.some(l=>(l.labelBox && overlaps(l.labelBox,pad)) ||
          l.points.some((p,i)=>i>0 && hits(l.points[i-1]!,p,pad)));
    });
    if(!box) return;
    w.labelBox=box;
  }
  const drawing=compose(net,{items,pins},links);
  const {metrics,errors}=finishDrawing(net,drawing);
  if(!errors.length) return {drawing,metrics};
}

/** Bound both the segment-pair scan and the number of full validations.
 * Every probe starts from the same finalist so rejected edits cannot leak. */
export function improveJoint(net:Network,base:State,attempts:number):State|undefined {
  const d=base.drawing, m=base.metrics;
  if(!(attempts>=1) || (!m.crossings && !m.bends) || m.crossings>4096) return;
  const n=d.items.length+d.pins.length+d.links.reduce((s,w)=>s+w.points.length,0);
  let budget=Math.min(Math.floor(attempts),Math.floor(4_000_000/(n*n)),48);
  if(!budget) return;
  const bodies=new Map(d.items.map(b=>[b.id,b]));
  const paths=new Map<string,Body[]>();
  for(const b of d.items) {
    const path=[b];
    for(let p=b.parent;p;p=bodies.get(p)!.parent) {
      if(path.length>=32) return;
      path.push(bodies.get(p)!);
    }
    paths.set(b.id,path.reverse());
  }
  const seen=new Set<string>();
  let best:State|undefined;
  for(const move of feedback(d,paths,new Map(d.pins.map(p=>[p.id,p])))) {
    const key=JSON.stringify(move.exchange?.map(p=>p.id).sort() ??
      move.shifts.map(s=>[s.root.id,s.by.x,s.by.y]).sort());
    if(seen.has(key)) continue;
    seen.add(key);
    const next=probe(net,d,paths,move);
    if(next) {
      const a=next.metrics;
      if(a.cost<(best?.metrics.cost??m.cost) && a.crossings<=m.crossings &&
          a.shallowCrossings<=m.shallowCrossings && a.maxCrossingsPerLink<=m.maxCrossingsPerLink &&
          a.crowdedBends<=m.crowdedBends && a.againstFlow<=m.againstFlow &&
          (a.crossings<m.crossings || a.bends<m.bends || a.length<m.length-1)) best=next;
    }
    if(--budget<=0) break;
  }
  return best;
}
