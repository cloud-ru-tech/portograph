import { frameEnds } from '../attachment.js';
import { center } from './place.js';
import { expand, overlaps } from './routing/labels.js';
import { navigator, hits } from './routing/visibility.js';
import type { Body, Network, Point, Rect, Scene, Terminal, Wire } from './types.js';

/** Reopen space around the existing placement, preserving sizes, port order and
 * the complete containment tree. Frame captions move with their nearest edge. */
export function spread(scene: Scene, scale: number): Scene {
  const before = new Map(scene.items.map(b=>[b.id,b]));
  const items = scene.items.map(b => {
    const group=b.kind==='group', dw=b.w*(scale-1), dh=b.h*(scale-1);
    const x=b.x*scale+(group?0:dw/2), y=b.y*scale+(group?0:dh/2);
    const t=b.titleBox;
    return {...b,x,y,w:b.w+(group?dw:0),h:b.h+(group?dh:0),titleBox:{...t,
      x:t.x+x-b.x+(group?dw/2:0),y:t.y+y-b.y+(group&&t.y>center(b).y?dh:0)}};
  });
  const after=new Map(items.map(b=>[b.id,b]));
  const pins=scene.pins.map(p=>{
    const a=before.get(p.owner)!, b=after.get(p.owner)!;
    if(a.kind==='group') return {...p,x:center(p).x*scale-p.w/2,y:center(p).y*scale-p.h/2};
    return {...p,x:p.x+b.x-a.x,y:p.y+b.y-a.y};
  });
  return {items,pins};
}

interface Segment {a: Point; b: Point}
const dist=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const segments=(points: Point[])=>points.slice(1).map((b,i)=>({a:points[i]!,b}));

/** Lay out labels along the longest clear run first. Keep each label beside
 * its cable or inline with it, never on a bend or between unrelated strands. */
export function labelSpot(label: {w:number;h:number}, path:Point[], free:(box:Rect)=>boolean) {
  const {w,h}=label;
  const runs=segments(path).sort((a,b)=>dist(b.a,b.b)-dist(a.a,a.b));
  for(const {a,b} of runs){
    const len=dist(a,b);
    if(len<5) continue;
    const dx=(b.x-a.x)/len, dy=(b.y-a.y)/len;
    const offset=(Math.abs(dx)*h+Math.abs(dy)*w)/2+4;
    const steps=Math.ceil(len/10);
    for(let i=0;i<steps;i++){
      const t=0.5+(i%2?1:-1)*Math.ceil(i/2)/(steps+1);
      const x=a.x+dx*t*len-w/2, y=a.y+dy*t*len-h/2;
      for(const d of [offset,-offset,0]){
        const box={x:x-dy*d,y:y+dx*d,w,h};
        if(!d && (hits(a,a,box)||hits(b,b,box))) continue;
        if(free(box)) return box;
      }
    }
  }
}

/** Navigation with slanted runs. This method complements the orthogonal
 * router when track congestion or the product of axis sizes is too high. */
export function angularCables(net: Network, scene: Scene): Wire[] {
  const pins=new Map(scene.pins.map(p=>[p.id,p]));
  const bodies=new Map(scene.items.map(b=>[b.id,b]));
  const envelopes=new Map<string,Rect>();
  const frames:Body[]=[];
  const blocks:Rect[]=[];
  for(const b of scene.items) {
    if(b.kind==='group'){frames.push(b);blocks.push(expand(b.titleBox,3))}
    else envelopes.set(b.id,{x:b.x,y:b.y,w:b.w,h:b.h});
  }
  for(const p of scene.pins){
    const r=envelopes.get(p.owner);
    if(!r) {blocks.push(expand(p,2));continue}
    const x=Math.min(r.x,p.x),y=Math.min(r.y,p.y);
    r.w=Math.max(r.x+r.w,p.x+p.w)-x;r.h=Math.max(r.y+r.h,p.y+p.h)-y;r.x=x;r.y=y;
  }
  for(const r of envelopes.values()) blocks.push(expand(r,3));
  const minX=Math.min(...scene.items.map(b=>b.x)),minY=Math.min(...scene.items.map(b=>b.y));
  const width=Math.max(...scene.items.map(b=>b.x+b.w))-minX;
  const height=Math.max(...scene.items.map(b=>b.y+b.h))-minY;
  const bounds=expand({x:minX,y:minY,w:width,h:height},80);
  const nav=navigator(bounds,blocks);
  const sides=frameEnds(scene.items);
  const uses=new Map<string,number>(), taken=new Map<string,number>();
  // The links of a shared port on a frame leave it on two sides. Each side has its own lanes.
  const lanes=(p:Terminal,other:Terminal)=>sides.inward(p,other)?'in '+p.id:'out '+p.id;
  for(const c of net.links) {
    const a=pins.get(c.from)!, b=pins.get(c.to)!;
    for(const key of [lanes(a,b),lanes(b,a)]) uses.set(key,(uses.get(key)??0)+1);
  }
  let sequence = 0;
  function exit(p:Terminal,other:Terminal) {
    const r=envelopes.get(p.owner)??p;
    const key=lanes(p,other), inside=sides.inward(p,other);
    const count=uses.get(key)!, index=taken.get(key)??0;
    taken.set(key,index+1);
    const vertical=p.side==='N'||p.side==='S';
    const offset=(index-(count-1)/2)*Math.min(7,((vertical?p.w:p.h)-3)/Math.max(1,count-1));
    const plus=(p.side==='S'||p.side==='E')!==inside;
    const c=center(p);
    const lead = 8 + (++sequence * 0.618034 % 1) * 5;
    // Keep an isolated left exit aligned. Stagger every shared fan,
    // including the west side, so its bends have distinct lanes.
    const end=vertical?{x:c.x+offset,y:plus?r.y+r.h+lead:r.y-lead}:{x:plus?r.x+r.w+lead:r.x-(count>1?lead:10),y:c.y+offset};
    // Only the hidden fan may diverge from the centre. Cross the actual
    // pin face at full spacing, even when a wider neighbour sets the envelope.
    const face=count===1 ? c : vertical
      ? {x:end.x,y:plus?p.y+p.h:p.y}
      : {x:plus?p.x+p.w:p.x,y:end.y};
    return {a:face,b:end,lead:count===1?[c]:[c,face]};
  }
  /** What a route may not enter to stay on its side of the frame of each of its ends: the frame of an
   * outward end, and all four sides round the frame of an inward end. */
  function keep(p:Terminal,other:Terminal):Rect[] {
    if(!sides.onFrame(p)) return [];
    const {x,y,w,h}=bodies.get(p.owner)!;
    if(!sides.inward(p,other)) return [{x,y,w,h}];
    const r=expand(bounds,1), east=r.x+r.w, south=r.y+r.h;
    return [{...r,h:y-r.y},{...r,y:y+h,h:south-y-h},{...r,w:x-r.x},{...r,x:x+w,w:east-x-w}];
  }
  const lines:Segment[]=[];
  const jobs=net.links.map((link,index)=>{
    const from=pins.get(link.from)!, to=pins.get(link.to)!;
    const a=exit(from,to), b=exit(to,from);
    lines.push(a,b);
    return {link,index,a,b,keep:[...keep(from,to),...keep(to,from)]};
  });
  const free=(r:Rect)=>{
    const box=expand(r,4);
    if(blocks.some(b=>overlaps(b,box))) return false;
    for(const f of frames) if(overlaps(box,f) && (f.x>box.x||f.y>box.y||f.x+f.w<box.x+box.w||f.y+f.h<box.y+box.h)) return false;
    return !lines.some(s=>hits(s.a,s.b,box));
  };
  const out:Wire[]=[];
  jobs.sort((a,b)=>(b.link.label?.w??0)-(a.link.label?.w??0)||dist(a.a.b,a.b.b)-dist(b.a.b,b.b.b));
  for(const {link,index,a,b,keep} of jobs) {
    try {
      const path=nav.route(a.b,b.b,keep);
      const labelBox=link.label&&labelSpot(link.label,path,free);
      if(link.label&&!labelBox) throw Error('No clear label position');
      if(labelBox){
        const block=expand(labelBox,3);
        blocks.push(block); nav.avoid(block);
        lines.push(...segments(path));
      }
      out[index]={...link,points:[...a.lead,...path,...b.lead.reverse()],labelBox};
    } catch (error) {
      throw Error('Cable '+link.id+': '+(error as Error).message,{cause:error});
    }
  }
  return out;
}
