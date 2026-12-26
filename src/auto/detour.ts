import { encounters } from './crossing.js';
import { detourGraph, routeLength, type GraphWork, type Route } from './detour-graph.js';
import { detourScene, withinSceneLimit, type DetourScene } from './detour-scene.js';
import { finalLabels } from './final-labels.js';
import { exposure } from './frame-routes.js';
import { smoothCables } from './smooth.js';
import { paysForCrossings } from './detour-price.js';
import { evaluate, finishDrawing, isBend, sizeUnit } from './evaluate.js';
import { keepsPreferences } from './preferences.js';
import type { Candidate, Proposal, Refusal } from './ranking.js';
import type { Drawing, Network, Rect, Wire } from './types.js';

export const linkLimit=6;
const shortlistProbes=1_000_000; // shared by all shortest paths before sorting
export const routeProbes=200_000; // per selected wire, including a refresh after a win

// Include setup and rejected pairs. These heuristic scan caps give each
// visibility probe room for up to 20 cheaper candidates on average.
/**
 * The least excess of a severe detour on a wire `length` px long, in px
 * (quality.md#severe-detours): two size units (`unit`, px) and half the
 * length, whichever is larger. Two size units is about the width of two
 * nodes, so a jog round one node is never severe; half the length means
 * the roundabout costs more than the wire needs to reach its other end.
 * The detour pass reads it on the route length before and after a move;
 * the placement trial (`placement-trial.ts`) on the visible wire. One
 * scale, one function (R1).
 */
export function severeExcess(length:number,unit:number) {
  return Math.max(severeUnits*unit,length/2);
}

/** The floor of `severeExcess`, in size units: about the width of two
 * nodes, so a jog round one node stays below it. The placement trial reads
 * it alone for a single link (`sightCases`, placement-trial.ts). */
export const severeUnits=2;

export function graphWork(limit:number):GraphWork {
  return {probes:0,limit,exhausted:false,scans:0,scanLimit:20*limit,scanExhausted:false};
}

export function detourWork() {
  return {probes:0, exhausted:false, scans:0, scanExhausted:false, sceneTooLarge:false, selected:0, checked:0, guarded:0, truncated:false};
}
export type DetourWork=ReturnType<typeof detourWork>;
export type Compare=(before:Candidate,after:Candidate)=>boolean;

export function minimumAngleSine(d:Drawing,changed:Set<string>,net:Pick<Network,'links'>) {
  // The stable stage 5 sweep takes equal left bounds in network order.
  const byId=new Map(d.links.map(w=>[w.id,w]));
  const wires=net.links.map(w=>byId.get(w.id)!);
  let sine=1;
  for(const [i,w] of wires.entries()) if(changed.has(w.id)) {
    for(const [j,l] of wires.entries()) {
      if(i===j || (j<i && changed.has(l.id))) continue;
      const [a,b]=i<j?[w,l]:[l,w];
      encounters(a.points,b.points,(_,s)=>{sine=Math.min(sine,s);});
    }
  }
  return sine;
}

function apply(d:Drawing,w:Wire,r:Route): Drawing {
  // Keep the frame fit and canvas. Only anonymous, single-use terminals
  // may change slots. Assign colours once on the final winning copy.
  const pins=d.pins.map(p=>p.id===w.from?r.start:p.id===w.to?r.end:p);
  const links=d.links.map(l=>l===w?{...l,points:r.points}:l);
  return {...d,pins,links};
}

export function record(work:DetourWork,budget:GraphWork) {
  work.probes+=budget.probes;
  work.exhausted ||= budget.exhausted;
  work.scans+=budget.scans;
  work.scanExhausted ||= budget.scanExhausted;
}

function shortlist(net:Network,d:Drawing,unit:number,work:DetourWork,scene:DetourScene) {
  const {pins,items:bodies}=scene;
  const bounds=d.links.flatMap(w=>{
    const length=routeLength(w);
    const limit=length-severeExcess(length,unit);
    if(limit<=0 || !w.points.some((p,i,ps)=>i>1 && isBend(ps[i-2]!,ps[i-1]!,p))) return [];
    // The closest points on the two bodies give only an upper bound on
    // savings. Rank by the shortest visible path with legal slots below.
    const a=bodies.get(pins.get(w.from)!.owner)!,b=bodies.get(pins.get(w.to)!.owner)!;
    const floor=Math.hypot(Math.max(0,a.x-b.x-b.w,b.x-a.x-a.w),Math.max(0,a.y-b.y-b.h,b.y-a.y-a.h));
    return floor>limit ? [] : [{w,length,limit,upper:length-floor}];
  });
  const queue:{w:Wire;length:number;limit:number;short:Route;excess:number}[]=[];
  const budget=graphWork(shortlistProbes);
  // makeNetwork orders links by content rank. Parallel public IDs depend on
  // declaration order, so use this rank for both final tie breaks.
  const rank=new Map(net.links.map((w,i)=>[w.id,i]));
  const byRank=(a:Wire,b:Wire)=>rank.get(a.id)!-rank.get(b.id)!;
  for(const {w,length,limit,upper} of bounds.sort((a,b)=>b.upper-a.upper||byRank(a.w,b.w))) {
    if(queue.length===linkLimit && upper<queue.at(-1)!.excess) {work.truncated=true;break;}
    const short=detourGraph(d,w,unit,scene)?.(budget,limit,false);
    if(budget.exhausted || budget.scanExhausted) break;
    if(!short) continue;
    queue.push({w,limit,length,short,excess:length-short.length});
    queue.sort((a,b)=>b.excess-a.excess||byRank(a.w,b.w));
    if(queue.length>linkLimit) {queue.pop();work.truncated=true;}
  }
  record(work,budget);
  work.selected=queue.length;
  return queue;
}

// Do not turn a smoothed cable into a sharp polyline. Straight runs
// need no sweep. Otherwise the exporter decides which turns are safe.
export function keepsClearance(before:Drawing,after:Drawing,changed:Wire|Wire[],curves=smoothCables(before),
  turns=(w:Wire)=>w.points.some((p,i,ps)=>i>1 && isBend(ps[i-2]!,ps[i-1]!,p))) {
  const byId=new Map(after.links.map(l=>[l.id,l]));
  // Each frame as it is after the change. A frame that moved or resized
  // is compared with every cable near it, also those that did not move.
  const was=new Map(before.items.map(b=>[b.id,b]));
  const edited=new Set((Array.isArray(changed)?changed:[changed]).map(w=>w.id));
  const rim=(l:Wire,frame:Rect)=>l.points.slice(1).reduce((sum,b,i)=>sum+exposure(l.points[i]!,b,frame),0);
  for(const frame of after.items) if(frame.kind==='group') {
    const old=was.get(frame.id)!;
    const resized=old.x!==frame.x || old.y!==frame.y || old.w!==frame.w || old.h!==frame.h;
    for(const w of before.links) {
      if(!resized && !edited.has(w.id)) continue;
      if(rim(byId.get(w.id)!,frame)>rim(w,old)) return false;
    }
  }
  const smooth=smoothCables(after);
  for(const prior of curves.keys()) {
    const link=byId.get(prior.id)!;
    if(!smooth.has(link) && turns(link)) return false;
  }
  return true;
}

/** Shared hubs have one trace per fan until a regional change replans it. */
export function keepsFanTraces(p:Proposal) {
  return p.strategy==='shared-hubs' && !p.revisions?.includes('regional');
}

// A reservation can hide a rounded turn that moving the caption frees
// only in the parent. Compare checked copies and retain the reservations.
export function keepsFinalCurves(parent:Drawing,trial:Drawing,align:ReturnType<typeof finalLabels>) {
  const before=align(parent),after=align(trial);
  return (before===parent && after===trial) || keepsClearance(before,after,[]);
}

/** One admission rule for the two final wiring passes. Both compare
 * whole drawings against a fixed start and a moving incumbent. */
export function routePass(net:Network,base:Candidate,wins:Compare,work:DetourWork,refused:Refusal[],revision:'detour'|'shape') {
  const unit=sizeUnit(net),changed=new Set<string>();
  let best=base;
  let curves:ReturnType<typeof smoothCables>|undefined;
  function check(w:Wire,route:Route) {
    const drawing=apply(best.drawing,w,route);
    work.checked++;
    const {errors,metrics}=evaluate(net,drawing);
    if(errors.length) {
      refused.push({engine:base.engine,variant:base.variant,portOrientation:base.portOrientation,revision,errors});
      return;
    }
    const next:Candidate={...base,drawing,metrics,revisions:[...(base.revisions??[]),revision],selectionCost:metrics.cost};
    delete next.stabilityCost;
    delete next.alsoFoundBy;
    return next;
  }
  function admits(w:Wire,next:Candidate) {
    const accept=(from:Candidate,ids:Set<string>)=>next.metrics.crossings<=from.metrics.crossings
      ? wins(from,next)
      : paysForCrossings(from.metrics,next.metrics,net.links.length,unit,minimumAngleSine(next.drawing,ids,net)) &&
        keepsPreferences(net,from.drawing,next.drawing);
    return accept(best,new Set([w.id])) && (best===base || accept(base,new Set([...changed,w.id]))) &&
      keepsClearance(best.drawing,next.drawing,w,curves??=smoothCables(best.drawing));
  }
  function commit(w:Wire,next:Candidate) {
    changed.add(w.id);
    best=next;
    curves=undefined;
  }
  function tracedWinner() {
    if(best===base) return;
    if(keepsFanTraces(base)) return best;
    const links=best.drawing.links.map(w=>{
      const copy={...w};
      delete copy.trace;
      return copy;
    });
    const drawing={...best.drawing,links};
    const {errors,metrics}=finishDrawing(net,drawing);
    if(errors.length) {
      refused.push({engine:base.engine,variant:base.variant,portOrientation:base.portOrientation,revision,errors});
      return;
    }
    return {...best,drawing,metrics};
  }
  function finish() {
    const next=tracedWinner();
    if(!next) return;
    if(!keepsFinalCurves(base.drawing,next.drawing,finalLabels(net))) {
      work.guarded++;
      return;
    }
    return next;
  }
  return {check,admits,commit,finish,get best(){return best;}};
}

/** One pass in excess order. Compare both routes with the same incumbent.
 * After each win rebuild visibility against the new wires and check both
 * the incremental trade and the total trade against the original drawing. */
export function improveDetours(net:Network,base:Candidate,wins:Compare,work:DetourWork,refused:Refusal[]) {
  const unit=sizeUnit(net);
  const pass=routePass(net,base,wins,work,refused,'detour');
  if(!withinSceneLimit(base.drawing)) {work.sceneTooLarge=true;return;}
  let scene=detourScene(base.drawing,net);
  for(const {w,short,limit,length} of shortlist(net,base.drawing,unit,work,scene)) {
    const {best}=pass;
    const budget=graphWork(routeProbes);
    const search=detourGraph(best.drawing,w,unit,scene);
    if(!search) continue;
    const shortest=best===base ? short : search(budget,limit,false);
    // Allow two size units out and back from the shortest path.
    const limited=shortest && search(budget,Math.min(length,shortest.length+4*unit),true);
    record(work,budget);
    let pick=best;
    let severe=false;
    for(const route of [shortest,limited]) {
      if(!route || route.length>=length) continue;
      const next=pass.check(w,route);
      if(!next) continue;
      // Only a valid path can prove the excess. If the shortest draft
      // failed, the second path must itself meet the trigger.
      severe ||= route.length<=limit;
      if(!severe || !pass.admits(w,next)) continue;
      if(pick===best || next.metrics.cost<pick.metrics.cost) pick=next;
    }
    if(pick!==best) {
      pass.commit(w,pick);
      if(!withinSceneLimit(pick.drawing)) {work.sceneTooLarge=true;break;}
      scene=detourScene(pick.drawing,net);
    }
  }
  return pass.finish();
}
