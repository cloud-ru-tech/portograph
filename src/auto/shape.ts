import { detourWork, graphWork, record, routePass, type Compare } from './detour.js';
import { routeLength, routeSpace, scan, shortEdge, type GraphWork, type Route } from './detour-graph.js';
import { detourScene, withinSceneLimit, type DetourScene } from './detour-scene.js';
import { closeRuns, defects, ends, improvesEnds, preservesGaps, type Ends } from './end-shape.js';
import { canSpend } from './detour-price.js';
import { isBend, sizeUnit } from './evaluate.js';
import { frameGap } from './frames.js';
import { center } from './place.js';
import { nearSegment, shallowSine } from './strokes.js';
import type { Candidate, Refusal } from './ranking.js';
import type { Body, Drawing, Network, Point, Terminal, Wire } from './types.js';

// Separate heuristic allowance for local end changes. At most twelve
// complete trials per sheet, as in the length pass.
export const shapeLimit=3;
const trials=4,edgeLimit=12000; // per wire, including failed edges
export const shapeWork=()=>({...detourWork(),trialLimit:false});
export type ShapeWork=ReturnType<typeof shapeWork>;

type Lead={pin:Terminal;elbow?:Point;via?:Point;drop:number}; // old bends to remove at this end
function leads(pin:Terminal,owner:Body,slots:Terminal[],at:Point,inner:Point|undefined,issue:Ends[number]) {
  const result:Lead[]=[{pin,drop:0}];
  if(!issue.hook && !issue.hairpin) return result;
  const row=pin.side==='N'||pin.side==='S',axis=row?'x':'y';
  for(const slot of slots) {
    // Drop the first elbow or slide beneath the incoming lane.
    result.push({pin:slot,drop:1});
    const nearer=Math.abs(center(slot)[axis]-at[axis])<Math.abs(center(pin)[axis]-at[axis]);
    if(!issue.hook || slot.side!==pin.side || (!nearer && slot!==pin)) continue;
    if(nearer) result.push({pin:slot,drop:0});
    // Replace both bends of a hook by one elbow off the incoming lane.
    // Sample five sites in the middle third of the lane, up to six
    // pin pitches toward the outside of the turn.
    if(inner) for(const t of [1/3,2/5,1/2,3/5,2/3]) for(const step of [0,1,2,3,4,5,6]) {
      const elbow={x:at.x+(inner.x-at.x)*t,y:at.y+(inner.y-at.y)*t};
      elbow[axis]+=step*(row?pin.w:pin.h)*Math.sign(at[axis]-center(pin)[axis]);
      result.push({pin:slot,elbow,drop:2});
    }
  }
  // With the original port fixed, try an elbow beyond either corner.
  // Leave one or two pin widths of room for the returning leg.
  const sign=pin.side==='N'||pin.side==='W'?-1:1;
  const pitch=row?pin.h:pin.w;
  for(const gap of [pitch,2*pitch]) {
    const p=center(pin);
    for(const t of [owner[axis]-gap,owner[axis]+(row?owner.w:owner.h)+gap]) {
      const elbow=row?{x:t,y:p.y+sign*gap}:{x:p.x+sign*gap,y:t};
      result.push({pin,elbow,drop:1});
    }
  }
  return result;
}

interface Trial extends Route {
  remaining:number; close:number; crossings:number; shallow:number; crowded:number; order:number;
}

// Break exact ties by the fixed face, slot and elbow enumeration.
function prefer(a:Trial,b:Trial) {
  return a.remaining-b.remaining || a.close-b.close || a.shallow-b.shallow ||
    a.crowded-b.crowded || a.crossings-b.crossings || a.length-b.length || a.order-b.order;
}

// Try the local leads first. Then substitute a shared frame site for
// the first hairpin turn or up to two turns of a hook.
function* pairs(starts:Lead[],stops:Lead[],old:Ends,p:Point[],unit:number,canvas:Drawing['canvas'],
  space:NonNullable<ReturnType<typeof routeSpace>>,budget:GraphWork):Generator<{left:Lead;right:Lead}> {
  for(const left of starts) for(const right of stops) yield {left,right};
  const {a,b,frameSites,titleSites,clearSite}=space;
  function active(leads:Lead[],issue:Ends[number]) {
    const drop=issue.hook?Math.min(2,p.length-2):issue.hairpin?1:0;
    const slots=new Set(leads.filter(l=>l.drop===drop).map(l=>l.pin));
    return [...slots].map(pin=>({pin,drop}));
  }
  const lefts=active(starts,old[0]),rights=active(stops,old[1]);
  // The title can block the way from a fixed port to a frame corner.
  // Charge its sites once, then count each assembled route separately.
  function titles(pin:Terminal,issue:Ends[number]) {
    const sites:Point[]=[];
    if(issue.hairpin) for(const q of titleSites(pin)) {
      if(!scan(budget)) break;
      sites.push(q);
    }
    return sites;
  }
  const first=titles(a,old[0]),last=titles(b,old[1]);
  // Keep this local repair within two size units of the old extent,
  // the same outward allowance as the detour lane search.
  const xs=p.map(q=>q.x),ys=p.map(q=>q.y);
  const x0=Math.min(...xs)-2*unit,x1=Math.max(...xs)+2*unit;
  const y0=Math.min(...ys)-2*unit,y1=Math.max(...ys)+2*unit;
  for(const elbow of frameSites(unit,true)) {
    if(!scan(budget)) return;
    if(elbow.x<x0 || elbow.x>x1 || elbow.y<y0 || elbow.y>y1) continue;
    if(!clearSite(elbow) || elbow.x<canvas.x || elbow.y<canvas.y ||
      elbow.x>canvas.x+canvas.w || elbow.y>canvas.y+canvas.h) continue;
    for(const left of lefts) for(const right of rights) {
      if(left.drop) yield {left:{...left,elbow},right};
      else yield {left,right:{...right,elbow}};
      if(left.pin===a) for(const via of first) yield {left:{...left,via,elbow},right};
      if(right.pin===b) for(const via of last) yield {left,right:{...right,via,elbow}};
    }
  }
}

function proposals(w:Wire,old:Ends,unit:number,scene:DetourScene,d:Drawing,budget:GraphWork,work:ShapeWork) {
  const space=routeSpace(w,scene);
  if(!space) return [];
  const {a,b,u,v,clearEdge,clearSite}=space,p=w.points;
  const starts=leads(a,u,space.starts(budget,old[0].hook),p[1]!,p.length>3?p[2]:undefined,old[0]);
  const stops=leads(b,v,space.ends(budget,old[1].hook),p.at(-2)!,p.length>3?p.at(-3):undefined,old[1]);
  const measure=closeRuns(w,a,b,scene),before=measure(w,a,b);
  const picks:Trial[]=[],seen=new Set<string>();
  const {canvas}=d,load=space.load();
  // A retained turn can be too close to a frame. Move it to the edge of
  // the clear band on its original side, then check every resulting edge.
  const path=p.map(q=>{
    if(clearSite(q)) return q;
    const site={...q};
    for(const f of scene.frames) {
      if(q.x<f.x || q.x>f.x+f.w || q.y<f.y || q.y>f.y+f.h) continue;
      site.x=Math.min(f.x+f.w-frameGap,Math.max(f.x+frameGap,site.x));
      site.y=Math.min(f.y+f.h-frameGap,Math.max(f.y+frameGap,site.y));
    }
    return site;
  });
  for(const {left,right} of pairs(starts,stops,old,p,unit,canvas,space,budget)) {
    if(!scan(budget)) return picks;
    const start=left.pin,end=right.pin;
    const points=[center(start),...(left.via?[left.via]:[]),...(left.elbow?[left.elbow]:[]),
      ...path.slice(1+left.drop,-1-right.drop),...(right.elbow?[right.elbow]:[]),...(right.via?[right.via]:[]),center(end)];
    if(points.some((q,i)=>i>0 && shortEdge(points[i-1]!,q))) continue;
    const wire={...w,points},next=ends(wire,start,end);
    if(!next || !improvesEnds(old,next) || (start!==a && next[0].away) || (end!==b && next[1].away)) continue;
    const key=JSON.stringify(points);
    if(seen.has(key)) continue;
    seen.add(key);
    let crossings=0,shallow=0,crowded=0,bends=0,sineMin=1;
    const clear=points.every((q,i)=>{
      if(!i) return true;
      if(budget.probes===budget.limit) {budget.exhausted=true;return false;}
      budget.probes++;
      const last=i===points.length-1,prev=points[i-1]!;
      if(i>1 && isBend(points[i-2]!,prev,q)) bends++;
      if(!last && (!clearSite(q) || q.x<canvas.x || q.y<canvas.y ||
        q.x>canvas.x+canvas.w || q.y>canvas.y+canvas.h)) return false;
      return clearEdge(prev,q,i===1?start:undefined,last?end:undefined,(sine,bend)=>{
        if(sine!==undefined) {
          crossings++;
          sineMin=Math.min(sineMin,sine);
          if(sine<shallowSine) shallow++;
        }
        if(bend && nearSegment(bend,prev,q)) crowded++;
        return false;
      });
    });
    if(budget.exhausted) return picks;
    // Do not spend one of the four full trials on a forbidden re-entry.
    if(!clear || !space.allowed(points)) continue;
    // A site that cannot pay must not crowd a legal lane out of the four trials.
    if(crossings>load.count && !canSpend(crossings-load.count,load.bends-bends,sineMin)) continue;
    const after=measure(wire,start,end);
    if(!preservesGaps(before,after)) continue;
    const close=[...after.values()].reduce((sum,r)=>sum+r.length,0);
    picks.push({start,end,points,remaining:defects(next),length:routeLength(wire),crossings,shallow,crowded,close,order:seen.size});
    picks.sort(prefer);
    if(picks.length>trials) {picks.pop();work.trialLimit=true;}
  }
  return picks;
}

export function improveShape(net:Network,base:Candidate,wins:Compare,work:ShapeWork,refused:Refusal[]) {
  const d=base.drawing;
  if(!withinSceneLimit(d)) {work.sceneTooLarge=true;return;}
  const pins=new Map(d.pins.map(p=>[p.id,p]));
  const nodes=new Set(d.items.filter(b=>b.kind==='node').map(b=>b.id));
  const rank=new Map(net.links.map((w,i)=>[w.id,i]));
  const queue=d.links.flatMap(w=>{
    const a=pins.get(w.from)!,b=pins.get(w.to)!;
    if(w.points.length<3 || w.labelBox || a.fan || b.fan || a.owner===b.owner) return [];
    if(!nodes.has(a.owner) || !nodes.has(b.owner)) return [];
    const old=ends(w,a,b);
    return old && defects(old)?[{w,old,hairpins:old.filter(t=>t.hairpin).length}]:[];
  });
  // Most reversals first, then hooks. Network rank breaks ties, even for
  // parallel wires with order-dependent public IDs.
  queue.sort((a,b)=>b.hairpins-a.hairpins || defects(b.old)-defects(a.old) || rank.get(a.w.id)!-rank.get(b.w.id)!);
  work.truncated=queue.length>shapeLimit;
  const pass=routePass(net,base,wins,work,refused,'shape');
  let scene:DetourScene|undefined;
  const unit=sizeUnit(net);
  for(const {w,old} of queue.slice(0,shapeLimit)) {
    if(!withinSceneLimit(pass.best.drawing)) {work.sceneTooLarge=true;break;}
    scene??=detourScene(pass.best.drawing,net);
    work.selected++;
    // A scan can assemble a full polyline here. Count it as an edge
    // instead of using the cheaper graph-pair allowance.
    const budget={...graphWork(edgeLimit),scanLimit:edgeLimit};
    const routes=proposals(w,old,unit,scene,pass.best.drawing,budget,work);
    record(work,budget);
    let pick:{next:Candidate;route:Trial}|undefined;
    for(const route of routes) {
      const next=pass.check(w,route);
      if(!next || !pass.admits(w,next)) continue;
      if(!pick || (route.remaining-pick.route.remaining || route.close-pick.route.close ||
         next.metrics.cost-pick.next.metrics.cost)<0) pick={next,route};
    }
    if(pick) {
      pass.commit(w,pick.next);
      scene=undefined;
    }
  }
  return pass.finish();
}
