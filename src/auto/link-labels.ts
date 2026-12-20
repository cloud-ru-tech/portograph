import { labelAngle } from '../geometry/link-label.js';
import { segmentHitsBox } from '../geometry/label-check.js';
import { boxBounds, boxCorners, boxesOverlap, COLLISION_EPSILON } from '../geometry/rotated-box.js';
import type { Box } from '../geometry/types.js';
import { center } from './place.js';
import { bends, coversBend, expand, overlaps } from './routing/labels.js';
import type { Drawing, Point, Rect, Wire } from './types.js';

// Keep a straight length of cable beside the text, even when the renderer
// rounds the turns on either end. All distances are in drawing pixels.
const gap=4;
const padding=2;
const epsilon=1e-5; // floating point drift in routed coordinates, in px
// A caption beside its run keeps this far from each cable of another link where it can, in px.
// Nearer than this, a reader can take the caption for the caption of that cable. The number is
// fixed. It comes from the corpus: each moved caption that was judged worse to read had a cable
// of another link 9.2 px or nearer. It is about one line of the present 9 px caption text, but
// it does not follow the caption height. Where no place has this room, `padding` is the limit.
const apart=11;

type Run=NonNullable<ReturnType<typeof segment>>;

function segment(w:Wire,index:number) {
  const a=w.points[index], b=w.points[index+1];
  if (!a || !b) return;
  const dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
  if (len<=epsilon) return;
  return {a,len,x:dx/len,y:dy/len,rotation:labelAngle(dx,dy),index};
}

/** The saved box is the axis-aligned envelope. Text and chip share one
 * rotated rectangle, derived from the recorded segment in either direction. */
export function labelArea(w:Wire):Box|undefined {
  const r=w.labelBox, index=w.labelSegment;
  if (index===undefined) return r;
  if (!r || !w.label || !Number.isInteger(index)) return;
  const run=segment(w,index);
  if (!run) return;
  const {x,y}=center(r);
  return {x:x-w.label.w/2,y:y-w.label.h/2,w:w.label.w,h:w.label.h,rotation:run.rotation};
}

export function validLabelRun(w:Wire,area:Box) {
  const r=w.labelBox!,run=segment(w,w.labelSegment!)!;
  if (!area.rotation || !run) return false;
  const bounds=boxBounds(area);
  if (Math.abs(bounds.w-r.w)>epsilon || Math.abs(bounds.h-r.h)>epsilon) return false;
  const c=center(area),dx=c.x-run.a.x,dy=c.y-run.a.y;
  const along=dx*run.x+dy*run.y, across=Math.abs(dx*run.y-dy*run.x);
  return Math.min(along,run.len-along)+epsilon>=area.w/2+padding &&
    (across<epsilon || Math.abs(across-area.h/2-gap)<epsilon);
}

/** The side of a run on which a caption sits, as the sign of its offset along (-y, x). The text
 * is turned by `rotation`, so the feet of its letters point along (-sin, cos) of that angle. The
 * run goes with the reading direction or against it; the caption stands opposite the feet. */
function sittingSide(run:Run) {
  const turn=run.rotation*Math.PI/180;
  return run.x*Math.cos(turn)+run.y*Math.sin(turn)<0?1:-1;
}

/** The places that the search tries on one run, in two passes over the candidate runs. Each
 * entry is a side (1 sitting, -1 the other side, 0 an inline chip), whether the caption takes
 * an opening between the obstacles (true) or one of the fixed positions (false), and whether it
 * keeps `apart` from the cables of other links (true) or only `padding` (false). */
const ORDER:readonly (readonly (readonly [1|-1|0,boolean,boolean])[])[]=[
  [[1,false,true],[1,true,true],[-1,false,true],[1,false,false],[1,true,false],[-1,false,false],[0,false,false]],
  [[-1,true,false],[0,true,false]],
];

function crosses(a:Point,b:Point,box:Box) {
  return segmentHitsBox([a.x,a.y],[b.x,b.y],box);
}

function meetsBorder(r:Box,f:Rect) {
  const a={x:f.x,y:f.y}, b={x:f.x+f.w,y:f.y}, c={x:b.x,y:f.y+f.h}, e={x:a.x,y:c.y};
  return crosses(a,b,r)||crosses(b,c,r)||crosses(c,e,r)||crosses(e,a,r);
}

/** Compare the actual caption areas after alignment, including labels
 * whose wire stayed fixed while a frame moved across it. */
export function keepsLabelBorders(before:Drawing,after:Drawing) {
  const old=new Map(before.links.map(w=>[w.id,w]));
  const prior=new Map(before.items.map(b=>[b.id,b]));
  const frames=after.items.filter(b=>b.kind==='group');
  for(const w of after.links) {
    if(!w.label) continue;
    const area=labelArea(w),previous=labelArea(old.get(w.id)!);
    if(!area || !previous) return false;
    for(const f of frames) {
      if(meetsBorder(area,f) && !meetsBorder(previous,prior.get(f.id)!)) return false;
    }
  }
  return true;
}

/** Work on the finished routes, after any reflection and frame adjustments.
 * All other labels remain reserved until their own replacement is safe. */
/** What a caption must keep clear of in `d`: the canvas, the solids (ports, nodes, group
 * titles, the sheet title), the frame borders, the captions of `links` and every cable
 * segment. `links` may be a list that the label stage updates as it places captions. */
export function labelScene(d:Drawing,links:Wire[]=d.links) {
  const solids:Rect[]=[...d.pins,...d.items.map(b=>b.kind==='group'?b.titleBox:b)];
  if (d.titleBox) solids.push(d.titleBox);
  const frames=d.items.filter(b=>b.kind==='group');
  const segments=links.flatMap(w=>w.points.slice(1).map((b,i)=>{
    const a=w.points[i]!;
    return {a,b,id:w.id,i,x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),w:Math.abs(a.x-b.x),h:Math.abs(a.y-b.y)};
  }));
  return {canvas:d.canvas,solids,frames,links,segments};
}
export type LabelScene=ReturnType<typeof labelScene>;

/** Whether the caption box `box` of link `owner`, on its run `index`, is clear in `scene`: the
 * one validity rule of a caption place. The label stage places captions by it; the end
 * correction judges a kept caption by it. It reads geometry only. */
export function labelClear(scene:LabelScene,box:Box,owner:string,index:number,away=padding) {
  const {canvas:c,solids,frames,links,segments}=scene;
  const padded={...expand(box,padding),rotation:box.rotation}, bounds=boxBounds(padded);
  // The room that the caption keeps from the cables of other links.
  const wide={...expand(box,away),rotation:box.rotation}, reach=boxBounds(wide);
  if (bounds.x<c.x || bounds.y<c.y || bounds.x+bounds.w>c.x+c.w || bounds.y+bounds.h>c.y+c.h) return false;
  for (const r of solids) if (overlaps(bounds,r) && boxesOverlap(padded,r)) return false;
  for (const f of frames) if (overlaps(bounds,f) && meetsBorder(padded,f)) return false;
  for (const w of links) if (w.id!==owner && w.labelBox && overlaps(bounds,w.labelBox)) {
    // A caption that cannot be read refuses the box that meets its stored extent.
    const area=labelArea(w);
    if (!area || boxesOverlap(padded,area)) return false;
  }
  for (const s of segments) {
    const own=s.id===owner;
    if (own?s.i!==index && overlaps(bounds,s) && crosses(s.a,s.b,padded):overlaps(reach,s) && crosses(s.a,s.b,wide)) return false;
  }
  return true;
}

/** The runs of `w`, nearest to `at` first (a longer run first on a tie), with the place `t`
 * along each run nearest to `at`. The run of a level caption is the first. */
function runsNear(w:Wire,at:Point) {
  return w.points.slice(1).flatMap((_,i)=>{
    const run=segment(w,i);
    if (!run) return [];
    const dx=at.x-run.a.x,dy=at.y-run.a.y;
    const t=Math.max(0,Math.min(run.len,dx*run.x+dy*run.y));
    return [{...run,t,distance:Math.hypot(dx-t*run.x,dy-t*run.y)}];
  }).sort((a,b)=>a.distance-b.distance || b.len-a.len);
}

/** Whether the stored caption of `w` holds its place in `scene` by the rule of the label stage
 * (`labelClear` with `padding`, on its recorded run or, for a level caption, its nearest run,
 * and no bend of its cable inside it). A pure predicate: nothing is placed. */
export function labelHolds(scene:LabelScene,w:Wire) {
  if (!w.label || !w.labelBox) return true;
  const area=labelArea(w);
  if (!area) return false;
  const index=w.labelSegment ?? runsNear(w,center(w.labelBox))[0]?.index;
  if (index===undefined) return false;
  return labelClear(scene,area,w.id,index) && !coversBend(w.labelBox,w.points);
}

export function alignLinkLabels(d:Drawing,rerouted?:Set<string>):Drawing {
  if (!d.links.some(w=>w.labelBox)) return d;
  const links=d.links.slice();
  const scene=labelScene(d,links), {solids,frames,segments}=scene;
  const clear=(box:Box,owner:string,index:number,away=padding)=>labelClear(scene,box,owner,index,away);
  /** The places on one run that the fixed positions step over. Each outline that `clear` tests
   * blocks the centres from which the padded box reaches it, a bend of the cable blocks the
   * centres from which the upright extent of the caption holds it, and the canvas ends the
   * run. The caption can stand anywhere else. `clear` and `coversBend` still decide: this only
   * proposes, for each free stretch, its point nearest `want`. */
  function openings(run:Run,offset:number,wire:Wire,turns:Point[],want:number,away:number):number[] {
    const {a,len,x,y,index}=run, {w,h}=wire.label!, end=w/2+padding, side=h/2+padding;
    // The centre of the caption at the start of the run. It moves by (x, y) for each pixel.
    const cx=a.x-y*offset, cy=a.y+x*offset, ax=Math.abs(x), ay=Math.abs(y);
    /** The centres from which an upright box of the half size (hx, hy) holds a point. */
    const holds=(p:Point,hx:number,hy:number):[number,number]|undefined=>{
      let low=-Infinity, high=Infinity;
      for (const [far,rate,half] of [[p.x-cx,x,hx],[p.y-cy,y,hy]] as const) {
        // The run does not move on this axis: the point is always inside there, or never.
        if (rate===0) { if (Math.abs(far)>=half) return; continue; }
        const at=far/rate, span=half/Math.abs(rate);
        low=Math.max(low,at-span); high=Math.min(high,at+span);
      }
      return low<high?[low,high]:undefined;
    };
    // The upright extent of the padded box stays on the canvas, so its centre stays in the
    // canvas less that extent. `epsilon` keeps the drift of the turned corners off the canvas
    // edge and off a bend, which `clear` and `coversBend` compare exactly.
    const c=d.canvas;
    const room=holds({x:c.x+c.w/2,y:c.y+c.h/2},c.w/2-ax*end-ay*side-epsilon,c.h/2-ay*end-ax*side-epsilon);
    if (!room) return [];
    const blocked:[number,number][]=[[Math.min(len-end,room[1]),Infinity]];
    for (const turn of turns) {
      const span=holds(turn,(ax*w+ay*h)/2+epsilon,(ay*w+ax*h)/2+epsilon);
      if (span) blocked.push(span);
    }
    // An outline that only touches the side of the box is no collision, as in `clear`.
    const reach=side-COLLISION_EPSILON;
    const block=(outline:[number,number][],more=0)=>{
      // Each corner along the run and across it, measured from the centre line of the caption.
      const local=outline.map(p=>[(p[0]-a.x)*x+(p[1]-a.y)*y,(p[1]-a.y)*x-(p[0]-a.x)*y-offset] as const);
      let low=Infinity, high=-Infinity;
      const take=(s:number)=>{ low=Math.min(low,s); high=Math.max(high,s); };
      local.forEach(([s,across],i)=>{
        const [s2,across2]=local[(i+1)%local.length]!;
        if (Math.abs(across)<reach+more) take(s);
        for (const edge of [-reach-more,reach+more]) if ((across-edge)*(across2-edge)<0) take(s+(s2-s)*(edge-across)/(across2-across));
      });
      if (low<=high) blocked.push([low-end-more,high+end+more]);
    };
    for (const r of solids) block(boxCorners(r));
    for (const f of frames) boxCorners(f).forEach((p,i,rim)=>block([p,rim[(i+1)%rim.length]!]));
    // A caption that cannot be read blocks its whole stored extent, as in `clear`.
    for (const o of links) if (o.id!==wire.id && o.labelBox) block(boxCorners(labelArea(o) ?? o.labelBox));
    for (const s of segments) if (s.id!==wire.id || s.i!==index) block([[s.a.x,s.a.y],[s.b.x,s.b.y]],s.id===wire.id?0:away-padding);
    // Equal stretches are interchangeable; the end breaks a tie of starts.
    blocked.sort((p,q)=>p[0]-q[0] || p[1]-q[1]);
    const found:number[]=[];
    let from=Math.max(end,room[0]);
    for (const [low,high] of blocked) {
      if (low>=from) found.push(Math.max(from,Math.min(low,want)));
      from=Math.max(from,high);
    }
    // Nearest the reserved place first; of two equally near, the one toward the start of the run.
    return found.sort((p,q)=>Math.abs(p-want)-Math.abs(q-want) || p-q);
  }
  let changed=false;
  for (const [j,wire] of links.entries()) {
    if (rerouted && !rerouted.has(wire.id)) continue;
    if (!wire.label || !wire.labelBox || wire.labelSegment!==undefined) continue;
    const {w,h}=wire.label, old=center(wire.labelBox);
    const runs=runsNear(wire,old);
    const near=runs[0];
    if (!near) continue;
    // Beside a level run the reserved place is the place of the caption. It moves only to sit:
    // from below its run, or from an inline chip, to a place above the same run that is clear
    // and has room.
    const level=!rerouted && !near.rotation;
    if (level && ((old.y-near.a.y)*near.x-(old.x-near.a.x)*near.y)*sittingSide(near)>epsilon) continue;
    const turns=bends(wire.points);
    // A caption sits on its cable: the feet of its letters point to the run, so its centre is
    // on the side that the tops point to (above a level or a leaning run, left of a vertical
    // one). On each run the places with room come first (`apart` from the cables of other
    // links): the sitting side at the fixed positions and then at an opening between the
    // obstacles, then the other side at the fixed positions. A caption between its cable and a
    // near cable of another link reads as the caption of either, so room comes before the side.
    // Then the same places without that room, then an inline chip. Prefer the existing segment,
    // close to the reserved position: a clear place on a nearer run comes before a sitting place
    // on a farther run. Without room, off the sitting side, only a caption that the fixed
    // positions leave on every run takes an opening.
    search: for (const tries of ORDER) for (const run of runs.slice(0,level?1:6)) {
      const {a,len,x,y,rotation,index}=run;
      const end=w/2+padding;
      if (len<2*end) continue;
      const sit=sittingSide(run)*(gap+h/2);
      // The reserved place, brought onto the part of the run that can hold the caption.
      const want=Math.max(end,Math.min(len-end,run.t));
      const positions=new Set([want,len/2]);
      for (const f of [0.25,0.75,0,1]) positions.add(end+(len-2*end)*f);
      for (const [side,slide,room] of tries) {
        if (level && (side<1 || !room)) continue;
        const offset=side*sit, away=room?apart:padding;
        const fit=(places:Iterable<number>)=>{
          for (const t of places) {
            const box={x:a.x+x*t-y*offset-w/2,y:a.y+y*t+x*offset-h/2,w,h,rotation};
            if (!clear(box,wire.id,index,away)) continue;
            const labelBox=rotation?boxBounds(box):{x:box.x,y:box.y,w,h};
            // Keep the entire turn clear, including the space for rounding.
            if (!coversBend(labelBox,wire.points)) return labelBox;
          }
          return;
        };
        const labelBox=fit(slide?openings(run,offset,wire,turns,want,away):positions);
        if (!labelBox) continue;
        links[j]={...wire,labelBox,...(rotation?{labelSegment:index}:{})};
        changed=true;
        break search;
      }
    }
  }
  return changed?{...d,links}:d;
}
