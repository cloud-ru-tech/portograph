import { frameEnds } from '../attachment.js';
import { finalLabels } from './final-labels.js';
import { bent, bentMembers, detectBlocks, keepsChords, type Block, type BlockWork, type Protection } from './blocks.js';
import { keepsClearance, keepsFinalCurves } from './detour.js';
import { pointTolerance, routeSpace, shortEdge, slotInset } from './detour-graph.js';
import { detourScene, withinSceneLimit } from './detour-scene.js';
import { closeRuns, preservesGaps } from './end-shape.js';
import { finishDrawing } from './evaluate.js';
import { keepsPreferences } from './preferences.js';
import { center, sizeOnFace } from './place.js';
import type { Candidate, Proposal, Refusal } from './ranking.js';
import { expand, overlaps } from './routing/labels.js';
import { hits } from './routing/visibility.js';
import { clearance } from './strokes.js';
import type { Body, Drawing, Face, Network, Point, Rect, Terminal, Wire } from './types.js';

// Heuristic: at most three joint strategies and two axes per fallback.
// Share twice the complete budget of the length pass across all blocks.
export const chordTrials=24;
// `toward`: the point the seat's link goes to (a far body centre, or the
// far end of a chord that keeps it).
type Seat={pin:Terminal;toward:Point;side:Face;move:boolean;rank:number};
type Axis='x'|'y';
/** How `seatChords` picks the faces of a chord: `fixed` keeps every seat;
 * `near` takes the axis of the larger centre difference for both ends; `x`
 * and `y` force one axis for both ends; `xy` and `yx` put the end on the
 * left body on the first axis and the end on the right body on the other,
 * for two bodies that stand apart on both axes (else as `near`). The faces
 * come from the geometry, not from the direction of the link (R3), so
 * parallel companions take the same faces. `-x` and `-y` take the faces
 * that look away on that axis: only a link at a port on a frame asks for
 * them (`port-lines.ts`), and such a port keeps its own seat. */
export type SeatStrategy=Axis|'near'|'fixed'|'xy'|'yx'|'-x'|'-y';
const facingAxis=(dx:number,dy:number):Axis=>Math.abs(dx)>=Math.abs(dy)?'x':'y';
// Two bodies apart on both axes: a chord between them leaves a side face
// of one and a top or bottom face of the other outward.
const diagonal=(u:Rect,v:Rect)=>(u.x+u.w<v.x || v.x+v.w<u.x) && (u.y+u.h<v.y || v.y+v.h<u.y);

/** The point a fixed terminal's route goes toward: its first point off
 * the terminal centre along the face axis, or, for a route square to the
 * face, its last point. `route` starts at the terminal. */
function departure(route:Point[],axis:Axis) {
  const at=route[0]![axis];
  return route.find(p=>Math.abs(p[axis]-at)>pointTolerance) ?? route.at(-1)!;
}

/** The direction from `from` to `p`, as an angle (radians) from the face
 * normal toward the face axis. New ends of one face that stand in the order
 * of this angle from the body centre do not cross near the face, also when
 * two far points have one coordinate along the face (a near one and a far
 * one). A fixed end orders a new seat by both directions from the fixed
 * end itself: a seat whose target lies on one side of the fixed route
 * stands on that side of it, so the chord stays clear of the route. */
function bearing(from:Point,p:Point,axis:Axis) {
  const across=axis==='x'?'y':'x';
  return Math.atan2(p[axis]-from[axis],Math.abs(p[across]-from[across]));
}
/** Two bearings within this tolerance (radians, the edge inclusive) are
 * one direction: a point 10,000 px away moves less than `pointTolerance`
 * (1e-5 px) across it. Only the pairwise question asks it (a fixed end
 * against a seat); a sort does not, as nearness is not transitive (R3).
 * Coordinates that are equal in the drawing but are added up in another
 * order (`x + w / 2`) differ by some 1e-15 px, which is far below it. */
export const bearingTolerance=1e-9;
const compare=(a:number,b:number)=>Math.abs(a-b)<=bearingTolerance ? 0 : a-b;

// Partition the face at its fixed terminals. Reserve room for the rest
// of each run before assigning any one anonymous terminal in that run.
// The ends of one face stand in the order of their directions (two links
// of one node do not cross at it). New seats take the order of their
// bearings from the body centre (`bearing`). A fixed terminal whose one
// route has a direction bounds each new seat on the side where the seat's
// target lies, as seen from the terminal. Fixed terminals with no route or
// with several, and a target straight on the route (a tie within
// `bearingTolerance`), are passed in the sweep.
function seat(bank:Seat[],body:Body,others:Terminal[],routes:ReadonlyMap<string,Point[]>) {
  const side=bank[0]!.side,row=side==='N'||side==='S',axis=row?'x':'y';
  const radius=(s:Seat)=>(row?s.pin.w:s.pin.h)/2;
  // The centre of a seat stays `slotInset` from a corner, and its whole box
  // stays on the face (a named port is wider than the inset).
  const low=(s:Seat)=>body[axis]+Math.max(slotInset,radius(s));
  const high=(s:Seat)=>body[axis]+(row?body.w:body.h)-Math.max(slotInset,radius(s));
  const middle=center(body),key=(s:Seat)=>bearing(middle,s.toward,axis);
  // A total order: the exact bearing, then the order of the members
  // (solver content rank) for equal bearings.
  bank.sort((a,b)=>key(a)-key(b) || a.rank-b.rank);
  // Valid same-face boxes are disjoint. Last tie-break: network pin order.
  const onFace=others.map((t,i)=>({t,i})).filter(({t})=>t.side===side)
    .sort((a,b)=>a.t[axis]-b.t[axis] || a.i-b.i).map(({t})=>t);
  // Each fixed terminal with one route: the target side of a seat, from the
  // terminal (below 0: before it along the face, above 0: after it, 0: a tie).
  const ordered=onFace.filter(t=>routes.has(t.id)).map(t=>{
    const from=center(t),to=bearing(from,departure(routes.get(t.id)!,axis),axis);
    return {t,order:(s:Seat)=>compare(bearing(from,s.toward,axis),to)};
  });
  // A terminal that leaves toward the target of a seat (a tie) does not
  // order it: the seat passes it in the sweep.
  const passed=(s:Seat)=>onFace.filter(t=>!routes.has(t.id) || ordered.some(o=>o.t===t && o.order(s)===0));
  const span=(t:Terminal)=>row?t.w:t.h;
  // The room the ordered terminals leave a seat, before and after them.
  function bounds(s:Seat) {
    const r=radius(s)+clearance;
    let min=-Infinity,max=Infinity;
    for(const {t,order} of ordered) {
      const side=order(s);
      if(side>0) min=Math.max(min,t[axis]+span(t)+r);
      else if(side<0) max=Math.min(max,t[axis]-r);
    }
    return {min,max};
  }
  // Slide past unrelated fixed ports in the direction of the sweep.
  function free(s:Seat,pos:number,forward:boolean) {
    const fixed=passed(s);
    for(const pin of forward?fixed:fixed.slice().reverse()) {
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
    const pos=s.move?free(s,Math.min(high(s),right-clearance-r,bounds(s).max),false):center(s.pin)[axis];
    upper[i]=pos;
    right=Math.min(right,pos-r);
  }
  let left=-Infinity;
  for(const [i,s] of bank.entries()) {
    if(!s.move) {
      left=Math.max(left,center(s.pin)[axis]+radius(s));
      continue;
    }
    const lower=Math.max(low(s),left+clearance+radius(s),bounds(s).min);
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

/** The ports of the network and the port orientation of the candidate
 * (`Candidate.portOrientation`), for a named end that moves to a face. */
export type NamedEnds={net:Network;outward:boolean};

/**
 * Seat the ends of `members` for chords; the links in `ids` become chords.
 * Unnamed ends move. With `named` (direct lines), a named end of a moved
 * link with one route also moves, to any face, and takes the size of its
 * port on that face (`sizeOnFace`, as placement seats it, in the port
 * orientation of the candidate), and the other chords of a face with no
 * room in the order of its links are seated again with the new ones.
 * Without it (block chords, foreign turn), a named end keeps its seat and a
 * strategy that needs another face for it fails.
 */
export function seatChords(d:Drawing,members:string[],ids:Set<string>,axis:SeatStrategy,named?:NamedEnds) {
  return seatLinks(d,members,ids,axis,named)?.drawing;
}

/** `seatChords`, and the chords that it seated again (`released`): they
 * move as the new chords do. */
export function seatLinks(d:Drawing,members:string[],ids:Set<string>,axis:SeatStrategy,named?:NamedEnds) {
  const items=new Map(d.items.map(b=>[b.id,b])),pins=new Map(d.pins.map(p=>[p.id,{...p}]));
  const links=new Map(d.links.map(w=>[w.id,w]));
  const {onFrame}=frameEnds(d.items);
  const banks=new Map<Body,Map<Face,Seat[]>>();
  const terminals=new Set<string>();
  // The route of each terminal with exactly one link, from the terminal.
  const routes=new Map<string,Point[]>(),count=new Map<string,number>();
  for(const w of d.links) for(const end of [w.from,w.to]) count.set(end,(count.get(end)??0)+1);
  for(const w of d.links) {
    if(count.get(w.from)===1) routes.set(w.from,w.points);
    if(count.get(w.to)===1) routes.set(w.to,[...w.points].reverse());
  }
  const ports=named && new Map(named.net.pins.map(p=>[p.id,p]));
  const movable=(pin:Terminal)=>pin.kind==='anonymous' ||
    (!!ports && pin.kind==='named' && !pin.fan && count.get(pin.id)===1);
  function add(pin:Terminal,body:Body,far:Rect,side:Face,change:boolean,rank:number) {
    terminals.add(pin.id);
    if(!banks.has(body)) banks.set(body,new Map());
    const faces=banks.get(body)!;
    const move=change && movable(pin);
    if(!move) side=pin.side;
    else if(pin.kind==='named') {
      const size=sizeOnFace(ports!.get(pin.id)!,side,named!.outward);
      pin.w=size.w;pin.h=size.h;
      if(size.textRotation) pin.textRotation=size.textRotation;
      else delete pin.textRotation;
    }
    if(!faces.has(side)) faces.set(side,[]);
    faces.get(side)!.push({pin,toward:center(far),side,move,rank});
  }
  for(const [rank,id] of members.entries()) {
    const w=links.get(id)!,a=pins.get(w.from)!,b=pins.get(w.to)!;
    // A port on a frame keeps its seat, and the other end aims at that seat (ADR-0033).
    const held=[a,b].map(onFrame) as [boolean,boolean];
    const u:Rect=held[0] ? a : items.get(a.owner)!,v:Rect=held[1] ? b : items.get(b.owner)!;
    const dx=center(v).x-center(u).x,dy=center(v).y-center(u).y;
    const mixed=(axis==='xy' || axis==='yx') && diagonal(u,v);
    // `xy`, `yx`: the first axis for the end on the left body (`u` when dx > 0).
    const [lead,trail]=mixed ? (dx>0 ? [axis[0],axis[1]] : [axis[1],axis[0]]) as [Axis,Axis] : [undefined,undefined];
    const back=axis==='-x' || axis==='-y';
    const first:Axis=lead ?? (back ? axis[1] as Axis : axis==='x' || axis==='y' ? axis : facingAxis(dx,dy));
    const second:Axis=trail ?? first;
    const side:Face=first==='x'?(dx>0!==back?'E':'W'):(dy>0!==back?'S':'N');
    const other:Face=second==='x'?(dx>0!==back?'W':'E'):(dy>0!==back?'N':'S');
    const change=axis!=='fixed' && ids.has(id);
    if(change && ((!held[0] && !movable(a) && a.kind==='named' && a.side!==side) || (!held[1] && !movable(b) && b.kind==='named' && b.side!==other))) return;
    if(!held[0]) add(a,items.get(a.owner)!,v,side,change,rank);
    if(!held[1]) add(b,items.get(b.owner)!,u,other,change,rank);
  }
  const others=new Map<string,Terminal[]>();
  for(const p of d.pins) if(!terminals.has(p.id)) {
    if(!others.has(p.owner)) others.set(p.owner,[]);
    others.get(p.owner)!.push(p);
  }
  // With `named`, a face whose fixed ends leave no room in the order of the
  // links seats its chords again too: each other chord that ends there
  // joins the bank once, and stays a chord to its far end, which stays. So
  // a new chord never has to cross an old one at their node, and the old
  // one is not tilted where the order has room. A chord qualifies as for
  // direct lines: two points between two nodes, no fan end; its end there
  // may move, and its far end stands on a face where no end moves (so the
  // far end and its route stay as each bank saw them).
  const moving=(pin:Terminal)=>!!banks.get(items.get(pin.owner)!)?.get(pin.side)?.some(s=>s.move);
  const chords=new Map<string,{wire:Wire;far:Terminal;rank:number}>();
  if(named) d.links.forEach((w,rank)=>{
    if(w.points.length!==2 || members.includes(w.id)) return;
    const a=pins.get(w.from)!,b=pins.get(w.to)!;
    if(a.owner===b.owner || a.fan || b.fan || items.get(a.owner)!.kind!=='node' || items.get(b.owner)!.kind!=='node') return;
    for(const [pin,far] of [[a,b],[b,a]] as const) {
      if(movable(pin) && !terminals.has(far.id) && !moving(far)) chords.set(pin.id,{wire:w,far,rank:members.length+rank});
    }
  });
  const released=new Set<string>();
  for(const [body,faces] of banks) for(const [side,bank] of faces) {
    if(!bank.some(s=>s.move)) continue;
    const own=others.get(body.id)??[];
    if(seat(bank,body,own,routes)) continue;
    const loose=own.filter(t=>t.side===side && chords.has(t.id));
    if(!loose.length) return;
    const more=loose.map(t=>{
      const {far,rank}=chords.get(t.id)!,pin=pins.get(t.id)!;
      return {pin,toward:center(far),side,move:true,rank};
    });
    if(!seat([...bank,...more],body,own.filter(t=>!loose.includes(t)),routes)) return;
    for(const t of loose) released.add(chords.get(t.id)!.wire.id);
  }
  const wires=d.links.map(w=>{
    const copy={...w};
    delete copy.trace;
    if(ids.has(w.id) || released.has(w.id)) {
      copy.points=[center(pins.get(w.from)!),center(pins.get(w.to)!)];
      // A turned caption names a run of the old route. Let the label search place it again.
      delete copy.labelSegment;
    }
    return copy;
  });
  return {drawing:{...d,pins:[...pins.values()],links:wires},released};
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
        !clear(net,d,drawing,old) || !keepsPreferences(net,d,drawing)) {work.guarded++;continue;}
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
