import type { Body, Drawing, Face, Network, Point, Rect } from './types.js';
import { nearestSlot } from './direct.js';
import { compose, evaluate } from './evaluate.js';
import { expand, overlaps } from './routing/labels.js';
import { hits } from './routing/visibility.js';

// A tangent does not count as a cut until it reaches 1 px inside.
export const frameInterior=(r:Rect)=>expand(r,-1);
export const frameGap=5;
const gap=frameGap;
// Even a primary stroke and a group outline need less than 2 px
// centreline separation. Prioritize that minimum over the preferred gap.
const strokeGap=2;
const padding=10;
const maxGrowth=32; // at most two standard frame gutters for a returning run
// Prefer a normal gutter. Search more finely where a tight bank of
// routes leaves only a narrow slot between two bends.
const shifts=[8,-6,12,16,5,-4,20,-8,3,-3];
const fine=Array.from({length:37},(_,i)=>i-16).filter(v=>v && !shifts.includes(v));
const right=(r:Rect)=>r.x+r.w;
const bottom=(r:Rect)=>r.y+r.h;
const contains=(r:Rect,p:Rect)=>p.x>=r.x && p.y>=r.y && right(p)<=right(r) && bottom(p)<=bottom(r);
const depth=(r:Rect,p:Point)=>Math.min(p.x-r.x,right(r)-p.x,p.y-r.y,bottom(r)-p.y);

interface Run { a:Point; b:Point; internal:boolean; unrelated:boolean; anchoredA:boolean; anchoredB:boolean }

/** A through crossing penetrates the inset. A tangent, corner graze or run
 * along the rim only enters the outer band. Also keep turns out of the band
 * even if one of the incident segments crosses cleanly. Fitting prefers
 * room beyond the gap and counts contact with the closed outer box.
 * Later wiring passes can use the exact gap on an already fitted frame. */
function contacts(r:Rect,runs:Run[],gap:number) {
  const outer=expand(r,gap), inner=expand(r,-gap);
  let count=0;
  for (const {a,b,anchoredA,anchoredB} of runs) {
    if (!hits(a,b,outer)) continue;
    if ((!anchoredA && Math.abs(depth(r,a))<gap) || (!anchoredB && Math.abs(depth(r,b))<gap) ||
        (!anchoredA && !anchoredB && !hits(a,b,inner))) count++;
  }
  return count;
}

// Resolve actual stroke contact before optimizing the wider breathing room.
function penalty(r:Rect,runs:Run[]) {
  const close=contacts(r,runs,gap);
  return close ? close+(runs.length+1)*contacts(r,runs,strokeGap) : 0;
}

function resize(b:Body,side:Face,amount:number):Body {
  const dx=side==='W'?-amount:0, dy=side==='N'?-amount:0;
  const dw=side==='E'||side==='W'?amount:0;
  const t=b.titleBox;
  const titleShift=t.y+t.h/2>b.y+b.h/2 ? (side==='S'?amount:0) : dy;
  return {...b,x:b.x+dx,y:b.y+dy,w:b.w+dw,h:b.h+amount-dw,
    titleBox:{...t,x:t.x+dx+dw/2,y:t.y+titleShift}};
}

/** Use actual intersections with the title strip. Projecting the entire
 * span of a diagonal would needlessly exclude most of a broad frame. */
function fitTitle(r:Body,runs:Run[],boxes:Rect[]) {
  const {x,y,w,h}=r.titleBox;
  const blocked:[number,number][]=[];
  for (const b of boxes) if (b.y<y+h+3 && bottom(b)>y-3) blocked.push([b.x-w-3,right(b)+3]);
  for (const {a,b} of runs) {
    if (Math.min(a.y,b.y)>y+h+3 || Math.max(a.y,b.y)<y-3) continue;
    const at=(v:number)=>a.x+(b.x-a.x)*Math.max(0,Math.min(1,(v-a.y)/(b.y-a.y)));
    const lo=a.y===b.y?a.x:at(y-3), hi=a.y===b.y?b.x:at(y+h+3);
    blocked.push([Math.min(lo,hi)-w-3,Math.max(lo,hi)+3]);
  }
  const left=nearestSlot(x,r.x+6,right(r)-w-6,blocked);
  if (!Number.isFinite(left)) return false;
  r.titleBox={...r.titleBox,x:left};
  return true;
}

/** Fit frames to the actual routes, after placement and port assignment.
 * Keep cables, pins and devices fixed. Only spend nearby free space, never
 * absorb an unrelated run or slide an edge with a frame terminal on it. */
export function fitFrames(net:Network,d:Drawing, mode:'routes'|'captions'='routes') {
  const frames=d.items.filter(b=>b.kind==='group');
  if (!frames.length || !d.links.length) return;
  const bodies=new Map(d.items.map(b=>[b.id,b]));
  const owners=new Map(d.pins.map(p=>[p.id,p.owner]));
  const labels=d.links.flatMap(w=>w.labelBox?[w.labelBox]:[]);
  let changed=false;
  for (const frame of frames) {
    function member(id:string) {
      let b=bodies.get(id);
      while (b && b.parent!==undefined) {
        if (b.parent===frame.id) return true;
        b=bodies.get(b.parent);
      }
      return false;
    }
    const runs:Run[]=[];
    const extent={N:0,S:0,W:0,E:0};
    // A returning cable can leave its caption outside the frame. Moving
    // just the border up to the nearest turn could cut through that text.
    const caption={N:0,S:0,W:0,E:0};
    for (const w of d.links) {
      const from=owners.get(w.from)!, to=owners.get(w.to)!;
      const startsInside=member(from), endsInside=member(to);
      const internal=startsInside && endsInside;
      const unrelated=!startsInside && !endsInside && from!==frame.id && to!==frame.id;
      if (mode==='captions' && internal && w.labelBox &&
          w.points.slice(1,-1).some(p=>Math.abs(depth(frame,p))<gap)) {
        const r=w.labelBox;
        caption.N=Math.max(caption.N,frame.y-r.y);
        caption.S=Math.max(caption.S,bottom(r)-bottom(frame));
        caption.W=Math.max(caption.W,frame.x-r.x);
        caption.E=Math.max(caption.E,right(r)-right(frame));
      }
      for (let i=1;i<w.points.length;i++) {
        const a=w.points[i-1]!, b=w.points[i]!;
        runs.push({a,b,internal,unrelated,anchoredA:i===1 && from===frame.id,anchoredB:i===w.points.length-1 && to===frame.id});
        if (internal && i<w.points.length-1) {
          extent.N=Math.max(extent.N,frame.y-b.y+padding);
          extent.S=Math.max(extent.S,b.y-bottom(frame)+padding);
          extent.W=Math.max(extent.W,frame.x-b.x+padding);
          extent.E=Math.max(extent.E,b.x-right(frame)+padding);
        }
      }
    }
    let current=frame, score=penalty(frame,runs);
    if (!score && !Object.values(extent).some(n=>n>padding && n<=maxGrowth)) continue;
    const parent=frame.parent===undefined?undefined:bodies.get(frame.parent);
    const siblings=[...bodies.values()].filter(b=>b.parent===frame.parent && b!==frame);
    const children=[...bodies.values()].filter(b=>b.parent===frame.id);
    const locked=new Set(d.pins.filter(p=>p.owner===frame.id).map(p=>p.side));
    const minimum=net.items.find(b=>b.id===frame.id)!;
    const outside=d.pins.filter(p=>p.owner!==frame.id && !member(p.owner));
    const inside=d.pins.filter(p=>member(p.owner));
    const boxes=[...children,...d.pins,...labels];
    function fits(r:Body) {
      const room=expand(r,8), inner=expand(r,-8);
      if (r.w<minimum.w || r.h<minimum.h || (parent && (!contains(parent,room) || overlaps(room,parent.titleBox))) ||
          siblings.some(b=>overlaps(b,room)) || outside.some(p=>overlaps(p,room)) ||
          children.some(b=>!contains(inner,b)) || inside.some(p=>!contains(inner,p)) ||
          r.titleBox.y<r.y+2 || bottom(r.titleBox)>bottom(r)-2 ||
          labels.some(l=>overlaps(expand(r,3),l) && !contains(expand(r,-3),l))) return false;
      const inset=frameInterior(r), oldInset=frameInterior(frame);
      for (const {a,b,internal,unrelated} of runs) {
        // A smaller box must not push an internal route out. A larger
        // one must not turn a tangent from an unrelated wire into a cut.
        if (internal) {
          if (depth(r,b)<0 && depth(r,b)<depth(frame,b)-1e-6) return false;
        } else if (unrelated && hits(a,b,inset) && !hits(a,b,oldInset)) return false;
      }
      return fitTitle(r,runs,boxes);
    }
    for (const side of ['W','E','N','S'] as const) {
      if (locked.has(side)) continue;
      const grow=Math.ceil(extent[side]);
      if (mode==='captions' && caption[side]>0 && caption[side]<=maxGrowth && grow>=padding-gap) {
        const amount=Math.ceil(caption[side])+padding;
        const t=current.titleBox;
        const edge=t.y+t.h/2>current.y+current.h/2?'S':'N';
        for (const delta of side===edge?[amount+t.h,amount]:[amount]) {
          const next=resize(current,side,delta);
          const n=penalty(next,runs);
          if (n>=score || !fits(next)) continue;
          current=next;
          score=n;
          break;
        }
        continue;
      }
      if (mode==='captions') continue;
      const wrap=grow>padding && grow<=maxGrowth;
      if (!score && !wrap) continue;
      let best=current, bestScore=score;
      const coarse=wrap?[grow,...shifts]:shifts;
      const trials=score>runs.length?[...coarse,...fine]:coarse;
      for (const shift of trials) {
        if (bestScore<=runs.length && !coarse.includes(shift)) break;
        const next=resize(current,side,shift);
        const n=penalty(next,runs);
        if (n>bestScore || (n===bestScore && !(wrap && shift===grow))) continue;
        if (!fits(next)) continue;
        best=next;
        bestScore=n;
        if (!n) break;
      }
      current=best;
      score=bestScore;
    }
    if (frame!==current) {
      bodies.set(frame.id,current);
      changed=true;
    }
  }
  if (!changed) return;
  const drawing=compose(net,{items:[...bodies.values()],pins:d.pins},d.links);
  const {errors,metrics}=evaluate(net,drawing);
  if (!errors.length) return {drawing,metrics};
}

/** A projected exit can turn inside its frame. Once routing is complete,
 * reclaim the centre of an unobstructed ledge without moving any wire. */
export function centerTitles(net:Network,d:Drawing) {
  const candidates=d.items.filter(b=>b.kind==='group' && b.title.text &&
    Math.abs(b.titleBox.x-b.x-(b.w-b.titleBox.w)/2)>0.01);
  if (!candidates.length) return;
  const labels=d.links.flatMap(w=>w.labelBox?[w.labelBox]:[]);
  const shifted=new Map<string,Body>();
  for (const b of candidates) {
    const titleBox={...b.titleBox,x:b.x+(b.w-b.titleBox.w)/2};
    const room=expand(titleBox,4);
    if(d.items.some(child=>child.parent===b.id && overlaps(room,child)) ||
       d.pins.some(p=>overlaps(room,p)) || labels.some(r=>overlaps(room,r)) ||
       d.links.some(w=>w.points.some((p,i)=>i>0 && hits(w.points[i-1]!,p,room)))) continue;
    shifted.set(b.id,{...b,titleBox});
  }
  if(!shifted.size) return;
  const drawing={...d,items:d.items.map(b=>shifted.get(b.id)??b)};
  const {errors,metrics}=evaluate(net,drawing);
  if(!errors.length) return {drawing,metrics};
}
