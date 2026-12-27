import { frameEnds } from '../attachment.js';
import { wins } from './adaptive.js';
import { orderedRoutes, seatChords } from './block-chords.js';
import { blockWork, detectBlocks, keepsChords } from './blocks.js';
import { minimumAngleSine } from './detour.js';
import { routeLength } from './detour-graph.js';
import { paysForCrossings } from './detour-price.js';
import { compose, finishDrawing, isBend, sizeUnit } from './evaluate.js';
import { keepsPreferences } from './preferences.js';
import { finalLabels } from './final-labels.js';
import { entersFrame, frameSide } from './frame-routes.js';
import { GAP, PAD } from './grid/layout.js';
import { keepsLabelBorders } from './link-labels.js';
import { center } from './place.js';
import type { Candidate, Refusal } from './ranking.js';
import type { Body, Drawing, Network, Wire } from './types.js';

// Four sides of the anchor. Use the regional revision's small-scene
// limits. Prototype heuristics: reserve a size unit beyond each end of the intervening bank
// for the outer feeds and a unit and a half for their approach.
const sides = ['W','E','N','S'] as const;
const maxLinks=120, maxParts=450, approach=1.5, overhang=1;
const titleInset=6; // same title ledge as place.assemble
type Side=typeof sides[number];
type Axis='x'|'y';
const extent=(axis:Axis)=>axis==='x'?'w':'h';
type Issue={excess:number;count:number;plan?:Branches};

function ancestry(d:Drawing) {
  const bodies=new Map(d.items.map(b=>[b.id,b]));
  const paths=new Map<string,Body[]>();
  for(const item of d.items) {
    const path=[item];
    for(let b=item;b.parent;) {
      b=bodies.get(b.parent)!;
      path.push(b);
    }
    paths.set(item.id,path.reverse());
  }
  const ends=new Map(d.pins.map(p=>[p.id,paths.get(p.owner)!]));
  function foreign(w:Wire,f:Body) {
    return !ends.get(w.from)!.includes(f) && !ends.get(w.to)!.includes(f);
  }
  return {paths,ends,foreign};
}

/** Each wire/frame pair counts once regardless of re-entry. */
export function foreignPairs(d:Drawing,{foreign}=ancestry(d)) {
  const frames=d.items.filter(b=>b.kind==='group');
  let count=0;
  for(const w of d.links) for(const f of frames) {
    if(foreign(w,f) && w.points.some((p,i,z)=>i>0 && entersFrame(z[i-1]!,p,f))) count++;
  }
  return count;
}

/** One turn counts once, even inside several nested foreign frames.
 * Scan wires in content rank and frames in solver item order. */
export function foreignTurns(net:Network,d:Drawing,index=ancestry(d)) {
  const {paths,foreign}=index;
  const wires=new Map(d.links.map(w=>[w.id,w]));
  const frames=net.items.filter(b=>b.kind==='group').map(b=>paths.get(b.id)!.at(-1)!);
  const issues=new Map<string,Issue>();
  for(const {id} of net.links) {
    const wire=wires.get(id)!,p=wire.points;
    let count=0,plan:Branches|undefined;
    for(let i=1;i+1<p.length;i++) {
      if(!isBend(p[i-1]!,p[i]!,p[i+1]!)) continue;
      const inside=frames.filter(f=>frameSide(p[i]!,f)>0 && foreign(wire,f));
      if(!inside.length) continue;
      count++;
      // An inseparable frame must not mask a later choice on this wire.
      if(!plan) for(const f of inside) {
        plan=branches(d,index,wire,f);
        if(plan) break;
      }
    }
    if(count) {
      const a=p[0]!,b=p.at(-1)!;
      issues.set(id,{count,plan,excess:routeLength(wire)-Math.hypot(a.x-b.x,a.y-b.y)});
    }
  }
  return issues;
}

function branches(d:Drawing,{paths,ends}:ReturnType<typeof ancestry>,wire:Wire,frame:Body) {
  const left=ends.get(wire.from)!,right=ends.get(wire.to)!,middle=paths.get(frame.id)!;
  // First separate branches under the common container of all three.
  const i=left.findIndex((b,j)=>b!==right[j] || b!==middle[j]);
  const a=left[i],b=right[i],via=middle[i];
  if(!a || !b || !via || a===b || a===via || b===via) return;
  const degree=(root:Body)=>d.links.filter(w=>ends.get(w.from)!.includes(root)!==ends.get(w.to)!.includes(root)).length;
  // Keep the more connected end fixed. Equal degrees keep author direction.
  const [outer,anchor]=degree(a)<=degree(b)?[a,b]:[b,a];
  return {outer,anchor,via,paths,ends,frame};
}

type Branches=NonNullable<ReturnType<typeof branches>>;

export function chooseBranches(issues:ReadonlyMap<string,Issue>) {
  // Strict comparison keeps the first solver content rank on equal excess.
  let best:Issue|undefined;
  for(const issue of issues.values()) if(issue.plan && (!best || issue.excess>best.excess)) best=issue;
  return best?.plan;
}

function place(net:Network,d:Drawing,{outer,anchor,via,paths,ends}:Branches,side:Side,unit:number) {
  const axis:Axis=side==='W'||side==='E'?'x':'y', cross:Axis=axis==='x'?'y':'x';
  const sign=side==='W'||side==='N'?-1:1;
  const span=extent(axis),height=extent(cross);
  const items=new Map(d.items.map(b=>[b.id,{...b,titleBox:{...b.titleBox}}]));
  const targets=new Map<string,number[]>();
  for(const l of net.links) {
    for(const [a,b] of [[l.from,l.to],[l.to,l.from]] as const) {
      const far=ends.get(b)!;
      if(!far.includes(anchor)) continue;
      for(const body of ends.get(a)!) {
        if(!targets.has(body.id)) targets.set(body.id,[]);
        targets.get(body.id)!.push(center(far.at(-1)!)[cross]);
      }
    }
  }
  function shift(root:Body,key:Axis,amount:number) {
    for(const b of items.values()) if(paths.get(b.id)!.includes(root)) {
      b[key]+=amount;
      b.titleBox[key]+=amount;
    }
  }
  // Place sibling banks in depth, their nodes across the approach.
  // Sort by destination, falling back to the original row/column and
  // finally stable solver item order for coincident projections.
  function pack(root:Body,spread:number):Body {
    const box=items.get(root.id)!;
    const children=d.items.filter(b=>b.parent===root.id);
    if(!children.length) return box;
    const bank=children.some(b=>b.kind==='group');
    const along=bank?axis:cross, other=bank?cross:axis, size=extent(along);
    const range=(key:Axis)=>{
      const values=children.map(b=>center(b)[key]);
      return Math.max(...values)-Math.min(...values);
    };
    const prior=range('x')>=range('y')?'x':'y';
    function order(b:Body) {
      const to=targets.get(b.id);
      if(bank) return to?0:sign;
      return to?to.reduce((s,n)=>s+n,0)/to.length:center(b)[prior];
    }
    children.sort((a,b)=>order(a)-order(b)||center(a)[prior]-center(b)[prior]);
    const boxes=children.map(b=>pack(b,spread));
    const pitch=spread/Math.max(1,children.length-1);
    let at=0;
    for(const [i,b] of boxes.entries()) {
      const last=boxes[i-1];
      if(last) at+=Math.max(bank?0:pitch,(last[size]+b[size])/2+last.margin+b.margin+PAD);
      shift(children[i]!,along,at-center(b)[along]);
      shift(children[i]!,other,-center(b)[other]);
    }
    const min=net.items.find(b=>b.id===root.id)!;
    for(const key of ['x','y'] as const) {
      const dim=extent(key);
      const lo=Math.min(...boxes.map(b=>b[key]-b.margin))-PAD;
      const hi=Math.max(...boxes.map(b=>b[key]+b[dim]+b.margin))+PAD;
      const strip=key==='y'?box.title.h+PAD:0;
      box[dim]=Math.max(min[dim],hi-lo+strip);
      box[key]=(lo+hi-box[dim]+(box.titleSide==='bottom'?strip:-strip))/2;
    }
    box.titleBox.x=box.x+(box.w-box.titleBox.w)/2;
    box.titleBox.y=box.titleSide==='bottom'?box.y+box.h-box.titleBox.h-titleInset:box.y+titleInset;
    return box;
  }
  const obstacle=pack(via,0);
  const source=pack(outer,obstacle[height]+2*overhang*unit);
  const edge=(b:Body)=>b[axis]+(sign>0?b[span]:0);
  const near=(b:Body)=>b[axis]+(sign<0?b[span]:0);
  shift(via,axis,edge(anchor)+sign*approach*unit-near(obstacle));
  shift(via,cross,center(anchor)[cross]-center(obstacle)[cross]);
  shift(outer,axis,edge(obstacle)+sign*PAD-near(source));
  const feeds=[...items.values()].filter(b=>b.kind==='node' && paths.get(b.id)!.includes(outer) && targets.has(b.id));
  const offsets=feeds.map(b=>center(b)[cross]);
  const mid=offsets.length?(Math.min(...offsets)+Math.max(...offsets))/2:center(source)[cross];
  shift(outer,cross,center(anchor)[cross]-mid);

  // Close the opposite gutter as one rigid translation. Never split a
  // sibling or change its internal routes to obtain a smaller canvas.
  const siblings=d.items.filter(b=>b.parent===anchor.parent && b!==outer && b!==via);
  const opposite=siblings.filter(b=>sign*(near(anchor)-edge(b))>=GAP);
  const fixed=siblings.filter(b=>!opposite.includes(b));
  let room=Infinity;
  for(const b of opposite) {
    room=Math.min(room,sign*(near(anchor)-edge(b))-GAP);
    for(const f of fixed) {
      if(b[cross]>=f[cross]+f[height] || f[cross]>=b[cross]+b[height]) continue;
      // These siblings may straddle the anchor's projection. Preserve
      // the grid gap, or leave a tighter existing gap untouched.
      room=Math.min(room,sign*(near(f)-edge(b))-GAP);
    }
  }
  const delta=opposite.length?sign*Math.max(0,room):0;
  const translated=new Set<string>();
  for(const b of opposite) {
    shift(b,axis,delta);
    for(const [id,path] of paths) if(path.includes(b)) translated.add(id);
  }
  const moved=new Set<string>();
  for(const [id,path] of paths) if(path.includes(outer)||path.includes(via)) moved.add(id);
  return reconnect(net,d,items,paths,moved,translated,axis,delta);
}

// Rigidly translated wires retain every point. Only a straight unlabelled
// wire may span the changing gutter. Reseat the two rebuilt branches together.
function reconnect(net:Network,d:Drawing,items:Map<string,Body>,paths:Branches['paths'],
  moved:Set<string>,translated:Set<string>,axis:Axis,delta:number) {
  const pins=d.pins.map(p=>{
    const a=paths.get(p.owner)!.at(-1)!,b=items.get(p.owner)!;
    return {...p,x:p.x+(b.x-a.x),y:p.y+(b.y-a.y)};
  });
  const byId=new Map(pins.map(p=>[p.id,p]));
  const reseat=new Set<string>(),changed=new Set<string>();
  const {onFrame}=frameEnds(d.items);
  const links:Wire[]=[];
  for(const w of d.links) {
    const a=byId.get(w.from)!,b=byId.get(w.to)!;
    const copy={...w};
    links.push(copy);
    if(moved.has(a.owner)||moved.has(b.owner)) {
      if(w.label || a.fan || b.fan || onFrame(a) || onFrame(b)) return 'fixed-route';
      reseat.add(w.id);
      changed.add(w.id);
    } else if(delta && (translated.has(a.owner)||translated.has(b.owner))) {
      changed.add(w.id);
      if(translated.has(a.owner)&&translated.has(b.owner)) {
        copy.points=w.points.map(p=>({...p,[axis]:p[axis]+delta}));
        if(w.labelBox) copy.labelBox={...w.labelBox,[axis]:w.labelBox[axis]+delta};
      } else {
        if(w.label || w.points.length!==2) return 'fixed-route';
        copy.points=[center(a),center(b)];
      }
    }
  }
  const members=net.links.filter(l=>reseat.has(l.id)).map(l=>l.id);
  const draft=seatChords({...d,items:[...items.values()],pins,links},members,reseat,'near');
  if(!draft) return 'no-slots';
  return {drawing:compose(net,draft,draft.links),changed};
}

type Counts=ReadonlyMap<string,Pick<Issue,'count'>>;
export function improvesTurns(before:Counts,after:Counts) {
  let saved=0;
  for(const [id,t] of after) if(t.count>(before.get(id)?.count??0)) return false;
  for(const [id,t] of before) saved+=t.count-(after.get(id)?.count??0);
  return saved>0;
}

// Each placement starts from the same settled drawing. Never accumulate
// savings from another attempt or give crossing credit for a cleared turn.
export function winsPlacement(net:Network,base:Candidate,next:Candidate,changed:Set<string>,previous?:Drawing) {
  if(next.metrics.crossings<=base.metrics.crossings) return wins(net,base,next,previous);
  return paysForCrossings(base.metrics,next.metrics,net.links.length,sizeUnit(net),minimumAngleSine(next.drawing,changed,net)) &&
    keepsPreferences(net,base.drawing,next.drawing);
}

export function withinForeignLimit(links:number,parts:number) {
  return links<=maxLinks && parts<=maxParts;
}

export interface ForeignWork {
  skip?:'ordered'|'large'|'no-turn'|'no-branches'|'block-limit';
  turns:number; attempts:number; fixedRoute:number; noSlots:number; checked:number; guarded:number; lost:number; changed:boolean;
}

export function retryForeignTurn(net:Network,ranked:Candidate[],refused:Refusal[],previous?:Drawing,align=finalLabels(net)):ForeignWork {
  const work:ForeignWork={turns:0,attempts:0,fixedRoute:0,noSlots:0,checked:0,guarded:0,lost:0,changed:false};
  const base=ranked[0]!,d=base.drawing;
  if(orderedRoutes(base)) return {...work,skip:'ordered'};
  if(!withinForeignLimit(d.links.length,d.items.length+d.pins.length)) return {...work,skip:'large'};
  if(!base.metrics.bends) return {...work,skip:'no-turn'};
  const index=ancestry(d),before=foreignTurns(net,d,index);
  if(!before.size) return {...work,skip:'no-turn'};
  for(const issue of before.values()) work.turns+=issue.count;
  const plan=chooseBranches(before);
  if(!plan) return {...work,skip:'no-branches'};
  const budget=blockWork(),protection=detectBlocks(net,budget);
  if(budget.sceneTooLarge||budget.scanExhausted) return {...work,skip:'block-limit'};
  const unit=sizeUnit(net),pairs=foreignPairs(d,index);
  let best=base;
  for(const side of sides) {
    const reject=(errors:string[])=>refused.push({engine:base.engine,variant:base.variant,portOrientation:base.portOrientation,
      revision:'foreign-turn',errors:errors.map(error=>side+': '+error)});
    work.attempts++;
    try {
      const trial=place(net,d,plan,side,unit);
      if(trial==='fixed-route') {work.fixedRoute++;continue;}
      if(trial==='no-slots') {work.noSlots++;continue;}
      const {drawing,changed}=trial;
      work.checked++;
      const {errors,metrics}=finishDrawing(net,drawing);
      if(errors.length) {reject(errors);continue;}
      const next:Candidate={...base,drawing,metrics,revisions:[...(base.revisions??[]),'foreign-turn'],selectionCost:metrics.cost};
      delete next.stabilityCost;
      delete next.alsoFoundBy;
      if(!keepsChords(d,drawing,protection.ids)) {
        reject(['Revision bends a straight block member']);
        work.guarded++;
        continue;
      }
      const after=ancestry(drawing);
      if(!improvesTurns(before,foreignTurns(net,drawing,after))) {
        work.guarded++;
        continue;
      }
      const nextPairs=foreignPairs(drawing,after);
      if(nextPairs>pairs) {
        reject([`Foreign wire/frame pairs increased from ${pairs} to ${nextPairs}`]);
        work.guarded++;
        continue;
      }
      if(!keepsLabelBorders(align(d),align(drawing))) {
        reject(['New link label collision with a frame border']);
        work.guarded++;
        continue;
      }
      if(!winsPlacement(net,base,next,changed,previous)) {work.lost++;continue;}
      // Among admissible proposals take the lowest cost, then side order.
      if(best===base || metrics.cost<best.metrics.cost) best=next;
    } catch(e) {
      reject([e instanceof Error?e.message:String(e)]);
    }
  }
  if(best!==base) {
    work.changed=true;
    ranked.unshift(best);
  }
  return work;
}
