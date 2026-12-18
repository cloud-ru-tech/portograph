import { chordTrials, seatChords } from './block-chords.js';
import { bent, blockWork, detectBlocks } from './blocks.js';
import { keepsClearance, keepsFanTraces, keepsFinalCurves } from './detour.js';
import { routeLength } from './detour-graph.js';
import { detourScene, withinSceneLimit } from './detour-scene.js';
import { closeRuns, preservesGaps } from './end-shape.js';
import { enters, evaluate, finishDrawing } from './evaluate.js';
import { finalLabels } from './final-labels.js';
import { foreignPairs } from './foreign-turn.js';
import { alignLinkLabels, keepsLabelBorders } from './link-labels.js';
import type { Candidate, Refusal } from './ranking.js';
import type { Drawing, Network, Point, Rect, Wire } from './types.js';

type Strategy='fixed'|'near'|'x'|'y';
type Segment={a:Point;b:Point;minX:number;minY:number;maxX:number;maxY:number};
const segment=(a:Point,b:Point):Segment=>
  ({a,b,minX:Math.min(a.x,b.x),minY:Math.min(a.y,b.y),maxX:Math.max(a.x,b.x),maxY:Math.max(a.y,b.y)});

/** Each guard that refused a checked copy, by name. Crossings and the
 * peak per link are free: they never justify a roundabout. */
export interface DirectGuards {shallow:number;crowded:number;frames:number;clearance:number;gaps:number;curves:number;labelBorders:number}
export interface DirectWork {
  /** Whole-drawing trials, at most `chordTrials`. Seatings and screens are not trials. */
  attempts:number;
  /** Seated copies whose new chords enter a node, a port, the sheet title or a solid label. */
  blocked:number;
  checked:number; changed:number; exhausted:boolean; sceneTooLarge:boolean; noSlots:number; noLabel:number;
  /** The complete solid blocks were not catalogued in full: no block can change as one. */
  blockLimit:boolean;
  guarded:DirectGuards;
}

// Keep ordinary routing and placement comparisons clear of text. Only a
// finished chord may pass behind a group title, with the halo saved for replay.
// A link label shows its owner only by its place, so every label stays solid.
function protectText(d:Drawing,moved:Set<string>,ids:Set<string>) {
  const edges=d.links.flatMap(w=>{
    if(!ids.has(w.id)) return [];
    const [a,b]=w.points;
    if(!a || !b || w.points.length!==2) throw Error('Expected chord for '+w.id);
    return [segment(a,b)];
  });
  const items=d.items.map(b=>b.kind==='group' && edges.some(s=>enters(s,b.titleBox))
    ? {...b,titleHalo:true as const} : b);
  if(!d.links.some(w=>moved.has(w.id) && w.labelBox)) return {...d,items};
  const aligned=alignLinkLabels({...d,items},moved);
  // A moved label must have found a place on the new segment. Never
  // keep an old reservation floating beside the removed route.
  if(aligned.links.some((w,i)=>moved.has(w.id) && w.labelBox && w.labelBox===d.links[i]!.labelBox)) return;
  return aligned;
}

/** A cheap subset of the stage 5 refusals for the new chords alone:
 * node and bus bodies, foreign terminals, the sheet title and the labels
 * that stay in place. A copy that fails here would fail `evaluate`. */
function blocked(d:Drawing,moved:Set<string>) {
  const pins=new Map(d.pins.map(p=>[p.id,p]));
  const solid:{r:Rect;ends?:true}[]=d.items.filter(b=>b.kind!=='group').map(r=>({r}));
  if(d.titleBox) solid.push({r:d.titleBox});
  for(const w of d.links) if(w.labelBox && w.labelSegment===undefined && !moved.has(w.id)) solid.push({r:w.labelBox});
  for(const w of d.links) {
    if(!moved.has(w.id)) continue;
    const s=segment(w.points[0]!,w.points.at(-1)!);
    if(solid.some(({r})=>enters(s,r))) return true;
    for(const p of pins.values()) if(p.id!==w.from && p.id!==w.to && enters(s,p)) return true;
  }
  return false;
}

const excess=(w:Wire)=>{
  const a=w.points[0]!,b=w.points.at(-1)!;
  return routeLength(w)-Math.hypot(b.x-a.x,b.y-a.y);
};

/** Try direct lines on the winning placement. Crossings and the peak per
 * link may rise. Every other guard of the wiring passes stays: rounded
 * turns, long close runs, shallow crossings, crowded bends, foreign frame
 * passes, label borders and the final curves. The incumbent stays first
 * among the alternatives. A batch removes bends and bends no other wire. */
export function directLines(net:Network,ranked:Candidate[],refused:Refusal[],align=finalLabels(net)) {
  const work:DirectWork={attempts:0,blocked:0,checked:0,changed:0,exhausted:false,sceneTooLarge:false,noSlots:0,noLabel:0,blockLimit:false,
    guarded:{shallow:0,crowded:0,frames:0,clearance:0,gaps:0,curves:0,labelBorders:0}};
  const base=ranked[0]!,d=base.drawing;
  if(!withinSceneLimit(d)) {work.sceneTooLarge=true;return work;}
  const pins=new Map(d.pins.map(p=>[p.id,p])),items=new Map(d.items.map(b=>[b.id,b]));
  const links=new Map(d.links.map(w=>[w.id,w]));
  // Network order is the solver content rank (R3).
  const all=net.links.filter(w=>{
    const a=pins.get(w.from)!,b=pins.get(w.to)!;
    return a.owner!==b.owner && !a.fan && !b.fan &&
      items.get(a.owner)!.kind==='node' && items.get(b.owner)!.kind==='node';
  }).map(w=>w.id);
  const pending=all.filter(id=>bent(links.get(id)!));
  if(!pending.length) return work;
  const rank=new Map(net.links.map((w,i)=>[w.id,i]));
  // A complete solid block changes as one: all its bent members become
  // chords together or none does, so a block never mixes chords with its
  // ordered runs. Overlapping blocks join one unit.
  const budget=blockWork(),{blocks}=detectBlocks(net,budget);
  if(budget.sceneTooLarge || budget.scanExhausted) {work.blockLimit=true;return work;}
  const bentIds=new Set(pending),units=new Map<string,string[]>();
  for(const id of pending) {
    const unit=new Set([id]);
    for(let grew=true;grew;) {
      grew=false;
      for(const b of blocks) if(b.members.some(m=>unit.has(m))) for(const m of b.members) {
        if(bentIds.has(m) && !unit.has(m)) {unit.add(m);grew=true;}
      }
    }
    const ids=[...unit].sort((a,b)=>rank.get(a)!-rank.get(b)!);
    units.set(ids.join('\n'),ids);
  }
  let best=base,aligned:Drawing|undefined,pairs:number|undefined;
  const reject=(errors:string[])=>refused.push({engine:base.engine,variant:base.variant,
    portOrientation:base.portOrientation,revision:'direct-lines',errors});

  function gaps(w:Wire,scene:ReturnType<typeof detourScene>) {
    const a=scene.pins.get(w.from)!,b=scene.pins.get(w.to)!;
    return closeRuns(w,a,b,scene)(w,a,b);
  }
  // The guards of the detour, shape, block and foreign-turn passes, against
  // the current incumbent. Each accepted step keeps them, so the whole run does.
  function keeps(next:Candidate,moved:Wire[]) {
    const m=next.metrics,b=best.metrics,g=work.guarded;
    if(m.shallowCrossings>b.shallowCrossings) {g.shallow++;return false;}
    if(m.crowdedBends>b.crowdedBends) {g.crowded++;return false;}
    pairs??=foreignPairs(best.drawing);
    if(foreignPairs(next.drawing)>pairs) {g.frames++;return false;}
    if(!keepsClearance(best.drawing,next.drawing,moved)) {g.clearance++;return false;}
    const before=detourScene(best.drawing,net),after=detourScene(next.drawing,net);
    const byId=new Map(next.drawing.links.map(w=>[w.id,w]));
    if(!moved.every(w=>preservesGaps(gaps(w,before),gaps(byId.get(w.id)!,after)))) {g.gaps++;return false;}
    if(!keepsFinalCurves(best.drawing,next.drawing,align)) {g.curves++;return false;}
    aligned??=align(best.drawing);
    if(!keepsLabelBorders(aligned,align(next.drawing))) {g.labelBorders++;return false;}
    return true;
  }

  function attempt(ids:string[],axis:Strategy):Candidate|undefined {
    const set=new Set(ids);
    const seated=seatChords(best.drawing,ids,set,axis);
    if(!seated) {work.noSlots++;return;}
    const old=best.drawing.links.filter(w=>set.has(w.id) &&
      JSON.stringify(w.points)!==JSON.stringify(seated.links.find(n=>n.id===w.id)!.points));
    const moved=new Set(old.map(w=>w.id));
    if(blocked(seated,moved)) {work.blocked++;return;}
    if(work.attempts>=chordTrials) {work.exhausted=true;return;}
    work.attempts++;
    const drawing=protectText(seated,moved,set);
    if(!drawing) {work.noLabel++;return;}
    work.checked++;
    const {errors,metrics}=evaluate(net,drawing);
    if(errors.length) {reject(errors);return;}
    const next:Candidate={...base,drawing,metrics,revisions:[...(base.revisions??[]),'direct-lines'],selectionCost:metrics.cost};
    delete next.stabilityCost;
    delete next.alsoFoundBy;
    return keeps(next,old) ? next : undefined;
  }
  // Fixed terminals first: a copy that keeps every seat ends the batch.
  // Otherwise take the lowest cost of the three seatings, strategy order
  // last. Then let the straight neighbours move too: one may hold the only slot.
  function batch(target:string[]) {
    let winner=attempt(target,'fixed');
    const choose=(ids:string[])=>{
      for(const axis of ['near','x','y'] as const) {
        if(work.exhausted) return;
        const next=attempt(ids,axis);
        if(next && (!winner || next.metrics.cost<winner.metrics.cost)) winner=next;
      }
    };
    if(!winner) choose(target);
    if(!winner && target.length===pending.length && pending.length<all.length) choose(all);
    if(!winner) return false;
    best=winner;
    aligned=undefined;
    pairs=undefined;
    work.changed+=target.length;
    return true;
  }
  try {
    if(!batch(pending) && units.size>1) {
      // Largest roundabout first, then solver link rank.
      const most=(ids:string[])=>Math.max(...ids.map(id=>excess(links.get(id)!)));
      const order=[...units.values()].sort((a,b)=>most(b)-most(a) || rank.get(a[0]!)!-rank.get(b[0]!)!);
      for(const ids of order) {
        if(work.exhausted) break;
        batch(ids);
      }
    }
    if(best===base) return work;
    // Shared hubs keep one trace per fan. Other drawings trace the new crossings.
    const keep=keepsFanTraces(base),traces=new Map(d.links.map(w=>[w.id,w.trace]));
    const drawing={...best.drawing,links:best.drawing.links.map(w=>{
      const copy={...w},trace=traces.get(w.id);
      delete copy.trace;
      if(keep && trace!==undefined) copy.trace=trace;
      return copy;
    })};
    if(keep) ranked.unshift({...best,drawing});
    else {
      const {errors,metrics}=finishDrawing(net,drawing);
      if(errors.length) throw Error(errors.join('; '));
      ranked.unshift({...best,drawing,metrics,selectionCost:metrics.cost});
    }
  } catch(e) {
    work.changed=0;
    reject([e instanceof Error?e.message:String(e)]);
  }
  return work;
}
