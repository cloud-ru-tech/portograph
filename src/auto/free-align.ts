import { blocked, chordHalos, companionCrossings, level } from './direct-lines.js';
import { keepsClearance, keepsFanTraces } from './detour.js';
import { detourScene } from './detour-scene.js';
import { closeRuns, preservesGaps } from './end-shape.js';
import { compose, evaluate, finishDrawing, rankedTerms, type RankedTerm } from './evaluate.js';
import { foreignPairs } from './foreign-turn.js';
import { frameRoom, keepsFramePlace, separation } from './frames.js';
import { GAP } from './grid/layout.js';
import { alignLinkLabels, keepsLabelBorders } from './link-labels.js';
import { rankCandidates, type Candidate } from './ranking.js';
import { smoothCables } from './smooth.js';
import { stabilityCost } from './stability.js';
import type { Body, Drawing, Face, Network, Point, Wire } from './types.js';

/** Why a free-alignment copy was not taken, by its first failed guard. */
export type FreeAlignRefusal =
  | 'outerEnds' | 'route' | 'tilt' | 'fewer' | 'canvas' | 'frame' | 'gap' | 'blocked' | 'labels'
  | 'foreign' | 'companion' | 'clearance' | 'closeRun' | 'check' | 'stability' | RankedTerm;

export interface FreeAlignWork {
  /** The bound of the round: four rigid slides for each link (its two end nodes and their
   * two frames) and one pitch copy for each group. `tried` never exceeds it. */
  bound: number;
  /** Copies proposed; each costs at most one whole-drawing check. */
  tried: number;
  /** Copies that passed every guard. */
  accepted: number;
  /** Diagonal chords of the recommended drawing before and after the pass. */
  before: number;
  after: number;
  refused: Partial<Record<FreeAlignRefusal,number>>;
}

type Axis='x'|'y';
interface Proposal { block:Body; members:Body[]; axis:Axis; moves:Map<string,number> }

const opposite={N:'S',S:'N',W:'E',E:'W'} as const;
const axisOf=(side:Face):Axis=>side==='N' || side==='S' ? 'x' : 'y';
const slid=<T extends Point>(p:T,axis:Axis,delta:number):T=>({...p,[axis]:p[axis]+delta});

/** A chord whose ends differ by `level` (1 px, `direct-lines.ts`) or more on both axes. Below
 * that on one axis it reads as level or vertical, the tolerance of direct lines. */
export function diagonal(w:Wire) {
  if(w.points.length!==2) return false;
  const [a,b]=w.points;
  return Math.min(Math.abs(a!.x-b!.x),Math.abs(a!.y-b!.y))>=level;
}

/** The copies to try, in the order of the bodies and then of the links of the drawing (both
 * in the canonical order of the network, R3). A block is a node, or a frame whose children
 * are all nodes and that no link ends on. It qualifies when every link between it and the
 * rest of the drawing is a chord that leaves one side of it and arrives at the opposite face
 * of its other end. Each distinct offset of a diagonal chord gives one rigid slide along that
 * side. A frame whose linked members each have one offset, and not all the same, also gets one
 * copy where each member takes its own offset (a change of pitch). */
function* proposals(d:Drawing):Generator<Proposal> {
  const pins=new Map(d.pins.map(p=>[p.id,p]));
  for(const block of d.items) {
    const group=block.kind==='group';
    const members=group ? d.items.filter(b=>b.parent===block.id) : [block];
    if(!members.length || members.some(b=>b.kind!=='node') || (group && d.pins.some(p=>p.owner===block.id))) continue;
    const ids=new Set(members.map(b=>b.id));
    const offsets=new Map<string,Set<number>>();
    const shifts=new Set<number>();
    let side:Face|undefined,eligible=true;
    for(const w of d.links) {
      const a=pins.get(w.from)!,b=pins.get(w.to)!;
      if(ids.has(a.owner)===ids.has(b.owner)) continue;
      const [own,peer,start,end]=ids.has(a.owner) ? [a,b,w.points[0]!,w.points.at(-1)!] : [b,a,w.points.at(-1)!,w.points[0]!];
      if(w.points.length!==2 || peer.side!==opposite[own.side] || (side && side!==own.side)) { eligible=false; break; }
      side=own.side;
      const axis=axisOf(side),delta=end[axis]-start[axis];
      const set=offsets.get(own.owner)??new Set<number>();
      set.add(delta);
      offsets.set(own.owner,set);
      if(diagonal(w)) shifts.add(delta);
    }
    if(!eligible || !side || !shifts.size) continue;
    const axis=axisOf(side);
    for(const delta of shifts) yield {block,members,axis,moves:new Map(members.map(b=>[b.id,delta]))};
    if(group && members.every(b=>offsets.get(b.id)?.size===1)) {
      const moves=new Map(members.map(b=>[b.id,[...offsets.get(b.id)!][0]!]));
      if(new Set(moves.values()).size>1) yield {block,members,axis,moves};
    }
  }
}

/** What the guards read from the recommended drawing: derived once for the round. */
function baseScene(net:Network,d:Drawing) {
  const scene=detourScene(d,net);
  const gaps=new Map<string,ReturnType<ReturnType<typeof closeRuns>>>();
  return {
    diagonals:d.links.filter(diagonal).length, foreign:foreignPairs(d), companions:companionCrossings(d), curves:smoothCables(d),
    gaps(w:Wire) {
      let close=gaps.get(w.id);
      if(!close) {
        const a=scene.pins.get(w.from)!,b=scene.pins.get(w.to)!;
        gaps.set(w.id,close=closeRuns(w,a,b,scene)(w,a,b));
      }
      return close;
    },
  };
}

/** The copy of `d` with the moves of one proposal, or the reason it cannot stand. Nodes keep
 * their sizes and ports their seats; a frame follows its members with its old insets, so it
 * grows or shrinks by the change of pitch. Every link between two moved owners keeps its shape;
 * a chord between owners that move apart turns. */
function moved(net:Network,d:Drawing,base:ReturnType<typeof baseScene>,{block,members,axis,moves}:Proposal):Drawing|FreeAlignRefusal {
  const size=axis==='x'?'w':'h';
  const low=Math.min(...members.map(b=>b[axis]+moves.get(b.id)!))-Math.min(...members.map(b=>b[axis]));
  const high=Math.max(...members.map(b=>b[axis]+b[size]+moves.get(b.id)!))-Math.max(...members.map(b=>b[axis]+b[size]));
  const items=d.items.map(b=>{
    if(b===block && b.kind==='group') {
      const change=high-low;
      // A top title moves with the top edge, a bottom title with the bottom edge; on a
      // change of width the title keeps its place relative to the middle of the frame.
      const title=axis==='x' ? low+change/2 : b.titleBox.y+b.titleBox.h/2>b.y+b.h/2 ? high : low;
      return {...slid(b,axis,low),[size]:b[size]+change,titleBox:slid(b.titleBox,axis,title)};
    }
    const delta=moves.get(b.id);
    return delta ? {...slid(b,axis,delta),titleBox:slid(b.titleBox,axis,delta)} : b;
  });
  const pins=d.pins.map(p=>{ const delta=moves.get(p.owner); return delta ? slid(p,axis,delta) : p; });
  const owners=new Map(pins.map(p=>[p.id,p.owner]));
  const changed=new Set<string>();
  const links:Wire[]=[];
  for(const w of d.links) {
    const a=moves.get(owners.get(w.from)!)??0,b=moves.get(owners.get(w.to)!)??0;
    if(!a && !b) { links.push(w); continue; }
    if(a!==b && w.points.length!==2) return 'route';
    changed.add(w.id);
    const next:Wire={...w,points:w.points.map((p,i)=>slid(p,axis,i===0?a:i===w.points.length-1?b:a))};
    if(a===b && w.labelBox) next.labelBox=slid(w.labelBox,axis,a);
    // A level or vertical chord stays level or vertical.
    if(!diagonal(w) && diagonal(next)) return 'tilt';
    links.push(next);
  }
  if(links.filter(diagonal).length>=base.diagonals) return 'fewer';
  // Keep the padding that stage 4 reserves: the padded extent of the copy stays inside
  // the old canvas, which the copy keeps. Containment alone would let a body touch the
  // edge of the exported drawing.
  const extent=compose(net,{items,pins},links).canvas, c=d.canvas;
  if(extent.x<c.x || extent.y<c.y || extent.x+extent.w>c.x+c.w || extent.y+extent.h>c.y+c.h) return 'canvas';
  // The title halos follow the chords, the one rule of `chordHalos`; moved labels take
  // their places again by the label stage.
  const labelled=alignLinkLabels({...d,items,pins,links},changed);
  const next={...labelled,items:chordHalos(labelled)};
  const bodies=new Map(next.items.map(b=>[b.id,b]));
  for(const [i,b] of items.entries()) {
    const old=d.items[i]!;
    if(old===b) continue;
    if(b.kind==='group' && !keepsFramePlace(frameRoom(net,next,bodies,old),next,b)) return 'frame';
    for(const [j,s] of items.entries()) if(s!==b && s.parent===b.parent &&
      separation(b,s)<Math.min(GAP,separation(old,d.items[j]!))) return 'gap';
    if(b.parent) {
      const parent=bodies.get(b.parent)!;
      if(!keepsFramePlace(frameRoom(net,next,bodies,parent),next,parent)) return 'frame';
    }
  }
  if(blocked(next,changed)) return 'blocked';
  if(!keepsLabelBorders(d,next)) return 'labels';
  if(foreignPairs(next)>base.foreign) return 'foreign';
  if(companionCrossings(next)>base.companions) return 'companion';
  if(!keepsClearance(d,next,d.links.filter(w=>changed.has(w.id)),base.curves)) return 'clearance';
  const scene=detourScene(next,net);
  for(const [i,w] of next.links.entries()) {
    const a=scene.pins.get(w.from)!,b=scene.pins.get(w.to)!;
    if(!preservesGaps(base.gaps(d.links[i]!),closeRuns(w,a,b,scene)(w,a,b))) return 'closeRun';
  }
  return next;
}

/**
 * Free alignment of the recommended drawing (revision `free-align`): a node, or a frame of
 * nodes, whose outside links are all chords that leave one side may slide along that side,
 * and the members of such a frame may change pitch, until diagonal chords become level or
 * vertical. One finite round against the final seats: each copy is built from `base`, no
 * accepted copy feeds another, and the copy is taken only as a whole checked drawing. It
 * passes stage 5, keeps the canvas, every node size, terminal face and terminal offset, no
 * term that the ranking reads is worse, no level or vertical chord tilts, and it has strictly
 * fewer diagonal chords. Among the accepted copies the fewest diagonals win, then the ordinary
 * ranking (`rankCandidates`, with the previous drawing); the sort is stable, so the last
 * tie-break key is the proposal order (bodies, then links, in network order).
 *
 * The pass runs before the end correction, which must judge the final geometry; so `base`
 * carries no outer end, and a copy that would move one is refused (`outerEnds`).
 */
export function freeAlign(net:Network,base:Candidate,previous?:Drawing):{candidate?:Candidate;work:FreeAlignWork} {
  const d=base.drawing;
  const count=d.links.filter(diagonal).length;
  const groups=d.items.filter(b=>b.kind==='group').length;
  const work:FreeAlignWork={bound:4*d.links.length+groups,tried:0,accepted:0,before:count,after:count,refused:{}};
  const refuse=(reason:FreeAlignRefusal)=>{ work.refused[reason]=(work.refused[reason]??0)+1; };
  if(!count) return {work};
  if(d.links.some(w=>w.outerEnds)) { refuse('outerEnds'); return {work}; }
  // Shared hubs keep one trace per fan; other drawings trace the new crossings (as direct lines).
  const keep=keepsFanTraces(base);
  // `finishDrawing` assigns the traces on the copy that it checks; that copy is kept.
  const judge=(drawing:Drawing)=>{
    if(keep) return {drawing,...evaluate(net,drawing)};
    const traced={...drawing,links:drawing.links.map(w=>{ const copy={...w}; delete copy.trace; return copy; })};
    return {drawing:traced,...finishDrawing(net,traced)};
  };
  let derived:ReturnType<typeof baseScene>|undefined;
  let was:ReturnType<typeof rankedTerms>|undefined, cost=0, stable:number|undefined;
  let accepted:{candidate:Candidate;count:number}[]=[];
  for(const proposal of proposals(d)) {
    work.tried++;
    const next=moved(net,d,derived??=baseScene(net,d),proposal);
    if(typeof next==='string') { refuse(next); continue; }
    if(!was) {
      const current=judge(d).metrics;
      was=rankedTerms(net,current);
      cost=current.cost;
      stable=previous && stabilityCost(previous,d);
    }
    const checked=judge(next);
    if(checked.errors.length) { refuse('check'); continue; }
    const now=rankedTerms(net,checked.metrics);
    const worse=(Object.keys(was) as RankedTerm[]).find(k=>now[k]>was![k]);
    if(worse) { refuse(worse); continue; }
    const {drawing}=checked;
    if(previous && (stabilityCost(previous,drawing)??0)>(stable??0)) { refuse('stability'); continue; }
    work.accepted++;
    const total=drawing.links.filter(diagonal).length;
    if(accepted.length && total>accepted[0]!.count) continue;
    if(accepted.length && total<accepted[0]!.count) accepted=[];
    const {alsoFoundBy:_,...kept}=base;
    accepted.push({count:total,candidate:{
      ...kept,drawing,metrics:checked.metrics,revisions:[...(base.revisions??[]),'free-align'],
      ...(base.selectionCost===undefined ? {} : {selectionCost:base.selectionCost+checked.metrics.cost-cost}),
    }});
  }
  if(!accepted.length) return {work};
  work.after=accepted[0]!.count;
  const ranked=accepted.map(a=>a.candidate);
  rankCandidates(ranked,previous);
  return {candidate:ranked[0]!,work};
}
