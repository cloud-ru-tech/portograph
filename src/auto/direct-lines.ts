import { chordTrials, seatChords } from './block-chords.js';
import { bent, blockWork, detectBlocks } from './blocks.js';
import { keepsClearance, keepsFanTraces, keepsFinalCurves } from './detour.js';
import { routeLength } from './detour-graph.js';
import { detourScene, withinSceneLimit } from './detour-scene.js';
import { closeRuns, preservesGaps } from './end-shape.js';
import { crossingSine, enters, evaluate, finishDrawing } from './evaluate.js';
import { finalLabels } from './final-labels.js';
import { foreignPairs } from './foreign-turn.js';
import { alignLinkLabels, keepsLabelBorders } from './link-labels.js';
import type { Candidate, Refusal } from './ranking.js';
import { expand } from './routing/labels.js';
import { cableWidth, clearance } from './strokes.js';
import type { Drawing, Network, Point, Rect, Wire } from './types.js';

type Strategy='fixed'|'near'|'x'|'y';
type Segment={a:Point;b:Point;minX:number;minY:number;maxX:number;maxY:number};
const segment=(a:Point,b:Point):Segment=>
  ({a,b,minX:Math.min(a.x,b.x),minY:Math.min(a.y,b.y),maxX:Math.max(a.x,b.x),maxY:Math.max(a.y,b.y)});

/** Each guard that refused a checked copy, by name. Crossings and the
 * peak per link are free: they never justify a roundabout. */
export interface DirectGuards {shallow:number;crowded:number;frames:number;clearance:number;gaps:number;curves:number;labelBorders:number;parallel:number;textCrossings:number}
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

/** The clearance band of a chord, before any whole-drawing trial: a new
 * chord keeps `clearance` (strokes.ts, 3 px, the band of the routing
 * passes in detour-graph.ts) from every node and bus body that is not its
 * end, from the terminals of other nodes, the sheet title and the labels
 * that stay in place, level or turned onto a run by an earlier unit (the
 * axis-aligned extent of a turned label is the safe side). Inside the band
 * it would touch or graze them. */
function blocked(d:Drawing,moved:Set<string>) {
  const pins=new Map(d.pins.map(p=>[p.id,p]));
  const solid:{r:Rect;owner?:string}[]=d.items.filter(b=>b.kind!=='group').map(b=>({r:expand(b,clearance),owner:b.id}));
  if(d.titleBox) solid.push({r:expand(d.titleBox,clearance)});
  for(const w of d.links) if(w.labelBox && !moved.has(w.id)) solid.push({r:expand(w.labelBox,clearance)});
  for(const w of d.links) {
    if(!moved.has(w.id)) continue;
    const ends=new Set([pins.get(w.from)!.owner,pins.get(w.to)!.owner]);
    const s=segment(w.points[0]!,w.points.at(-1)!);
    if(solid.some(({r,owner})=>!(owner && ends.has(owner)) && enters(s,r))) return true;
    // A chord leaves its face at an angle, so it passes near the next
    // terminal of its own node; there only touching is refused, as in stage 5.
    for(const p of pins.values()) if(p.id!==w.from && p.id!==w.to &&
      enters(s,ends.has(p.owner)?p:expand(p,clearance))) return true;
  }
  return false;
}

/** Links between the same two nodes, keyed by the sorted pair of owners. */
function parallels(d:Drawing) {
  const pins=new Map(d.pins.map(p=>[p.id,p])),pairs=new Map<string,string[]>();
  for(const w of d.links) {
    const a=pins.get(w.from)!.owner,b=pins.get(w.to)!.owner;
    if(a===b) continue;
    const key=JSON.stringify([a,b].sort());
    if(!pairs.has(key)) pairs.set(key,[]);
    pairs.get(key)!.push(w.id);
  }
  for(const [key,ids] of pairs) if(ids.length<2) pairs.delete(key);
  return pairs;
}

// Proper crossings counted with the stage 5 predicate (R10).
function eachCrossing(a:Wire,b:Wire,visit:(p:Point)=>void) {
  for(let i=1;i<a.points.length;i++) for(let j=1;j<b.points.length;j++) {
    const p=a.points[i-1]!,q=a.points[i]!,r=b.points[j-1]!,t=b.points[j]!;
    if(!crossingSine(p,q,r,t)) continue;
    const d=(q.x-p.x)*(t.y-r.y)-(q.y-p.y)*(t.x-r.x);
    const u=((r.x-p.x)*(t.y-r.y)-(r.y-p.y)*(t.x-r.x))/d;
    visit({x:p.x+u*(q.x-p.x),y:p.y+u*(q.y-p.y)});
  }
}

/** Parallel companions never cross each other where they ran side by side. */
function companionCrossings(d:Drawing) {
  const links=new Map(d.links.map(w=>[w.id,w]));
  let n=0;
  for(const ids of parallels(d).values()) for(let i=0;i<ids.length;i++) for(let j=0;j<i;j++) {
    eachCrossing(links.get(ids[i]!)!,links.get(ids[j]!)!,()=>n++);
  }
  return n;
}

/** Crossings of the given links that lie on a group title or its halo:
 * there the reader cannot see which link goes on. The halo covers the
 * widest cable on either side of the glyphs (render.ts). */
function textCrossings(d:Drawing,ids:Set<string>) {
  const boxes=d.items.filter(b=>b.kind==='group').map(b=>expand(b.titleBox,cableWidth(true)));
  if(d.titleBox) boxes.push(expand(d.titleBox,cableWidth(true)));
  const mine=d.links.filter(w=>ids.has(w.id));
  let n=0;
  for(const a of mine) for(const b of d.links) {
    if(a===b || (ids.has(b.id) && b.id<a.id)) continue;
    eachCrossing(a,b,p=>{
      if(boxes.some(r=>p.x>r.x && p.x<r.x+r.w && p.y>r.y && p.y<r.y+r.h)) n++;
    });
  }
  return n;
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
export function directLines(net:Network,ranked:Candidate[],refused:Refusal[],align=finalLabels(net),trials=chordTrials) {
  const work:DirectWork={attempts:0,blocked:0,checked:0,changed:0,exhausted:false,sceneTooLarge:false,noSlots:0,noLabel:0,blockLimit:false,
    guarded:{shallow:0,crowded:0,frames:0,clearance:0,gaps:0,curves:0,labelBorders:0,parallel:0,textCrossings:0}};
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
  // Parallel links (the same two nodes, CONTEXT.md) run as companions:
  // they also change as one.
  const groups=[...blocks.map(b=>b.members),...parallels(d).values()];
  const bentIds=new Set(pending),units=new Map<string,string[]>();
  for(const id of pending) {
    const unit=new Set([id]);
    for(let grew=true;grew;) {
      grew=false;
      for(const members of groups) if(members.some(m=>unit.has(m))) for(const m of members) {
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
    if(companionCrossings(next.drawing)>companionCrossings(best.drawing)) {g.parallel++;return false;}
    const ids=new Set(moved.map(w=>w.id));
    if(textCrossings(next.drawing,ids)>textCrossings(best.drawing,ids)) {g.textCrossings++;return false;}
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
    if(work.attempts>=trials) {work.exhausted=true;return;}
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
  // Copies that straighten the same links compare by their whole cost,
  // so the seating with fewer crossings wins. Last tie-break: strategy
  // order, fixed seats first. The straight neighbours may move too in the
  // first batch: one of them may hold the only slot.
  function batch(target:string[]) {
    let winner:Candidate|undefined;
    const choose=(ids:string[],axes:readonly Strategy[])=>{
      for(const axis of axes) {
        if(work.exhausted) return;
        const next=attempt(ids,axis);
        if(next && (!winner || next.metrics.cost<winner.metrics.cost)) winner=next;
      }
    };
    choose(target,['fixed','near','x','y']);
    if(target.length===pending.length && pending.length<all.length) choose(all,['near','x','y']);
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
