import { chordTrials, orderedRoutes, seatChords } from './block-chords.js';
import { bent } from './blocks.js';
import { routeLength } from './detour-graph.js';
import { withinSceneLimit } from './detour-scene.js';
import { enters, finishDrawing } from './evaluate.js';
import { alignLinkLabels } from './link-labels.js';
import type { Candidate, Refusal } from './ranking.js';
import type { Drawing, Network, Wire } from './types.js';

// Keep ordinary routing and placement comparisons clear of text. Only a
// finished chord may pass behind a group title, with the halo saved for replay.
// A link label shows its owner only by its place, so every label stays solid.
function protectText(d:Drawing,ids:Set<string>) {
  const edges=d.links.flatMap(w=>{
    if(!ids.has(w.id)) return [];
    const [a,b]=w.points;
    if(!a || !b || w.points.length!==2) throw Error('Expected chord for '+w.id);
    return [{a,b,minX:Math.min(a.x,b.x),minY:Math.min(a.y,b.y),maxX:Math.max(a.x,b.x),maxY:Math.max(a.y,b.y)}];
  });
  const items=d.items.map(b=>b.kind==='group' && edges.some(s=>enters(s,b.titleBox))
    ? {...b,titleHalo:true as const} : b);
  if(!d.links.some(w=>w.labelBox)) return {...d,items};
  const aligned=alignLinkLabels({...d,items},ids);
  // A moved label must have found a place on the new segment. Never
  // keep an old reservation floating beside the removed route.
  if(aligned.links.some((w,i)=>ids.has(w.id) && w.labelBox && w.labelBox===d.links[i]!.labelBox)) return;
  return aligned;
}

const excess=(w:Wire)=>{
  const a=w.points[0]!,b=w.points.at(-1)!;
  return routeLength(w)-Math.hypot(b.x-a.x,b.y-a.y);
};

// The incumbent stays first among the alternatives. Each batch removes
// bends without reintroducing any, even when it reseats existing chords.
export function directLines(net:Network,ranked:Candidate[],refused:Refusal[]) {
  const work={attempts:0,checked:0,changed:0,exhausted:false,ordered:false,sceneTooLarge:false,noSlots:0,noLabel:0};
  const base=ranked[0]!,d=base.drawing;
  if(orderedRoutes(base)) {work.ordered=true;return work;}
  if(!withinSceneLimit(d)) {work.sceneTooLarge=true;return work;}
  const pins=new Map(d.pins.map(p=>[p.id,p])),items=new Map(d.items.map(b=>[b.id,b]));
  const links=new Map(d.links.map(w=>[w.id,w]));
  const all=net.links.filter(w=>{
    const a=pins.get(w.from)!,b=pins.get(w.to)!;
    return a.owner!==b.owner && !a.fan && !b.fan &&
      items.get(a.owner)!.kind==='node' && items.get(b.owner)!.kind==='node';
  }).map(w=>w.id);
  const pending=all.filter(id=>bent(links.get(id)!));
  if(!pending.length) return work;
  let best=base;
  const reject=(errors:string[])=>refused.push({engine:base.engine,variant:base.variant,
    portOrientation:base.portOrientation,revision:'direct-lines',errors});

  function batch(target:string[]) {
    let winner:Candidate|undefined;
    function attempt(ids:Set<string>,axis:'fixed'|'near'|'x'|'y') {
      if(work.attempts>=chordTrials) {work.exhausted=true;return;}
      work.attempts++;
      const seated=seatChords(best.drawing,[...ids],ids,axis);
      if(!seated) {work.noSlots++;return;}
      const drawing=protectText(seated,ids);
      if(!drawing) {work.noLabel++;return;}
      work.checked++;
      const {errors,metrics}=finishDrawing(net,drawing);
      if(errors.length) {reject(errors);return;}
      // All trials straighten exactly the same bent members. Use complete
      // cost next, retaining the earlier strategy on an exact tie.
      if(winner && metrics.cost>=winner.metrics.cost) return;
      winner={...base,drawing,metrics,revisions:[...(base.revisions??[]),'direct-lines'],selectionCost:metrics.cost};
      delete winner.stabilityCost;
      delete winner.alsoFoundBy;
    }
    const ids=new Set(target);
    attempt(ids,'fixed');
    for(const axis of ['near','x','y'] as const) attempt(ids,axis);
    if(target===pending && pending.length<all.length) {
      // A straight neighbour can occupy the only usable slot.
      for(const axis of ['near','x','y'] as const) attempt(new Set(all),axis);
    }
    if(!winner) return false;
    best=winner;
    work.changed+=target.length;
    return true;
  }
  try {
    if(!batch(pending) && pending.length>1) {
      // Largest roundabout first. Stable ties keep the solver's content rank.
      pending.sort((a,b)=>excess(links.get(b)!)-excess(links.get(a)!));
      for(const id of pending) {
        if(work.exhausted) break;
        batch([id]);
      }
    }
    if(best!==base) ranked.unshift(best);
  } catch(e) {
    work.changed=0;
    reject([e instanceof Error?e.message:String(e)]);
  }
  return work;
}
