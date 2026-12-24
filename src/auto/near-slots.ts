import { keepsSlotGaps } from './slot-gaps.js';
import { wins } from './adaptive.js';
import { orderedRoutes } from './block-chords.js';
import { bent } from './blocks.js';
import { graphWork, keepsClearance, linkLimit, routeProbes } from './detour.js';
import { detourGraph, routeLength, type GraphWork } from './detour-graph.js';
import { detourScene } from './detour-scene.js';
import { defects, ends } from './end-shape.js';
import { compose, eps, finishDrawing, sizeUnit } from './evaluate.js';
import { finalLabels } from './final-labels.js';
import { foreignPairs, foreignTurns, withinForeignLimit } from './foreign-turn.js';
import { frameTransitions } from './frame-routes.js';
import { fitTitle } from './frames.js';
import { GAP, PAD } from './grid/layout.js';
import { keepsLabelBorders } from './link-labels.js';
import { center } from './place.js';
import type { Candidate, Refusal } from './ranking.js';
import type { Body, Drawing, Network, Wire } from './types.js';

type Axis='x'|'y';
const extent=(axis:Axis)=>axis==='x'?'w':'h';
type Slot={order:number;node:Body;frame:Body;wire:Wire;axis:Axis;sign:number;dx:number;dy:number;gain:number};

/** The distinct centre lines of `bodies` on `key`, in body order. Centres
 * within the owned tolerance are one line: the first body defines it. */
export function centreLines(bodies:readonly Body[],key:Axis) {
  const lines:number[]=[];
  for(const b of bodies) {
    const at=center(b)[key];
    if(!lines.some(line=>Math.abs(line-at)<=eps)) lines.push(at);
  }
  return lines;
}

// Only a lone outer line can disappear. Intersect existing sibling
// rows and columns. Keep the grid gutter and all measured margins.
function slots(d:Drawing,work:GraphWork) {
  const bodies=new Map(d.items.map(b=>[b.id,b]));
  const owner=new Map(d.pins.map(p=>[p.id,bodies.get(p.owner)!]));
  const result:Slot[]=[];
  for(const node of d.items) {
    if(node.kind!=='node'||!node.parent) continue;
    const links=d.links.filter(w=>owner.get(w.from)===node||owner.get(w.to)===node);
    const wire=links[0];
    if(links.length!==1 || !wire || wire.label || !bent(wire)) continue;
    const far=owner.get(owner.get(wire.from)===node?wire.to:wire.from)!;
    if(far.kind!=='node'||far===node) continue;
    const frame=bodies.get(node.parent)!;
    if(d.pins.some(p=>p.owner===frame.id || (p.fan && (p.id===wire.from||p.id===wire.to)))) continue;
    const rest=d.items.filter(b=>b.parent===frame.id && b!==node);
    const siblings=rest.filter(b=>b.kind==='node');
    const here=center(node),there=center(far);
    for(const axis of ['x','y'] as const) {
      const cross=axis==='x'?'y':'x',span=extent(axis),size=extent(cross);
      const sign=Math.sign(there[axis]-here[axis]);
      if(!sign || !rest.every(b=>sign*(center(b)[axis]-here[axis])>=(node[span]+b[span])/2-eps)) continue;
      for(const depth of centreLines(siblings,axis)) {
        if(sign*(there[axis]-depth)<=0) continue;
        for(const at of centreLines(siblings,cross)) {
          const x=axis==='x'?depth:at,y=axis==='y'?depth:at;
          const gain=Math.hypot(here.x-there.x,here.y-there.y)-Math.hypot(x-there.x,y-there.y);
          if(gain<=0) continue;
          const pad=PAD+node.margin;
          if(x-node.w/2<frame.x+pad || x+node.w/2>frame.x+frame.w-pad ||
            y-node.h/2<frame.y+pad || y+node.h/2>frame.y+frame.h-pad) continue;
          // Each sibling test is one scan of the shared route budget.
          work.scans+=rest.length;
          if(work.scans>work.scanLimit) {work.scanExhausted=true;return result;}
          if(!rest.every(b=>{
            const gap=node.margin+b.margin+GAP;
            return Math.abs(center(b)[axis]-depth)>=(node[span]+b[span])/2+gap-eps ||
              Math.abs(center(b)[cross]-at)>=(node[size]+b[size])/2+gap-eps;
          })) continue;
          result.push({order:result.length,node,frame,wire,axis,sign,dx:x-here.x,dy:y-here.y,gain});
        }
      }
    }
  }
  // Equal gains retain solver item order, then x before y and the first
  // solver sibling defining each line. The order decides which slots fit
  // the attempt limit and which of two equal costs wins.
  return result.sort((a,b)=>b.gain-a.gain || a.order-b.order);
}

/** The drawing with `node` in its slot and the frame trimmed (exported for tests). */
export function placeSlot(net:Network,d:Drawing,{node,frame,wire,axis,sign,dx,dy}:Pick<Slot,'node'|'frame'|'wire'|'axis'|'sign'|'dx'|'dy'>) {
  const shift=<T extends {x:number;y:number}>(p:T)=>({...p,x:p.x+dx,y:p.y+dy});
  const moved={...shift(node),titleBox:shift(node.titleBox)};
  const pins=d.pins.map(p=>p.owner===node.id?shift(p):p);
  const items=d.items.map(b=>b===node?moved:b);
  // Trim only the vacated edge. Preserve the title ledge, cap the
  // reduction at the frame's measured minimum and never grow the box.
  const span=extent(axis),minimum=net.items.find(b=>b.id===frame.id)!;
  const titleEnd=frame.titleSide==='bottom'?-1:1;
  const ledge=axis==='y' && sign===titleEnd?frame.title.h+PAD:0;
  const gap=(at:number)=>sign>0?at-frame[axis]:frame[axis]+frame[span]-at;
  const room=items.filter(b=>b.parent===frame.id).map(b=>
    (sign>0?b[axis]-frame[axis]:frame[axis]+frame[span]-b[axis]-b[span])-b.margin-PAD-ledge);
  // The other wires stay. Their turns inside the frame keep the frame
  // padding, as fitFrames keeps it.
  for(const w of d.links) if(w!==wire) for(const p of w.points.slice(1,-1))
    if(p.x>frame.x && p.x<frame.x+frame.w && p.y>frame.y && p.y<frame.y+frame.h) room.push(gap(p[axis])-PAD-ledge);
  const trim=Math.max(0,Math.min(frame[span]-minimum[span],...room));
  const box={...frame,[span]:frame[span]-trim,[axis]:frame[axis]+(sign>0?trim:0),
    titleBox:{...frame.titleBox,[axis]:frame.titleBox[axis]+(axis==='y' && ledge?sign*trim:0)}};
  if(axis==='x' || ledge) {
    // A centred title stays centred. Any title takes the nearest free span
    // of the trimmed ledge (frames.ts fitTitle), clear of the other wires:
    // a ledge that moves down meets other wires too.
    const t=frame.titleBox;
    if(axis==='x' && Math.abs(t.x-(frame.x+(frame.w-t.w)/2))<=eps) box.titleBox.x=box.x+(box.w-t.w)/2;
    const runs=d.links.filter(w=>w!==wire).flatMap(w=>w.points.slice(1).map((b,i)=>({a:w.points[i]!,b})));
    const boxes=[...items.filter(b=>b.parent===frame.id),...pins,...d.links.flatMap(w=>w.labelBox?[w.labelBox]:[])];
    if(!fitTitle(box,runs,boxes)) return;
  }
  return {items:items.map(b=>b===frame?box:b),pins,box};
}

export function retryNearSlot(net:Network,ranked:Candidate[],refused:Refusal[],previous?:Drawing,align=finalLabels(net)) {
  const base=ranked[0]!,{drawing:d,engine,variant,portOrientation}=base;
  const budget=graphWork(routeProbes);
  const work={budget,attempts:0,checked:0,changed:false,truncated:false};
  if(!base.metrics.bends) return {...work,skip:'no-turn'};
  if(orderedRoutes(base)) return {...work,skip:'ordered'};
  if(!withinForeignLimit(d.links.length,d.items.length+d.pins.length)) return {...work,skip:'large'};
  const queue=slots(d,budget);
  if(!queue.length) return work;
  const before=foreignTurns(net,d),pairs=foreignPairs(d),unit=sizeUnit(net);
  let best=base;
  const revision='near-slot';
  for(const slot of queue) {
    // Share one detour route budget across at most a detour shortlist.
    if(work.attempts>=linkLimit || budget.exhausted || budget.scanExhausted) {work.truncated=true;break;}
    work.attempts++;
    const reject=(errors:string[])=>refused.push({engine,variant,portOrientation,revision,errors});
    try {
      const placed=placeSlot(net,d,slot);
      if(!placed) continue;
      const {wire}=slot,{items,pins}=placed;
      // Move the incident endpoint with its body before building the graph.
      // Only this wire can change. A one-link node cannot be a block member.
      const points=wire.points.slice();
      for(const pin of pins) {
        if(pin.id===wire.from) points[0]=center(pin);
        if(pin.id===wire.to) points[points.length-1]=center(pin);
      }
      const moved={...wire,points};
      const scene={...d,items,pins,links:d.links.map(w=>w===wire?moved:w)};
      const search=detourGraph(scene,moved,unit,detourScene(scene,net));
      if(!search) continue;
      for(const limited of [false,true]) {
        const route=search(budget,routeLength(wire),limited);
        if(!route || route.length>=routeLength(wire)) continue;
        const terminals=pins.map(p=>p.id===wire.from?route.start:p.id===wire.to?route.end:p);
        const revised={...wire,points:route.points};
        const links=d.links.map(w=>w===wire?revised:{...w});
        const drawing=compose(net,{items,pins:terminals},links);
        work.checked++;
        const {errors,metrics}=finishDrawing(net,drawing);
        if(errors.length) {reject(errors);continue;}
        const shape=ends(revised,route.start,route.end);
        if(!shape || defects(shape)) continue;
        const next:Candidate={...base,drawing,metrics,revisions:[...(base.revisions??[]),revision],selectionCost:metrics.cost};
        delete next.stabilityCost;
        delete next.alsoFoundBy;
        if(metrics.bends>base.metrics.bends || metrics.area>base.metrics.area || metrics.againstFlow>base.metrics.againstFlow ||
          metrics.traceTurns>base.metrics.traceTurns || metrics.length>=base.metrics.length || !wins(net,base,next,previous)) continue;
        // No wire crosses any frame more often than before the move.
        const frames=new Map(d.items.filter(b=>b.kind==='group').map(b=>[b.id,b]));
        if(items.some(b=>b.kind==='group' && links.some(w=>frameTransitions(w.points,b)>
          frameTransitions(w.id===wire.id?wire.points:w.points,frames.get(b.id)!)))) continue;
        const after=foreignTurns(net,drawing);
        if([...after].some(([id,t])=>t.count>(before.get(id)?.count??0)) || foreignPairs(drawing)>pairs) continue;
        if(!keepsSlotGaps(net,d,drawing,[wire]) || !keepsLabelBorders(align(d),align(drawing)) || !keepsClearance(align(d),align(drawing),[wire])) continue;
        // Equal costs retain probe order, shortest path before turn price.
        if(best===base || metrics.cost<best.metrics.cost) best=next;
      }
    } catch(e) {
      reject([e instanceof Error?e.message:String(e)]);
    }
  }
  // A search cut short on the last slot is truncated too.
  if(budget.exhausted || budget.scanExhausted) work.truncated=true;
  if(best!==base) {
    work.changed=true;
    ranked.unshift(best);
  }
  return work;
}
