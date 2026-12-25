import { chordTrials, seatLinks, type SeatStrategy } from './block-chords.js';
import { bent, blockWork, detectBlocks } from './blocks.js';
import { graphWork, keepsClearance, keepsFanTraces, keepsFinalCurves, linkLimit, routeProbes } from './detour.js';
import { detourGraph, routeLength } from './detour-graph.js';
import { detourScene, withinSceneLimit } from './detour-scene.js';
import { closeRuns, preservesGaps } from './end-shape.js';
import { compose, crossingSine, crowdedBends, enters, evaluate, finishDrawing, inspectionCount, isBend, sizeUnit, type Metrics } from './evaluate.js';
import { keepsPreferences } from './preferences.js';
import { finalLabels } from './final-labels.js';
import { foreignPairs } from './foreign-turn.js';
import { frameRoom, keepsFramePlace } from './frames.js';
import { alignLinkLabels, keepsLabelBorders } from './link-labels.js';
import type { Candidate, Refusal } from './ranking.js';
import { expand } from './routing/labels.js';
import { clearance } from './strokes.js';
import type { Body, Drawing, Network, Point, Rect, Wire } from './types.js';

type Segment={a:Point;b:Point;minX:number;minY:number;maxX:number;maxY:number};
const segment=(a:Point,b:Point):Segment=>
  ({a,b,minX:Math.min(a.x,b.x),minY:Math.min(a.y,b.y),maxX:Math.max(a.x,b.x),maxY:Math.max(a.y,b.y)});

/** Each guard that refused a checked copy, by name. Crossings and the
 * peak per link are free: they never justify a roundabout. */
export interface DirectGuards {shallow:number;crowded:number;frames:number;clearance:number;gaps:number;curves:number;labelBorders:number;parallel:number;
  /** Only after a refusal: a sheet without preferred relations has no such counter. */
  preferences?:number}
export interface DirectWork {
  /** Whole-drawing trials, at most `chordTrials`. Seatings and screens are not trials. */
  attempts:number;
  /** Seated copies whose new chords enter a node, a port, the sheet title or a solid label. */
  blocked:number;
  checked:number; changed:number; exhausted:boolean; sceneTooLarge:boolean; noSlots:number; noLabel:number;
  /** Seated copies equal to one already tried in the same batch: not a trial. */
  repeated:number;
  /** Group titles on the other side of their frame in the winner. */
  titlesTurned:number;
  /** The complete solid blocks were not catalogued in full: no block can change as one. */
  blockLimit:boolean;
  /** The bent retry: links still bent after the chords, routed again with
   * the detour search (shortest path, ends free on every face). `selected`
   * wires searched (at most `linkLimit`), `truncated` when the limit left
   * candidates unsearched, `reopened` second searches with the crowded bends
   * of the first route closed, whole-drawing `checked` trials, `changed`
   * wires kept, graph `probes`, and `exhausted` when a search hit its limit. */
  bent:{selected:number;truncated:boolean;reopened:number;checked:number;changed:number;probes:number;exhausted:boolean};
  guarded:DirectGuards;
}

// Keep ordinary routing and placement comparisons clear of text. Only a
// finished chord may pass behind a group title, with the halo saved for
// replay. The halo follows the chords of the whole drawing, so a title
// that moved away from them loses it.
// A link label shows its owner only by its place, so every label stays solid.
/** The bodies of `d` with `titleHalo` on each group title that a chord (a two-point
 * wire) enters, and on no other. The one rule of the halo flag (also `end-exit.ts`). */
export function chordHalos(d:Drawing) {
  const edges=d.links.filter(w=>w.points.length===2).map(w=>segment(w.points[0]!,w.points[1]!));
  return d.items.map(b=>{
    if(b.kind!=='group') return b;
    const copy={...b};
    delete copy.titleHalo;
    return edges.some(s=>enters(s,b.titleBox)) ? {...copy,titleHalo:true as const} : copy;
  });
}

function protectText(d:Drawing,moved:Set<string>,ids:Set<string>,carried:Set<string>) {
  for(const w of d.links) if(ids.has(w.id) && w.points.length!==2) throw Error('Expected chord for '+w.id);
  const items=chordHalos(d);
  if(!d.links.some(w=>moved.has(w.id) && w.labelBox)) return {...d,items};
  const aligned=alignLinkLabels({...d,items},moved);
  // A moved label must have found a place on the new segment. Never
  // keep an old reservation floating beside the removed route. A label
  // carried with its link and frame is already in place.
  if(aligned.links.some((w,i)=>moved.has(w.id) && !carried.has(w.id) && w.labelBox && w.labelBox===d.links[i]!.labelBox)) return;
  return aligned;
}

/** Why `seatLegality` refused a seated copy: the chord screen
 * (`blocked`), the attempt budget of the caller (`budget`), the text guard
 * (`label`: a moved label found no place) or stage 5 (`errors`). */
export type SeatRefusal={refused:'blocked'|'budget'|'label'}|{refused:'errors';errors:string[]};

/**
 * The one legality path of a seated copy, for every seat of direct lines
 * (`check`) and for the fixed chord of the placement trial (`openChord`):
 * the chord screen (`blocked`) of the `moved` links, then the caller's
 * attempt budget (`admit`), the text guard (`protectText`: a halo on each
 * group title that a chord enters, the labels of moved links placed again
 * or refused), a new composition where a frame moved against `before`, and
 * stage 5 (`evaluate`). The guards of `keeps` (shallow crossings, crowded
 * bends, frame passes, clearance, gaps, curves, label borders) are not part
 * of it: they compare a seat with the incumbent of a run.
 */
export function seatLegality(net:Network,before:Drawing,seated:Drawing,moved:Set<string>,ids:Set<string>,kept:Set<string>,admit:()=>boolean):{drawing:Drawing;metrics:Metrics}|SeatRefusal {
  if(blocked(seated,moved)) return {refused:'blocked'};
  if(!admit()) return {refused:'budget'};
  const placed=protectText(seated,moved,ids,kept);
  if(!placed) return {refused:'label'};
  // A frame that moved round its content (form 2) was composed without
  // the labels of the new chords; compose again with their places.
  const was=new Map(before.items.map(b=>[b.id,b]));
  const shifted=placed.items.some(b=>b.kind==='group' && (b.y!==was.get(b.id)!.y || b.h!==was.get(b.id)!.h));
  const drawing=shifted ? {...placed,...compose(net,{items:placed.items,pins:placed.pins},placed.links)} : placed;
  const {errors,metrics}=evaluate(net,drawing);
  return errors.length ? {refused:'errors',errors} : {drawing,metrics};
}

/**
 * The drawing `d` with link `id` as the chord between its two terminal
 * centres, the fixed seat of direct lines, when it passes `seatLegality`,
 * the legality path of every seat of direct lines; else `undefined`. The
 * guards of `keeps` are not asked, so a legal chord is not always one that
 * direct lines would keep (it may add a shallow crossing, for example).
 * `work.screens` counts its whole-drawing inspections (`inspectionCount`).
 */
export function openChord(net:Network,d:Drawing,id:string,work:{screens:number}):Drawing|undefined {
  const links=d.links.map(w=>{
    const copy={...w};
    delete copy.trace;
    if(w.id===id) {
      copy.points=[w.points[0]!,w.points.at(-1)!];
      // A label on a run of the old route is placed again on the chord.
      delete copy.labelSegment;
    }
    return copy;
  });
  const moved=new Set([id]),start=inspectionCount();
  const result=seatLegality(net,d,{...d,links},moved,moved,new Set(),()=>true);
  work.screens+=inspectionCount()-start;
  return 'drawing' in result ? result.drawing : undefined;
}

/** The members of a group: every body below it, at any depth. */
function members(d:Drawing,id:string) {
  const items=new Map(d.items.map(b=>[b.id,b])),inside=new Set<string>();
  for(const b of d.items) for(let p=b.parent;p!==undefined;p=items.get(p)?.parent) {
    if(p===id) {inside.add(b.id);break;}
  }
  return inside;
}

// Heuristic: a link whose ends differ by less than one pixel in height reads
// as level; a seat can leave half a pixel between two terminal centres.
export const level=1;
// Heuristic: a vertical run shorter than one pixel reads as no run.
const shortRun=1;
// Coordinates of one run are equal up to float noise (as in stage 5, evaluate.ts).
const tolerance=1e-5;

const isTop=(b:Body)=>b.titleBox.y+b.titleBox.h/2<b.y+b.h/2;

/**
 * The same drawing with the title of group `id` on the other side of its
 * frame (top and bottom; a group title is never turned onto a left or
 * right side). The frame keeps its measured size: the title strip and the
 * free band on the other side change places, so the content moves by the
 * difference and keeps its gap to the title. A link inside the frame moves
 * with it. A link that leaves the frame moves its inner end up to its first
 * vertical run, which changes length; a straight upright or slanted link
 * moves its inner end only. A level link stays level, so a turn that would
 * tilt it is refused: `undefined`, as when a leaving link has a label, no
 * vertical run, or a run that would turn back.
 */
export function turnTitle(d:Drawing,id:string):Drawing|undefined {
  const frame=d.items.find(b=>b.id===id)!,inside=members(d,id);
  const pins=d.pins.filter(p=>inside.has(p.owner));
  const boxes=[...d.items.filter(b=>inside.has(b.id)),...pins];
  const t=frame.titleBox;
  const above=boxes.length ? Math.min(...boxes.map(b=>b.y))-frame.y : 0;
  const below=boxes.length ? frame.y+frame.h-Math.max(...boxes.map(b=>b.y+b.h)) : 0;
  const dy=below-above,y=frame.y+frame.h-(t.y-frame.y)-t.h;
  const move=<T extends Rect>(r:T):T=>({...r,y:r.y+dy});
  const items=d.items.map(b=>b.id===id ? {...b,titleBox:{...t,y}} :
    inside.has(b.id) ? {...move(b),titleBox:move(b.titleBox)} : b);
  const owner=new Map(d.pins.map(p=>[p.id,p.owner]));
  const links:Wire[]=[];
  for(const w of d.links) {
    const a=inside.has(owner.get(w.from)!),b=inside.has(owner.get(w.to)!);
    if(!a && !b) {links.push(w);continue;}
    if(a && b) {
      links.push({...w,points:w.points.map(p=>({x:p.x,y:p.y+dy})),...(w.labelBox?{labelBox:move(w.labelBox)}:{})});
      continue;
    }
    if(w.labelBox) return;
    const points=a ? [...w.points] : [...w.points].reverse();
    if(points.length===2) {
      if(dy && Math.abs(points[0]!.y-points[1]!.y)<level) return;
      points[0]={x:points[0]!.x,y:points[0]!.y+dy};
    }
    else {
      const k=points.findIndex((p,i)=>i+1<points.length && Math.abs(p.x-points[i+1]!.x)<tolerance);
      if(k<0) return;
      const run=points[k+1]!.y-points[k]!.y;
      if(Math.sign(run-dy)!==Math.sign(run) || Math.abs(run-dy)<shortRun) return;
      for(let i=0;i<=k;i++) points[i]={x:points[i]!.x,y:points[i]!.y+dy};
    }
    links.push({...w,points:a ? points : points.reverse()});
  }
  return {...d,items,pins:d.pins.map(p=>inside.has(p.owner)?move(p):p),links};
}

/**
 * The second form of a title turn: the content stays and the frame moves.
 * The title strip goes to the other side, so both frame edges on that axis
 * shift by the difference of the two bands and every link keeps its
 * geometry. Each ancestor frame grows on that side only by what its
 * content now needs past the margin it had there (its title moves with
 * that edge when it stands there), and the canvas is composed again as
 * stage 4 composes it. Every moved or grown frame keeps the guarantees of
 * placement and `fitFrames` (`keepsFramePlace`, frames.ts). `undefined`
 * when one of them cannot be kept, when the frame owns a terminal or an
 * ancestor that must grow owns one on that side, or when the frame holds
 * no content: then the title stays, with the halo.
 */
export function shiftFrame(net:Network,seated:Drawing,id:string,stale:ReadonlySet<string>=new Set()):Drawing|undefined {
  // A link in `stale` was just straightened: its label still stands at the
  // removed route, only as a hint for the label search. It is no obstacle
  // and takes no canvas room; the trial composes the canvas again once the
  // label has its place.
  const d={...seated,links:seated.links.map(w=>{
    if(!stale.has(w.id) || !w.labelBox) return w;
    const copy={...w};
    delete copy.labelBox;
    return copy;
  })};
  const frame=d.items.find(b=>b.id===id)!,inside=members(d,id);
  if(d.pins.some(p=>p.owner===id)) return;
  const boxes=[...d.items.filter(b=>inside.has(b.id)),...d.pins.filter(p=>inside.has(p.owner))];
  if(!boxes.length) return;
  const t=frame.titleBox;
  const above=Math.min(...boxes.map(b=>b.y))-frame.y;
  const below=frame.y+frame.h-Math.max(...boxes.map(b=>b.y+b.h));
  const dy=above-below,y=frame.y+dy;
  if(!dy) return;
  const items=new Map(d.items.map(b=>[b.id,{...b,titleBox:{...b.titleBox}}]));
  const moved=items.get(id)!;
  moved.y=y;
  moved.titleBox.y=y+frame.h-(t.y-frame.y)-t.h;
  const changed=[frame];
  const side=dy>0?'S':'N';
  // The extent of the members of a group, on the side the frame moves to.
  const reach=(p:string,get:(id:string)=>Rect)=>{
    const ids=members(d,p),own=[...ids].map(get);
    for(const q of d.pins) if(ids.has(q.owner)) own.push(q);
    return dy>0 ? Math.max(...own.map(r=>r.y+r.h)) : Math.min(...own.map(r=>r.y));
  };
  for(let p=frame.parent;p!==undefined;p=items.get(p)!.parent) {
    const old=d.items.find(b=>b.id===p)!,box=items.get(p)!;
    const was=reach(p,i=>d.items.find(b=>b.id===i)!),now=reach(p,i=>items.get(i)!);
    // The margin the ancestor had past its content stays; it never grows twice.
    const need=dy>0 ? now-was : was-now;
    if(need<=0) break;
    if(d.pins.some(q=>q.owner===p && q.side===side)) return;
    if(dy>0) {
      if(!isTop(old)) box.titleBox.y+=need;
      box.h+=need;
    } else {
      if(isTop(old)) box.titleBox.y-=need;
      box.y-=need;box.h+=need;
    }
    changed.push(old);
  }
  for(const old of changed) {
    if(!keepsFramePlace(frameRoom(net,d,items,old),d,items.get(old.id)!)) return;
  }
  const scene={items:d.items.map(b=>items.get(b.id)!),pins:d.pins};
  return {...seated,...compose(net,scene,d.links),links:seated.links};
}

/** Links that pass through a title, with the band of a cable around it. */
function passes(d:Drawing,b:Body) {
  const r=expand(b.titleBox,clearance);
  return d.links.filter(w=>w.points.slice(1).some((q,i)=>enters(segment(w.points[i]!,q),r))).length;
}

/**
 * The two forms of a title turn, in the order a seating tries them: the
 * content moves inside the frame (the canvas stays), then the frame moves
 * round the content (every link stays). The order is fixed (R1, R3): the
 * first form changes no frame and no canvas.
 */
const titleForms=['content','frame'] as const;
type TitleForm=typeof titleForms[number];

/**
 * The frames whose title a seating may turn, in a fixed order (R3): the
 * deepest frame first, so a parent turns round children that already
 * stand; then by place on the sheet, top to bottom, left to right, so
 * neither group ids nor the order of the items decide. The id comes last
 * only to keep the order total, for two frames at one place.
 */
export function turnable(d:Drawing) {
  const items=new Map(d.items.map(b=>[b.id,b]));
  const depth=(b:Body)=>{
    let n=0;
    for(let p=b.parent;p!==undefined;p=items.get(p)!.parent) n++;
    return n;
  };
  return d.items.filter(b=>b.kind==='group' && b.title.text && !b.titleSide && !b.duoId)
    .sort((a,b)=>depth(b)-depth(a) || a.y-b.y || a.x-b.x || (a.id<b.id?-1:a.id>b.id?1:0));
}

/**
 * A group title stands away from the links. When a moved chord passes
 * through the title of frame `id`, the title takes the side of its frame
 * with fewer link passes, in one form of the turn. Tie order: top, then
 * bottom; so the top stays the default and wins every tie. An author's
 * `titleSide` and a shared frame (duo) keep their title (`turnable`). A
 * link that is level in the seated copy (`flat`) stays level. The side is
 * the place of `titleBox`, which the saved layout, replay and every export
 * read. `undefined` when this frame does not turn in this form.
 */
function turnOne(net:Network,d:Drawing,moved:Set<string>,id:string,form:TitleForm,flat:Set<string>) {
  const now=d.items.find(b=>b.id===id)!,r=expand(now.titleBox,clearance);
  if(!d.links.some(w=>moved.has(w.id) && enters(segment(w.points[0]!,w.points.at(-1)!),r))) return;
  const other=form==='content' ? turnTitle(d,id) : shiftFrame(net,d,id,moved);
  if(!other || other.links.some(w=>flat.has(w.id) && (w.points.length!==2 || Math.abs(w.points[0]!.y-w.points[1]!.y)>=level))) return;
  const here=passes(d,now),there=passes(other,other.items.find(b=>b.id===id)!);
  return there<here || (there===here && !isTop(now)) ? other : undefined;
}

/** The clearance band of a chord, before any whole-drawing trial: a new
 * chord keeps `clearance` (strokes.ts, 3 px, the band of the routing
 * passes in detour-graph.ts) from every node and bus body that is not its
 * end, from the terminals of other nodes, the sheet title and the labels
 * that stay in place, level or turned onto a run by an earlier unit (the
 * axis-aligned extent of a turned label is the safe side). Inside the band
 * it would touch or graze them. */
export function blocked(d:Drawing,moved:Set<string>) {
  const pins=new Map(d.pins.map(p=>[p.id,p]));
  const solid:{r:Rect;owner?:string}[]=d.items.filter(b=>b.kind!=='group').map(b=>({r:expand(b,clearance),owner:b.id}));
  if(d.titleBox) solid.push({r:expand(d.titleBox,clearance)});
  for(const w of d.links) if(w.labelBox && !moved.has(w.id)) solid.push({r:expand(w.labelBox,clearance)});
  for(const w of d.links) {
    // Only a chord is screened here: a bent link that a title turn moved
    // keeps its own runs, and stage 5 checks them.
    if(!moved.has(w.id) || w.points.length!==2) continue;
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

/** Links between the same two owners, keyed by the sorted pair of owners.
 * An owner is a node or a group frame; a fan end counts as its node. */
export function parallels(d:Drawing) {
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
export function companionCrossings(d:Drawing) {
  const links=new Map(d.links.map(w=>[w.id,w]));
  let n=0;
  for(const ids of parallels(d).values()) for(let i=0;i<ids.length;i++) for(let j=0;j<i;j++) {
    eachCrossing(links.get(ids[i]!)!,links.get(ids[j]!)!,()=>n++);
  }
  return n;
}

/** Crossing points on a group title or the sheet title, with one title
 * line height around the text: there the reader cannot tell which link
 * goes on, even behind a halo. */
function textCrossings(d:Drawing) {
  const boxes=d.items.filter(b=>b.kind==='group' && b.title.text).map(b=>expand(b.titleBox,b.title.lineHeight));
  if(d.titleBox && d.title) boxes.push(expand(d.titleBox,d.title.lineHeight));
  let n=0;
  for(let i=0;i<d.links.length;i++) for(let j=0;j<i;j++) eachCrossing(d.links[i]!,d.links[j]!,p=>{
    if(boxes.some(r=>p.x>r.x && p.x<r.x+r.w && p.y>r.y && p.y<r.y+r.h)) n++;
  });
  return n;
}

/** `next` is `w` moved as one piece: every point and the label by the same offset. */
function carried(w:Wire,next:Wire) {
  const dx=next.points[0]!.x-w.points[0]!.x,dy=next.points[0]!.y-w.points[0]!.y;
  const same=(a:Point,b:Point)=>Math.abs(b.x-a.x-dx)<=tolerance && Math.abs(b.y-a.y-dy)<=tolerance;
  return next.points.length===w.points.length && w.points.every((p,i)=>same(p,next.points[i]!)) &&
    (!w.labelBox ? !next.labelBox : !!next.labelBox && same(w.labelBox,next.labelBox));
}

/** The units of direct lines, from the groups that change as one (complete
 * solid blocks and parallel companions). A unit holds the eligible members
 * of every group that shares a link with it, straight ones too, so they can
 * give up a slot to a member that becomes a chord. A link is `alone` when no
 * group of two or more holds it, eligible or not: a companion on a fan end
 * still binds it, so the bent retry never moves it one by one. */
export function linkUnits(pending:string[],groups:string[][],eligible:ReadonlySet<string>,rank:ReadonlyMap<string,number>) {
  const units=new Map<string,string[]>();
  for(const id of pending) {
    const unit=new Set([id]);
    for(let grew=true;grew;) {
      grew=false;
      for(const members of groups) if(members.some(m=>unit.has(m))) for(const m of members) {
        if(eligible.has(m) && !unit.has(m)) {unit.add(m);grew=true;}
      }
    }
    const ids=[...unit].sort((a,b)=>rank.get(a)!-rank.get(b)!);
    units.set(ids.join('\n'),ids);
  }
  const alone=(id:string)=>groups.every(members=>members.length<2 || !members.includes(id));
  return {units,alone};
}

const excess=(w:Wire)=>{
  const a=w.points[0]!,b=w.points.at(-1)!;
  return routeLength(w)-Math.hypot(b.x-a.x,b.y-a.y);
};

/** The complete solid blocks of the topology with the work of their
 * census. They depend on the network alone, so a caller that runs direct
 * lines on several placements catalogues them once. */
export function blockCatalogue(net:Network) {
  const budget=blockWork(),{blocks}=detectBlocks(net,budget);
  return {budget,blocks};
}

/** The links that direct lines may seat as chords, in network order (the
 * solver content rank, R3): two different nodes at the ends, no shared
 * (fan) end. A frame endpoint, a self-link and a fan wire keep their route. */
export function directLinks(net:Network,d:Drawing) {
  const pins=new Map(d.pins.map(p=>[p.id,p])),items=new Map(d.items.map(b=>[b.id,b]));
  return net.links.filter(w=>{
    const a=pins.get(w.from)!,b=pins.get(w.to)!;
    return a.owner!==b.owner && !a.fan && !b.fan &&
      items.get(a.owner)!.kind==='node' && items.get(b.owner)!.kind==='node';
  }).map(w=>w.id);
}

/** Try direct lines on the winning placement. Crossings and the peak per
 * link may rise. Every other guard of the wiring passes stays: rounded
 * turns, long close runs, shallow crossings, crowded bends, foreign frame
 * passes, label borders and the final curves. The incumbent stays first
 * among the alternatives. A batch removes bends and bends no other wire. */
export function directLines(net:Network,ranked:Candidate[],refused:Refusal[],align=finalLabels(net),trials=chordTrials,catalogue=blockCatalogue(net)) {
  const work:DirectWork={attempts:0,blocked:0,checked:0,changed:0,exhausted:false,sceneTooLarge:false,noSlots:0,noLabel:0,repeated:0,titlesTurned:0,blockLimit:false,
    bent:{selected:0,truncated:false,reopened:0,checked:0,changed:0,probes:0,exhausted:false},
    guarded:{shallow:0,crowded:0,frames:0,clearance:0,gaps:0,curves:0,labelBorders:0,parallel:0}};
  const base=ranked[0]!,d=base.drawing;
  if(!withinSceneLimit(d)) {work.sceneTooLarge=true;return work;}
  const links=new Map(d.links.map(w=>[w.id,w]));
  const all=directLinks(net,d);
  const pending=all.filter(id=>bent(links.get(id)!));
  if(!pending.length) return work;
  const rank=new Map(net.links.map((w,i)=>[w.id,i]));
  // A complete solid block changes as one: all its bent members become
  // chords together or none does, so a block never mixes chords with its
  // ordered runs. Overlapping blocks join one unit.
  const {budget,blocks}=catalogue;
  if(budget.sceneTooLarge || budget.scanExhausted) {work.blockLimit=true;return work;}
  // Parallel links (the same two nodes, CONTEXT.md) run as companions:
  // they also change as one.
  const groups=[...blocks.map(b=>b.members),...parallels(d).values()];
  const {units,alone}=linkUnits(pending,groups,new Set(all),rank);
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
    if(!keepsPreferences(net,best.drawing,next.drawing)) {g.preferences=(g.preferences??0)+1;return false;}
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
    return true;
  }

  // A copy tried before in the batch keeps its verdict and costs no trial.
  function trial(seated:Drawing,set:Set<string>,seen:Map<string,Candidate|undefined>) {
    const key=JSON.stringify([seated.links.map(w=>w.points),seated.items.map(b=>[b.y,b.h,b.titleBox])]);
    if(seen.has(key)) {work.repeated++;return seen.get(key);}
    const next=check(seated,set);
    if(!work.exhausted) seen.set(key,next);
    return next;
  }
  function attempt(ids:string[],axis:SeatStrategy,seen:Map<string,Candidate|undefined>):Candidate|undefined {
    const seated=seatLinks(best.drawing,ids,new Set(ids),axis,{net,outward:best.portOrientation==='outward'});
    if(!seated) {work.noSlots++;return;}
    // The chords seated again move as the new ones: titles turn and labels
    // are placed again for them too.
    const chords=seated.drawing,set=new Set([...ids,...seated.released]);
    // The titles move away from the chords first. All frames turn in the
    // first form together: two turns can need each other (one moves a
    // node out of the way of the other's chord). Then, on top of that copy
    // if it passed, else on the seated copy, each frame that a chord still
    // passes decides on its own, in the order of `turnable`: the first form
    // of its turn that passes the whole-drawing check stays and the next
    // frame turns on top of it; when no form passes, that title stays and
    // a crossing may sit on it, with the halo. So one frame that cannot
    // turn never sends the others to the second form or to the halo.
    // Every new copy is one trial against the budget.
    const flat=new Set(chords.links.filter(w=>w.points.length===2 && Math.abs(w.points[0]!.y-w.points[1]!.y)<level).map(w=>w.id));
    const order=turnable(chords);
    let joint=chords,current=chords,last:Candidate|undefined;
    for(const frame of order) joint=turnOne(net,joint,set,frame.id,titleForms[0],flat) ?? joint;
    if(joint!==chords) {
      last=trial(joint,set,seen);
      if(work.exhausted) return last;
      if(last) current=joint;
    }
    // A frame that could not turn may turn once a neighbour has moved out
    // of its way, so the frames that did not turn are tried again while
    // any frame turned in the round before.
    let rest=order;
    for(let turned=true;turned && rest.length;) {
      turned=false;
      const left:typeof order=[];
      for(const frame of rest) {
        let done=false;
        for(const form of titleForms) {
          const copy=turnOne(net,current,set,frame.id,form,flat);
          if(!copy) continue;
          const next=trial(copy,set,seen);
          if(work.exhausted) return last;
          if(next) {current=copy;last=next;done=turned=true;break;}
        }
        if(!done) left.push(frame);
      }
      rest=left;
    }
    return last ?? trial(chords,set,seen);
  }
  // `retry`: a bent retry is a trial of its own budget (`work.bent`), not of `trials`.
  function check(seated:Drawing,set:Set<string>,retry=false):Candidate|undefined {
    const after=new Map(seated.links.map(w=>[w.id,w]));
    const old=best.drawing.links.filter(w=>JSON.stringify(after.get(w.id)!.points)!==JSON.stringify(w.points));
    const moved=new Set(old.map(w=>w.id));
    // A link that a title turn carried with its frame, label and all, keeps
    // its label where no better place is found.
    const kept=new Set(old.filter(w=>carried(w,after.get(w.id)!)).map(w=>w.id));
    const admit=()=>{
      if(retry) {work.bent.checked++;return true;}
      if(work.attempts>=trials) {work.exhausted=true;return false;}
      work.attempts++;
      return true;
    };
    const result=seatLegality(net,best.drawing,seated,moved,set,kept,admit);
    if('refused' in result) {
      if(result.refused==='blocked') work.blocked++;
      else if(result.refused==='label') work.noLabel++;
      else if(result.refused==='errors') {work.checked++;reject(result.errors);}
      return;
    }
    work.checked++;
    const {drawing,metrics}=result;
    const next:Candidate={...base,drawing,metrics,revisions:[...(base.revisions??[]),'direct-lines'],selectionCost:metrics.cost};
    delete next.stabilityCost;
    delete next.alsoFoundBy;
    return keeps(next,old) ? next : undefined;
  }
  // Every seating of a batch is tried. Copies that straighten the same
  // links compare first by crossing points on title text (a crossing may
  // sit on a title only where no seat and no title side avoids it), then
  // by their whole cost, so the seating with fewer crossings wins. Last
  // tie-break: strategy order, fixed seats first. In the first batch the
  // straight neighbours may move too: one of them may hold the only slot.
  function batch(target:string[]) {
    let winner:{next:Candidate;text:number}|undefined;
    // Two strategies often seat the same copy, also across the two
    // choices of the batch: try it once.
    const seen=new Map<string,Candidate|undefined>();
    const choose=(ids:string[],axes:readonly SeatStrategy[])=>{
      for(const axis of axes) {
        if(work.exhausted) return;
        const next=attempt(ids,axis,seen);
        if(!next) continue;
        const text=textCrossings(next.drawing);
        if(!winner || text<winner.text || (text===winner.text && next.metrics.cost<winner.next.metrics.cost)) winner={next,text};
      }
    };
    choose(target,['fixed','near','x','y','xy','yx']);
    if(target.length===pending.length && pending.length<all.length) choose(all,['near','x','y','xy','yx']);
    if(!winner) return false;
    best=winner.next;
    aligned=undefined;
    pairs=undefined;
    return true;
  }
  // A link that is still bent has no legal chord seat. It still takes the
  // shortest bent route over every free seat of its ends (the detour
  // search, `detourGraph`: unnamed ends on any face, named ends in place),
  // with no severity bar. As for a chord, crossings and the peak per link
  // are free and every guard of `keeps` holds; a bent route must also have
  // fewer bends than the old one (the search keeps it shorter), since a
  // chord has none. Largest roundabout first, then solver link rank (R3);
  // at most `linkLimit` wires, `routeProbes` graph probes each (R4). Only
  // a link that is a unit of its own retries: the members of a complete
  // solid block and parallel companions change as one, never one by one.
  function retryBent() {
    const unit=sizeUnit(net),turns=(w:Wire)=>w.points.filter((p,i,ps)=>i>1 && isBend(ps[i-2]!,ps[i-1]!,p)).length;
    const current=()=>new Map(best.drawing.links.map(w=>[w.id,w]));
    const order=pending.filter(id=>alone(id) && bent(current().get(id)!))
      .sort((a,b)=>excess(current().get(b)!)-excess(current().get(a)!) || rank.get(a)!-rank.get(b)!);
    for(const id of order) {
      // `linkLimit` wires searched; a wire the search cannot take (a
      // labelled run, a shared end) takes no place in it.
      if(work.bent.selected>=linkLimit) {work.bent.truncated=true;return;}
      const d=best.drawing,w=current().get(id)!;
      if(!withinSceneLimit(d)) {work.sceneTooLarge=true;return;}
      const search=detourGraph(d,w,unit,detourScene(d,net));
      if(!search) continue;
      work.bent.selected++;
      // Both searches of one wire share its probes (R4).
      const budget=graphWork(routeProbes);
      const attempt=(closed?:ReadonlySet<string>)=>{
        const route=search(budget,routeLength(w),false,closed);
        if(!route) return {};
        const links=d.links.map(l=>l.id===id ? {...l,points:route.points} : l);
        if(turns(links.find(l=>l.id===id)!)>=turns(w)) return {};
        const pins=d.pins.map(p=>p.id===w.from ? route.start : p.id===w.to ? route.end : p);
        const crowded=work.guarded.crowded,seated={...d,pins,links};
        return {seated,next:check(seated,new Set(),true),crowded:work.guarded.crowded>crowded};
      };
      const first=attempt(),{seated,crowded}=first;
      let {next}=first;
      // When the crowded-bend guard refused the route, close each of its
      // bends that stage 5 counts as crowded (`crowdedBends`, the one
      // definition) and search once more. One retry, no loop.
      if(seated && !next && crowded) {
        const closed=new Set(crowdedBends(net,seated).filter(c=>c.id===id).map(c=>c.at.x+','+c.at.y));
        if(closed.size) {work.bent.reopened++;({next}=attempt(closed));}
      }
      work.bent.probes+=budget.probes;
      work.bent.exhausted||=budget.exhausted || budget.scanExhausted;
      if(!next) continue;
      best=next;
      aligned=undefined;
      pairs=undefined;
      work.bent.changed++;
    }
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
    retryBent();
    if(best===base) return work;
    const final=new Map(best.drawing.links.map(w=>[w.id,w]));
    work.changed=pending.filter(id=>!bent(final.get(id)!)).length;
    const was=new Map(d.items.map(b=>[b.id,b]));
    work.titlesTurned=best.drawing.items.filter(b=>b.kind==='group' && isTop(b)!==isTop(was.get(b.id)!)).length;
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
