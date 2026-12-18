import { finalLabels } from './final-labels.js';
import { bent, bentMembers, detectBlocks, keepsChords, type Block, type BlockWork, type Protection } from './blocks.js';
import { keepsClearance, keepsFinalCurves } from './detour.js';
import { routeSpace, shortEdge, slotInset } from './detour-graph.js';
import { detourScene, withinSceneLimit } from './detour-scene.js';
import { closeRuns, preservesGaps } from './end-shape.js';
import { finishDrawing } from './evaluate.js';
import { center } from './place.js';
import type { Candidate, Proposal, Refusal } from './ranking.js';
import { expand, overlaps } from './routing/labels.js';
import { hits } from './routing/visibility.js';
import { clearance } from './strokes.js';
import type { Body, Drawing, Face, Network, Terminal, Wire } from './types.js';

// Heuristic: at most three joint strategies and two axes per fallback.
// Share twice the complete budget of the length pass across all blocks.
export const chordTrials=24;
type Seat={pin:Terminal;far:Body;side:Face;move:boolean;rank:number};
type Axis='x'|'y';
const facingAxis=(dx:number,dy:number):Axis=>Math.abs(dx)>=Math.abs(dy)?'x':'y';

// Partition the face at its fixed terminals. Reserve room for the rest
// of each run before assigning any one anonymous terminal in that run.
function seat(bank:Seat[],body:Body,others:Terminal[]) {
  const side=bank[0]!.side,row=side==='N'||side==='S',axis=row?'x':'y';
  const low=body[axis]+slotInset,high=body[axis]+(row?body.w:body.h)-slotInset;
  const radius=(s:Seat)=>(row?s.pin.w:s.pin.h)/2;
  // Last tie-break: the order of the members (solver content rank).
  bank.sort((a,b)=>center(a.far)[axis]-center(b.far)[axis] || a.rank-b.rank);
  // Valid same-face boxes are disjoint. Last tie-break: network pin order.
  const fixed=others.map((t,i)=>({t,i})).filter(({t})=>t.side===side)
    .sort((a,b)=>a.t[axis]-b.t[axis] || a.i-b.i).map(({t})=>t);
  const backwards=fixed.slice().reverse();
  // Slide past unrelated fixed ports in the direction of the sweep.
  function free(s:Seat,pos:number,forward:boolean) {
    for(const pin of forward?fixed:backwards) {
      const r=radius(s)+clearance;
      const left=pin[axis]-r,right=pin[axis]+(row?pin.w:pin.h)+r;
      if(pos>left && pos<right) pos=forward?right:left;
    }
    return pos;
  }
  // Fixed terminals can already be inverted. Carry the tightest edge
  // seen so far past every fixed terminal, in both sweep directions.
  const upper:number[]=[];
  let right=Infinity;
  for(let i=bank.length-1;i>=0;i--) {
    const s=bank[i]!,r=radius(s);
    const pos=s.move?free(s,Math.min(high,right-clearance-r),false):center(s.pin)[axis];
    upper[i]=pos;
    right=Math.min(right,pos-r);
  }
  let left=-Infinity;
  for(const [i,s] of bank.entries()) {
    if(!s.move) {
      left=Math.max(left,center(s.pin)[axis]+radius(s));
      continue;
    }
    const lower=Math.max(low,left+clearance+radius(s));
    if(lower>upper[i]!) return false;
    const ideal=body[axis]+(row?body.w:body.h)*(i+1)/(bank.length+1);
    const pos=free(s,Math.max(lower,Math.min(ideal,upper[i]!)),true);
    if(pos>upper[i]!) return false;
    left=pos+radius(s);
    s.pin.side=side;
    s.pin.x=(row?pos:body.x+(side==='E'?body.w:0))-s.pin.w/2;
    s.pin.y=(row?body.y+(side==='S'?body.h:0):pos)-s.pin.h/2;
  }
  return true;
}

export function seatChords(d:Drawing,members:string[],ids:Set<string>,axis:Axis|'near'|'fixed') {
  const items=new Map(d.items.map(b=>[b.id,b])),pins=new Map(d.pins.map(p=>[p.id,{...p}]));
  const links=new Map(d.links.map(w=>[w.id,w]));
  const banks=new Map<Body,Map<Face,Seat[]>>();
  const terminals=new Set<string>();
  function add(pin:Terminal,body:Body,far:Body,side:Face,change:boolean,rank:number) {
    terminals.add(pin.id);
    if(!banks.has(body)) banks.set(body,new Map());
    const faces=banks.get(body)!;
    const move=change && pin.kind==='anonymous';
    if(!move) side=pin.side;
    if(!faces.has(side)) faces.set(side,[]);
    faces.get(side)!.push({pin,far,side,move,rank});
  }
  for(const [rank,id] of members.entries()) {
    const w=links.get(id)!,a=pins.get(w.from)!,b=pins.get(w.to)!;
    const u=items.get(a.owner)!,v=items.get(b.owner)!;
    const dx=center(v).x-center(u).x,dy=center(v).y-center(u).y;
    const across=(axis==='near'?facingAxis(dx,dy):axis)==='x';
    const side:Face=across?(dx>0?'E':'W'):(dy>0?'S':'N');
    const other:Face=across?(dx>0?'W':'E'):(dy>0?'N':'S');
    const change=axis!=='fixed' && ids.has(id);
    if(change && ((a.kind==='named' && a.side!==side) || (b.kind==='named' && b.side!==other))) return;
    add(a,u,v,side,change,rank);
    add(b,v,u,other,change,rank);
  }
  const others=new Map<string,Terminal[]>();
  for(const p of d.pins) if(!terminals.has(p.id)) {
    if(!others.has(p.owner)) others.set(p.owner,[]);
    others.get(p.owner)!.push(p);
  }
  for(const [body,faces] of banks) for(const bank of faces.values()) {
    if(bank.some(s=>s.move) && !seat(bank,body,others.get(body.id)??[])) return;
  }
  const wires=d.links.map(w=>{
    const copy={...w};
    delete copy.trace;
    if(ids.has(w.id)) {
      copy.points=[center(pins.get(w.from)!),center(pins.get(w.to)!)];
      // A turned caption names a run of the old route. Let the label search place it again.
      delete copy.labelSegment;
    }
    return copy;
  });
  return {...d,pins:[...pins.values()],links:wires};
}

// Test every new edge against the simultaneous replacement, with the
// old path as the reference for frame transitions and rim exposure.
function clear(net:Network,before:Drawing,d:Drawing,old:Wire[]) {
  const scene=detourScene(d,net),byId=new Map(d.links.map(w=>[w.id,w]));
  const previous=detourScene(before,net);
  function gaps(w:Wire,index:typeof scene) {
    const a=index.pins.get(w.from)!,b=index.pins.get(w.to)!;
    return closeRuns(w,a,b,index)(w,a,b);
  }
  for(const prior of old) {
    const w=byId.get(prior.id)!,space=routeSpace(w,scene,prior.points);
    if(!space || !space.allowed(w.points)) return false;
    const {a,b}=space;
    for(const pin of [a,b]) if(pin.kind==='anonymous') {
      const box=expand(pin,clearance),body=scene.items.get(pin.owner)!;
      if(overlaps(pin,body.titleBox) ||
        scene.blocked(box,r=>r!==body && r!==pin && overlaps(r,box)) ||
        scene.occupied(box,s=>s.w!==w && hits(s.a,s.b,box))) return false;
    }
    const p=center(a),q=center(b);
    if(shortEdge(p,q) || !space.clearEdge(p,q,a,b,()=>false)) return false;
    // Both indexes include the entire batch, including changed neighbours.
    if(!preservesGaps(gaps(prior,previous),gaps(w,scene))) return false;
  }
  return keepsClearance(before,d,old);
}

// These proposals deliberately use a common routing pattern. A bent
// member belongs to that pattern even when one chord would fit.
export function orderedRoutes(p:Proposal) {
  return !!(p.fabric || p.regionalFabric || p.paired || p.strategy==='shared-hubs' || p.revisions?.includes('matrix'));
}

// Run only on the winner. Retain the incumbent and the original order of
// the alternatives. No structural preference enters placement selection.
export function reviseBlockChords(net:Network,ranked:Candidate[],refused:Refusal[],work:BlockWork,align=finalLabels(net)) {
  const base=ranked[0]!;
  if(orderedRoutes(base)) {work.ordered=true;return;}
  if(!base.drawing.links.some(bent)) return;
  try {
    const next=improveBlockChords(net,base,detectBlocks(net,work),work,refused);
    if(!next) return;
    if(!keepsFinalCurves(base.drawing,next.drawing,align)) {
      work.guarded++;
      work.changed=0;
      return;
    }
    ranked.unshift(next);
  } catch (e) {
    work.changed=0;
    const {engine,variant,portOrientation}=base;
    refused.push({engine,variant,portOrientation,revision:'block-chords',errors:[e instanceof Error ? e.message : String(e)]});
  }
}

export function improveBlockChords(net:Network,base:Candidate,protection:Protection,work:BlockWork,refused:Refusal[]) {
  if(!protection.ids.size) return;
  if(!withinSceneLimit(base.drawing)) {work.sceneTooLarge=true;return;}
  let best=base;
  function tryMembers(block:Block,ids:Set<string>) {
    const d=best.drawing,old=d.links.filter(w=>ids.has(w.id));
    const pins=new Map(d.pins.map(p=>[p.id,p])),items=new Map(d.items.map(b=>[b.id,center(b)]));
    const owner=(id:string)=>items.get(pins.get(id)!.owner)!;
    const axes=new Set(old.map(w=>{
      const a=owner(w.from),b=owner(w.to);
      return facingAxis(a.x-b.x,a.y-b.y);
    }));
    const strategies:(Axis|'near')[]=['near'];
    if(axes.has('y')) strategies.push('x');
    if(axes.has('x')) strategies.push('y');
    for(const axis of strategies) {
      if(work.attempts>=chordTrials) {work.exhausted=true;return false;}
      work.attempts++;
      const drawing=seatChords(d,block.members,ids,axis);
      if(!drawing) {work.noSlots++;continue;}
      work.checked++;
      const {errors,metrics}=finishDrawing(net,drawing);
      if(errors.length) {
        refused.push({engine:base.engine,variant:base.variant,portOrientation:base.portOrientation,revision:'block-chords',errors});
        continue;
      }
      if(!keepsChords(d,drawing,protection.ids) ||
        bentMembers(drawing,protection.ids).size>=bentMembers(d,protection.ids).size ||
        !clear(net,d,drawing,old)) {work.guarded++;continue;}
      best={...base,drawing,metrics,revisions:[...(base.revisions??[]),'block-chords'],selectionCost:metrics.cost};
      delete best.stabilityCost;
      delete best.alsoFoundBy;
      work.changed+=ids.size;
      return true;
    }
    return false;
  }
  for(const block of protection.blocks) {
    if(work.exhausted) break;
    const bentIds=bentMembers(best.drawing,protection.ids);
    const members=block.members.filter(id=>bentIds.has(id));
    if(!members.length || tryMembers(block,new Set(members)) || members.length===1) continue;
    for(const id of members) {
      if(work.exhausted) break;
      tryMembers(block,new Set([id]));
    }
  }
  if(best!==base) return best;
}
